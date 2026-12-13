// Pretend battles and win streaks (the Playground's battle practice, G18) never reach the real LIVE recap, its history
// or the battle win record. The Playground itself never talks to the Bridge (its practice fence; site test
// ops/tests/playground_isolation.py). This is the second fence: if the exact messages a pretend battle sends ever did
// reach a running Bridge from a page (marked test, and relayed by the Bridge as sim), nothing real may change.
// Starts the real Bridge (no TikTok account, tracking pointed at nothing, throwaway HOME) and talks to it like a page.
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'
import WebSocket from 'ws'
import { tally } from './tally.mjs'
const T = tally('playground-pretend'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
if (await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { console.log('  FAIL port 8787 is free for this test (another Bridge is running)'); console.log('playground-pretend: passed 0, failed 1'); process.exit(1) }
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llpg-')), base = 'http://localhost:8787'
const p = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: 'http://127.0.0.1:9', LL_SITE: 'http://127.0.0.1:9' }, stdio: 'ignore' })
process.on('exit', () => p.kill('SIGKILL'))
let up = false; for (let i = 0; i < 40 && !up; i++) { await sleep(250); try { up = (await fetch(base + '/api/state')).ok } catch {} }
ok(up, 'the Bridge starts')
const live = async () => (await (await fetch(base + '/api/live')).json()).recap
const hist = async () => ((await (await fetch(base + '/api/live/history')).json()).items || [])
const before = await live(), h0 = (await hist()).length
const ws = new WebSocket('ws://localhost:8787'); await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej) })
const heard = []; ws.on('message', d => { try { const m = JSON.parse(d); if (/^battle|^gift$|^llwin$/.test(m.type)) heard.push(m) } catch {} })
const sim = ev => ws.send(JSON.stringify({ type: 'sim', event: { ...ev, test: true } }))   // what playground/index.html sends
const ME = { userId: 'pgme', name: 'You', handle: 'miloxor', me: true }, RIVAL = { userId: 'pgrival', name: 'Rival Host', handle: 'rival.host' }
// one pretend battle with gifts and a 2x bonus, then a win streak of three, then a pretend winner from a game
for (let b = 1; b <= 4; b++) {
  const id = 'pgbattle' + b + '-1'
  sim({ type: 'battleStart', battleId: id, anchors: [ME, RIVAL] })
  sim({ type: 'gift', user: { id: 'pg1', name: 'Sunny', handle: 'sunny.days' }, gift: 'Rose', giftId: 5655, coinsEach: 1, count: 20, coins: 20 })
  if (b === 1) sim({ type: 'battleTask', kind: 'start', battleId: id, multi: 2, shown: 2, taskAt: Date.now(), rewardFor: 15 })
  sim({ type: 'battleScore', battleId: id, hosts: [{ ...ME, score: 900, top: [{ id: 'pg1', name: 'Sunny', score: 900 }] }, { ...RIVAL, score: 600, top: [] }], start: Date.now() - 5000, end: Date.now() + 1000, now: Date.now() })
  sim({ type: 'battleEnd', battleId: id, results: [{ ...ME, result: 'win', score: 900 }, { ...RIVAL, result: 'lose', score: 600 }] })
}
sim({ type: 'llwin', game: 'Spin the Wheel', name: 'Sunny' })
await sleep(1200)
ok(heard.filter(m => m.type === 'battleEnd').length === 4 && heard.every(m => m.test === true && m.sim === true), 'the Bridge passed the pretend battle messages on, still marked pretend (test and sim) for every page')
const after = await live()
ok(after.battles.w === before.battles.w && after.battles.l === before.battles.l && after.battles.list.length === before.battles.list.length, 'the battle win record is untouched (' + after.battles.w + ' wins)')
ok(after.battles.streak === before.battles.streak && after.battles.bestStreak === before.battles.bestStreak, 'the win streak is untouched (' + after.battles.streak + ')')
ok(after.total === before.total && after.gifts === before.gifts, 'pretend gifts are not in the recap coins (' + after.total + ')')
ok((after.wins || []).length === (before.wins || []).length, 'a pretend winner is not in the recap')
await fetch(base + '/api/live/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); await sleep(300)
ok((await hist()).length === h0, 'and no session made only of pretend activity goes into the LIVE history')
// The second fence's limit, kept as a record: a battle end relayed by a page WITHOUT the pretend mark. TikTok's real results
// only ever come from TikTok itself, never through a page, so the Bridge could refuse every page-relayed (sim) battle end.
ws.send(JSON.stringify({ type: 'sim', event: { type: 'battleEnd', battleId: 'unmarked-1', results: [{ ...ME, result: 'win', score: 1 }, { ...RIVAL, result: 'lose', score: 0 }] } }))
await sleep(600)
const un = await live()
console.log('  (note) a page-relayed battle end without the pretend mark ' + (un.battles.w > after.battles.w ? 'IS counted by live.mjs today: one line there would refuse sim battle ends' : 'is not counted'))
// control: the same line does reach the recap for a real winner a game page reports, so the checks above are not empty
ws.send(JSON.stringify({ type: 'sim', event: { type: 'llwin', game: 'Spin the Wheel', name: 'Real Viewer' } })); await sleep(600)
ok(((await live()).wins || []).some(w => w.name === 'Real Viewer'), 'control: a real winner sent the same way does reach the recap, so the pretend checks are not passing because nothing arrives')
ws.close(); p.kill('SIGKILL')
const R = T.done(); process.exit(R.fail ? 1 : 0)
