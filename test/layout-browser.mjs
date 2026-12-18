// Runs the site's own suite ops/tests/layout_browser_l2.mjs (the calibration page and games placed around the face, LAY-2) under ll check, behind the same guards as every local suite.
// The suite itself lives in the site repo, next to the code it tests.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/layout_browser_l2.mjs').href)
