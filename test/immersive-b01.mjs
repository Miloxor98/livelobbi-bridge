// Runs the site suite ops/tests/immersive_b01.mjs (Immersive engine: profiles, presentation in the stream source, fades, temporary activities) under ll check, behind the same guards as every local suite.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/immersive_b01.mjs').href)
