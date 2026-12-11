#!/bin/sh
# One-time: put the €9.99 2027 report on sale through Polar (product + checkout link).
# Usage: sh ~/zontijd/setup_report.sh     Safe to run again (sandbox first, then live).
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
"$PY" polar_setup.py report
