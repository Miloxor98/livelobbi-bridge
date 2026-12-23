// Guided Setup engine (setup.mjs): adaptive questions, plans that differ by creator profile, apply through stand-ins for the
// systems that own each setting, restore points, Undo, and what it must never touch. No network, no real Bridge.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { makeSetup, makePlan, cleanAnswers, questionsFor, LV_TEMPLATES } from '../setup.mjs'
import * as SETUP_ALL from '../setup.mjs'
import { SITE } from './pg.mjs'
const T = tally('setup'), ok = T.ok

// ---- questions adapt ----
const ids = (a, ctx) => questionsFor(a, ctx).map(q => q.id).join()
ok(!ids({ kinds: ['battle'] }).includes('battles'), 'a battle creator is not asked whether they battle')
ok(ids({ kinds: ['gamenight'] }).includes('battles'), 'a Game Night host is asked whether they battle too')
ok(!ids({ kinds: ['gamenight'] }).includes('style') && ids({ kinds: ['social', 'gamenight'] }).includes('style'), '"what carries your stream" is asked only of a mix of social and games')
ok(!/look|calibrate/.test(ids({})), 'the look and the screen are not questions: they are sections with live previews')
ok(cleanAnswers({ kinds: ['nope'], auto: 'x', look: 'y' }).kinds.join() === 'social' && cleanAnswers({}).auto === 'some', 'unknown answers fall back to safe defaults')
ok(cleanAnswers({ theme: 'frost', shade: 'light' }).theme === 'frost' && cleanAnswers({ theme: '../x' }).theme === 'pearl' && cleanAnswers({ look: 'royal' }).theme === 'gold' && cleanAnswers({ kinds: ['battle'] }).theme === 'inferno', 'the theme is the creator\'s pick from the showroom; a bad id falls back; the old four looks still map')
{ const c = cleanAnswers({ zones: { regular: [{ id: 'face', x: -50, y: 10, w: 5000, h: 300 }, { id: 'face', x: 1, y: 1, w: 50, h: 50 }, { id: 'evil', x: 0, y: 0, w: 100, h: 100 }], battle: 'x' }, guide: { rects: [{ x: 10, y: 10, w: 100, h: 100, name: 'Me' }, null], regions: { game: { x: 40, y: 900, w: 800, h: 300 }, bogus: { x: 0, y: 0, w: 9, h: 9 } } }, custom: { 'flow.gift-wheel': { gift: 'Rose', every: 30, evil: { a: 1 } }, '../x': { a: 1 } }, lobbiview: 'nope' })
  ok(c.zones.regular.length === 1 && c.zones.regular[0].x === 0 && c.zones.regular[0].w === 1080 && !c.zones.battle && c.guide.rects.length === 1 && Object.keys(c.guide.regions).join() === 'game' && JSON.stringify(c.custom) === '{"flow.gift-wheel":{"gift":"Rose","every":30}}' && c.lobbiview === 'community', 'zones, the guide and custom settings from the page are cut to safe shapes') }

