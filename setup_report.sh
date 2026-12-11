#!/bin/sh
# One-time: put the €9.99 2027 report on sale through Creem (product + payment link).
# Usage: sh ~/zontijd/setup_report.sh     Safe to run again (test key first, then live).
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
"$PY" creem_setup.py report
