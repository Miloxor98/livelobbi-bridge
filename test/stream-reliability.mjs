// Stream reliability (REL-3 to REL-6, REL-9), from the independent review of 2026-12-21: one gift never sets off two
// automations, "next game" moves Game Night (not Trivia), a punishment gift only counts in a battle, a combo that pauses and
// goes on starts a flow once, and Practice LIVE puts the stream back. Real engines, a clock moved by hand, no network.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { makeActions, registerMain } from '../actions.mjs'
import * as FL from '../flow.mjs'
import { makeCatalog } from '../flowcat.mjs'
import { makeGiftCombos } from '../gifts.mjs'
import * as SU from '../setup.mjs'
const T = tally('stream-reliability'), ok = (c, m, x) => { T.ok(c, m); if (!c && x !== undefined) console.log('     ', JSON.stringify(x).slice(0, 400)) }
const { makeFlow } = FL, { makePlan, makeSetup } = SU

let t = 1e6; const q = []; let tid = 0
const later = (fn, ms) => { const h = ++tid; q.push({ h, at: t + ms, fn }); return h }, clear = h => { const i = q.findIndex(x => x.h === h); if (i >= 0) q.splice(i, 1) }
const advance = ms => { const end = t + ms; for (;;) { q.sort((a, b) => a.at - b.at); const n = q[0]; if (!n || n.at > end) break; q.shift(); t = Math.max(t, n.at); n.fn() } t = end }
let onAir = null; const out = []
const A = makeActions({ send: () => {}, now: () => t }); registerMain(A, ev => out.push(ev), { onAir: () => onAir, now: () => t, later })
for (const id of ['es.flash', 'moment.save', 'fx.random']) A.register(id, { name: id, cooldown: 0 }, () => { out.push({ type: id }) })
for (let n = 1; n <= 9; n++) A.register('set.' + n, { name: 'Layout set ' + n }, () => {})
const MO = FL.makeMoment ? FL.makeMoment({ onAir: () => onAir, now: () => t }) : { see() {}, now: () => ({}) }
const F = makeFlow({ actions: A, now: () => t, later, clear, context: () => MO.now() }), K = makeCatalog({ actions: A, flow: F })
const ev = e => { MO.see(e); return F.tap(e) }
const gift = (name, count = 1, more = {}) => ev({ type: 'gift', user: { handle: 'ann' }, gift: name, coinsEach: 1000, count, coins: 1000 * count, ...more })
const spins = () => out.splice(0).filter(e => e.type === 'bt' && e.cmd === 'spinWheel').length
const wipe = () => { F.stopAll(); for (const r of F.list()) F.remove(r.id); out.length = 0; advance(20000); out.length = 0 }

// ---------- the mixed setup from the review: Battle creator and Game Night host, lots of help, gifts ----------
const MIX = { kinds: ['battle', 'gamenight'], auto: 'lots', extras: ['gifts', 'alerts', 'voice'], record: 'off' }
const P = makePlan(MIX), flowOf = (p, id) => p.items.find(i => i.id === id), named = p => p.items.filter(i => i.op === 'flow' && i.on && i.args.answers.gift).map(i => i.args.answers.gift.toLowerCase())
ok(new Set(named(P)).size === named(P).length && named(P).length === 2, 'REL-3: with every kind of automation on, no two share a gift', named(P))
for (const kinds of [['battle'], ['gamenight'], ['social'], ['battle', 'social'], ['gamenight', 'social'], ['battle', 'gamenight', 'social']]) for (const battles of ['never', 'sometimes']) {
  const n = named(makePlan({ ...MIX, kinds, battles })); if (new Set(n).size !== n.length) ok(false, 'REL-3: ' + kinds.join('+') + ' shares a gift', n) }
for (const i of P.items.filter(i => i.op === 'flow')) K.ops.fromTemplate({ id: i.template, answers: i.args.answers })
{ onAir = { game: 'gamenight', extra: [] }
  const nx = flowOf(P, 'flow.gift-next'); gift(nx.args.answers.gift); const got = out.splice(0)
  ok(got.some(e => e.type === 'gn' && e.cmd === 'nextGame') && !got.some(e => e.type === 'tq'), 'REL-4: the gift that "moves Game Night on" tells Game Night to go to its next game, and leaves Trivia alone', got)
  ok(/next game/i.test(K.ops.fromTemplate({ id: 'gift-next', answers: nx.args.answers, preview: true }).summary) && nx.detail.includes(nx.args.answers.gift), 'and its card and its rule name the real gift and the real action')
  onAir = { game: 'trivia', extra: [] }; advance(20000); gift(nx.args.answers.gift); ok(!out.splice(0).some(e => e.type === 'gn'), 'with Game Night not on stream it does nothing')
  ok(F.history().some(h => /Game Night is not on stream/.test(h.why)), 'and the history says why')
  onAir = null; advance(20000); gift(nx.args.answers.gift); ok(out.splice(0).some(e => e.type === 'gn'), 'a source that never reported what is on does not block it') }

