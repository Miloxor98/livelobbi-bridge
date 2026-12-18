// Runs the site's suite ops/tests/touch_targets_o13.mjs (phone screens: no sideways scroll, every target at least 44 px) under ll check.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/touch_targets_o13.mjs').href)
