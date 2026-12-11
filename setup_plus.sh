#!/bin/sh
# One-time: open ZonTijd Plus for sale (Polar or Stripe products, links, webhook + the Cloudflare Worker).
# Usage: sh ~/zontijd/setup_plus.sh     Safe to run again (test mode first, then live mode).
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
"$PY" plus_cloud.py setup
