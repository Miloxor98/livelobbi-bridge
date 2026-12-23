// Runs the site suite ops/tests/game_lists.mjs (one list of games, both repositories) under ll check.
import path from 'path'; import { pathToFileURL } from 'url'
import './no-net.mjs'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
process.env.LL_SITE_REPO = SITE
await import(pathToFileURL(SITE + 'ops/tests/game_lists.mjs').href)
