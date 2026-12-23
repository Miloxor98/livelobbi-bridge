// Battle Tools settings owner (battletools.mjs): defaults match the overlay, customized settings are kept, an overlay that has never
// saved to the Bridge (older browser source) is not overwritten, Undo, and Guided Setup apply/undo through it. No network.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { SITE } from './pg.mjs'
import { makeSync } from '../sync.mjs'
import { makeBattleTools, DEFAULTS, FIELDS, cleanField } from '../battletools.mjs'
import { makeSetup, makePlan, cleanAnswers } from '../setup.mjs'
const T = tally('battletools'), ok = T.ok

// the owner's defaults are the overlay's own
{ const html = fs.readFileSync(SITE + 'play/battle/index.html', 'utf8'), m = html.match(/defaults: (\{.*\}),\n  nat:/)
  const page = m ? new Function('return ' + m[1])() : {}
  for (const f of FIELDS) ok(JSON.stringify(page[f]) === JSON.stringify(DEFAULTS[f]), 'default of ' + f + ' matches the overlay') }
ok(cleanField('wheelSecs', 500) === 60 && cleanField('wheelSecs', 'x') === undefined && cleanField('mvpOn', 'nope') === undefined && cleanField('wheel', 'yes') === undefined, 'values are checked and limited')
ok(cleanField('punish', ['a', ' ', 'b']) === 'a\nb' && cleanField('punish', []) === undefined, 'the punishment list is trimmed and never empty')

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llbt-')); let t = 1000
const SY = makeSync({ HOME, now: () => ++t }), BT = makeBattleTools({ HOME, sync: SY, who: () => 'milo', now: () => ++t })
const K = 'llbt_milo:opts'
// 1. nothing saved yet (an overlay that never reached the Bridge): the wish waits, the store key is NOT created from defaults
let r = BT.set({ mvpOn: 'every', wheelOn: 'win' })
ok(r.ok && r.pending && !SY.get(K), 'no overlay has saved: the wish waits and nothing is created from defaults')
ok(BT.get().pending.length === 2, 'the waiting settings are listed')
// the older source saves ITS settings (with something customized: the wheel time and its own list)
SY.put(K, { theme: 'inferno', wheelSecs: 20, punish: 'Only this one', mvpOn: 'win', mvpAlert: true, wheel: true, wheelOn: 'lose' }, ++t)
BT.arrived(K)
let v = SY.get(K).v
ok(v.mvpOn === 'every' && v.wheelOn === 'win', 'the waiting settings land on top once the overlay saved')
ok(v.wheelSecs === 20 && v.punish === 'Only this one' && v.theme === 'inferno', 'what the older source held (theme, wheel time, its own list) is untouched')
ok(BT.get().pending.length === 0, 'nothing is left waiting')
// 2. a customized setting is kept, a default one is changed; undo puts back only what was written
const w0 = BT.set({ punish: 'New list', wheelSecs: 30, snipeSecs: 45 })
v = SY.get(K).v
ok(w0.kept.map(k => k.field).sort().join() === 'punish,wheelSecs' && v.punish === 'Only this one' && v.wheelSecs === 20, 'settings the creator customized are kept')
ok(v.snipeSecs === 45 && w0.wrote.snipeSecs[1] === 45, 'a setting still at its default is changed')
const w1 = BT.set({ wheel: false }, { force: true }); ok(SY.get(K).v.wheel === false, 'force changes even a customized setting')
let u = BT.restore(Object.assign({}, w0.wrote, w1.wrote)); v = SY.get(K).v
ok(v.snipeSecs === 30 || v.snipeSecs === undefined || v.snipeSecs === DEFAULTS.snipeSecs, 'undo puts back the changed default')
ok(v.wheel === true && v.punish === 'Only this one', 'undo puts back the forced one and leaves the kept one')
BT.set({ snipeSecs: 50 }); const w2 = BT.set({ mvpOn: 'winDraw' }); SY.put(K, Object.assign({}, SY.get(K).v, { mvpOn: 'win' }), ++t)
const w3 = BT.set({ topN: 1 }); SY.put(K, Object.assign({}, SY.get(K).v, { snipeSecs: 90 }), ++t)
u = BT.restore({ snipeSecs: [50, 60] }); ok(u.kept.length === 1 && SY.get(K).v.snipeSecs === 90, 'a setting the creator changed after setup is not put back')
ok(!BT.set({ mvpOn: 'bogus', nope: 1 }).wrote.mvpOn && !('nope' in (BT.set({ nope: 1 }).wrote)), 'unknown or bad values are ignored')

// 3. Guided Setup through the owner
const H2 = fs.mkdtempSync(path.join(os.tmpdir(), 'llbt2-')), SY2 = makeSync({ HOME: H2, now: () => ++t }), BT2 = makeBattleTools({ HOME: H2, sync: SY2, who: () => 'milo', now: () => ++t })
SY2.put(K, { mvpOn: 'win', mvpAlert: true, wheel: true, wheelOn: 'lose', wheelSecs: 12, punish: DEFAULTS.punish, snipeAlert: true, snipeSecs: 30, theme: 'gold' }, ++t)
const sent = [], S = makeSetup({ HOME: H2, deps: { battle: BT2, send: e => sent.push(e), sets: { save: () => ({ ok: true, id: 's' }), del: () => {} } } })
const ans = { kinds: ['battle'], battle: { mvp: 'every', wheel: 'win', snipe: false, punish: ['Dance', 'Sing'] }, extras: [] }
const plan = makePlan(ans), bi = plan.items.filter(i => i.area === 'battle')
ok(bi.length === 3 && bi.every(i => i.op === 'battle'), 'the plan has an MVP, a wheel and a snipe item')
ok(makePlan({ kinds: ['battle'] }).items.every(i => i.area !== 'battle') && cleanAnswers({ battle: 'x' }).battle === undefined, 'no choice, no Battle Tools change')
const res = await S.apply(ans, undefined, { areas: ['battle'] })
v = SY2.get(K).v
ok(res.ok && v.mvpOn === 'every' && v.wheelOn === 'win' && v.snipeAlert === false && v.punish === 'Dance\nSing' && v.theme === 'gold', 'Guided Setup writes through the owner and leaves other settings')
const un = await S.undo(res.point)
v = SY2.get(K).v
ok(un.ok && v.mvpOn === 'win' && v.wheelOn === 'lose' && v.snipeAlert === true && v.punish === DEFAULTS.punish, 'Undo puts every Battle Tools setting back')
// customized settings survive setup
SY2.put(K, Object.assign({}, SY2.get(K).v, { punish: 'Mine only' }), ++t)
const res2 = await S.apply({ kinds: ['battle'], battle: { punish: ['Dance'] }, extras: [] }, undefined, { areas: ['battle'] })
ok(res2.ok && SY2.get(K).v.punish === 'Mine only' && res2.kept.some(k => /punish/.test(k.why)), 'a punishment list you wrote yourself is kept and reported')
for (const h of [HOME, H2]) fs.rmSync(h, { recursive: true, force: true })
const { fail } = T.done(); process.exit(fail ? 1 : 0)
