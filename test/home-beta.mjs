// Runs the site's own suite ops/tests/home_beta.mjs (the homepage for beta: counts against the game and theme lists, and the Join the
// beta request form) under ll check, behind the same guards as every local suite.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/home_beta.mjs').href)
