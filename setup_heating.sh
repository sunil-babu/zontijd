#!/data/data/com.termux/files/usr/bin/sh
# Connect ZonTijd to your Remeha boiler (Remeha Home app login). Read-only.
# Usage: sh ~/zontijd/setup_heating.sh
cd ~/zontijd || exit 1
git pull -q
printf "Remeha Home app email: "; read -r REMAIL
printf "Remeha Home app password (hidden): "; stty -echo; read -r RPASS; stty echo; echo
printf "App brand (Enter for remeha, or baxi / dedietrich): "; read -r RBRAND

RE="$REMAIL" RP="$RPASS" RB="${RBRAND:-remeha}" python -c "
import os, heating
heating.save_json({'email': os.environ['RE'], 'password': os.environ['RP'], 'brand': os.environ['RB']}, heating.REMEHA_FILE)"

echo "Testing ..."
if python heating.py login; then :; else
  echo "   Failed. Check the email and password (same as the app), then run this again."
  rm -f ~/.zontijd-remeha; exit 1
fi

echo "Restarting ZonTijd live ..."
pkill -f boot/zontijd.sh 2>/dev/null; pkill -f live_surplus.py 2>/dev/null
nohup ~/.termux/boot/zontijd.sh > /dev/null 2>&1 &
sleep 8
tail -n 3 ~/zontijd-live.log
echo "Done."
