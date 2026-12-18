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

# The desktop app needs Electron's program file. The Bridge folder is on an external drive that cannot hold it (Mac app files need
# features that drive lacks), so it is kept on the Mac's own disk: ~/.livelobbi-staging/engine. One time, about 100 MB, via npm.
if [ "$LL_APP" != "0" ]; then
  ENG="$HOME/.livelobbi-staging/engine"; EV="$("$NODE" -p "require('./package.json').devDependencies.electron.replace(/[^0-9.]/g,'')" 2>/dev/null)"
  EDIST="$ENG/node_modules/electron/dist"
  ep() { local t; t="$(cat "$ENG/node_modules/electron/path.txt" 2>/dev/null)"; [ -n "$t" ] && [ -f "$EDIST/$t" ] && [ -x "$EDIST/$t" ]; }
  if ! ep; then
    echo "Setting up the desktop app engine (one time, about 100 MB)..."
    mkdir -p "$ENG" && ( cd "$ENG" && [ -f package.json ] || echo '{"name":"ll-engine","private":true}' > package.json; cd "$ENG" && npm install "electron@${EV:-36}" --no-audit --no-fund >/dev/null 2>&1 )
  fi
  if ep; then export ELECTRON_OVERRIDE_DIST_PATH="$EDIST"; else
    echo "The desktop app engine could not be set up, so the browser page opens instead."; export LL_APP=0
  fi
fi
# Start the staging DESKTOP APP (its own settings folder, never the real Bridge). Use  LL_APP=0  to get the browser page instead.
[ "$LL_APP" = "0" ] || export LL_APP=1
"$NODE" scripts/ll.mjs down >/dev/null 2>&1   # clears an older staging run, so the new start is never skipped
if ! "$NODE" scripts/ll.mjs up; then
  echo
  echo "Staging did not start. If it says credentials are missing, run:  npm run ll -- setup"
  echo "For anything else run:  npm run ll -- doctor"
  read -r -p "Press Enter to close."; exit 1
fi

# Browser page only for the fallback (LL_APP=0). The normal start opens the staging desktop app itself.
[ "$LL_NO_OPEN" = "1" ] || [ "$LL_APP" != "0" ] || open "http://localhost:8787" 2>/dev/null

echo
echo "Staging is running. Leave this window open while you test."
read -r -p "Press Enter here to stop staging. "
"$NODE" scripts/ll.mjs down
echo "Done. You can close this window."
sleep 2
