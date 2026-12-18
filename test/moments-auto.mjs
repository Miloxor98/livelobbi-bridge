// Lobbi Moments, automatic capture from real qualifying events (O06): what makes a moment, what never does, and no duplicates.
// Marks only (no recorder, no ffmpeg): every qualifying event writes a mark to the session log, so a moment is never lost.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { makeMoments } from '../moments.mjs'
import { tally } from './tally.mjs'
const T = tally('moments-auto'), ok = T.ok
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'moa-')), M = makeMoments({ HOME, send: () => {}, segSec: 1 })
const C = M.cfg(); C.big = 1000; C.mvp = false; C.win = true; C.sec = 10; C.pre = 1; C.post = 1; C.max = 5
const marks = () => Object.values(M.sessions()).flatMap(s => s.marks)
const wait = ms => new Promise(r => setTimeout(r, ms))
M.onEvent({ type: 'gift', user: { id: 'a', name: 'A' }, gift: 'Rose', coins: 5 })
ok(marks().length === 0, 'a small gift makes no moment')
M.onEvent({ type: 'gift', test: true, user: { id: 'a', name: 'A' }, gift: 'Galaxy', coins: 5000 })
M.onEvent({ type: 'gift', sim: true, user: { id: 'a', name: 'A' }, gift: 'Galaxy', coins: 5000 })
ok(marks().length === 0, 'practice and simulated gifts never make a moment')
M.onEvent({ type: 'gift', user: { id: 'b', name: 'B' }, gift: 'Lion', coins: 29999 })
await wait(3500)
ok(marks().length === 1 && marks()[0].why === 'big gift', 'one big gift makes one moment (' + marks().length + ')')
const win = { type: 'battleEnd', battleId: 'b1', results: [{ me: true, result: 'win' }] }
M.onEvent(win); M.onEvent({ ...win }); await wait(4500)
ok(marks().filter(m => m.why === 'battle win').length === 1, 'the same battle ending twice (a replay) makes one battle-win moment')
M.onEvent({ type: 'battleEnd', battleId: 'b2', results: [{ me: true, result: 'loss' }] }); await wait(4500)
ok(marks().filter(m => m.why === 'battle win').length === 1, 'a lost battle makes no moment')
M.onEvent({ type: 'battleEnd', battleId: 'b3', results: [{ me: true, result: 'win' }] }); await wait(4500)
ok(marks().filter(m => m.why === 'battle win').length === 2, 'a different battle won makes its own moment')
C.win = false; M.onEvent({ type: 'battleEnd', battleId: 'b4', results: [{ me: true, result: 'win' }] }); await wait(4500)
ok(marks().filter(m => m.why === 'battle win').length === 2, 'battle wins off: no moment')
M.stop && M.stop(); T.done(); process.exit(T.fail ? 1 : 0)
