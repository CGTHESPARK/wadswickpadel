#!/usr/bin/env bash
# Wadswick Padel Scoreboard — Raspberry Pi installer
# Run on each court's Pi (Raspberry Pi OS with desktop, Bookworm or newer):
#
#   cd ~/padel-scoreboard
#   bash scripts/install.sh "Court 1"            # scoreboard + TV kiosk
#   bash scripts/install.sh "Court 1" --flic     # ...plus Flic Bluetooth daemon
#   bash scripts/install.sh "Court 1" --flic --hostname court1   # also rename the Pi
#
# If an older scoreboard is on this Pi (~/flic.sqlite3, ~/input_pi.py), the installer
# keeps its Flic pairings, copies its left/right button layout and switches it off.
# Nothing old is deleted, so it can be switched back on.
#
set -euo pipefail
COURT="${1:-Court 1}"
WITH_FLIC=0
NEW_HOST=""
prev=""
for a in "$@"; do
  [ "$a" = "--flic" ] && WITH_FLIC=1
  [ "$prev" = "--hostname" ] && NEW_HOST="$a"
  prev="$a"
done
OLD_DB="$HOME/flic.sqlite3"
OLD_MAP="$HOME/input_pi.py"
APP="$(cd "$(dirname "$0")/.." && pwd)"
USER_NAME="$(id -un)"
PORT=8080
say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }

if [ "$USER_NAME" = "root" ]; then echo "Run this as your normal desktop user (e.g. pi), not with sudo."; exit 1; fi

node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 18 ]; }
have_chromium() { command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1; }

# Node.js is bundled for 64-bit Pis, so no internet is needed for it
if ! node_ok && [ "$(uname -m)" = "aarch64" ] && [ -f "$APP/vendor/node-24-linux-arm64.xz" ]; then
  say "Installing Node.js (bundled, no internet needed)"
  xz -dc "$APP/vendor/node-24-linux-arm64.xz" > /tmp/node-bundled
  sudo install -m 755 /tmp/node-bundled /usr/local/bin/node
  rm -f /tmp/node-bundled
  hash -r
fi
if node_ok && have_chromium; then
  say "Node.js and Chromium already installed - skipping downloads"
else
  say "Installing Node.js and Chromium (needs internet)"
  sudo apt-get update -y
  node_ok || sudo apt-get install -y nodejs
  if ! have_chromium; then sudo apt-get install -y chromium || sudo apt-get install -y chromium-browser; fi
fi
if ! node_ok; then echo "Node.js 18 or newer is needed and could not be installed. Connect the Pi to the internet and run this again."; exit 1; fi
echo "Node $(node -v) OK"

