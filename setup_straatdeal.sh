#!/bin/sh
# Straatdeal (neighbours who share one contractor): switch zontijd.nl/straatdeal/ on, off, or on for yourself only.
# Run setup_plus.sh once before.
# Usage: sh ~/zontijd/setup_straatdeal.sh test   (works, but the page only shows it after opening it with ?test)
#        sh ~/zontijd/setup_straatdeal.sh on     (for everybody)
#        sh ~/zontijd/setup_straatdeal.sh off    (closed; stop running offers first: python straatdeal.py close <offer>)
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
"$PY" plus_cloud.py street-setup "${1:-}"
