#!/usr/bin/env python3
"""ZonTijd dashboard online: open your trends page from anywhere, behind a password.

How it works (all on Cloudflare's free plan, no domain needed):
  - setup_cloud.sh creates a small Cloudflare Worker at https://zontijd.<you>.workers.dev
    and a Workers KV store, using an API token that is saved only on this phone.
  - live_surplus.py uploads the finished dashboard page to KV every 15 minutes.
  - The Worker (cloud_worker.js) shows the page only after the right password and
    then remembers that browser for 180 days. Without it you only see a login form.
    The password itself is never stored; Cloudflare only gets a salted hash.

Free-plan limits: 96 uploads a day (limit 1,000) and 100,000 page views a day.

By hand:  python cloud.py push     upload the page now
          python cloud.py status   show the address and the last upload
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid

API = "https://api.cloudflare.com/client/v4"
CONFIG = os.path.expanduser("~/.zontijd-cloud")
LAST = os.path.expanduser("~/.zontijd-cloud-last")
WORKER = "zontijd"
KV_TITLE = "zontijd-dashboard"
HERE = os.path.dirname(os.path.abspath(__file__))


class CloudError(RuntimeError):
    pass


# ---------------------------------------------------------------- config

def load_config(path: str | None = None) -> dict | None:
    """key=value lines written by setup; None when the phone isn't connected to Cloudflare."""
    path = path or CONFIG
    try:
        with open(path, encoding="utf-8") as fh:
            cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    except OSError:
        return None
    return cfg if cfg.get("token") and cfg.get("account") and cfg.get("kv") else None


def save_config(cfg: dict, path: str | None = None) -> None:
    path = path or CONFIG
    old = os.umask(0o077)
    try:
        with open(path, "w", encoding="utf-8") as fh:
            fh.writelines(f"{k}={v}\n" for k, v in cfg.items())
    finally:
        os.umask(old)
    os.chmod(path, 0o600)


