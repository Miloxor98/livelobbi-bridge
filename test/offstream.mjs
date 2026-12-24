// Runs the site's own suite ops/tests/offstream_e2e.mjs (what is taken off stream stays off; lost presses; quick switches) under ll check, behind the same guards as every
// local suite. The suite itself lives in the site repo, next to the code it tests.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/offstream_e2e.mjs').href)
