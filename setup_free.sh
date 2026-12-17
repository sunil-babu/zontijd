#!/bin/sh
# Free daily tips: switch self sign-up on zontijd.nl on (or off). Run setup_mail.sh once before.
# Usage: sh ~/zontijd/setup_free.sh        (on)
#        sh ~/zontijd/setup_free.sh off    (stop sign-ups and sending; data stays)
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
"$PY" plus_cloud.py free-setup "${1:-on}"
