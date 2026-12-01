#!/data/data/com.termux/files/usr/bin/sh
# Connect ZonTijd to your Enphase solar, to see how much of your solar you use yourself.
# Usage: sh ~/zontijd/setup_enphase.sh
cd ~/zontijd || exit 1
printf "Enphase gateway IP (Enphase app or router, e.g. 192.168.1.40): "; read -r EHOST
printf "Enlighten email (Enphase app login): "; read -r EUSER
printf "Enlighten password (hidden): "; stty -echo; read -r EPASS; stty echo; echo
printf "Solar per year in kWh (Enphase app, e.g. 3900): "; read -r EYEAR

umask 077
printf 'host=%s\nemail=%s\npassword=%s\nyear_kwh=%s\n' "$EHOST" "$EUSER" "$EPASS" "$EYEAR" > ~/.zontijd-enphase
chmod 600 ~/.zontijd-enphase

echo "Testing ..."
if python enphase.py; then :; else
  echo "   Failed. Check the IP and your login, and run this again."
  rm -f ~/.zontijd-enphase; exit 1
fi

echo "Restarting ZonTijd live ..."
pkill -f boot/zontijd.sh 2>/dev/null; pkill -f live_surplus.py 2>/dev/null
nohup ~/.termux/boot/zontijd.sh > /dev/null 2>&1 &
sleep 8
tail -n 3 ~/zontijd-live.log
echo "Done."
