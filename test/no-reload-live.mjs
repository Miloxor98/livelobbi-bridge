// Runs the site's own suite ops/tests/no_reload_live.mjs (a stream source never reloads itself during a LIVE) under ll check, behind the same guards as every
// local suite. The suite itself lives in the site repo, next to the code it tests.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/no_reload_live.mjs').href)