// ---- the three profiles get genuinely different setups ----
const P = a => makePlan(a), keys = p => p.items.map(i => i.id)
const bat = P({ kinds: ['battle'], auto: 'some', extras: ['alerts', 'gifts', 'voice'] })
const gn = P({ kinds: ['gamenight'], battles: 'never', auto: 'lots', extras: ['alerts', 'gifts', 'voice'], theme: 'gold' })
const soc = P({ kinds: ['social'], battles: 'never', auto: 'some', extras: ['alerts', 'gifts'], theme: 'blush', record: 'off' })
ok(keys(bat).includes('set.battle') && keys(bat).includes('flow.battle-win') && keys(bat).includes('flow.battle-punish') && !keys(bat).includes('set.games'), 'Battle creator: a Battle layout set, auto battle win, a gift spins the punishment wheel')
ok(keys(gn).includes('set.games') && keys(gn).includes('flow.chat-game') && keys(gn).includes('flow.gift-next') && !keys(gn).some(k => /battle/.test(k)), 'Game Night host (no battles): Game Night set, !trivia from chat, a gift moves the night on, nothing about battles')
ok(keys(soc).includes('set.social') && keys(soc).includes('flow.sub-celebrate') && keys(soc).includes('flow.gift-wheel') && !keys(soc).includes('flow.gift-moment'), 'Social creator: Hang out set, sub celebration, a gift spins the wheel; recording off adds no clip flow')
ok(bat.prefs.present === 'regular' && gn.prefs.present === 'automated' && soc.prefs.present === 'compact', 'presentation differs: Battle regular, Game Night automated, Social compact')
ok(bat.prefs.theme === 'inferno' && gn.prefs.theme === 'gold' && soc.prefs.theme === 'blush', 'the look picks the theme')
ok(keys(bat).filter(k => k.startsWith('voice.')).length >= 3 && keys(bat).includes('voice.spin-punishment-wheel') && !keys(soc).some(k => k.startsWith('voice.')), 'voice commands only when wanted, and they fit the profile')
const combo = P({ kinds: ['battle', 'gamenight', 'social'], style: 'mix', auto: 'some', extras: ['alerts'] })
ok(['set.battle', 'set.games', 'set.social'].every(k => keys(combo).includes(k)) && new Set(keys(combo)).size === keys(combo).length, 'all three together: each brings its part, nothing twice')
ok(P({ kinds: ['battle'], auto: 'little', extras: [] }).items.every(i => i.op !== 'flow' || i.id === 'flow.gift-moment'), '"only what I press": no flow starts things by itself (only the clip saver, which records)')
{ const names = Object.values(LV_TEMPLATES).map(t => t[1]), lv = fs.readFileSync(path.join(SITE, 'lobbiview/lobbiview.js'), 'utf8')
  ok(names.length === 6 && new Set(names).size === 6 && names.every(n => n && lv.includes("'" + n + "': () => ws2(")), 'six LobbiView choices open six different ready-made workspaces, each one real (REL-B)', names) }
ok(!('PRESENT' in SETUP_ALL) && !('PRIORITY' in SETUP_ALL), 'the Bridge keeps no copy of what shows when: the site\'s layout engine is the one table')
ok(P({ kinds: ['battle'], extras: ['gifts'] }).items.every(i => !/sign|plan|member|purchase|key|password/i.test(i.op)), 'no step touches sign-in, memberships, purchases or keys')

// the creator's own choices in the sections win over the defaults
{ const c = P({ kinds: ['social'], extras: ['gifts'], mode: 'regular', custom: { 'flow.gift-wheel': { gift: 'Rose', secs: 45 } }, lobbiview: 'minimal', off: ['flow.gift-moment'] }), w = c.items.find(i => i.id === 'flow.gift-wheel')
  ok(c.mode === 'regular' && w.args.answers.gift === 'Rose' && w.args.answers.secs === 45 && w.args.answers.back === 'before' && w.try.gift === 'Rose', 'a layout mode picked in the preview wins; a flow keeps the creator\'s gift and timing, and its practice test sends that gift')
  ok(c.items.find(i => i.id === 'lobbiview').args.lobbiviewWs === LV_TEMPLATES.minimal[1] && c.items.find(i => i.id === 'flow.gift-moment').on === false, 'LobbiView template chosen; an item switched off stays listed but off') }
ok(!keys(P({ kinds: ['social'] })).includes('zones') && keys(P({ kinds: ['social'], zones: { regular: [{ id: 'face', x: 300, y: 300, w: 400, h: 500 }] }, guide: { rects: [], regions: { game: { x: 40, y: 900, w: 800, h: 300 } } } })).filter(k => k === 'zones' || k === 'guide').length === 2, 'the screen is part of the plan only when the creator marked it')

