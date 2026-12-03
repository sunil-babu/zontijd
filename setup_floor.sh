#!/data/data/com.termux/files/usr/bin/sh
# Connect ZonTijd to a Magnum MRC (Tuya) floor heating thermostat on home Wi-Fi. Read-only.
# Usage: sh ~/zontijd/setup_floor.sh   (the README says where to find the ID and local key)
cd ~/zontijd || exit 1
git pull -q
python -c "import tinytuya" 2>/dev/null || { pkg install -y python-cryptography && pip install -q tinytuya; }
printf "Thermostat Device ID: "; read -r FID
printf "Thermostat IP address: "; read -r FIP
printf "Local key: "; read -r FKEY
printf "Floor heating power in watts (e.g. 1500, Enter if unknown): "; read -r FW

umask 077
printf 'id=%s\nip=%s\nkey=%s\nversion=3.3\nwatts=%s\n' "$FID" "$FIP" "$FKEY" "$FW" > ~/.zontijd-floor
chmod 600 ~/.zontijd-floor

echo "Testing ..."
if python heating.py floor; then :; else
  sed -i 's/^version=3.3$/version=3.4/' ~/.zontijd-floor
  if python heating.py floor; then :; else
    echo "   Failed. Check the ID, IP and key, and that the phone is on home Wi-Fi."
    echo "   Close the Magnum/Smart Life app first: it can block local access."
    rm -f ~/.zontijd-floor; exit 1
  fi
fi

echo "Restarting ZonTijd live ..."
pkill -f boot/zontijd.sh 2>/dev/null; pkill -f live_surplus.py 2>/dev/null
nohup ~/.termux/boot/zontijd.sh > /dev/null 2>&1 &
sleep 8
tail -n 3 ~/zontijd-live.log
echo "Done."
