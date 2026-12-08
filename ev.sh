#!/data/data/com.termux/files/usr/bin/sh
# Car charging switch. Usage: sh ~/zontijd/ev.sh window | on | dry | off | status
#   window = only charge 01:00-05:00   on = cheapest hours   off = leave the charger alone
case "$1" in
  on|dry|off|window) echo "$1" > ~/.zontijd-ev-mode; echo "Smart charging: $1" ;;
  status|"") echo "Smart charging: $(cat ~/.zontijd-ev-mode 2>/dev/null || echo dry)"
             grep -i "car\|charg" ~/zontijd-live.log | tail -n 5 ;;
  *) echo "Usage: sh ~/zontijd/ev.sh window|on|dry|off|status" ;;
esac
