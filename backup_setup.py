#!/usr/bin/env python3
"""One-time: open the encrypted cloud backup for the website vault (zontijd.nl/apparaten/).

    sh ~/zontijd/setup_backup.sh        (or: python backup_setup.py)

What it does, on Cloudflare's free plan:
  - creates a D1 database "zontijd-backup" in the EU jurisdiction (stored and processed in the EU only),
    with the tables from backup_worker.js;
  - uploads the Worker "zontijd-backup" (backup_worker.js) with a daily clean-up;
  - makes a secret "pepper" (accounts are keyed by an HMAC of the email address with it). It lives only
    in Cloudflare: running this again keeps the Worker's pepper, so everybody keeps their backup.

Asks for: a Cloudflare API token (template "Edit Cloudflare Workers" plus Account > D1 > Edit) and a
Resend API key (zontijd.nl verified in Resend, so the login codes can be emailed).
Safe to run again (e.g. after a git pull, to upload a newer Worker, or with a new Resend key).
"""

from __future__ import annotations

import getpass
import json
import os
import re
import secrets
import sys

import cloud

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.expanduser("~/.zontijd-backup")
WORKER = "zontijd-backup"
DB_NAME = "zontijd-backup"
CRON = "17 3 * * *"


def schema() -> list[str]:
    """The CREATE statements, read from backup_worker.js so the two can't drift apart."""
    with open(os.path.join(HERE, "backup_worker.js"), encoding="utf-8") as fh:
        js = fh.read()
    block = re.search(r"export const SCHEMA = \[(.*?)\];", js, re.S).group(1)
    return re.findall(r'"(CREATE [^"]+)"', block)


def read_config() -> dict:
    try:
        with open(CONFIG, encoding="utf-8") as fh:
            return dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    except OSError:
        return {}


def saved_from_other_setups() -> dict:
    """A Cloudflare token or Resend key typed in an earlier ZonTijd setup, so it needn't be typed again."""
    out = {}
    for path, keys in (("~/.zontijd-plus", {"cf": "cf", "resend": "resend", "url": "plus_api"}), ("~/.zontijd-cloud", {"token": "cf"})):
        try:
            with open(os.path.expanduser(path), encoding="utf-8") as fh:
                cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
        except OSError:
            continue
        for k, mine in keys.items():
            if cfg.get(k) and not out.get(mine):
                out[mine] = cfg[k]
    return out


def find_or_create_db(token: str, account: str) -> tuple[str, str]:
    """(database id, where it lives). EU jurisdiction when Cloudflare allows it."""
    listed = cloud.call(token, "GET", f"/accounts/{account}/d1/database?name={DB_NAME}&per_page=100").get("result") or []
    for db in listed:
        if db.get("name") == DB_NAME:
            return db["uuid"], db.get("jurisdiction") or db.get("running_in_region") or "?"
    try:
        out = cloud.call(token, "POST", f"/accounts/{account}/d1/database", {"name": DB_NAME, "jurisdiction": "eu"})
        return out["result"]["uuid"], "eu"
    except cloud.CloudError as exc:
        print(f"   EU jurisdiction refused ({exc}); using a Western Europe location instead.")
        out = cloud.call(token, "POST", f"/accounts/{account}/d1/database", {"name": DB_NAME, "primary_location_hint": "weur"})
        return out["result"]["uuid"], "weur"


def make_tables(token: str, account: str, db: str) -> None:
    for sql in schema():
        cloud.call(token, "POST", f"/accounts/{account}/d1/database/{db}/query", {"sql": sql})


