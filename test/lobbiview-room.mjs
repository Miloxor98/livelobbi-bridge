// Runs the site's own suite ops/tests/lobbiview_room.mjs (Viewers is one live list, most likely here first)
// under ll check, behind the same guards as every local suite.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/lobbiview_room.mjs').href)
