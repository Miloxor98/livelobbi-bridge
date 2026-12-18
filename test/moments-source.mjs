// Runs the site's own suite ops/tests/moments_source_m2.mjs (Moments shows the saved recording source and remembers its tab, MOM-2) under ll check, behind the same guards as every
// local suite. The suite itself lives in the site repo, next to the code it tests; it uses this folder's makeDb( and chromium helpers.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/moments_source_m2.mjs').href)
