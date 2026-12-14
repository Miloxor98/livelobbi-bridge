// Runs the site's own suite ops/tests/layoutguide_unit.mjs (layout guide rules, site PR #32 and #33) under ll check, behind the same guards as every local
// suite. The suite itself lives in the site repo, next to the code it tests; plain Node, no browser and no database.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/layoutguide_unit.mjs').href)
