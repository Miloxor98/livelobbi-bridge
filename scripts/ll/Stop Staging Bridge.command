#!/bin/bash
# Double-click to stop the staging website and staging Bridge that "Start Staging Bridge.command" started.
# It only stops what ll started. It never touches the real Bridge or a streaming app.

cd "$(dirname "$0")/../.." || { echo "Could not find the Bridge folder."; read -r -p "Press Enter to close."; exit 1; }
NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  for p in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.homebrew/bin/node"; do [ -x "$p" ] && NODE="$p" && break; done
fi
[ -z "$NODE" ] && { echo "Node.js was not found."; read -r -p "Press Enter to close."; exit 1; }
"$NODE" scripts/ll.mjs down
sleep 2
