#!/bin/sh
# Gift years of Plus: switch the codes for zontijd.nl/cadeau/ on (or off). Run setup_plus.sh once before.
# Usage: sh ~/zontijd/setup_gift.sh on
#        sh ~/zontijd/setup_gift.sh off    (codes can't be used or made; running gift years carry on)
# Then make codes with: python gift.py make --count 3 --from "Makelaar X"
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
"$PY" plus_cloud.py gift-setup "${1:-}"