def deploy(token: str, account: str, db: str, secrets_: dict, plain: dict) -> None:
    with open(os.path.join(HERE, "backup_worker.js"), "rb") as fh:
        script = fh.read()
    bindings = [{"type": "d1", "name": "DB", "id": db}]
    bindings += [{"type": "secret_text", "name": k, "text": v} for k, v in secrets_.items() if v]
    bindings += [{"type": "plain_text", "name": k, "text": v} for k, v in plain.items() if v]
    # keep_bindings: secrets not sent now (the pepper, after the first time) stay as they are.
    meta = {"main_module": "worker.js", "compatibility_date": "2024-09-23", "bindings": bindings,
            "keep_bindings": ["secret_text"]}
    body, ctype = cloud.multipart([("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
                                   ("worker.js", "worker.js", "application/javascript+module", script)])
    cloud.call(token, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}", body, ctype)
    cloud.call(token, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}/schedules", [{"cron": CRON}])
    cloud.call(token, "POST", f"/accounts/{account}/workers/scripts/{WORKER}/subdomain",
               {"enabled": True, "previews_enabled": False})


def worker_exists(token: str, account: str) -> bool:
    out = cloud.call(token, "GET", f"/accounts/{account}/workers/scripts/{WORKER}/settings", ok_codes=(10007,))
    return bool(out.get("result"))


def setup() -> int:
    cfg = read_config()
    old = saved_from_other_setups()
    print("ZonTijd cloud backup setup. Keys are typed hidden and kept only in Cloudflare and ~/.zontijd-backup.")
    cf = getpass.getpass("1/2 Cloudflare API token (Workers + D1 edit), Enter = saved one: ").strip() \
        or cfg.get("cf") or old.get("cf", "")
    rs = getpass.getpass("2/2 Resend API key (re_...), Enter = saved one: ").strip() or cfg.get("resend") or old.get("resend", "")
    if not cf or not rs.startswith("re_"):
        print("   Need both: a Cloudflare token and a Resend key (starts with re_).")
        return 1
    mail_from = os.environ.get("MAIL_FROM") or cfg.get("mail_from") or "ZonTijd <kluis@zontijd.nl>"
    site = (os.environ.get("BACKUP_SITE") or cfg.get("site") or "https://zontijd.nl").rstrip("/")
    try:
        print("Cloudflare ...")
        account = cloud.find_account(cf)
        db, where = find_or_create_db(cf, account)
        make_tables(cf, account, db)
        sub = cloud.workers_subdomain(cf, account)
        # The pepper is made once, with the Worker, and never leaves Cloudflare.
        pepper = "" if worker_exists(cf, account) else secrets.token_urlsafe(32)
        print("Worker ...")
        # Plus (no device limit, more space, email reminders) is checked with the Plus Worker, when there is one.
        plus_api = (os.environ.get("PLUS_API") or old.get("plus_api") or cfg.get("plus_api") or "").rstrip("/")
        self_url = f"https://{WORKER}.{sub}.workers.dev"
        deploy(cf, account, db, {"PEPPER": pepper, "RESEND_KEY": rs},
               {"MAIL_FROM": mail_from, "SITE": site, "QUOTA_MB": cfg.get("quota_mb", ""), "MAX_MB": cfg.get("max_mb", ""),
                "FREE_DEVICES": cfg.get("free_devices", ""), "PLUS_QUOTA_MB": cfg.get("plus_quota_mb", ""),
                "PLUS_API": plus_api, "SELF": self_url})
    except cloud.CloudError as exc:
        print(f"   {exc}")
        if "permission" in str(exc).lower() or "auth" in str(exc).lower():
            print("   The token needs: Account > Workers Scripts > Edit and Account > D1 > Edit.")
        return 1
    url = f"https://{WORKER}.{sub}.workers.dev"
    cfg.pop("pepper", None)
    cfg.update({"cf": cf, "resend": rs, "account": account, "db": db, "where": where,
                "url": url, "mail_from": mail_from, "site": site, "plus_api": plus_api})
    cloud.save_config(cfg, CONFIG)
    print()
    print(f"Done. Database: {where}. Worker: {url}")
    print("Plus check: " + (f"on ({plus_api})" if plus_api else "off (run setup_plus.sh or setup_mail.sh first, then this again)"))
    print("Now in GitHub, repo zontijd, Settings > Secrets and variables > Actions > Variables:")
    print(f"  New variable   BACKUP_API = {url}")
    print("Then run the 'Demo page' workflow once. The Devices page then shows 'Cloud backup'.")
    print("Don't delete the Worker in Cloudflare: its secret pepper is what links each email to its backup.")
    return 0


if __name__ == "__main__":
    sys.exit(setup())
