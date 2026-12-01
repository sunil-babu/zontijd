#!/data/data/com.termux/files/usr/bin/sh
# ZonTijd live alerts: one-step setup for an Android phone running Termux.
# Usage: sh ~/zontijd/setup_termux.sh <P1-IP> <ntfy-topic>
P1="$1"; TOPIC="$2"
if [ -z "$P1" ] || [ -z "$TOPIC" ]; then
  echo "Usage: sh ~/zontijd/setup_termux.sh <P1-IP> <ntfy-topic>"; exit 1
fi

echo "1/3 Testing the P1 meter at $P1 ..."
if python -c "import json,urllib.request,sys; d=json.load(urllib.request.urlopen('http://$P1/api/v1/data',timeout=10)); print('   OK, power now:', d['active_power_w'], 'W (negative = exporting)')"; then :; else
  echo "   Could not reach the meter. Check the IP and that Local API is on in the HomeWizard app."; exit 1
fi

echo "2/3 Creating the auto-start script ..."
mkdir -p ~/.termux/boot
cat > ~/.termux/boot/zontijd.sh <<SH
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
export P1_HOST=$P1
export NTFY_TOPIC=$TOPIC
cd ~/zontijd && git pull -q
# restart after a crash; the GitHub health check tells you if the phone itself goes quiet
while true; do python live_surplus.py >> ~/zontijd-live.log 2>&1; sleep 60; done
SH
chmod +x ~/.termux/boot/zontijd.sh

echo "3/3 Starting ZonTijd live ..."
pkill -f boot/zontijd.sh 2>/dev/null; pkill -f live_surplus.py 2>/dev/null
nohup ~/.termux/boot/zontijd.sh > /dev/null 2>&1 &
sleep 5
tail -n 3 ~/zontijd-live.log
echo "Done. It also starts by itself after a reboot."
