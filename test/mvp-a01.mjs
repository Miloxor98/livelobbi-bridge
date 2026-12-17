// Runs the site's own suite ops/tests/mvp_a01.mjs (MVP only after the chosen results, missed battle ends, MVP overlay sets, Assignment 01 task 5) under ll check, behind the same guards as every local
// suite. The suite itself lives in the site repo, next to the code it tests; it uses this folder's Playwright and the chromium browser ll finds.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/mvp_a01.mjs').href)
