// Runs the site's own suite ops/tests/rehearsal_e2e.mjs (a LIVE rehearsal over a connection that drops before every press) under ll check, behind the same guards as every
// local suite. The suite itself lives in the site repo, next to the code it tests.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
// twelve games here (a suite may take 15 minutes); every game: LL_REH=plain,layouts,immersive,both,shaky node ops/tests/rehearsal_e2e.mjs
process.env.LL_REH = process.env.LL_REH || 'shaky'; process.env.LL_REH_GAMES = process.env.LL_REH_GAMES || 'hangon,trivia,wheel,feud,connect4,scoreboard,battle,dice,draw,memory,tictactoe,king'
await import(pathToFileURL(SITE + 'ops/tests/rehearsal_e2e.mjs').href)
