// Runs the site's suite ops/tests/account_o09.mjs (account page: signing up and in, O09-1 to O09-3) under ll check.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/account_o09.mjs').href)
