// Runs the site's own suite ops/tests/layout_games_e2e.mjs (Regular, Compact and Automated in every game, Guided Setup Phase 3) under ll check, behind the same guards as every local
// suite. The suite itself lives in the site repo, next to the code it tests; it uses this folder's Playwright and the chromium browser ll finds.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/layout_games_e2e.mjs').href)
