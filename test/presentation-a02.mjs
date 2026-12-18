// Runs the site suite ops/tests/presentation_a02.mjs (A02-5 Signature vs Theme Focused) under ll check, behind the same guards as every local
// suite. The suite itself lives in the site repo, next to the code it tests; it uses this folder's makeDb( and chromium helpers.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/presentation_a02.mjs').href)
