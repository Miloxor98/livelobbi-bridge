#!/bin/bash
# Builds the Mac app without Apple's signing keys, then gives it a real ad-hoc signature before the .dmg and .zip are made.
# Why: electron-builder skips signing when there is no certificate (identity "-" is not honoured), and an app with no
# signature cannot keep macOS permissions, so the microphone question came back again and again. With an ad-hoc signature
# macOS remembers "Allow" for that build; a new version asks once more.
# Usage: scripts/mac-adhoc.sh never|always   (whether electron-builder publishes the installers)
set -euo pipefail
PUBLISH="${1:-never}"
rm -rf dist
npx electron-builder --mac dir --universal -c.mac.identity=null -c.mac.notarize=false
SRC=$(ls -d dist/mac-universal/*.app | head -1)
[ -d "$SRC" ] || { echo "mac-adhoc: no app was built"; exit 1; }
WORK=$(mktemp -d)
APP="$WORK/$(basename "$SRC")"
ditto "$SRC" "$APP"
# inside first (helpers, frameworks, native libraries), then the app itself; no hardened runtime without a certificate
codesign --force --deep --sign - --timestamp=none "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
codesign -dv "$APP" 2>&1 | grep -E "Signature=adhoc|Identifier=" || { echo "mac-adhoc: the app is not ad-hoc signed"; exit 1; }
npx electron-builder --mac --publish "$PUBLISH" --prepackaged "$APP" -c.mac.identity=null -c.mac.notarize=false
# the .dmg must carry the signed app
MNT=$(mktemp -d)
hdiutil attach -nobrowse -readonly -mountpoint "$MNT" dist/*.dmg >/dev/null
codesign --verify --deep --strict "$MNT/$(basename "$APP")" && echo "mac-adhoc: the app in the .dmg is ad-hoc signed and intact"
hdiutil detach "$MNT" >/dev/null