// ---- apply, the ledger and undo through stand-ins ----
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llsetup-'))
const W = { mom: { pre: 15, post: 15, sec: 30, mvp: false, win: true }, flows: new Map([['mine', { id: 'mine' }]]), voice: new Map([['c0', { name: 'my own' }]]), sets: new Map([['s0', { name: 'My set' }]]), layout: { mode: 'regular', calibrated: true, profiles: { regular: [{ id: 'face', x: 1, y: 1, w: 100, h: 100 }], battle: [] } }, test: { level: 'calm', every: 9 }, sent: [] }
let n = 0
const deps = {
  flow: { fromTemplate: (t, a) => { if (t === 'gift-next') throw new Error('Game Night is not on for this account'); const id = t + '-' + (++n); W.flows.set(id, { t, a }); return { id } }, remove: id => W.flows.delete(id) },
  voice: { add: c => { const id = 'v' + (++n); W.voice.set(id, c); return { ok: true, id } }, del: id => W.voice.delete(id) },
  layout: { get: () => JSON.parse(JSON.stringify(W.layout)), set: p => { if (p.mode) W.layout.mode = p.mode; if (p.profiles) Object.assign(W.layout.profiles, p.profiles) } },
  sets: { save: j => { const id = 'S' + (++n); W.sets.set(id, j); return { ok: true, id } }, del: id => W.sets.delete(id) },
  moments: { get: () => ({ ...W.mom }), set: p => { Object.assign(W.mom, p); return { ...W.mom } } },
  test: { config: () => ({ ...W.test }), configure: j => { W.test = { ...j } } },
  send: ev => W.sent.push(ev)
}
let S = makeSetup({ HOME, deps })
const ans = { kinds: ['gamenight', 'social'], style: 'mix', battles: 'never', auto: 'lots', extras: ['alerts', 'gifts', 'voice'], theme: 'gold', record: 'highlights', zones: { regular: [{ id: 'face', x: 300, y: 300, w: 400, h: 500 }, { id: 'input', x: 0, y: 1820, w: 1080, h: 100 }] }, guide: { rects: [{ x: 300, y: 300, w: 400, h: 500, name: 'My face' }], regions: { game: { x: 40, y: 930, w: 800, h: 320 } } } }
const r = await S.apply(ans)
ok(r.ok && r.done.length > 10 && r.skipped.length === 1 && r.skipped[0].id === 'flow.gift-next' && /not on/.test(r.skipped[0].why), 'apply: every step through its owner; one that is not on is skipped and says why (' + r.done.length + ' done)')
const nf = r.done.filter(d => d.startsWith('flow.')).length
ok(W.flows.size === 1 + nf && W.flows.has('mine'), 'flows are added next to the creator\'s own, which stays')
ok(W.voice.has('c0') && W.sets.has('s0') && W.sets.size === 3 && W.layout.mode === 'automated' && W.test.level === 'busy' && W.test.every === 9, 'own commands and sets stay; layout mode and Test level set; other Test settings kept')
ok(W.sent.some(e => e.type === 'livesrc' && e.cmd === 'theme' && e.theme === 'gold' && e.look === 'dark'), 'the theme is sent to the one LiveLobbi source, which themes every tool')
ok(W.layout.profiles.regular.length === 2 && W.layout.profiles.regular[1].id === 'input' && W.sent.filter(e => e.type === 'llguide').length === 1 && W.sent.find(e => e.type === 'llguide').regions.game.w === 800 && S.state().prefs.guide.rects.length === 1, 'the marked zones go to Layouts, and the guide is kept and told to every tool')
ok(S.state().prefs.theme === 'gold' && S.state().prefs.present === 'automated' && S.state().prefs.favorites.includes('trivia') && ['Game Night View', 'Battle View'].includes(S.state().prefs.lobbiviewWs), 'prefs hold theme, presentation, favorites and the LobbiView workspace for other pages')
ok(S.state().status['flow.gift-next'].ok === false && S.state().status['flow.gift-wheel'].ok === true && S.state().status.theme.ok === true, 'the state says what really happened to each item (done, or not and why)')
// running setup again does not double anything (the ledger): unchanged items are left alone, a changed one is replaced
const before = [...W.flows.keys()].join()
const r2 = await S.apply({ ...ans, custom: { 'flow.gift-wheel': { gift: 'Rose' } } })
ok(W.flows.size === 1 + nf && W.sets.size === 3 && W.voice.size === 1 + r.done.filter(d => d.startsWith('voice.')).length, 'running setup again adds nothing twice')
ok([...W.flows.values()].filter(f => f.t === 'gift-wheel').length === 1 && [...W.flows.values()].find(f => f.t === 'gift-wheel').a.gift === 'Rose' && [...W.flows.keys()].filter(k => before.split(',').includes(k)).length === nf, 'the changed flow was replaced by its new version; the unchanged ones were not touched')
// an item switched off later is removed (only setup's own)
await S.apply({ ...ans, custom: { 'flow.gift-wheel': { gift: 'Rose' } }, off: ['flow.gift-wheel', 'set.social'] })
ok(![...W.flows.values()].some(f => f.t === 'gift-wheel') && W.sets.size === 2 && W.flows.has('mine') && W.sets.has('s0'), 'switching an item off removes setup\'s own flow and set, never the creator\'s')
ok((await S.undo()).ok && [...W.flows.values()].some(f => f.t === 'gift-wheel' && f.a.gift === 'Rose') && W.sets.size === 3, 'Undo of that brings the removed flow and set back')
// one section only: change the layout mode without touching the rest
const flowsNow = [...W.flows.keys()].join()
const r4 = await S.apply({ ...ans, custom: { 'flow.gift-wheel': { gift: 'Rose' } }, mode: 'compact' }, null, { areas: ['layout'] })
ok(r4.done.join() === 'layout.mode' && W.layout.mode === 'compact' && [...W.flows.keys()].join() === flowsNow && S.state().prefs.present === 'compact', 'one section alone: only the layout mode changes')
ok((await S.undo()).ok && W.layout.mode === 'automated', 'and its Undo puts just that back')
// a fresh start of the Bridge reads the ledger and restore points back
S = makeSetup({ HOME, deps })
ok(S.state().points.filter(p => !p.undone).length === 2 && S.state().owned.length >= nf, 'restore points and the ledger survive a restart')
await S.undo(); const u = await S.undo()
ok(u.ok && !u.errors.length && W.flows.size === 1 && W.flows.has('mine') && W.voice.size === 1 && W.sets.size === 1 && W.layout.mode === 'regular' && W.test.level === 'calm' && W.layout.profiles.regular.length === 1 && W.layout.profiles.regular[0].w === 100, 'Undo of everything: what setup added is gone, values and the marked zones are back, the creator\'s own things stay', [W.flows.size, W.voice.size, W.sets.size, W.layout.mode])
ok(!S.state().prefs.theme && (g => g && !g.rects.length && !Object.keys(g.regions).length && g.at > 0)(S.state().prefs.guide) && W.sent.filter(e => e.type === 'llguide').pop().rects.length === 0 && S.state().answers === null && (await S.undo()).ok === false, 'prefs are back and the guide is empty and dated (every tool and the Control Center take it over), and another Undo has nothing to undo')
// the creator deleted one of setup's flows by hand before Undo: Undo still finishes
await S.apply({ kinds: ['battle'], extras: ['alerts'] }); const mine = [...W.flows.keys()].find(k => k !== 'mine'); W.flows.delete(mine)
ok((await S.undo()).ok && W.flows.size === 1, 'something already removed by hand does not stop Undo')
// only the ticked items
const r3 = await S.apply({ kinds: ['social'], extras: ['alerts'] }, ['set.social', 'theme'])
ok(r3.done.join() === 'theme,set.social' && W.flows.size === 1, 'only the items left ticked in the preview are applied')
await S.undo()
// keeps the last 5 restore points
for (let i = 0; i < 7; i++) await S.apply({ kinds: ['social'], theme: 't' + i }, ['theme'])
ok(S.state().points.length === 5, 'the last 5 restore points are kept')
fs.rmSync(HOME, { recursive: true, force: true })
const { fail } = T.done(); process.exit(fail ? 1 : 0)
