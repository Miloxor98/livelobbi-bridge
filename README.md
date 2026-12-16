# LiveLobbi Bridge

The desktop app that connects your TikTok LIVE to [LiveLobbi](https://livelobbi.com) games, overlays and BetterUI.

Download: [livelobbi.com/bridge](https://livelobbi.com/bridge)

## QA and project docs

The shared QA, roadmap, decision and test docs for both repos live in the site repo's `QA/` folder (Miloxor98/LiveLobbi). Tests for this app: `test/README.md`.

## Staging
`LL_STAGING_URL=https://<ref>.supabase.co LL_STAGING_KEY=<publishable key> npm run staging` starts a Bridge against a staging project with its own data folder (`~/.livelobbi-staging`). It refuses production's address or key, never checks for updates and links only to the local staging site (`node scripts/staging-site.mjs` in the site repo). Quit the real Bridge first: both use port 8787. `npm run test:staging` checks that neither can reach production.

## Releasing a new version (release gate, A6)
Merging to main never publishes a release, whatever the merge changes (even `package.json`). A release is always a separate,
deliberate step by Milo:
1. Make sure `version` in `package.json` on main is the version to publish (for example 3.4.3). Merge that change like any other; nothing is published.
2. Start the release in one of two ways:
   - GitHub, this repo, **Actions**, **Release**, **Run workflow**, branch `main`, type the version exactly as in `package.json` (for example `3.4.3`), **Run workflow**; or
   - on a computer: `git tag v3.4.3 origin/main` then `git push origin v3.4.3`.
3. The first job ("gate") checks the version typed or the tag matches `package.json` and that it is on main. If not, it stops and nothing is built or published.
4. GitHub builds the Mac `.dmg` and the Windows installer and publishes them here under Releases.
5. Everyone's Bridge sees the update and installs it on its own (after the site's `downloads/latest.json` is updated).

To stop a release that was started by mistake: Actions, the running "Release" run, **Cancel workflow** before the build jobs finish. A release that was published can be turned back into a draft under Releases, Edit.
The gate is `scripts/release-gate.mjs`, tested by `test/release-gate.mjs` (`ll check local`).
