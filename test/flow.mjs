// LobbiFlow: triggers, gift conditions, cooldowns, delays, action sequences, temporary activities, no duplicates, saving.
import { makeActions } from '../actions.mjs'
import { makeFlow, LIMITS } from '../flow.mjs'
import { tally } from './tally.mjs'
const T = tally('flow'), ok = T.ok

// a clock and timers the test moves by hand
let t = 1000; const q = []; let tid = 0
const later = (fn, ms) => { const h = ++tid; q.push({ h, at: t + ms, fn }); return h }
const clear = h => { const i = q.findIndex(x => x.h === h); if (i >= 0) q.splice(i, 1) }
const advance = ms => { const end = t + ms; for (;;) { q.sort((a, b) => a.at - b.at); const n = q[0]; if (!n || n.at > end) break; q.shift(); t = Math.max(t, n.at); n.fn() } t = end }
const out = []; const A = makeActions({ send: () => {}, now: () => t })
for (const n of ['a', 'b', 'c', 'undo']) A.register('x.' + n, { name: n, cooldown: 0 }, args => { out.push(n + (args && args.v ? ':' + args.v : '')) })
A.register('x.nothing', { name: 'nothing', cooldown: 0 }, () => false)
A.register('x.danger', { name: 'danger', sensitive: true }, () => { out.push('danger') })
let on = true, saved = null
const F = makeFlow({ actions: A, now: () => t, later, clear, can: () => on, save: d => { saved = JSON.parse(JSON.stringify(d)) }, load: () => saved })
const take = () => out.splice(0).join(',')
const gift = (id, o = {}) => Object.assign({ id, type: 'gift', user: 'ann', gift: 'Rose', coins: 1, count: 1, role: 'viewer' }, o)

// ---- saving a rule: checked when saved ----
ok(F.set({ id: 'rose', trigger: { type: 'gift', gift: 'Rose' }, steps: [{ action: 'x.a' }] }).id === 'rose', 'a rule is saved')
let e = ''; try { F.set({ id: 'bad', trigger: { type: 'gift' }, steps: [{ action: 'x.nope' }] }) } catch (x) { e = x.message }; ok(/unknown action/.test(e), 'a step naming an action that does not exist is refused')
e = ''; try { F.set({ id: 'bad2', trigger: { type: 'chat', word: 'hi' }, steps: [{ action: 'x.danger' }] }) } catch (x) { e = x.message }; ok(/button/.test(e), 'a sensitive action can never be a step')
e = ''; try { F.set({ id: 'Bad Id', trigger: { type: 'gift' }, steps: [{ action: 'x.a' }] }) } catch (x) { e = x.message }; ok(/rule id/.test(e), 'a bad id is refused')
e = ''; try { F.set({ id: 'bad3', trigger: { type: 'wat' }, steps: [{ action: 'x.a' }] }) } catch (x) { e = x.message }; ok(/trigger/.test(e), 'an unknown trigger is refused')
e = ''; try { F.set({ id: 'bad4', trigger: { type: 'gift' }, steps: [] }) } catch (x) { e = x.message }; ok(/step/.test(e), 'a rule with no steps is refused')
e = ''; try { F.set({ id: 'bad5', trigger: { type: 'gift' }, steps: Array(LIMITS.steps + 1).fill({ action: 'x.a' }) }) } catch (x) { e = x.message }; ok(/too many steps/.test(e), 'more than ten steps is refused')
const big = F.set({ id: 'big', trigger: { type: 'gift', gift: 'rose' }, steps: [{ action: 'x.a', delay: 9e9 }] }); ok(big.steps[0].delay === LIMITS.delayMs, 'a huge delay is held to the limit')
F.remove('big')

