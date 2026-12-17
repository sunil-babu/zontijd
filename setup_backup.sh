#!/bin/sh
# One-time: open the encrypted cloud backup for zontijd.nl/apparaten/ (Cloudflare free plan, EU).
# Usage: sh ~/zontijd/setup_backup.sh     Safe to run again (keeps everyone's logins).
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
"$PY" backup_setup.py
