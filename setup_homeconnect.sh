#!/data/data/com.termux/files/usr/bin/sh
# Connect ZonTijd to your Home Connect (Bosch/Siemens) appliances. Read-only.
# Usage: sh ~/zontijd/setup_homeconnect.sh
cd ~/zontijd || exit 1
git pull -q
printf "Client ID (from developer.home-connect.com): "; read -r HCID
printf "Client Secret (Enter if none shown): "; stty -echo; read -r HCSEC; stty echo; echo

if HC_SECRET="$HCSEC" python homeconnect.py login "$HCID"; then :; else
  echo "   Failed. Check the Client ID, and that you logged in with the same"
  echo "   email as your Home Connect app. Then run this again."
  exit 1
fi

echo "Restarting ZonTijd live ..."
pkill -f boot/zontijd.sh 2>/dev/null; pkill -f live_surplus.py 2>/dev/null
nohup ~/.termux/boot/zontijd.sh > /dev/null 2>&1 &
sleep 8
tail -n 3 ~/zontijd-live.log
echo "Done."
