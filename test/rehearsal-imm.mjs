// Runs the site's own suite ops/tests/rehearsal_e2e.mjs (a LIVE rehearsal with Layouts and Immersive mode on) under ll check, behind the same guards as every
// local suite. The suite itself lives in the site repo, next to the code it tests.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
process.env.LL_REH = process.env.LL_REH || 'both'; process.env.LL_REH_GAMES = process.env.LL_REH_GAMES || 'hangon,trivia,wheel,feud,connect4,scoreboard,battle,dice,draw,memory,tictactoe,king'
await import(pathToFileURL(SITE + 'ops/tests/rehearsal_e2e.mjs').href)