# ---- older scoreboard on this Pi: switch it off (files are left in place)
OLD_UNITS=""
for u in /etc/systemd/system/*.service /lib/systemd/system/*.service; do
  [ -f "$u" ] || continue
  n="$(basename "$u")"
  case "$n" in padel-scoreboard.service|flicd.service) continue;; esac
  if grep -qiE "input_pi|Padel_Scoring|padel-scoring|flicd" "$u"; then OLD_UNITS="$OLD_UNITS $n"; fi
done
if [ -n "$OLD_UNITS" ]; then
  say "Switching off the old scoreboard:$OLD_UNITS"
  for n in $OLD_UNITS; do sudo systemctl disable --now "$n" || true; done
fi
for f in "$HOME/.config/labwc/autostart" "$HOME/.config/lxsession/LXDE-pi/autostart" /etc/xdg/lxsession/LXDE-pi/autostart; do
  [ -f "$f" ] && grep -qiE "input_pi|Padel_Scoring" "$f" && sudo sed -i -E '/input_pi|Padel_Scoring/I s/^([^#])/# old scoreboard: \1/' "$f" || true
done
for f in "$HOME"/.config/autostart/*.desktop; do
  [ -f "$f" ] && grep -qiE "input_pi|Padel_Scoring" "$f" && mv "$f" "$f.old" || true
done
sudo pkill -f input_pi.py 2>/dev/null || true
sudo pkill -x flicd 2>/dev/null || true

say "Writing court settings ($COURT)"
mkdir -p "$APP/data"
COURT="$COURT" APP="$APP" node -e '
  const fs=require("fs"), f=process.env.APP+"/data/config.json";
  let c={}; try{c=JSON.parse(fs.readFileSync(f,"utf8"))}catch{}
  c.courtName=process.env.COURT; fs.writeFileSync(f, JSON.stringify(c,null,2));'
if [ -f "$OLD_MAP" ]; then
  node "$APP/scripts/import-old-buttons.js" "$OLD_MAP" "$APP/data/config.json" || echo "Could not read the old button layout - assign buttons in the Buttons tab instead."
fi

say "Creating the scoreboard service (starts on boot, restarts if it ever crashes)"
sudo tee /etc/systemd/system/padel-scoreboard.service >/dev/null <<EOF
[Unit]
Description=Wadswick Padel Scoreboard ($COURT)
After=network-online.target
Wants=network-online.target

[Service]
User=$USER_NAME
WorkingDirectory=$APP
ExecStart=$(command -v node) $APP/server.js
Restart=always
RestartSec=2
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now padel-scoreboard

say "Setting up the TV (kiosk mode on boot)"
chmod +x "$APP/scripts/kiosk.sh"
mkdir -p "$HOME/.config/autostart"
cat > "$HOME/.config/autostart/padel-kiosk.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Padel Scoreboard Kiosk
Exec=bash $APP/scripts/kiosk.sh
X-GNOME-Autostart-enabled=true
EOF
# labwc (Raspberry Pi OS default since late 2024) — also add to its own autostart for reliability
if [ -d /etc/xdg/labwc ] || command -v labwc >/dev/null 2>&1; then
  mkdir -p "$HOME/.config/labwc"
  touch "$HOME/.config/labwc/autostart"
  sed -i '/kiosk.sh/d' "$HOME/.config/labwc/autostart"
  echo "bash $APP/scripts/kiosk.sh &" >> "$HOME/.config/labwc/autostart"
  rm -f "$HOME/.config/autostart/padel-kiosk.desktop"
fi
if command -v raspi-config >/dev/null 2>&1; then
  sudo raspi-config nonint do_boot_behaviour B4 || true   # boot to desktop, auto-login
  sudo raspi-config nonint do_blanking 1 || true          # never blank the screen
fi

if [ "$WITH_FLIC" = "1" ]; then
  say "Installing Flic's official Linux daemon (flicd)"
  sudo systemctl stop flicd 2>/dev/null || true   # an older flicd.service may already exist
  BIN=""
  if [ -x "$HOME/flicd" ]; then
    set +e; "$HOME/flicd" --help >/dev/null 2>&1; rc=$?; set -e
    if [ "$rc" -ne 126 ] && [ "$rc" -ne 127 ]; then BIN="$HOME/flicd"; echo "Using the flicd already on this Pi"; fi
  fi
  if [ -z "$BIN" ]; then
  ARCH="$(uname -m)"; case "$ARCH" in aarch64) D=aarch64;; armv7l|armv6l) D=armv6l;; x86_64) D=x86_64;; *) D=$ARCH;; esac
  TMP="$(mktemp -d)"
  curl -fsSL "https://github.com/50ButtonsEach/fliclib-linux-hci/archive/refs/heads/master.tar.gz" | tar xz -C "$TMP"
  for cand in "$D" aarch64 arm64 armv6l armhf; do
    f="$(find "$TMP" -path "*bin/$cand/flicd" -type f | head -1)"
    [ -n "$f" ] || continue
    set +e; "$f" --help >/dev/null 2>&1; rc=$?; set -e
    if [ "$rc" -ne 126 ] && [ "$rc" -ne 127 ]; then BIN="$f"; break; fi   # 126/127 = can't execute on this CPU
  done
  if [ -z "$BIN" ]; then echo "Could not find a flicd binary that runs on $ARCH. See README 'Flic buttons'."; exit 1; fi
  fi
  sudo install -m 755 "$BIN" /usr/local/bin/flicd
  [ -n "${TMP:-}" ] && rm -rf "$TMP"
  sudo mkdir -p /var/lib/flicd
  if [ -f "$OLD_DB" ] && [ ! -f /var/lib/flicd/flic.sqlite3 ]; then
    sudo cp "$OLD_DB" /var/lib/flicd/flic.sqlite3
    echo "Kept the existing Flic pairings (copied ~/flic.sqlite3) - no need to pair the buttons again"
  fi
  # flicd needs the Bluetooth adapter to itself
  sudo systemctl disable --now bluetooth 2>/dev/null || true
  sudo tee /etc/systemd/system/flicd.service >/dev/null <<EOF
[Unit]
Description=Flic button daemon
After=network.target

[Service]
ExecStart=/usr/local/bin/flicd -f /var/lib/flicd/flic.sqlite3 -s 127.0.0.1 -p 5551 -h hci0 -w
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  sudo systemctl daemon-reload
  sudo systemctl enable flicd
  sudo systemctl restart flicd
  echo "flicd running. Pair buttons from the coach panel: Buttons tab → Pair a new button."
fi

if [ -n "$NEW_HOST" ]; then
  say "Renaming this Pi to $NEW_HOST (reach it at $NEW_HOST.local)"
  sudo hostnamectl set-hostname "$NEW_HOST"
  sudo sed -i -E "s/^(127\.0\.1\.1\s+).*/\1$NEW_HOST/" /etc/hosts
  grep -q "^127.0.1.1" /etc/hosts || echo "127.0.1.1 $NEW_HOST" | sudo tee -a /etc/hosts >/dev/null
fi

IP="$(hostname -I | awk '{print $1}')"
say "Done!"
cat <<EOF

  TV display   : http://localhost:$PORT/display  (opens automatically after reboot)
  Coach panel  : http://$IP:$PORT/admin
  Default PIN  : 1234  — change it in Settings straight away

  Reboot now to start the TV kiosk:   sudo reboot
EOF