def password_hash(password: str, salt: str) -> str:
    """Must match sha256(SESSION_KEY + ":" + password) in cloud_worker.js."""
    return hashlib.sha256(f"{salt}:{password}".encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- Cloudflare API

def call(token: str, method: str, path: str, body=None, content_type: str = "application/json",
         ok_codes: tuple = ()) -> dict:
    if isinstance(body, (dict, list)):
        body = json.dumps(body).encode("utf-8")
    elif isinstance(body, str):
        body = body.encode("utf-8")
    req = urllib.request.Request(API + path, data=body, method=method, headers={
        "Authorization": f"Bearer {token}", "Content-Type": content_type, "User-Agent": "zontijd"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            out = json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as exc:
        try:
            out = json.loads(exc.read() or b"{}")
        except ValueError:
            raise CloudError(f"Cloudflare said HTTP {exc.code}") from None
        codes = {e.get("code") for e in out.get("errors", [])}
        if codes & set(ok_codes):
            return out
        msg = "; ".join(e.get("message", "") for e in out.get("errors", [])) or f"HTTP {exc.code}"
        raise CloudError(f"Cloudflare said: {msg}") from None
    if out.get("success") is False:
        raise CloudError("Cloudflare said: " + "; ".join(e.get("message", "") for e in out.get("errors", [])))
    return out


def multipart(parts: list[tuple[str, str, str, bytes]]) -> tuple[bytes, str]:
    """(name, filename, content type, data) parts as multipart/form-data."""
    boundary = uuid.uuid4().hex
    out = b""
    for name, filename, ctype, data in parts:
        out += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\n"
                f"Content-Type: {ctype}\r\n\r\n").encode() + data + b"\r\n"
    return out + f"--{boundary}--\r\n".encode(), f"multipart/form-data; boundary={boundary}"


def find_account(token: str) -> str:
    accounts = call(token, "GET", "/accounts").get("result") or []
    if not accounts:
        raise CloudError("This token can't see any account. Create it with the 'Edit Cloudflare Workers' template.")
    return accounts[0]["id"]


def find_or_create_kv(token: str, account: str) -> str:
    listed = call(token, "GET", f"/accounts/{account}/storage/kv/namespaces?per_page=100").get("result") or []
    for ns in listed:
        if ns.get("title") == KV_TITLE:
            return ns["id"]
    return call(token, "POST", f"/accounts/{account}/storage/kv/namespaces", {"title": KV_TITLE})["result"]["id"]


def workers_subdomain(token: str, account: str) -> str:
    """The account's <name>.workers.dev; creates one if the account never had a Worker."""
    out = call(token, "GET", f"/accounts/{account}/workers/subdomain", ok_codes=(10007,))
    sub = (out.get("result") or {}).get("subdomain")
    if sub:
        return sub
    name = f"zontijd-{secrets.token_hex(3)}"
    call(token, "PUT", f"/accounts/{account}/workers/subdomain", {"subdomain": name})
    return name


def deploy_worker(token: str, account: str, kv: str, pw_hash: str, session_key: str) -> None:
    with open(os.path.join(HERE, "cloud_worker.js"), "rb") as fh:
        script = fh.read()
    meta = {
        "main_module": "worker.js",
        "compatibility_date": "2024-09-23",
        "bindings": [
            {"type": "kv_namespace", "name": "DASH", "namespace_id": kv},
            {"type": "secret_text", "name": "PASSWORD_HASH", "text": pw_hash},
            {"type": "secret_text", "name": "SESSION_KEY", "text": session_key},
        ],
    }
    body, ctype = multipart([("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
                             ("worker.js", "worker.js", "application/javascript+module", script)])
    call(token, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}", body, ctype)
    call(token, "POST", f"/accounts/{account}/workers/scripts/{WORKER}/subdomain",
         {"enabled": True, "previews_enabled": False})


def upload(cfg: dict, html: str) -> None:
    call(cfg["token"], "PUT", f"/accounts/{cfg['account']}/storage/kv/namespaces/{cfg['kv']}/values/page",
         html, "text/html; charset=utf-8")


# ---------------------------------------------------------------- what the phone runs

def setup(token: str, password: str) -> dict:
    if len(password) < 10:
        raise CloudError("Use a password of at least 10 characters.")
    account = find_account(token)
    kv = find_or_create_kv(token, account)
    sub = workers_subdomain(token, account)
    session_key = secrets.token_hex(32)
    deploy_worker(token, account, kv, password_hash(password, session_key), session_key)
    cfg = {"token": token, "account": account, "kv": kv, "url": f"https://{WORKER}.{sub}.workers.dev"}
    save_config(cfg)
    return cfg


def push(cfg: dict | None = None) -> str:
    cfg = cfg or load_config()
    if not cfg:
        raise CloudError("Not connected. Run: sh ~/zontijd/setup_cloud.sh")
    import dashboard
    upload(cfg, dashboard.make_html())
    with open(LAST, "w", encoding="utf-8") as fh:
        fh.write(str(int(time.time())))
    return cfg.get("url", "")


def last_push_age() -> float | None:
    try:
        with open(LAST, encoding="utf-8") as fh:
            return time.time() - int(fh.read().strip())
    except (OSError, ValueError):
        return None


def start_uploader(every_s: float = 900, log=print) -> str | None:
    """Upload the page now and every 15 minutes in the background. Returns the address, or None."""
    cfg = load_config()
    if not cfg:
        return None

    def loop():
        failing = False
        while True:
            try:
                push(cfg)
                if failing:
                    log("Online dashboard uploads work again")
                failing = False
            except Exception as exc:
                if not failing:
                    log(f"Online dashboard upload failed: {exc}")
                failing = True
            time.sleep(every_s)

    threading.Thread(target=loop, daemon=True).start()
    return cfg.get("url")


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else "status"
    try:
        if cmd == "setup":
            token = os.environ.get("CF_TOKEN", "").strip()
            password = os.environ.get("CF_PASSWORD", "")
            cfg = setup(token, password)
            print("   Worker ready. Uploading the page ...")
            push(cfg)
            print(f"   OK: {cfg['url']}")
        elif cmd == "push":
            print(f"Uploaded: {push()}")
        elif cmd == "status":
            cfg = load_config()
            if not cfg:
                print("Not connected. Run: sh ~/zontijd/setup_cloud.sh")
                return 1
            age = last_push_age()
            print(f"{cfg.get('url')}  (last upload: {'never' if age is None else f'{age / 60:.0f} min ago'})")
        else:
            print(__doc__)
            return 2
    except CloudError as exc:
        print(f"   {exc}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
