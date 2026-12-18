// Runs the site suite ops/tests/immersive_a03.mjs (Immersive mode, dev-only: page, gate, look, art) under ll check, behind the same guards as every local suite.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/immersive_a03.mjs').href)
