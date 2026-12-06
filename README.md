# LiveLobbi Bridge

The desktop app that connects your TikTok LIVE to [LiveLobbi](https://livelobbi.com) games, overlays and BetterUI.

Download: [livelobbi.com/bridge](https://livelobbi.com/bridge)

## Releasing a new version
1. Change `version` in `package.json` (for example 3.0.1).
2. Commit, then push a tag with the same number: `git tag v3.0.1 && git push --tags`.
3. GitHub builds the Mac `.dmg` and the Windows installer and publishes them here under Releases.
4. Everyone's Bridge sees the update and installs it on its own.
