#!/usr/bin/env bash
# After copying a new version of the app over the old folder (your data/ folder is kept):
#   bash scripts/update.sh
set -e
sudo systemctl restart padel-scoreboard
echo "Scoreboard restarted. The TV reconnects by itself within a few seconds."
