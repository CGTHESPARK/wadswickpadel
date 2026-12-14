#!/usr/bin/env bash
# After copying a new version of the app over the old folder (your data/ folder is kept):
#   bash scripts/update.sh
set -e
chmod +x "$(dirname "$0")"/*.sh   # downloads can lose the "allowed to run" flag
sudo systemctl restart padel-scoreboard
echo "Scoreboard restarted. The TV reconnects by itself within a few seconds."
