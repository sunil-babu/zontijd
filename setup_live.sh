#!/data/data/com.termux/files/usr/bin/sh
# Put your real dashboard on GitHub Pages, locked with a password.
# Usage: sh ~/zontijd/setup_live.sh
cd ~/zontijd || exit 1
git pull -q
printf "GitHub token (hidden): "; stty -echo; read -r GH_TOKEN; stty echo; echo
printf "Choose a password, 10+ characters (hidden): "; stty -echo; read -r LIVE_PASSWORD; stty echo; echo
printf "Same password again (hidden): "; stty -echo; read -r AGAIN; stty echo; echo
if [ "$LIVE_PASSWORD" != "$AGAIN" ]; then echo "   The passwords differ. Run this again."; exit 1; fi

echo "Setting up (takes a few seconds) ..."
export GH_TOKEN LIVE_PASSWORD
python live.py setup || exit 1
unset GH_TOKEN LIVE_PASSWORD AGAIN

echo "Restarting ZonTijd live ..."
pkill -f boot/zontijd.sh 2>/dev/null; pkill -f live_surplus.py 2>/dev/null
nohup ~/.termux/boot/zontijd.sh > /dev/null 2>&1 &
sleep 8
tail -n 3 ~/zontijd-live.log
echo "Done."
