// Which battle is on: the Bridge's rule (battleOrder.mjs) and the website's copy (assets/battle-order.js) give the same answer, always.
import fs from 'fs'; import vm from 'vm'
import { tally } from './tally.mjs'
import { makeBattleOrder } from '../battleOrder.mjs'
import { makeMoment } from '../flow.mjs'
const T = tally('battle-order'), ok = T.ok, SITE = (process.env.LL_SITE_REPO || '/home/claude/livelobbi').replace(/\/*$/, '/')
const box = {}; box.globalThis = box; vm.createContext(box); vm.runInContext(fs.readFileSync(SITE + 'assets/battle-order.js', 'utf8'), box)
let t = 1e6; const now = () => t, e = s => { const [k, id] = s.split(' '); return { type: { s: 'battleStart', p: 'battleScore', r: 'battleEnd', o: 'battleOff', x: 'streamEnd' }[k], battleId: id } }
const walk = (list, step = 1000) => { const see = makeBattleOrder(now); return list.split(',').map(s => { t += step; return see(e(s)) + ':' + see.cur() }).join(' ') }
const CASES = [
  ['s A,p A,r A,p A,s A,r A', 'go:A go:A go: drop: drop: drop:', 'after a result nothing of that battle counts again'],
  ['s A,p A,s B,p B,p A,r A,p B,r B', 'go:A go:A go:B go:B drop:B late:B go:B go:', 'QA-10 a late score of A never takes the battle back from B'],
  ['s A,p A,s B,r B,r A', 'go:A go:A go:B go: late:', 'QA-11 the result of A after B ended is late'],
  ['s A,p A,o,p A,s B', 'go:A go:A off: drop: go:B', 'QA-08 another LIVE: the old battle does not come back'],
  ['s A,p A,x,p A', 'go:A go:A go: go:A', 'the LIVE ended by mistake and goes on: the same battle goes on'],
  ['p A,s A,p A', 'go:A go:A go:A', 'the scores can come before the hosts']]
for (const [l, want, name] of CASES) { const got = walk(l); ok(got === want, name, got) }
ok(walk('s A,p A,s B,p A,p A,p A,p A', 8000).endsWith('go:A go:A') || walk('s A,p A,s B,p A,p A,p A,p A', 8000).endsWith('go:A'), 'a battle that was announced and never scored does not freeze the one that is still scoring', walk('s A,p A,s B,p A,p A,p A,p A', 8000))
ok(!/A$/.test(walk('s A,p A,s B,p A,p A,p A,p A', 100)), 'and a burst of late scores right after B began does not count as that')
{ const see = makeBattleOrder(now); see(e('s A')); ok(see({ type: 'battleStart', battleId: 'test1' }) === 'go' && see.cur() === 'A' && see({ type: 'battleEnd', battleId: 'test1' }) === 'go' && see.cur() === 'A', 'a practice battle never takes the place of the real one') }
ok(walk('s A,p A,x,o,p A') === 'go:A go:A go: off: drop:', 'QA-16 the LIVE ended, another began: a late score of the old battle does not come back', walk('s A,p A,x,o,p A'))
{ const see = makeBattleOrder(now); see(e('s A')); see(e('p A')); ok(see({ ...e('r A'), late: true }) === 'late' && see.cur() === '', 'QA-15 a result the Bridge marks late is late, also when this page thinks that battle is on') }
{ const w = walk('s A,p A,o,s B,r A', 8000); ok(w.endsWith('go:B drop:B'), 'QA-22 a result from the LIVE before is not this LIVE\'s', w); const v = walk('s A,p A,o,s B,p A,p A,p A,p A', 8000); ok(v.endsWith('drop:B drop:B drop:B drop:B'), 'QA-22 and its scores never bring it back', v)
  const u = walk('s A,p A,s B,p B,o,r A', 8000); ok(u.endsWith('drop:'), 'QA-22 also a battle that was already replaced in the LIVE before', u) }
// the Bridge decides, everyone after it follows: pages and LobbiFlow only hear what the Bridge let through (QA-14)
{ let bad = null, r = 777; const rnd = n => (r = (r * 1103515245 + 12345) & 0x7fffffff) % n, say = (m, o, see) => ({ ...m, ...(o === 'late' ? { late: true } : {}), ...(m.type === 'battleScore' && see.back ? { back: true } : {}) })
  for (let i = 0; i < 4000 && !bad; i++) { const br = makeBattleOrder(now), page = box.LLBattleOrder(now), M = makeMoment({ now, quietMs: 1e12 }), log = []
    for (let k = 0; k < 26; k++) { t += rnd(9000); const m = e(['s', 'p', 'p', 'p', 'p', 'r'][rnd(6)] + ' ' + ['A', 'B', 'C'][rnd(3)]), o = br(m); log.push(m.type.slice(6) + m.battleId + ':' + o); if (o === 'drop') continue; const x = say(m, o, br); page(x); M.see(x); if (page.cur() !== br.cur() || M.battle() !== br.cur()) { bad = log; break } } }
  ok(!bad, 'QA-14 a page and LobbiFlow behind the Bridge are always in the same battle as the Bridge (4,000 random battles)', bad) }
// streaks in the order the battles were fought (QA-17)
{ const R = { streak: 0 }, N = box.LLBattleRun; N.begin(R, 'A'); N.begin(R, 'B'); N.end(R, 'B', 'lose'); N.end(R, 'A', 'win'); N.begin(R, 'C'); const top = N.end(R, 'C', 'win'); ok(R.streak === 1 && top === 1, 'QA-17 won A (told late), lost B, won C: a streak of 1', R)
  { const Z = { streak: 0, best: 0 }; for (const [id, r] of [['A', 'win'], ['B', ''], ['C', 'win'], ['B', 'lose']]) { N.begin(Z, id); if (r) Z.best = N.end(Z, id, r) } ok(Z.streak === 1 && Z.best === 1, 'QA-28 won A, won C, then the loss of B between them: best streak 1', Z) }
  const Q = { streak: 4 }; for (let i = 0; i < 40; i++) { N.begin(Q, 'q' + i); N.end(Q, 'q' + i, i % 9 === 8 ? 'draw' : 'win') } ok(Q.streak === 40 && Q.h.length === 30, 'a long run goes on past the thirty battles it remembers', Q.streak) }
// the two copies, 4,000 random runs
{ let bad = null, r = 12345; const rnd = n => (r = (r * 1103515245 + 12345) & 0x7fffffff) % n
  for (let i = 0; i < 4000 && !bad; i++) { const a = makeBattleOrder(now), b = box.LLBattleOrder(now), log = []; for (let k = 0; k < 24; k++) { t += rnd(9000); const m = e(['s', 'p', 'p', 'p', 'r', 'o', 'x'][rnd(20) > 17 ? 5 + rnd(2) : rnd(5)] + ' ' + ['A', 'B', 'C', 'test1', ''][rnd(5)]); if (rnd(15) === 0) { a.is(m.battleId); b.is(m.battleId) } const x = a(m), y = b(m); log.push(m.type + m.battleId + x); if (x !== y || a.cur() !== b.cur()) { bad = log; break } } }
  ok(!bad, 'the Bridge and the website decide the same in 4,000 random battles', bad) }
// LobbiFlow: a late win starts nothing during the battle that is on (QA-09)
{ const M = makeMoment({ now }), S = (k, id) => { t += 2000; M.see({ type: k, battleId: id }); return M.battle() }
  ok([S('battleStart', 'A'), S('battleScore', 'A'), S('battleStart', 'B'), S('battleScore', 'B'), S('battleScore', 'A'), S('battleEnd', 'A'), S('battleScore', 'B'), S('battleEnd', 'B')].join() === 'A,A,B,B,B,B,B,', 'QA-10 the battle clock stays on B until B ends')
  S('battleStart', 'C'); ok(S('battleOff', '') === '' && !M.now().battle, 'QA-08 another LIVE: no battle, and no minutes left for its punishments') }
T.done()
