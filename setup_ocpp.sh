#!/data/data/com.termux/files/usr/bin/sh
# Connect a charger that speaks OCPP (Alfen, Wallbox, Peblar, ABB, ...) straight to this phone.
# Usage: sh ~/zontijd/setup_ocpp.sh       Back to Zaptec: sh ~/zontijd/setup_ocpp.sh zaptec
cd ~/zontijd || exit 1
touch ~/.zontijd-env
grep -v '^CHARGER=' ~/.zontijd-env > ~/.zontijd-env.new; mv ~/.zontijd-env.new ~/.zontijd-env

PY=$(command -v python3 || command -v python)
restart() { sh ~/zontijd/restart.sh; }

if [ "$1" = "zaptec" ] || [ "$1" = "none" ]; then
  echo "CHARGER=$1" >> ~/.zontijd-env; echo "Charger: $1"; restart; exit 0
fi

echo "1/3 Installing the OCPP part ..."
if [ -d /data/data/com.termux ]; then
  pip install -q websockets || { echo "   Install failed. Run: pkg install python   and try again."; exit 1; }
else
  sudo apt install -y python3-websockets || { echo "   Install failed. Run: sudo apt update   and try again."; exit 1; }
fi
echo "CHARGER=ocpp" >> ~/.zontijd-env

echo "2/3 Waiting for your charger (stopping ZonTijd live for a moment) ..."
sh ~/zontijd/restart.sh stop; sleep 2
export $(grep -E '^OCPP_' ~/.zontijd-env | xargs) 2>/dev/null
"$PY" ocpp_server.py --wait 900
OK=$?

echo "3/3 Restarting ZonTijd live ..."
restart
[ $OK = 0 ] && echo "Done. Smart charging: sh ~/zontijd/ev.sh dry (try first) or on." || echo "Not connected yet."