// ---------- battle only ----------
{ onAir = null; advance(60000); out.length = 0
  gift('Galaxy'); ok(spins() === 0 && F.history().some(h => /no battle right now/.test(h.why)), 'REL-5: a Galaxy with no battle on spins nothing, and the history says why')
  ev({ type: 'battleStart', battleId: 'b1', anchors: [] }); gift('Galaxy'); ok(spins() === 1, 'the same gift during a battle spins the punishment wheel once')
  advance(20000); ev({ type: 'battleEnd', battleId: 'b1', results: [{ me: true, result: 'lose' }] }); advance(60000); gift('Galaxy'); ok(spins() === 1, 'a minute after the battle ended it still counts (that is when punishments happen)')
  ev({ type: 'battleScore', battleId: 'b1', hosts: [], end: 0 }); advance(200000); gift('Galaxy'); ok(spins() === 0, 'after 3 minutes it is over; a late score of the finished battle does not start it again')
  ev({ type: 'battleScore', battleId: 'b2', hosts: [], end: t + 100000 }); gift('Galaxy'); ok(spins() === 1, 'a Bridge opened in the middle of a battle knows from the score')
  advance(600000); gift('Galaxy'); ok(spins() === 0, 'a battle whose end never arrived is not on forever')
  const id = F.list().find(r => r.steps[0].action === 'tool.battle').id; F.fire(id); ok(spins() === 1, 'started by hand it always runs')
  advance(20000); wipe(); K.ops.fromTemplate({ id: 'battle-punish', answers: { gift: 'Galaxy', during: 'any' } }); gift('Galaxy'); ok(spins() === 1, '"Any time" spins without a battle')
  wipe(); F.set({ id: 'old', trigger: { type: 'gift', gift: 'Galaxy' }, steps: [{ action: 'tool.battle' }] }); gift('Galaxy'); ok(spins() === 1, 'a flow saved by an older version behaves as it did') }

// ---------- new subscribers ----------
{ wipe(); K.ops.fromTemplate({ id: 'sub-celebrate', answers: {} }); const n = () => out.splice(0).filter(e => e.type === 'es.flash').length, u = { id: '5', handle: 'sue' }
  F.tap({ type: 'banner', kind: 'sub', user: u, months: 1 }); ok(n() === 1, 'REL-11: a new subscriber starts the celebration (it never did)')
  F.tap({ type: 'join', act: 'subscribed', user: u }); F.tap({ type: 'banner', kind: 'sub', user: u }); ok(n() === 0, 'TikTok telling the same subscription three ways celebrates once')
  F.tap({ type: 'join', act: 'subscribed', user: { id: '6', handle: 'bo' } }); ok(n() === 1, 'a subscription told only by the member message counts')
  F.tap({ type: 'join', user: { id: '7', handle: 'al' } }); F.tap({ type: 'banner', kind: 'gradeEnter', user: { id: '7' } }); F.tap({ type: 'banner', kind: 'subGift', user: { id: '7' }, count: 5 }); ok(n() === 0, 'walking in, a level banner or gifting subscriptions is not a new subscriber')
  ok(!/name/.test(flowOf(makePlan({ kinds: ['social'] }), 'flow.sub-celebrate').detail), 'the card promises only what it does') }

