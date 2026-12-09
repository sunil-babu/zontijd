#!/bin/sh
# ZonTijd Plus Live: set up this phone (Termux) or Raspberry Pi. Usage: sh ~/zontijd/start.sh
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
[ -z "$PY" ] && echo "Python missing. Phone: pkg install python   Pi: sudo apt install python3" && exit 1
"$PY" setup_home.py
