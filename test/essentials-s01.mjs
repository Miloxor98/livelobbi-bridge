// Runs the site's own suite ops/tests/essentials_s01.mjs (Essentials S01 (YouTube, real sound files with a waveform player, nothing left after removal, instant opacity, picture framing, text box apart from text size, browser panel and live view)) under ll check, behind the same guards as every local
// suite. The suite itself lives in the site repo, next to the code it tests; it uses this folder's Playwright and the chromium browser ll finds.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/essentials_s01.mjs').href)