// ---------- one combo, one start ----------
{ const run = (rule, steps) => { wipe(); F.set({ id: 'r', trigger: { type: 'gift', gift: 'Rose' }, busy: 'interrupt', steps: [{ action: 'es.flash' }], ...rule })
    const sent = [], C = makeGiftCombos({ send: e => { if (e.type === 'gift') { sent.push(e); F.tap(e) } }, now: () => t, later, clear })
    for (const [n, ms, end] of steps) { C.take({ giftDetails: { type: 1 }, repeatCount: n, repeatEnd: end ? 1 : 0 }, { user: { handle: 'ann', id: '1' }, giftId: 1, gift: 'Rose', coinsEach: 1 }); advance(ms) }
    advance(5000); return { n: out.splice(0).filter(e => e.type === 'es.flash').length, total: sent.reduce((a, g) => a + g.count, 0), coins: sent.reduce((a, g) => a + g.coins, 0), sent } }
  let r = run({}, [[1, 100], [10, 4000], [11, 100], [30, 100, true]])
  ok(r.total === 30 && r.coins === 30 && r.n === 1, 'REL-6: a combo of 10 that pauses and goes on to 30 counts 30 and starts the flow once', r)
  ok(r.sent.length === 2 && r.sent[1].cont && r.sent[1].cont.before === 10 && r.sent[1].cont.of === r.sent[0].combo && !r.sent[0].cont, 'the second part says which combo it belongs to')
  r = run({}, [[4, 4000], [9, 4000], [12, 100, true]]); ok(r.total === 12 && r.n === 1, 'two pauses: still one start', r)
  r = run({ when: { minCount: 5 } }, [[3, 4000], [7, 100, true]]); ok(r.n === 1, '5 needed: 3, a pause, then up to 7 starts it (the whole combo counts)', r)
  r = run({ when: { minCoins: 20 } }, [[10, 4000], [30, 100, true]]); ok(r.n === 1, '20 coins needed: reached only by the whole combo, starts once', r)
  r = run({ when: { minCount: 5 } }, [[2, 4000], [4, 100, true]]); ok(r.n === 0, 'never enough: never starts', r)
  r = run({}, [[3, 100, true], [1, 100], [2, 100, true]]); ok(r.n === 2, 'two separate combos are two starts', r) }

// ---------- setup and conflicts the creator makes ----------
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'llrel-'))
const world = own => { const W = { flows: new Map(own ? [['own', own]] : []), sent: [], n: 0, testOn: false, live: false, settled: 0, on: { game: 'scoreboard', extra: ['battle'], always: { essentials: true }, cleared: false }, layout: { mode: 'regular', profiles: {} } }
  W.deps = { flow: { fromTemplate: (tpl, a) => { const id = tpl + '-' + (++W.n); W.flows.set(id, { t: tpl, gift: a.gift || '' }); return { id } }, remove: id => W.flows.delete(id), list: () => [...W.flows].map(([id, f]) => ({ id, name: f.name || f.t, on: f.on !== false, gift: f.gift })), settle: () => { W.settled++ } },
    sets: { save: () => ({ ok: true, id: 's' + (++W.n) }), del: () => {} }, layout: { get: () => ({ ...W.layout }), set: p => Object.assign(W.layout, p) },
    test: { config: () => ({ level: 'normal' }), configure: () => {}, on: () => W.testOn, set: v => { W.testOn = v }, live: () => W.live }, stream: { get: () => W.on && JSON.parse(JSON.stringify(W.on)) },
    send: e => { W.sent.push(e); if (W.on && !W.stuck && e.type === 'livesrc') { if (e.cmd === 'game') W.on.game = e.game; if (e.cmd === 'layers') { W.on.extra = e.extra; Object.assign(W.on.always, e.always || {}) } if (e.cmd === 'clear') W.on.cleared = e.on } } }
  return W }
{ const W = world(), S = makeSetup({ HOME: tmp(), deps: W.deps, watch: false }), A1 = { ...MIX, extras: ['gifts'], custom: { 'flow.gift-next': { gift: 'galaxy' } } }
  const p = S.plan(A1); ok(p.conflicts && p.conflicts.length === 1 && p.conflicts[0].id === 'flow.gift-next' && /already sets off/.test(p.conflicts[0].why), 'REL-3: picking a gift that is already used is named before anything is set, whatever the capitals', p.conflicts)
  const r = await S.apply(A1), galaxy = [...W.flows.values()].filter(f => /^galaxy$/i.test(f.gift))
  ok(galaxy.length === 1 && galaxy[0].t === 'battle-punish' && r.skipped.some(s => s.id === 'flow.gift-next' && /different gift/.test(s.why)), 'setup never puts both on: the second is left out, with the reason', { galaxy, skipped: r.skipped })
  const r2 = await S.apply({ ...A1, custom: { 'flow.gift-next': { gift: 'Corgi' } } }); ok(r2.done.includes('flow.gift-next') && [...W.flows.values()].some(f => f.gift === 'Corgi'), 'with its own gift it is set')
  await S.apply(A1); ok(![...W.flows.values()].some(f => f.gift === 'Corgi') && [...W.flows.values()].filter(f => /galaxy/i.test(f.gift)).length === 1, 'changed back to a used gift, the earlier version goes away too') 
  ok(S.plan({ ...A1, off: ['flow.battle-punish'] }).conflicts.length === 0, 'with the first one switched off there is no conflict') }
{ const W = world({ name: 'My Galaxy thing', gift: 'Galaxy' }), S = makeSetup({ HOME: tmp(), deps: W.deps, watch: false }), r = await S.apply({ ...MIX, extras: ['gifts'] })
  ok(r.skipped.some(s => s.id === 'flow.battle-punish' && /your own flow "My Galaxy thing"/.test(s.why)) && W.flows.has('own') && r.done.includes('flow.gift-next'), 'a gift the creator already uses in a flow of their own is left to that flow', r.skipped)
  const r2 = await S.apply({ ...MIX, extras: ['gifts'] }); ok(r2.done.includes('flow.gift-next'), 'running it again does not see setup\'s own flows as the creator\'s') }

