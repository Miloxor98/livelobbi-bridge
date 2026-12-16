// Runs the site's own suite ops/tests/lobbiview_s02.mjs (LobbiView S02: the real Bridge-to-LobbiView flow with TikTok-shaped messages, mid-stream opening, refresh, Bridge restart, repeated entrances, heavy chat) under ll check, behind the same guards as every local
// suite. The suite itself lives in the site repo, next to the code it tests; it uses this folder's Playwright and the chromium browser ll finds.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/lobbiview_s02.mjs').href)
