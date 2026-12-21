// Guided Setup engine (setup.mjs): adaptive questions, plans that differ by creator profile, apply through stand-ins for the
// systems that own each setting, restore points, Undo, and what it must never touch. No network, no real Bridge.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { makeSetup, makePlan, cleanAnswers, questionsFor, presentFor, PRESENT, MOMENTS } from '../setup.mjs'
const T = tally('setup'), ok = T.ok

// ---- questions adapt ----
const ids = (a, ctx) => questionsFor(a, ctx).map(q => q.id).join()
ok(!ids({ kinds: ['battle'] }).includes('battles'), 'a battle creator is not asked whether they battle')
ok(ids({ kinds: ['gamenight'] }).includes('battles'), 'a Game Night host is asked whether they battle too')
ok(!ids({ kinds: ['gamenight'] }).includes('style') && ids({ kinds: ['social', 'gamenight'] }).includes('style'), '"what carries your stream" is asked only of a mix of social and games')
ok(!ids({}, { calibrated: true }).includes('calibrate') && ids({}, { calibrated: false }).includes('calibrate'), 'marking the screen is offered only when it was never done')
ok(cleanAnswers({ kinds: ['nope'], auto: 'x', look: 'y' }).kinds.join() === 'social' && cleanAnswers({}).auto === 'some', 'unknown answers fall back to safe defaults')

// ---- the three profiles get genuinely different setups ----
const P = a => makePlan(a), keys = p => p.items.map(i => i.id)
const bat = P({ kinds: ['battle'], auto: 'some', extras: ['alerts', 'gifts', 'voice'], look: 'bold' })
const gn = P({ kinds: ['gamenight'], battles: 'never', auto: 'lots', extras: ['alerts', 'gifts', 'voice'], look: 'royal' })
const soc = P({ kinds: ['social'], battles: 'never', auto: 'some', extras: ['alerts', 'gifts'], look: 'cute', record: 'off' })
ok(keys(bat).includes('set.battle') && keys(bat).includes('flow.battle-win') && keys(bat).includes('flow.battle-punish') && !keys(bat).includes('set.games'), 'Battle creator: a Battle layout set, auto battle win, a gift spins the punishment wheel')
ok(keys(gn).includes('set.games') && keys(gn).includes('flow.chat-game') && keys(gn).includes('flow.gift-next') && !keys(gn).some(k => /battle/.test(k)), 'Game Night host (no battles): Game Night set, !trivia from chat, a gift moves the night on, nothing about battles')
ok(keys(soc).includes('set.social') && keys(soc).includes('flow.sub-celebrate') && keys(soc).includes('flow.gift-wheel') && !keys(soc).includes('flow.gift-moment'), 'Social creator: Hang out set, sub celebration, a gift spins the wheel; recording off adds no clip flow')
ok(bat.prefs.present === 'regular' && gn.prefs.present === 'automated' && soc.prefs.present === 'compact', 'presentation differs: Battle regular, Game Night automated, Social compact')
ok(bat.prefs.theme === 'inferno' && gn.prefs.theme === 'gold' && soc.prefs.theme === 'blush', 'the look picks the theme')
ok(keys(bat).filter(k => k.startsWith('voice.')).length >= 3 && keys(bat).includes('voice.spin-punishment-wheel') && !keys(soc).some(k => k.startsWith('voice.')), 'voice commands only when wanted, and they fit the profile')
const combo = P({ kinds: ['battle', 'gamenight', 'social'], style: 'mix', auto: 'some', extras: ['alerts'] })
ok(['set.battle', 'set.games', 'set.social'].every(k => keys(combo).includes(k)) && new Set(keys(combo)).size === keys(combo).length, 'all three together: each brings its part, nothing twice')
ok(P({ kinds: ['battle'], auto: 'little', extras: [] }).items.every(i => i.op !== 'flow' || i.id === 'flow.gift-moment'), '"only what I press": no flow starts things by itself (only the clip saver, which records)')
ok(presentFor('immersive') === PRESENT.automated && MOMENTS.every(m => Array.isArray(PRESENT.compact[m])), 'immersive is reserved and behaves as automated; every mode covers every moment')
ok(P({ kinds: ['battle'], extras: ['gifts'] }).items.every(i => !/sign|plan|member|purchase|key|password/i.test(i.op)), 'no step touches sign-in, memberships, purchases or keys')

