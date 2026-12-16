#!/usr/bin/env bash
# Opens the scoreboard full-screen on the TV. Started automatically at login.
URL="http://localhost:8080/display"
# wait for the scoreboard service
for i in $(seq 1 60); do curl -s -o /dev/null "$URL" && break; sleep 1; done
BROWSER="$(command -v chromium || command -v chromium-browser)"
# keep the screen awake on X11 sessions (Wayland is handled by raspi-config blanking setting)
command -v xset >/dev/null && { xset s off; xset -dpms; xset s noblank; } 2>/dev/null
# Pi's own sound output to full, so only the TV volume and the coach panel slider decide loudness
command -v wpctl >/dev/null && wpctl set-volume @DEFAULT_AUDIO_SINK@ 1.0 2>/dev/null
command -v amixer >/dev/null && amixer -q sset Master 100% unmute 2>/dev/null
# relaunch if the browser is ever closed or crashes
while true; do
  "$BROWSER" --kiosk --noerrdialogs --disable-infobars --no-first-run --disable-session-crashed-bubble \
    --disable-features=Translate --check-for-update-interval=31536000 --password-store=basic \
    --autoplay-policy=no-user-gesture-required --ozone-platform-hint=auto "$URL"
  sleep 3
done