// ---------- Practice LIVE puts the stream back ----------
{ const W = world(), S = makeSetup({ HOME: tmp(), deps: W.deps, watch: false }), was = JSON.stringify(W.on)
  await S.practice.start({ settleMs: 20 }); W.on.game = 'wheel'; W.on.extra = ['battle', 'fx']; W.on.cleared = true
  const r = await S.practice.stop(); ok(r.stream === 'restored' && JSON.stringify(W.on) === was && W.settled === 1 && !W.testOn && !r.left.length, 'REL-9: the game, the layers and the cleared screen are back, and what practice started has ended', { r, on: W.on })
  W.sent.length = 0; await S.practice.start({ settleMs: 20 }); const r2 = await S.practice.stop(); ok(r2.stream === 'same' && !W.sent.filter(e => e.cmd !== 'hello').length, 'nothing changed: nothing is sent to the stream')
  await S.practice.start({ settleMs: 20 }); W.on.game = 'wheel'; W.stuck = true; W.layout.mode = 'compact'; const r3 = await S.practice.stop(); W.stuck = false
  ok(r3.stream === 'different' && r3.left.includes('the game on stream') && r3.left.includes('the layout mode'), 'a stream that does not go back is reported by name, never called fine', r3)
  W.on.game = 'scoreboard'; W.on = null; await S.practice.start({ settleMs: 20 }); ok((await S.practice.stop()).stream === 'unknown', 'no stream source has reported: it says so')
  W.on = { game: 'scoreboard', extra: [], always: {}, cleared: false, at: 1 }; ok((await S.practice.start({ settleMs: 24 })).source === false && (await S.practice.stop()).stream === 'unknown', 'REL-12: a source that was closed since its last report counts as not open'); ok((W.on.at = undefined, (await S.practice.start({ settleMs: 24 })).source === true), 'one that answers is open'); await S.practice.stop()
  W.on = { game: 'scoreboard', extra: [], always: {}, cleared: false }; await S.practice.start({ settleMs: 20 }); W.on.game = 'trivia'; W.live = true; W.sent.length = 0; S.practice.check(); await new Promise(r => setTimeout(r, 120))
  ok(!W.testOn && W.on.game === 'trivia' && !W.sent.filter(e => e.cmd !== 'hello').length, 'a real LIVE that connects: practice ends and the stream is left as the creator has it') }

// ---------- Battle Tools: setup may change what setup wrote, never what the creator changed ----------
{ const { makeBattleTools } = await import('../battletools.mjs'), { makeSync } = await import('../sync.mjs'), HOME = tmp(), SYNC = makeSync({ HOME: HOME + '-s' }), BT = makeBattleTools({ HOME, sync: SYNC, who: () => 'milo' }), K = 'llbt_milo:opts', v = () => SYNC.get(K).v
  SYNC.put(K, { theme: 'gold' }, 5); const W = world(), HS = tmp(); W.deps.battle = BT; let S = makeSetup({ HOME: HS, deps: W.deps, watch: false })
  const set = b => S.apply({ kinds: ['battle'], extras: [], battle: b }, null, { areas: ['battle'] })
  await set({ mvp: 'every' }); await set({ mvp: 'winDraw' }); ok(v().mvpOn === 'winDraw', 'REL-7: a second change in setup is saved', v())
  S = makeSetup({ HOME: HS, deps: W.deps, watch: false }); await set({ mvp: 'every' }); ok(v().mvpOn === 'every', 'also after the Bridge restarts')
  await S.undo(); await S.undo(); ok(v().mvpOn === 'every' && v().theme === 'gold', 'two Undos go back to the first change', v()); await S.undo(); ok(v().mvpOn === 'win', 'and a third to how it was')
  await set({ mvp: 'every' }); SYNC.put(K, { ...v(), mvpOn: 'winDraw' }, Date.now() + 5); const r = await set({ mvp: 'win' }); ok(v().mvpOn === 'winDraw' && r.kept.some(k => /mvpOn/.test(k.why)), 'what the creator changed by hand in Battle Tools is still kept', r.kept) }
T.done()
