#!/bin/bash
# Double-click this file on the Mac. Terminal opens and starts the STAGING website and STAGING Bridge.
# It never touches the real Bridge (~/.livelobbi) and never closes a streaming app. Credentials stay in the Keychain.
# Undo: press Enter in this window (or double-click "Stop Staging Bridge.command"). To remove the launcher, delete both files.

cd "$(dirname "$0")/../.." || { echo "Could not find the Bridge folder."; read -r -p "Press Enter to close."; exit 1; }

echo "LiveLobbi staging Bridge"
echo "------------------------"

NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  for p in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.homebrew/bin/node"; do [ -x "$p" ] && NODE="$p" && break; done
fi
if [ -z "$NODE" ]; then
  echo "Node.js was not found. Open a normal Terminal and run: npm run ll -- doctor --fix"
  read -r -p "Press Enter to close."; exit 1
fi
export PATH="$(dirname "$NODE"):$PATH"

if ! "$NODE" scripts/ll.mjs up; then
  echo
  echo "Staging did not start. If it says credentials are missing, run:  npm run ll -- setup"
  echo "For anything else run:  npm run ll -- doctor"
  read -r -p "Press Enter to close."; exit 1
fi

# Open the staging Bridge page in your browser (staging only: localhost 8787, never the real Bridge).
[ "$LL_NO_OPEN" = "1" ] || open "http://localhost:8787" 2>/dev/null

echo
echo "Staging is running. Leave this window open while you test."
read -r -p "Press Enter here to stop staging. "
"$NODE" scripts/ll.mjs down
echo "Done. You can close this window."
sleep 2
