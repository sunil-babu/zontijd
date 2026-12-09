#!/usr/bin/env python3
"""Your real dashboard on GitHub Pages, locked with a password.

The repository is public, so the page is encrypted on the phone before it leaves:
  - setup_live.sh asks for a GitHub token and a password. Only a key made from the password
    is kept on the phone (~/.zontijd-live); the password itself is not stored anywhere.
  - Every 30 minutes live_surplus.py compresses the dashboard, encrypts it (AES-256), and
    hands it to the "Demo page" workflow, which publishes it at <your pages>/live/.
    Nothing is committed: the repository never holds your data, not even encrypted.
  - live/index.html (in the browser) asks for the password and decrypts the page there.
    Without the password the file is unreadable noise.

By hand:  python live.py push     send the page now
          python live.py status   show the address and the last send
"""

from __future__ import annotations

import base64
import gzip
import hashlib
import json
import os
import secrets
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

CONFIG = os.path.expanduser("~/.zontijd-live")
LAST = os.path.expanduser("~/.zontijd-live-last")
ITERATIONS = 300_000
MAX_PAYLOAD = 60_000        # GitHub allows 65,535 characters of workflow inputs
WORKFLOW = "pages.yml"


class LiveError(RuntimeError):
    pass


# ---------------------------------------------------------------- AES-256-CBC (plain Python, no extra packages)

def _xt(a: int) -> int:
    a <<= 1
    return (a ^ 0x11B) if a & 0x100 else a


def _sbox() -> list[int]:
    exp, log = [0] * 256, [0] * 256
    x = 1
    for i in range(255):
        exp[i], log[x] = x, i
        x ^= _xt(x)                     # multiply by 3
    box = [0x63] * 256
    for i in range(1, 256):
        inv = exp[(255 - log[i]) % 255]
        s = inv
        for k in range(1, 5):
            s ^= ((inv << k) | (inv >> (8 - k))) & 0xFF
        box[i] = s ^ 0x63
    return box


SBOX = _sbox()


def expand_key(key: bytes) -> list[list[int]]:
    assert len(key) == 32
    w = [list(key[i:i + 4]) for i in range(0, 32, 4)]
    rcon = 1
    for i in range(8, 60):
        t = list(w[i - 1])
        if i % 8 == 0:
            t = [SBOX[b] for b in t[1:] + t[:1]]
            t[0] ^= rcon
            rcon = _xt(rcon)
        elif i % 8 == 4:
            t = [SBOX[b] for b in t]
        w.append([a ^ b for a, b in zip(w[i - 8], t)])
    return [sum(w[r * 4:r * 4 + 4], []) for r in range(15)]


def encrypt_block(rk: list[list[int]], block: bytes) -> bytes:
    s = [b ^ k for b, k in zip(block, rk[0])]
    for r in range(1, 15):
        s = [SBOX[b] for b in s]
        s = [s[(i + 4 * (i % 4)) % 16] for i in range(16)]          # shift rows (column-major state)
        if r < 14:
            m = []
            for c in range(4):
                a = s[4 * c:4 * c + 4]
                t = a[0] ^ a[1] ^ a[2] ^ a[3]
                m += [a[i] ^ t ^ _xt(a[i] ^ a[(i + 1) % 4]) & 0xFF for i in range(4)]
            s = m
        s = [b ^ k for b, k in zip(s, rk[r])]
    return bytes(s)


def encrypt_cbc(key: bytes, iv: bytes, data: bytes) -> bytes:
    pad = 16 - len(data) % 16
    data += bytes([pad]) * pad
    rk, prev, out = expand_key(key), iv, bytearray()
    for i in range(0, len(data), 16):
        prev = encrypt_block(rk, bytes(a ^ b for a, b in zip(data[i:i + 16], prev)))
        out += prev
    return bytes(out)


# ---------------------------------------------------------------- the locked page

def derive_key(password: str, salt: bytes, iterations: int = ITERATIONS) -> bytes:
    """Must match PBKDF2-SHA256 in live/index.html."""
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations, 32)


