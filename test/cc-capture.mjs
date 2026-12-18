// Runs the site's own suite ops/tests/cc_capture_c1.mjs (the Control Center's "Save chat code" button, team only, CAP-1) under ll check,
// behind the same guards as every local suite. The suite lives in the site repo, next to the page it tests.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/cc_capture_c1.mjs').href)
