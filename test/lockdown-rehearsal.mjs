// Runs the site's own suite ops/tests/lockdown_rehearsal.mjs under ll check. The suite lives in the site repo next to the SQL it walks.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/lockdown_rehearsal.mjs').href)
