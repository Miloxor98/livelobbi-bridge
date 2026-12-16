# Bridge tests

Run before every Bridge release (needs the LiveLobbi site repo next to this one, or set LL_SITE_REPO, and PostgreSQL 15+ installed; set LL_PG_BIN to the folder with pg_ctl if it is not found):

    npm run test:phase1

The database tests run on a real PostgreSQL server set up the way hosted Supabase is (`pg.mjs`): pgcrypto only in the `extensions` schema, migrations run by a non-superuser `postgres`, the anon / authenticated / service_role roles, Supabase's default grants and `auth.uid()` read from the request claims. An earlier version used an embedded Postgres without those details and missed QA-004.

- `sqltest.mjs` (48): memberships, pairing codes, device keys, tracking, rate limits, who can see what, turning Phase 1 off and on.
- `qa-phase1.mjs` (108): one or more regression tests for each finding in `QA/QA_REPORT.md` (QA-001 to QA-007), the SECURITY DEFINER audit, diagnostics scrubbing, relinking, and real concurrent connections.
- `e2e.mjs` (29): the real tracking module against a stand-in server that calls the functions the way Supabase's API does (linking, LIVE counts, outages, retries, crashes, two computers, moving a computer to another account, removed computers, broken files).
- `qa-review2.mjs` (45): regression tests for QA review 2 (QA-015 to QA-022): answers arriving after the account changed, unlink then link in one LIVE (also across restarts), handoffs inside a minute, bursts seen by two computers, every arrival order of start, heartbeat and end, activity counted by kind, limits, upgrade from revision 2. `LL_MIG` and `LL_TRACK` point it at an older migration or tracking module to see the failures.
- `compat-330.mjs` (10): the released Bridge 3.3.0 (taken from git) in its own process against the revised database, and the update from 3.3.0 to the current Bridge on the same folder.
- `local-api.mjs` (16): the real Bridge started as a process; requests the way a browser on another website would send them (QA-023).
- Security gates (`npm run test:security`; needs Chrome and Deno, both found automatically or set `LL_CHROME` / `LL_DENO`):
  - `security.mjs` (107): private links and their four permissions, relay tokens and the relay-only database role, the Realtime rules for every kind of link on every channel under both possible roles, a full reach sweep (a relay token against every table, file storage and every function), abuse limits per caller, per link and per computer, the guard against other Realtime rules, account-based voice usage with atomic reservation under 30 parallel requests, theme ownership by account, @ verification, lockdown, undo, disabling Phase 1, full removal with archive.
  - `relay-client.mjs` (53): the site's real `assets/relay.js` and `config.js` loaded like a page (`page.mjs`), test database for keys and tokens, a Realtime stand-in (`mock-realtime.mjs`) for transport: four channels, fixed message shapes, forged events, view-only versus game host links, replays, duplicates, restarts, cross-account, renewal, removal while connected, outages, and what a page remembers (scope, 12 hours, removal, open pages).
  - `bridge-relay.mjs` (17): the Bridge's `relay.mjs` together with the site script; the two copies of the relay rules must agree.
  - `bridge-access.mjs` (11): the real Bridge process vouching for its account: answers, remembering while offline (also across a restart), forgetting.
  - `voice-function.mjs` (17): the real voice function file run under Deno, test database, a stand-in for Google: access, atomic allowance under parallel requests across three copies, refunds, repeated ids, rate limit, database down, change of @.
  - `local-api.mjs` (31): the real Bridge process: other websites, and other devices on the network with and without the network key.
  - `compat-pages.mjs` (46): every kind of page in headless Chrome against the real Bridge with the site in its after-lockdown state, plus a private link with the key after `#`.
  - `hosted-relay-check.mjs`: NOT part of the automated run. Checks the relay, token reach and limits against a real staging project; instructions at the top of the file and in the site repo's `QA/STAGING_RUNBOOK.md`.
- `founder-hq.mjs` (70): Founder Headquarters SQL (site `2026-12-founder-hq.sql`): only the founder gets answers, audit rows for every change, no leaks, rollback.
- `browser-hq.mjs` (43): the `/hq/` page in headless Chrome against the stand-in server: gate, every section, confirmations, undo, phone width, contrast. `LL_SHOTS=<folder>` saves screenshots.
- `prod-guard.mjs`: no local suite can try production (proxy trap, guard, browser flags, the site's own test guard). KI-NEW-3.
- `api.mjs`, `child.mjs`: the stand-in for the Supabase API (can hold or fail single calls) and the one-Bridge-per-process runner.
- `qa-repro-v1.mjs`: shows each defect in revision 1 of the migration: `npm run test:repro-v1 -- path/to/old-migration.sql`.

The site repo also has `supabase/tests/phase1-check.sql`, a self-check to paste into a hosted staging project's SQL Editor. It undoes everything it creates.

Every bug fixed in these areas gets a test here so it cannot come back.
