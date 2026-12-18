// Runs the site's own suite ops/tests/membership_overlap_sql.mjs (an add-on bought and cancelled never changes core Premium) under ll check, behind the same guards as every
// local suite. The suite itself lives in the site repo, next to the code it tests; it uses this folder's makeDb( and chromium helpers.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/membership_overlap_sql.mjs').href)
