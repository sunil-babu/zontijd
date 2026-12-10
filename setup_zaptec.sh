#!/data/data/com.termux/files/usr/bin/sh
# Connect ZonTijd live alerts to your Zaptec account (status alerts; smart charging is switched with ev.sh).
# Usage: sh ~/zontijd/setup_zaptec.sh
cd ~/zontijd || exit 1
PY=$(command -v python3 || command -v python)
printf "Zaptec email: "; read -r ZUSER
printf "Zaptec password (hidden): "; stty -echo; read -r ZPASS; stty echo; echo

umask 077
printf '%s\n%s\n' "$ZUSER" "$ZPASS" > ~/.zontijd-zaptec
chmod 600 ~/.zontijd-zaptec

echo "Testing login ..."
if "$PY" -c "
import zaptec
c = zaptec.ZaptecClient(*zaptec.load_credentials())
for ch in c.chargers():
    print('   OK, found charger:', ch.get('Name') or ch.get('Id'), '- status', ch.get('OperatingMode'))
"; then :; else
  echo "   Login failed. Check your email and password and run this again."
  rm -f ~/.zontijd-zaptec; exit 1
fi

echo "Restarting ZonTijd live ..."
sh ~/zontijd/restart.sh
echo "Done."
