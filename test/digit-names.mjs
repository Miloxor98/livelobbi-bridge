// A tool with a number in its name works like any other (Connect Four is "connect4", its messages are "c4"): the practice room opens
// it, layout sets keep where it sits, and it can be pinned to the Float bar (NUM-1). Every tool in the catalog is tried.
import fs from 'fs'
import { tally } from './tally.mjs'
const T = tally('digit-names'), ok = T.ok, SITE = (process.env.LL_SITE_REPO || '/home/claude/livelobbi').replace(/\/*$/, '/'), src = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8')
const games = JSON.parse(fs.readFileSync(SITE + 'assets/games.json', 'utf8')).games.map(g => g.id)
const fence = new Function('return ' + /if \(!(\/\^.*?\$\/)\.test\(to\)/.exec(fs.readFileSync(SITE + 'playground/frame.html', 'utf8'))[1])()
ok(games.length > 40 && games.every(id => fence.test('/play/' + id + '/') && fence.test('/play/' + id + '/control.html')), 'the practice room opens every tool: refused ' + games.filter(id => !fence.test('/play/' + id + '/')))
ok(!['/play/../hq/', '/play/x/', '/app/', '/play/hangon/other.html', 'https://x.example/', '/play/4you/'].some(u => fence.test(u)), 'and still nothing else')
const types = [...new Set([...src('live.mjs').matchAll(/[a-z0-9]+: ?'([a-z][a-z0-9]{1,3})'/g)].map(m => m[1]))], keep = [...src('live.mjs').matchAll(/(\/\^[^/]*\/)\.test\(k\)[^\n]*(?:layoutMany|j\.lay\[k\])/g)].map(m => new Function('return ' + m[1])())
ok(types.includes('c4') && keep.length === 2 && keep.every(r => types.filter(t => !['skip', 'next'].includes(t)).every(t => r.test(t))), 'layout sets keep the place of every tool, c4 included', types)
const tool = new Function('return ' + /const TOOL = (\/.*?\$\/)/.exec(src('float.mjs'))[1])(); ok(games.filter(g => g.length <= 12).every(g => tool.test(g)), 'and every tool can be pinned to the Float bar')
T.done(); process.exit(T.fail ? 1 : 0)