// ---- gift triggers and conditions ----
let r = F.handle(gift('e1')); ok(r.ran.join() === 'rose' && take() === 'a', 'the named gift runs the rule (not case sensitive about the rule\'s gift)')
r = F.handle(gift('e2', { gift: 'Heart' })); ok(!r.ran.length && take() === '', 'a different gift does not')
F.set({ id: 'coins', trigger: { type: 'gift' }, when: { minCoins: 100 }, steps: [{ action: 'x.b' }] })
r = F.handle(gift('e3', { gift: 'Galaxy', coins: 100 })); ok(r.ran.includes('coins'), 'minimum coins: 100 coins is enough')
take(); r = F.handle(gift('e4', { gift: 'Galaxy', coins: 30, count: 3 })); ok(!r.ran.includes('coins'), 'minimum coins: 3 gifts of 30 is 90, not enough'); take()
r = F.handle(gift('e5', { gift: 'Galaxy', coins: 30, count: 4 })); ok(r.ran.includes('coins'), 'minimum coins counts the whole combo (4 of 30 is 120)'); take()
F.set({ id: 'combo', trigger: { type: 'gift', gift: 'Rose' }, when: { minCount: 5 }, steps: [{ action: 'x.c' }] })
r = F.handle(gift('e6', { count: 4 })); ok(!r.ran.includes('combo'), 'minimum count: 4 roses is not 5'); take()
r = F.handle(gift('e7', { count: 5 })); ok(r.ran.includes('combo'), 'minimum count: 5 roses runs it'); take()
F.set({ id: 'subonly', trigger: { type: 'gift', gift: 'Heart' }, when: { role: 'sub' }, steps: [{ action: 'x.a', args: { v: 'sub' } }] })
ok(!F.handle(gift('e8', { gift: 'Heart', role: 'viewer' })).ran.includes('subonly') && !F.handle(gift('e9', { gift: 'Heart', role: 'follower' })).ran.includes('subonly'), 'subscribers only: a viewer and a follower do not run it')
ok(F.handle(gift('e10', { gift: 'Heart', role: 'sub' })).ran.includes('subonly') && F.handle(gift('e11', { gift: 'Heart', role: 'mod' })).ran.includes('subonly'), 'a subscriber and a moderator do'); take()
F.set({ id: 'vip', trigger: { type: 'gift', gift: 'Lion' }, when: { users: ['@Zed'] }, steps: [{ action: 'x.a' }] })
ok(!F.handle(gift('e12', { gift: 'Lion', user: 'ann' })).ran.length && F.handle(gift('e13', { gift: 'Lion', user: 'ZED' })).ran.join() === 'vip', 'named viewers only (@ and capitals ignored)'); take()

// ---- other triggers ----
F.set({ id: 'hello', trigger: { type: 'chat', word: '!wheel' }, steps: [{ action: 'x.a', args: { v: 'w' } }] })
ok(F.handle({ id: 'c1', type: 'chat', user: 'bo', text: 'please !wheel now' }).ran.join() === 'hello' && !F.handle({ id: 'c2', type: 'chat', user: 'bo', text: 'wheel' }).ran.length, 'a chat word triggers it, only when said')
F.set({ id: 'fol', trigger: { type: 'follow' }, steps: [{ action: 'x.b' }] }); F.set({ id: 'shr', trigger: { type: 'share' }, steps: [{ action: 'x.c' }] })
ok(F.handle({ id: 'f1', type: 'follow', user: 'cy' }).ran.join() === 'fol' && F.handle({ id: 's1', type: 'share', user: 'cy' }).ran.join() === 'shr', 'follow and share triggers')
F.set({ id: 'lk', trigger: { type: 'like', likes: 50 }, steps: [{ action: 'x.a' }] })
ok(!F.handle({ id: 'l1', type: 'like', user: 'di', count: 49 }).ran.length && F.handle({ id: 'l2', type: 'like', user: 'di', count: 50 }).ran.join() === 'lk', 'likes: only from the set number')
take()

// ---- cooldowns ----
F.set({ id: 'cd', trigger: { type: 'follow' }, cooldown: 30, userCooldown: 0, steps: [{ action: 'x.a', args: { v: 'cd' } }] }); F.remove('fol')
ok(F.handle({ id: 'cf1', type: 'follow', user: 'a1' }).ran.join() === 'cd', 'first follow runs'); advance(10000)
ok(!F.handle({ id: 'cf2', type: 'follow', user: 'a2' }).ran.length && F.history()[0].why === 'cooldown', 'a second one inside the cooldown does not (and the history says why)'); advance(21000)
ok(F.handle({ id: 'cf3', type: 'follow', user: 'a3' }).ran.join() === 'cd', 'after the cooldown it runs again'); take()
F.remove('cd'); F.set({ id: 'ucd', trigger: { type: 'gift', gift: 'Pop' }, userCooldown: 60, steps: [{ action: 'x.a', args: { v: 'u' } }] })
ok(F.handle(gift('u1', { gift: 'Pop', user: 'ann' })).ran.length === 1 && !F.handle(gift('u2', { gift: 'Pop', user: 'ann' })).ran.length && F.handle(gift('u3', { gift: 'Pop', user: 'bob' })).ran.length === 1, 'per-viewer cooldown: Ann waits, Bob does not'); take()
advance(61000); ok(F.handle(gift('u4', { gift: 'Pop', user: 'ann' })).ran.length === 1, 'and Ann can again after it'); take()