def seal(html: str, key: bytes, salt: bytes, iterations: int = ITERATIONS, now: datetime | None = None) -> str:
    iv = secrets.token_bytes(16)
    ct = encrypt_cbc(key, iv, gzip.compress(html.encode("utf-8"), 9, mtime=0))
    b64 = lambda b: base64.b64encode(b).decode()   # noqa: E731
    return json.dumps({"v": 1, "iter": iterations, "salt": b64(salt), "iv": b64(iv), "ct": b64(ct),
                       "at": (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%MZ")},
                      separators=(",", ":"))


# ---------------------------------------------------------------- phone side

def load_config(path: str | None = None) -> dict | None:
    try:
        with open(path or CONFIG, encoding="utf-8") as fh:
            cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    except OSError:
        return None
    return cfg if cfg.get("token") and cfg.get("key") and cfg.get("salt") and cfg.get("repo") else None


def save_config(cfg: dict, path: str | None = None) -> None:
    path = path or CONFIG
    old = os.umask(0o077)
    try:
        with open(path, "w", encoding="utf-8") as fh:
            fh.writelines(f"{k}={v}\n" for k, v in cfg.items())
    finally:
        os.umask(old)
    os.chmod(path, 0o600)


def repo_slug() -> str:
    try:
        import check
        return check.repo_slug()
    except Exception:
        return "sunil-babu/zontijd"


# Sunil's own copy is served on its own domain; any other copy keeps the github.io address.
OWN_SITES = {"sunil-babu/zontijd": "https://zontijd.nl/"}


def pages_url(repo: str) -> str:
    site = os.environ.get("ZONTIJD_SITE") or OWN_SITES.get(repo.lower())
    if site:
        return site.rstrip("/") + "/live/"
    owner, name = repo.split("/", 1)
    return f"https://{owner.lower()}.github.io/{name}/live/"


def dispatch(cfg: dict, payload: str) -> None:
    if len(payload) > MAX_PAYLOAD:
        raise LiveError(f"Page too big to send ({len(payload)} characters)")
    body = json.dumps({"ref": "main", "inputs": {"live": payload}}).encode()
    req = urllib.request.Request(
        f"https://api.github.com/repos/{cfg['repo']}/actions/workflows/{WORKFLOW}/dispatches", data=body,
        method="POST", headers={"Authorization": f"Bearer {cfg['token']}", "User-Agent": "zontijd",
                                "Accept": "application/vnd.github+json", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60):
            pass
    except urllib.error.HTTPError as exc:
        hint = {401: "the token is wrong or expired", 403: "the token needs Actions: Read and write",
                404: "the token can't see this repository (or Pages isn't merged yet)"}.get(exc.code, "")
        raise LiveError(f"GitHub said HTTP {exc.code}" + (f": {hint}" if hint else "")) from None


def push(cfg: dict | None = None, html: str | None = None) -> str:
    cfg = cfg or load_config()
    if not cfg:
        raise LiveError("Not set up. Run: sh ~/zontijd/setup_live.sh")
    if html is None:
        import dashboard
        html = dashboard.make_html()
    dispatch(cfg, seal(html, bytes.fromhex(cfg["key"]), base64.b64decode(cfg["salt"]), int(cfg.get("iter", ITERATIONS))))
    with open(LAST, "w", encoding="utf-8") as fh:
        fh.write(str(int(time.time())))
    return pages_url(cfg["repo"])


def setup(token: str, password: str, repo: str | None = None) -> dict:
    if len(password) < 10:
        raise LiveError("Use a password of at least 10 characters.")
    if not token:
        raise LiveError("No token given.")
    salt = secrets.token_bytes(16)
    cfg = {"token": token, "repo": repo or repo_slug(), "salt": base64.b64encode(salt).decode(),
           "iter": str(ITERATIONS), "key": derive_key(password, salt).hex()}
    return cfg


def last_push_age() -> float | None:
    try:
        with open(LAST, encoding="utf-8") as fh:
            return time.time() - int(fh.read().strip())
    except (OSError, ValueError):
        return None


def start_uploader(every_s: float | None = None, log=print) -> str | None:
    """Send the page now and then every 30 minutes (LIVE_EVERY_MIN). Returns the address, or None."""
    cfg = load_config()
    if not cfg:
        return None
    every_s = every_s or max(10.0, float(os.environ.get("LIVE_EVERY_MIN", "30"))) * 60

    def loop():
        failing = False
        while True:
            try:
                push(cfg)
                if failing:
                    log("Online page sends work again")
                failing = False
            except Exception as exc:
                if not failing:
                    log(f"Online page send failed: {exc}")
                failing = True
            time.sleep(every_s)

    threading.Thread(target=loop, daemon=True).start()
    return pages_url(cfg["repo"])


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else "status"
    try:
        if cmd == "setup":
            cfg = setup(os.environ.get("GH_TOKEN", "").strip(), os.environ.get("LIVE_PASSWORD", ""))
            print("   Sending the first page ...")
            url = push(cfg)
            save_config(cfg)
            print(f"   OK. In about 2 minutes: {url}")
        elif cmd == "push":
            print(f"Sent. Online in about 2 minutes: {push()}")
        elif cmd == "status":
            cfg = load_config()
            if not cfg:
                print("Not set up. Run: sh ~/zontijd/setup_live.sh")
                return 1
            age = last_push_age()
            print(f"{pages_url(cfg['repo'])}  (last send: {'never' if age is None else f'{age / 60:.0f} min ago'})")
        else:
            print(__doc__)
            return 2
    except LiveError as exc:
        print(f"   {exc}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
