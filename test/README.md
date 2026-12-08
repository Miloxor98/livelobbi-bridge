# Bridge tests

Run before every Bridge release (needs the LiveLobbi site repo next to this one, or set LL_SITE_REPO):

    npm run test:phase1

- `sqltest.mjs`: the database rules in Postgres (memberships, pairing codes, device keys, tracking, rate limits, who can see what, rollback).
- `e2e.mjs`: the real tracking module against a stand-in server backed by that Postgres (linking, LIVE counts, outages, crashes, two computers, removed computers, broken files).
Every bug fixed in these areas gets a test here so it can't come back.