// ---- no duplicates ----
F.remove('ucd'); F.set({ id: 'dup', trigger: { type: 'gift', gift: 'Dup' }, steps: [{ action: 'x.a', args: { v: 'd' } }] })
ok(F.handle(gift('d1', { gift: 'Dup' })).ran.length === 1 && F.handle(gift('d1', { gift: 'Dup' })).duplicate === true && take() === 'a:d', 'the same event id twice (a replay or reconnect) runs once')
advance(1)
ok(F.handle(gift('d2', { gift: 'Dup' })).ran.length === 1, 'a new event id runs'); take()

// ---- sequences and delays ----
F.remove('dup'); F.set({ id: 'seq', trigger: { type: 'chat', word: 'go' }, steps: [{ action: 'x.a' }, { action: 'x.b', delay: 2000 }, { action: 'x.c', delay: 3000 }] })
F.handle({ id: 'q1', type: 'chat', user: 'e', text: 'go' }); ok(take() === 'a', 'the first step runs at once')
advance(1999); ok(take() === '', 'the second waits its delay'); advance(1); ok(take() === 'b', 'then runs'); advance(2999); ok(take() === '', 'the third waits 3 s after the second'); advance(1); ok(take() === 'c', 'steps run in order, delays add up')
ok(!F.status().running.length, 'a finished rule is no longer running')
F.handle({ id: 'q2', type: 'chat', user: 'e', text: 'go' }); take(); advance(500)
ok(!F.handle({ id: 'q3', type: 'chat', user: 'e', text: 'go' }).ran.length && F.history()[0].why === 'still running', 'a rule that is still running does not start again on top of itself'); advance(6000); take()
F.set({ id: 'seq', trigger: { type: 'chat', word: 'go' }, overlap: true, steps: [{ action: 'x.a', args: { v: '1' } }, { action: 'x.b', delay: 1000 }] })
F.handle({ id: 'q4', type: 'chat', user: 'e', text: 'go' }); F.handle({ id: 'q5', type: 'chat', user: 'e', text: 'go' }); ok(take() === 'a:1,a:1', 'overlap on: two runs may go at once'); advance(1000); take()

// ---- a refused or failing step is logged and the rest still run ----
F.set({ id: 'mixed', trigger: { type: 'chat', word: 'mix' }, steps: [{ action: 'x.nothing' }, { action: 'x.a', args: { v: 'm' }, delay: 10 }] })
F.handle({ id: 'm1', type: 'chat', user: 'e', text: 'mix' }); advance(20); ok(take() === 'a:m' && F.history().some(h => /nothing to do/.test(h.why)), 'a step that does nothing is logged and the next one still runs')

// ---- temporary activities ----
F.remove('mixed'); F.set({ id: 'party', trigger: { type: 'chat', word: 'party' }, steps: [{ action: 'x.a', args: { v: 'on' } }, { action: 'x.b', args: { v: 'later' }, delay: 90000 }], temp: { ms: 30000, undo: [{ action: 'x.undo', args: { v: 'party' } }] } })
F.handle({ id: 'p1', type: 'chat', user: 'e', text: 'party' }); ok(take() === 'a:on' && F.status().temp === 'party', 'a temporary activity starts and is the one running')
advance(29999); ok(take() === '', 'it keeps going until its time'); advance(1); ok(take() === 'undo:party' && F.status().temp === null, 'when its time is up its undo step puts things back')
advance(120000); ok(take() === '', 'the step that was still waiting was dropped with it (nothing runs after the end)')
F.handle({ id: 'p2', type: 'chat', user: 'e', text: 'party' }); take(); advance(5000); ok(F.cancel() === true && take() === 'undo:party', 'cancel ends it now and puts things back'); ok(F.cancel() === false, 'cancelling again does nothing (undo runs once)')
F.set({ id: 'quiet', trigger: { type: 'chat', word: 'quiet' }, steps: [{ action: 'x.c' }], temp: { ms: 10000, undo: [{ action: 'x.undo', args: { v: 'quiet' } }] } })
advance(100000); F.handle({ id: 'p3', type: 'chat', user: 'e', text: 'party' }); take(); advance(1000); F.handle({ id: 'p4', type: 'chat', user: 'e', text: 'quiet' })
ok(take() === 'undo:party,c', 'a new temporary activity first puts back what the old one changed, then starts')
advance(10000); ok(take() === 'undo:quiet', 'and the new one ends on its own time');
F.set({ id: 'perm', trigger: { type: 'chat', word: 'perm' }, steps: [{ action: 'x.a', args: { v: 'perm' } }] }); F.handle({ id: 'p5', type: 'chat', user: 'e', text: 'party' }); take(); advance(1000); F.handle({ id: 'p6', type: 'chat', user: 'e', text: 'perm' })
ok(take() === 'a:perm' && F.status().temp === 'party', 'a rule that is not temporary does not end the running activity'); F.cancel(); take()

