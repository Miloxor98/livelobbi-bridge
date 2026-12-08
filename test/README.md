# Bridge tests

Run before every Bridge release (needs the LiveLobbi site repo next to this one, or set LL_SITE_REPO, and PostgreSQL 15+ installed; set LL_PG_BIN to the folder with pg_ctl if it is not found):

    npm run test:phase1

The database tests run on a real PostgreSQL server set up the way hosted Supabase is (`pg.mjs`): pgcrypto only in the `extensions` schema, migrations run by a non-superuser `postgres`, the anon / authenticated / service_role roles, Supabase's default grants and `auth.uid()` read from the request claims. An earlier version used an embedded Postgres without those details and missed QA-004.

- `sqltest.mjs` (48): memberships, pairing codes, device keys, tracking, rate limits, who can see what, turning Phase 1 off and on.
- `qa-phase1.mjs` (103): one or more regression tests for each finding in `QA/QA_REPORT.md` (QA-001 to QA-007), the SECURITY DEFINER audit, diagnostics scrubbing, relinking, and real concurrent connections.
- `e2e.mjs` (29): the real tracking module against a stand-in server that calls the functions the way Supabase's API does (linking, LIVE counts, outages, retries, crashes, two computers, moving a computer to another account, removed computers, broken files).
- `qa-repro-v1.mjs`: shows each defect in revision 1 of the migration: `npm run test:repro-v1 -- path/to/old-migration.sql`.

The site repo also has `supabase/tests/phase1-check.sql`, a self-check to paste into a hosted staging project's SQL Editor. It undoes everything it creates.

Every bug fixed in these areas gets a test here so it cannot come back.
