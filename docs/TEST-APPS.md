# Test apps (Mac and Windows), without publishing anything

Test builds carry their own version (now `3.4.1-test.1`) and a build stamp (the commit), shown in the Bridge window as
"Version 3.4.1-test.1 · 0dfba4c". Two builds can always be told apart, and an older 3.4.0 copy is never mistaken for it.
Raise the last number (`-test.2`, `-test.3`) for each new test build that goes to anyone.

## Mac (run on the Mac, from the code folder on the Mac's own disk, not an external drive)
    cd ~/livelobbi-bridge
    git pull
    npm ci
    npm run test-app:mac
The app appears in `dist/` (`LiveLobbi-Bridge-Mac.dmg`). Quit the running Bridge, open the dmg, drag it to Applications
and choose Replace. Settings, the linked account and LiveLobbi devices stay: they live in ~/.livelobbi, not in the app.

## Windows (run on the Windows PC, with Node.js 22 and Git installed)
    git clone -b qa/lobbiplay https://github.com/Miloxor98/livelobbi-bridge
    cd livelobbi-bridge
    npm ci
    npm run test-app:win
The installer appears in `dist\` (`LiveLobbi-Bridge-Setup.exe`).

## What these commands never do
`--publish never`: nothing is uploaded to GitHub releases and no other Bridge sees an update. The public release commands
(`dist:mac`, `dist:win`) are separate and stay off until the release procedure is approved.
The test apps are not code-signed, so Windows may warn on first open (More info, then Run anyway).