// ---- by hand, off, features ----
F.set({ id: 'hand', trigger: { type: 'manual' }, steps: [{ action: 'x.a', args: { v: 'hand' } }] })
ok(F.fire('hand').ok && take() === 'a:hand' && F.fire('nope').why === 'unknown rule', 'a rule can be fired by name (a voice command, a hotkey, a button)')
ok(!F.handle({ id: 'z1', type: 'manual' }).ran.length, 'but a manual rule is never started by an event')
F.set({ id: 'hand', trigger: { type: 'manual' }, on: false, steps: [{ action: 'x.a' }] }); ok(F.fire('hand').why === 'off' && take() === '', 'a rule that is switched off does not run')
on = false; ok(F.handle(gift('o1')).off === true && F.fire('rose').why === 'off' && take() === '', 'with the feature off nothing runs, by event or by hand'); on = true

// ---- saving and loading ----
const n = F.list().length; ok(saved && saved.rules.length === n, 'every change is saved')
const G = makeFlow({ actions: A, now: () => t, later, clear, can: () => on, load: () => saved }); const lr = G.restore(); ok(lr.loaded === n && lr.skipped === 0 && G.get('rose').trigger.gift === 'Rose', 'rules come back after a restart')
saved.rules.push({ id: 'broken', trigger: { type: 'gift' }, steps: [{ action: 'gone.action' }] }); saved.rules.push(null)
const H = makeFlow({ actions: A, now: () => t, later, clear, can: () => on, load: () => saved }); const lr2 = H.restore(); ok(lr2.loaded === n + 1 && lr2.skipped === 1, 'a damaged rule is skipped, the others load; one naming an action that is not there (yet) is kept (FLOW-R2)')
H.handle({ id: 'brk1', type: 'gift', user: 'q', gift: 'Rose', coins: 5, count: 1 }); ok(H.history().some(h => h.rule === 'broken' && /unknown action/.test(h.why)), 'when it fires, the missing action is written down, nothing crashes'); advance(600000); take()
ok(makeFlow({ actions: A, load: () => { throw new Error('disk') } }).restore().loaded === 0, 'an unreadable file starts empty, no crash')
F.stopAll(); ok(F.status().waiting === 0 && q.length === 0, 'stopping everything clears every waiting step')
// ---- the Bridge's events and the API ----
F.set({ id: 'tapg', trigger: { type: 'gift', gift: 'Tap' }, when: { minCoins: 50, role: 'mod' }, steps: [{ action: 'x.a', args: { v: 'tap' } }] })
const ur = { handle: 'mia', name: 'Mia', mod: true }
ok(F.tap({ type: 'gift', user: ur, gift: 'Tap', coinsEach: 10, count: 5, coins: 50 }).ran.includes('tapg') && take() === 'a:tap', 'a Bridge gift event (who object, coins each, count) runs the rule')
ok(!F.tap({ type: 'gift', user: { handle: 'mia', mod: false }, gift: 'Tap', coinsEach: 10, count: 5, coins: 50 }).ran.includes('tapg'), 'the viewer\'s moderator badge decides the role')
ok(F.tap({ type: 'tq', cmd: 'next' }) === null && F.tap({ type: 'llaction' }) === null && F.tap(null) === null, 'overlay messages and actions are not events (no loops)')
ok(F.tap({ type: 'chat', user: { handle: 'mia' }, text: 'party', mid: 'm-1' }).ran.includes('party') && F.tap({ type: 'chat', user: { handle: 'mia' }, text: 'party', mid: 'm-1' }).duplicate === true, 'a chat message id seen twice runs once'); take(); F.cancel(); take()
const call = (method, body, path = '/api/flow') => new Promise(res => {
  const rq = { method, headers: {}, on(ev, fn) { if (ev === 'data') setTimeout(() => body && fn(JSON.stringify(body)), 0); if (ev === 'end') setTimeout(fn, 1) } }
  F.route({ pathname: path }, rq, { writeHead(c) { this.code = c }, end(b) { res({ code: this.code, body: JSON.parse(b) }) } }, {}, { okOrigin: () => true })
})
let a = await call('GET'); ok(a.code === 200 && a.body.rules.length > 5 && a.body.actions.some(x => x.id === 'x.a') && !a.body.actions.some(x => x.id === 'x.danger'), 'GET lists rules, status, history and the actions a rule may use (never a sensitive one)')
a = await call('POST', { op: 'set', rule: { id: 'viaapi', trigger: { type: 'follow' }, steps: [{ action: 'x.a' }] } }); ok(a.body.ok && F.get('viaapi'), 'POST set saves a rule')
a = await call('POST', { op: 'set', rule: { id: 'viaapi2', trigger: { type: 'follow' }, steps: [{ action: 'x.danger' }] } }); ok(a.code === 400 && a.body.ok === false, 'POST set refuses a bad rule with a plain reason')
a = await call('POST', { op: 'remove', id: 'viaapi' }); ok(a.body.ok === true && !F.get('viaapi'), 'POST remove')
a = await call('POST', { op: 'zzz' }); ok(a.code === 400, 'an unknown op is refused')
on = false; a = await call('GET'); ok(a.code === 403, 'with the feature off the API says so'); on = true
const notMine = F.route({ pathname: '/api/act' }, {}, {}, {}); ok(notMine === false, 'other paths are left to other routes')
const rq2 = { method: 'POST', headers: {}, on() {} }; let denied = null
F.route({ pathname: '/api/flow' }, { method: 'POST', headers: {}, on(ev, fn) { if (ev === 'data') setTimeout(() => fn('{"op":"cancel"}'), 0); if (ev === 'end') setTimeout(fn, 1) } }, { writeHead(c) { denied = c }, end() {} }, {}, { okOrigin: () => false, token: () => 'k' }); await new Promise(r => setTimeout(r, 20)); ok(denied === 403, 'a page that is not LiveLobbi, without the key, is refused')
// ---- a temporary activity interrupted by a Bridge restart: its undo steps still run (once) after the restart ----
{
  let sv = null; take()
  const M = makeFlow({ actions: A, now: () => t, later, clear, can: () => on, save: d => { sv = JSON.parse(JSON.stringify(d)) }, load: () => sv })
  M.set({ id: 'wheelnight', trigger: { type: 'chat', word: 'wheelnight' }, steps: [{ action: 'x.a', args: { v: 'on' } }], temp: { ms: 600000, undo: [{ action: 'x.undo', args: { v: 'wheel' } }] } })
  M.handle({ id: 'w1', type: 'chat', user: 'e', text: 'wheelnight' }); ok(take() === 'a:on' && sv.active && sv.active.rule === 'wheelnight', 'a running temporary activity is saved with its undo steps')
  // the Bridge stops here (nothing runs), then starts again from the saved file
  q.length = 0
  const M2 = makeFlow({ actions: A, now: () => t, later, clear, can: () => on, save: d => { sv = JSON.parse(JSON.stringify(d)) }, load: () => sv })
  const r2 = M2.restore(); ok(r2.interrupted === 1 && r2.loaded === 1 && take() === '', 'after a restart the interrupted activity is noticed')
  advance(2999); ok(take() === '', 'its undo waits a few seconds for everything to start'); advance(1); ok(take() === 'undo:wheel', 'then puts things back')
  ok(sv.active === null && M2.history().some(h => /interrupted by a restart/.test(h.why)), 'it is written down, and not remembered any more')
  const M3 = makeFlow({ actions: A, now: () => t, later, clear, can: () => on, save: d => { sv = JSON.parse(JSON.stringify(d)) }, load: () => sv })
  ok(M3.restore().interrupted === 0 && (advance(10000), take() === ''), 'a second restart does not undo again')
  M2.set({ id: 'wheelnight2', trigger: { type: 'chat', word: 'wn2' }, steps: [{ action: 'x.a' }], temp: { ms: 1000, undo: [{ action: 'x.undo', args: { v: 'w2' } }] } })
  M2.handle({ id: 'w2', type: 'chat', user: 'e', text: 'wn2' }); take(); advance(1000); ok(take() === 'undo:w2' && sv.active === null, 'an activity that ends normally leaves nothing to undo after a restart')
}
// FLOW-R2: at Bridge start the rules are read before every tool has registered its actions (Essentials, overlay FX, Moments
// and voice come later). A saved rule using one of those must still come back, run once the action exists, and never be
// written out of the file.
{
  let sv = null; const tlog = []
  const A1 = makeActions({ send: () => {}, now: () => t })
  A1.register('x.a', { name: 'a', cooldown: 0 }, () => {})
  A1.register('x.late', { name: 'late', cooldown: 0 }, () => {})
  A1.register('x.undo2', { name: 'undo2', cooldown: 0 }, () => {})
  const M = makeFlow({ actions: A1, now: () => t, later, clear, can: () => on, save: d => { sv = JSON.parse(JSON.stringify(d)) }, load: () => sv })
  M.set({ id: 'early', trigger: { type: 'follow' }, steps: [{ action: 'x.a' }] })
  M.set({ id: 'needslate', trigger: { type: 'chat', word: 'late' }, steps: [{ action: 'x.late', args: { v: 1 } }], temp: { ms: 600000, undo: [{ action: 'x.undo2' }] } })
  M.handle({ id: 'l1', type: 'chat', user: 'z', text: 'late' })
  q.length = 0
  // restart: a new action registry where x.late and x.undo2 only appear after the rules were read
  const A2 = makeActions({ send: () => {}, now: () => t })
  A2.register('x.a', { name: 'a', cooldown: 0 }, () => {})
  const M2 = makeFlow({ actions: A2, now: () => t, later, clear, can: () => on, save: d => { sv = JSON.parse(JSON.stringify(d)) }, load: () => sv })
  const r = M2.restore()
  A2.register('x.late', { name: 'late', cooldown: 0 }, a => { tlog.push('late') })
  A2.register('x.undo2', { name: 'undo2', cooldown: 0 }, () => { tlog.push('undo2') })
  ok(r.loaded === 2 && r.skipped === 0 && M2.get('needslate'), 'a rule using an action registered later in start-up still comes back (FLOW-R2)', r)
  advance(3000); ok(tlog.includes('undo2'), 'an interrupted activity whose undo action registers later is still put back')
  M2.set({ id: 'another', trigger: { type: 'share' }, steps: [{ action: 'x.a' }] })
  ok(sv.rules.some(x => x.id === 'needslate'), 'saving another rule does not write it out of the file')
  M2.handle({ id: 'l2', type: 'chat', user: 'z', text: 'late' }); ok(tlog.includes('late'), 'and it runs')
}
// ---- what a rule does when something else is going (busy: interrupt, wait, skip) ----
{
  take(); q.length = 0
  const W = makeFlow({ actions: A, now: () => t, later, clear, can: () => on })
  ok(W.set({ id: 'old', trigger: { type: 'follow' }, steps: [{ action: 'x.a' }] }).busy === 'interrupt' && W.set({ id: 'odd', trigger: { type: 'follow' }, busy: 'zzz', steps: [{ action: 'x.a' }] }).busy === 'interrupt', 'a rule without a busy choice (every older rule), or with a wrong one, interrupts as before')
  W.remove('old'); W.remove('odd')
  // a wheel that takes the stream for 20 s; gifts sent close together wait their turn
  W.set({ id: 'jet', trigger: { type: 'gift', gift: 'Jet' }, busy: 'wait', steps: [{ action: 'x.a', args: { v: 'spin' } }], temp: { ms: 20000, undo: [{ action: 'x.undo', args: { v: 'back' } }] } })
  ok(W.handle(gift('j1', { gift: 'Jet' })).ran.join() === 'jet' && take() === 'a:spin', 'wait: the first one starts at once')
  const r2 = W.handle(gift('j2', { gift: 'Jet', user: 'bob' })); ok(r2.ran.join() === 'jet' && take() === '' && W.status().queued.join() === 'jet', 'wait: a second one while the first is on joins the wait list (nothing runs yet)')
  W.handle(gift('j3', { gift: 'Jet', user: 'cy' })); ok(W.status().queued.length === 2 && /waiting its turn \(2 in line\)/.test(W.history()[0].why), 'a third one is second in line, and the history says so')
  advance(19999); ok(take() === '', 'nothing jumps the line while the first is still on')
  advance(1); ok(take() === 'undo:back,a:spin' && W.status().queued.length === 1 && W.status().temp === 'jet', 'when the first ends, its layout comes back, then the next one starts')
  advance(20000); ok(take() === 'undo:back,a:spin' && W.status().queued.length === 0, 'then the third, in order')
  advance(20000); ok(take() === 'undo:back' && W.status().temp === null, 'and the last one ends normally: each gift had its own turn')
  // the next one starts after the undo steps have run, not on top of them
  W.set({ id: 'slow', trigger: { type: 'chat', word: 'slow' }, busy: 'wait', steps: [{ action: 'x.b' }], temp: { ms: 1000, undo: [{ action: 'x.undo', args: { v: 's' }, delay: 3000 }] } })
  W.handle({ id: 's1', type: 'chat', user: 'e', text: 'slow' }); W.handle({ id: 's2', type: 'chat', user: 'f', text: 'slow' }); take()
  advance(1000); ok(take() === '', 'a slow undo: the next one does not start before the layout is back'); advance(3000); ok(take() === 'undo:s,b', 'it starts right after')
  advance(4000); take()
  // skip
  W.set({ id: 'quietjet', trigger: { type: 'gift', gift: 'Pop' }, busy: 'skip', steps: [{ action: 'x.c' }] })
  W.handle(gift('k1', { gift: 'Jet' })); take()
  ok(!W.handle(gift('k2', { gift: 'Pop' })).ran.length && take() === '' && /skipped: something else/.test(W.history()[0].why), 'skip: while something is on, it does nothing and says why')
  advance(20000); take(); ok(W.handle(gift('k3', { gift: 'Pop' })).ran.join() === 'quietjet' && take() === 'c', 'skip: with nothing going it runs')
  // interrupt (a temporary one) ends the running one first, as before
  W.set({ id: 'boss', trigger: { type: 'gift', gift: 'Lion' }, steps: [{ action: 'x.a', args: { v: 'boss' } }], temp: { ms: 5000, undo: [{ action: 'x.undo', args: { v: 'boss' } }] } })
  W.handle(gift('i1', { gift: 'Jet' })); take(); W.handle(gift('i2', { gift: 'Jet', user: 'z' })); take()
  ok(W.handle(gift('i3', { gift: 'Lion' })).ran.join() === 'boss' && take() === 'undo:back,a:boss', 'interrupt: the running activity is put back and the new one starts now')
  ok(W.status().queued.join() === 'jet', 'the one waiting keeps its place (it starts after the interrupting one)')
  advance(5000); ok(take() === 'undo:boss,a:spin', 'and starts when the interrupting one ends'); advance(20000); take()
  // cooldowns still count for a gift that waited, and a cooldown refusal never joins the wait list
  W.set({ id: 'jet', trigger: { type: 'gift', gift: 'Jet' }, busy: 'wait', cooldown: 60, steps: [{ action: 'x.a', args: { v: 'spin' } }], temp: { ms: 20000, undo: [] } })
  W.handle(gift('c1', { gift: 'Jet' })); take(); ok(!W.handle(gift('c2', { gift: 'Jet' })).ran.length && W.history()[0].why === 'cooldown' && !W.status().queued.length, 'a gift inside the cooldown is refused, not put on the wait list')
  advance(80000); take()
  // the wait list has a limit, and one that waited too long is dropped
  W.set({ id: 'jet', trigger: { type: 'gift', gift: 'Jet' }, busy: 'wait', steps: [{ action: 'x.a' }], temp: { ms: LIMITS.waitMs + 5000, undo: [] } })
  for (let i = 0; i <= LIMITS.queue + 1; i++) W.handle(gift('f' + i, { gift: 'Jet', user: 'u' + i }))
  ok(W.status().queued.length === LIMITS.queue && /wait list is full/.test(W.history()[0].why), 'the wait list holds ' + LIMITS.queue + ' at most; the next is skipped and the history says so')
  take(); advance(LIMITS.waitMs + 5000); ok(take() === '' && W.history().some(h => /waited too long/.test(h.why)) && !W.status().queued.length, 'ones that waited more than ten minutes are dropped, not run late')
  W.cancel(); take()
  // removing or switching off a flow takes it off the wait list
  W.set({ id: 'jet', trigger: { type: 'gift', gift: 'Jet' }, busy: 'wait', steps: [{ action: 'x.a' }], temp: { ms: 1000, undo: [] } })
  W.set({ id: 'other', trigger: { type: 'gift', gift: 'Pop' }, busy: 'wait', steps: [{ action: 'x.b' }] })
  W.handle(gift('g1', { gift: 'Jet' })); W.handle(gift('g2', { gift: 'Pop' })); W.handle(gift('g3', { gift: 'Jet', user: 'q' })); take()
  W.remove('jet'); ok(take() === 'b' && !W.status().queued.length, 'removing a flow ends its activity, drops it from the wait list, and the next in line runs')
  W.set({ id: 'jet', trigger: { type: 'gift', gift: 'Jet' }, busy: 'wait', steps: [{ action: 'x.a' }], temp: { ms: 1000, undo: [] } })
  W.handle(gift('g4', { gift: 'Jet' })); W.handle(gift('g5', { gift: 'Pop' })); take()
  W.set({ id: 'other', on: false, trigger: { type: 'gift', gift: 'Pop' }, busy: 'wait', steps: [{ action: 'x.b' }] }); advance(1000)
  ok(take() === '' && W.history().some(h => /removed or switched off/.test(h.why)), 'a flow switched off while waiting does not run')
  // a button press waits too, and stopping everything empties the wait list
  W.set({ id: 'byhand', trigger: { type: 'manual' }, busy: 'wait', steps: [{ action: 'x.c' }] })
  W.handle(gift('h1', { gift: 'Jet' })); take(); ok(W.fire('byhand').queued === true && take() === '', 'a test press while something is on waits its turn as well')
  W.stopAll(); ok(!W.status().queued.length && W.status().temp === null, 'stopping everything empties the wait list')
  // check: what the editor's preview asks; nothing is saved
  const before = W.list().length; ok(W.check({ id: 'try', trigger: { type: 'follow' }, steps: [{ action: 'x.a' }] }).id === 'try' && W.list().length === before && !W.get('try'), 'check gives the cleaned rule and saves nothing')
  e = ''; try { W.check({ id: 'try', trigger: { type: 'follow' }, steps: [{ action: 'x.danger' }] }) } catch (x) { e = x.message } ok(/button/.test(e), 'check gives the same plain reason a save would')
}
// more POST ops (the catalog) go through the same origin and key check, and their errors keep their code
{
  const Z = makeFlow({ actions: A, now: () => t, later, clear, can: () => on })
  const post = (body, opts) => new Promise(res => {
    const rq = { method: 'POST', headers: {}, on(ev, fn) { if (ev === 'data') setTimeout(() => fn(JSON.stringify(body)), 0); if (ev === 'end') setTimeout(fn, 1) } }
    Z.route({ pathname: '/api/flow' }, rq, { writeHead(c) { this.code = c }, end(b) { res({ code: this.code, body: JSON.parse(b) }) } }, {}, opts)
  })
  const ops = { hello: j => ({ ok: true, said: j.x }), shut: () => { const er = new Error('off'); er.code = 403; throw er } }
  let a = await post({ op: 'hello', x: 1 }, { okOrigin: () => true, ops }); ok(a.code === 200 && a.body.said === 1, 'an extra op answers')
  a = await post({ op: 'hello' }, { okOrigin: () => false, token: () => 'k', ops }); ok(a.code === 403 && a.body.why === 'wrong key', 'an extra op from a page that is not LiveLobbi, without the key, is refused')
  a = await post({ op: 'shut' }, { okOrigin: () => true, ops }); ok(a.code === 403 && a.body.why === 'off', 'an extra op error keeps its code')
  a = await post({ op: 'toString' }, { okOrigin: () => true, ops }); ok(a.code === 400, 'only the extra op names given count (not built-in object names)')
}
// ---- a battle result starts a rule (FLOW-BATTLE-1) ----
{
  const out2 = [], A2 = makeActions({ send: () => {}, now: () => t }); for (const n of ['won', 'lost', 'any']) A2.register('y.' + n, { name: n, cooldown: 0 }, () => { out2.push(n) })
  const F2 = makeFlow({ actions: A2, now: () => t, later, clear }), take2 = () => out2.splice(0).join(',')
  ok(F2.set({ id: 'bw', trigger: { type: 'battle', result: 'win' }, steps: [{ action: 'y.won' }] }).trigger.result === 'win', 'a rule can start when a battle is won')
  ok(F2.set({ id: 'bl', trigger: { type: 'battle', result: 'lose' }, steps: [{ action: 'y.lost' }] }).trigger.result === 'lose' && F2.set({ id: 'ba', trigger: { type: 'battle', result: 'any' }, steps: [{ action: 'y.any' }] }).trigger.result === 'any', 'or lost, or however it ends')
  ok(F2.set({ id: 'bx', trigger: { type: 'battle', result: 'banana' }, steps: [{ action: 'y.won' }] }).trigger.result === 'win', 'an unknown result is saved as "win"'); F2.remove('bx')
  const end = (id, mine, theirs, me = true) => F2.tap({ type: 'battleEnd', battleId: id, results: [{ userId: '1', handle: 'milo', me, result: mine, score: 10 }, { userId: '2', handle: 'rival', me: false, result: theirs, score: 5 }] })
  ok(end('b1', 'win', 'lose').ran.sort().join() === 'ba,bw' && take2() === 'won,any', 'the creator wins: the win rule and the any rule run, not the lose rule')
  ok(end('b1', 'win', 'lose').duplicate === true && take2() === '', 'the same battle reported twice runs once')
  ok(end('b2', 'lose', 'win').ran.sort().join() === 'ba,bl' && take2() === 'lost,any', 'the creator loses: the lose rule runs')
  ok(end('b3', 'draw', 'draw').ran.join() === 'ba' && take2() === 'any', 'a draw: only the any rule')
  ok(end('b4', 'win', 'lose', false) === null && take2() === '', 'if the Bridge could not tell which side is the creator, nothing runs (no guessing)')
  ok(end('b5', 'unknown', 'unknown') === null && take2() === '', 'an unknown result runs nothing')
  ok(F2.tap({ type: 'battle', result: 'win' }) === null && take2() === '', 'an overlay cannot fake a battle result by sending the trigger\'s own name')
  // viewer conditions do not block a battle rule
  F2.set({ id: 'bw', trigger: { type: 'battle', result: 'win' }, when: { role: 'mod', users: ['someone'] }, steps: [{ action: 'y.won' }] }); F2.remove('ba'); F2.remove('bl')
  ok(end('b6', 'win', 'lose').ran.join() === 'bw' && take2() === 'won', 'a battle rule is not held back by "who can set it off"')
  F2.stopAll()
}
T.done && T.done()
