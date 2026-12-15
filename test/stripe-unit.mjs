// Runs the site's own suite ops/tests/stripe_unit.mjs (A4-3: the Stripe webhook answers 500 so Stripe retries, and the
// read-only "Check against Stripe") under ll check, behind the same guards as every local suite. The suite lives in the site
// repo next to the edge functions it tests; it needs no database and no Deno.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/stripe_unit.mjs').href)
