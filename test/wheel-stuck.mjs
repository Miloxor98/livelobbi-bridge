// Runs the site's suite ops/tests/wheel_stuck_w1.mjs (the wheels never lock when the stream source gives no frames, WHEEL-1 to WHEEL-3) under ll check.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/wheel_stuck_w1.mjs').href)
