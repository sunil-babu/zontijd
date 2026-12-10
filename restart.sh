#!/bin/sh
# Restart ZonTijd live on a phone (Termux) or a Raspberry Pi. Usage: sh ~/zontijd/restart.sh   (or: stop)
if [ -d /data/data/com.termux ]; then
  pkill -f boot/zontijd.sh 2>/dev/null; pkill -f live_surplus.py 2>/dev/null
  [ "$1" = "stop" ] && exit 0
  nohup sh ~/.termux/boot/zontijd.sh > /dev/null 2>&1 &
else
  if [ "$1" = "stop" ]; then sudo systemctl stop zontijd; exit 0; fi
  sudo systemctl restart zontijd
fi
sleep 8
tail -n 3 ~/zontijd-live.log
