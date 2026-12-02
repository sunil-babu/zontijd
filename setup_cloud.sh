#!/data/data/com.termux/files/usr/bin/sh
# Put the ZonTijd dashboard online (Cloudflare free plan), behind a password.
# Usage: sh ~/zontijd/setup_cloud.sh
cd ~/zontijd || exit 1
printf "Cloudflare API token (hidden): "; stty -echo; read -r CF_TOKEN; stty echo; echo
printf "Choose a dashboard password, 10+ characters (hidden): "; stty -echo; read -r CF_PASSWORD; stty echo; echo
printf "Same password again (hidden): "; stty -echo; read -r CF_AGAIN; stty echo; echo
if [ "$CF_PASSWORD" != "$CF_AGAIN" ]; then echo "   The passwords differ. Run this again."; exit 1; fi

echo "Setting up Cloudflare ..."
export CF_TOKEN CF_PASSWORD
python cloud.py setup || exit 1
unset CF_TOKEN CF_PASSWORD CF_AGAIN

echo "Restarting ZonTijd live ..."
pkill -f boot/zontijd.sh 2>/dev/null; pkill -f live_surplus.py 2>/dev/null
nohup ~/.termux/boot/zontijd.sh > /dev/null 2>&1 &
sleep 8
tail -n 3 ~/zontijd-live.log
echo "Done. A brand-new workers.dev address can take a few minutes to work."
