# LiveLobbi Bridge

The desktop app that connects your TikTok LIVE to [LiveLobbi](https://livelobbi.com) games, overlays and BetterUI.

Download: [livelobbi.com/bridge](https://livelobbi.com/bridge)

## QA and project docs

The shared QA, roadmap, decision and test docs for both repos live in the site repo's `QA/` folder (Miloxor98/LiveLobbi). Tests for this app: `test/README.md`.

## Staging
`LL_STAGING_URL=https://<ref>.supabase.co LL_STAGING_KEY=<publishable key> npm run staging` starts a Bridge against a staging project with its own data folder (`~/.livelobbi-staging`). It refuses production's address or key, never checks for updates and links only to the local staging site (`node scripts/staging-site.mjs` in the site repo). Quit the real Bridge first: both use port 8787. `npm run test:staging` checks that neither can reach production.

## Releasing a new version
1. Change `version` in `package.json` (for example 3.0.1).
2. Commit and push to main.
3. GitHub builds the Mac `.dmg` and the Windows installer and publishes them here under Releases.
4. Everyone's Bridge sees the update and installs it on its own.
