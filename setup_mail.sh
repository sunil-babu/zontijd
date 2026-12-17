#!/bin/sh
# One-time: email alerts next to ntfy (Resend + the ZonTijd Worker, with one-click unsubscribe).
# Usage: sh ~/zontijd/setup_mail.sh     Safe to run again. Needs the Resend domain zontijd.nl verified.
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
"$PY" plus_cloud.py mail-setup
