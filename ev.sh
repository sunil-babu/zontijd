#!/data/data/com.termux/files/usr/bin/sh
# Smart EV charging switch. Usage: sh ~/zontijd/ev.sh on | dry | off | status
case "$1" in
  on|dry|off) echo "$1" > ~/.zontijd-ev-mode; echo "Smart charging: $1" ;;
  status|"") echo "Smart charging: $(cat ~/.zontijd-ev-mode 2>/dev/null || echo dry)"
             grep -i "car\|charg" ~/zontijd-live.log | tail -n 5 ;;
  *) echo "Usage: sh ~/zontijd/ev.sh on|dry|off|status" ;;
esac