// ---- apply and undo through stand-ins ----
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llsetup-'))
const W = { flows: new Map([['mine', { id: 'mine' }]]), voice: new Map([['c0', { name: 'my own' }]]), sets: new Map([['s0', { name: 'My set' }]]), layout: { mode: 'regular', calibrated: true }, test: { level: 'calm', every: 9 } }
let n = 0
const deps = {
  flow: { fromTemplate: (t, a) => { if (t === 'gift-next') throw new Error('Game Night is not on for this account'); const id = t + '-' + (++n); W.flows.set(id, { t, a }); return { id } }, remove: id => W.flows.delete(id) },
  voice: { add: c => { const id = 'v' + (++n); W.voice.set(id, c); return { ok: true, id } }, del: id => W.voice.delete(id) },
  layout: { get: () => ({ ...W.layout }), set: p => { Object.assign(W.layout, p) } },
  sets: { save: j => { const id = 'S' + (++n); W.sets.set(id, j); return { ok: true, id } }, del: id => W.sets.delete(id) },
  test: { config: () => ({ ...W.test }), configure: j => { W.test = { ...j } } }
}
let S = makeSetup({ HOME, deps })
const ans = { kinds: ['gamenight', 'social'], style: 'mix', battles: 'never', auto: 'lots', extras: ['alerts', 'gifts', 'voice'], look: 'royal', record: 'highlights' }
const r = await S.apply(ans)
ok(r.ok && r.done.length > 8 && r.skipped.length === 1 && r.skipped[0].id === 'flow.gift-next' && /not on/.test(r.skipped[0].why), 'apply: every step through its owner; one that is not on is skipped and says why (' + r.done.length + ' done)')
ok(W.flows.size === 1 + r.done.filter(d => d.startsWith('flow.')).length && W.flows.has('mine'), 'flows are added next to the creator\'s own, which stays')
ok(W.voice.has('c0') && W.sets.has('s0') && W.sets.size === 3 && W.layout.mode === 'automated' && W.test.level === 'busy' && W.test.every === 9, 'own commands and sets stay; layout mode and Test level set; other Test settings kept')
ok(S.state().prefs.theme === 'gold' && S.state().prefs.present === 'automated' && S.state().prefs.favorites.includes('gamenight'), 'prefs hold theme, presentation and favorites for other pages')
// a fresh start of the Bridge reads the restore point back
S = makeSetup({ HOME, deps })
ok(S.state().points.length === 1 && !S.state().points[0].undone, 'the restore point survives a restart')
const u = await S.undo()
ok(u.ok && !u.errors.length && W.flows.size === 1 && W.flows.has('mine') && W.voice.size === 1 && W.sets.size === 1 && W.layout.mode === 'regular' && W.test.level === 'calm', 'Undo: everything setup added is gone, everything it changed is back, the creator\'s own things stay')
ok(!S.state().prefs.theme && (await S.undo()).ok === false, 'prefs are back too, and a second Undo has nothing to undo')
// the creator deleted one of setup's flows by hand before Undo: Undo still finishes
await S.apply({ kinds: ['battle'], extras: ['alerts'] }); const mine = [...W.flows.keys()].find(k => k !== 'mine'); W.flows.delete(mine)
ok((await S.undo()).ok && W.flows.size === 1, 'something already removed by hand does not stop Undo')
// only the ticked items
const r3 = await S.apply({ kinds: ['social'], extras: ['alerts'] }, ['set.social', 'theme'])
ok(r3.done.join() === 'theme,set.social' && W.flows.size === 1, 'only the items left ticked in the preview are applied')
await S.undo()
// keeps the last 5 restore points
for (let i = 0; i < 7; i++) await S.apply({ kinds: ['social'] }, ['theme'])
ok(S.state().points.length === 5, 'the last 5 restore points are kept')
fs.rmSync(HOME, { recursive: true, force: true })
const { fail } = T.done(); process.exit(fail ? 1 : 0)
