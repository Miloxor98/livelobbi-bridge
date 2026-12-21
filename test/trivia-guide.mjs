// Runs the site's suite ops/tests/trivia_guide_tq1.mjs (Trivia follows the safe zones, LAYOUT-TQ1) under ll check.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/trivia_guide_tq1.mjs').href)
