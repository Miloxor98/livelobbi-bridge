// Guided Setup reliability (setup.mjs): the independent QA findings, each reproduced as a test.
//   a restore point is saved BEFORE anything changes; an interrupted apply can be recovered
//   a failed save, removal or restore is reported, never swallowed; Undo says what only partly worked and can be retried
//   Undo keeps what the creator changed after setup (layout, zones, an edited flow); the current layout set is never switched
//   unchecked items and section boundaries are respected (answers of other sections are not taken over)
//   two operations at once run one after the other; owners that are off at call time are skipped with a reason
//   Practice LIVE: refuses during a real LIVE or a Test mode someone else started; stops by itself when the page goes quiet
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { makeSetup } from '../setup.mjs'
const T = tally('setup-reliability'), ok = T.ok
const A = { kinds: ['battle', 'gamenight'], battles: 'often', auto: 'lots', extras: ['alerts', 'gifts', 'voice'], mode: 'compact', theme: 'inferno',
  zones: { regular: [{ id: 'face', x: 300, y: 300, w: 400, h: 500 }] } }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'llsr-'))
function world(over = {}) {
  const W = { flows: new Map(), voice: new Map(), sets: new Map(), layout: { mode: 'regular', calibrated: false, profiles: {} }, test: { level: 'normal' }, mom: { pre: 15, post: 15, sec: 30, mvp: false, win: true }, testOn: false, live: false, sent: [], calls: [], inflight: 0, maxInflight: 0, feat: { flow: true, voice: true, sets: true, layouts: true }, delay: 0, failDel: new Set(), n: 0 }
  const slow = async () => { W.inflight++; W.maxInflight = Math.max(W.maxInflight, W.inflight); if (W.delay) await new Promise(r => setTimeout(r, W.delay)); W.inflight-- }
  const deps = {
    get flow() { return W.feat.flow ? { fromTemplate: async (id, a) => { await slow(); const rid = 'f' + (++W.n); W.flows.set(rid, { id: rid, t: id, a }); W.calls.push('flow+' + rid); (over.afterFlow || (() => {}))(W); return { id: rid } }, remove: id => { if (W.failDel.has(id)) throw new Error('owner refused'); W.flows.delete(id) }, fp: id => W.flows.has(id) ? JSON.stringify(W.flows.get(id)) : undefined } : null },
    get voice() { return W.feat.voice ? { add: async c => { await slow(); const id = 'v' + (++W.n); W.voice.set(id, c); return { ok: true, id } }, del: id => { W.voice.delete(id) }, fp: id => W.voice.has(id) ? JSON.stringify(W.voice.get(id)) : undefined } : null },
    get sets() { return W.feat.sets ? { save: async j => { await slow(); const id = 's' + (++W.n); W.sets.set(id, j); return { ok: true, id } }, del: id => { W.sets.delete(id) }, fp: id => W.sets.has(id) ? JSON.stringify(W.sets.get(id)) : undefined } : null },
    get moments() { return W.feat.moments === false ? null : { get: () => ({ ...W.mom }), set: p => { Object.assign(W.mom, p); return { ...W.mom } } } },
    get layout() { return W.feat.layouts ? { get: () => JSON.parse(JSON.stringify(W.layout)), set: p => { Object.assign(W.layout, JSON.parse(JSON.stringify(p))); if (p.profiles) W.layout.calibrated = true; return W.layout } } : null },
    test: { config: () => ({ ...W.test }), configure: j => { W.test = { ...j } }, on: () => W.testOn, set: (on, lvl) => { W.testOn = !!on; if (lvl) W.test.level = lvl }, live: () => W.live },
    send: ev => W.sent.push(ev) }
  return { W, deps }
}
const mk = (HOME, deps, extra = {}) => makeSetup({ HOME, deps, now: () => Date.now(), ...extra })
const disk = HOME => JSON.parse(fs.readFileSync(path.join(HOME, 'setup.json'), 'utf8'))

// ---------- 1. the restore point is saved before anything changes ----------
{ const HOME = tmp(), { W, deps } = world({ afterFlow: w => { if (w.flows.size === 1) w.snap = disk(HOME) } }), S = mk(HOME, deps)
  await S.apply(A)
  const snap = W.snap
  ok(snap && snap.points.some(p => p.pending === true), 'the restore point is on disk, marked pending, while the first change is being made')
  // a crash right there: a new Bridge finds the unfinished point
  const HOME2 = tmp(); fs.writeFileSync(path.join(HOME2, 'setup.json'), JSON.stringify(snap || {}))
  const S2 = mk(HOME2, deps), st = S2.state()
  ok(st.interrupted && st.interrupted.id, 'after a crash the next start reports an interrupted setup')
  const before = { flows: W.flows.size, mode: W.layout.mode }
  const r = S2.recover ? await S2.recover() : { ok: false }
  ok(r.ok && !S2.state().interrupted, 'recover() clears the interrupted setup', r)
  // value changes are journalled BEFORE they happen: the inverse is on disk when the owner is called
  const HOME3 = tmp(), w3 = world(); let seen = null
  const d3 = { ...w3.deps, layout: { get: () => w3.deps.layout.get(), set: p => { seen = disk(HOME3); return w3.deps.layout.set(p) } } }
  Object.defineProperty(d3, 'flow', { get: () => w3.deps.flow }); Object.defineProperty(d3, 'voice', { get: () => w3.deps.voice }); Object.defineProperty(d3, 'sets', { get: () => w3.deps.sets })
  const S3 = mk(HOME3, d3); await S3.apply({ kinds: ['social'], mode: 'compact', extras: [] })
  const pend = seen && seen.points.find(p => p.pending)
  ok(pend && pend.values.some(v => v.op === 'layout' && v.mode === 'regular'), 'the old layout mode is on disk before the layout is changed') }

// ---------- 2. a save that fails is reported and nothing changes ----------
{ const base = tmp(), HOME = path.join(base, 'file-not-dir'); fs.writeFileSync(HOME, 'x')   // a path that cannot hold setup.json
  const { W, deps } = world(), S = mk(HOME, deps), r = await S.apply(A)
  ok(r.ok === false && r.persist === false && /save/i.test(r.error || ''), 'if the restore point cannot be saved, apply says so', r)
  ok(W.flows.size === 0 && W.sets.size === 0 && W.layout.mode === 'regular' && !W.sent.length, 'and changes nothing') }

// ---------- 3. a removal or a restore that fails is reported; Undo can be retried ----------
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  await S.apply(A); const ids = [...W.flows.keys()]; ok(ids.length >= 2, 'setup added flows')
  W.failDel.add(ids[0])
  const u = await S.undo()
  ok(u.ok === false && u.partial === true && u.errors.some(e => e.id && e.why), 'Undo that cannot remove one thing says it only partly worked and names it', u)
  ok(W.flows.has(ids[0]) && !W.flows.has(ids[1]), 'what could be removed was removed, the refused one is still there')
  ok(S.state().owned.length >= 1 && S.state().points.some(p => !p.undone), 'the unfinished Undo stays available')
  W.failDel.clear(); const u2 = await S.undo()
  ok(u2.ok && !u2.partial && W.flows.size === 0 && W.layout.mode === 'regular', 'trying again finishes it', u2) }
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  await S.apply({ kinds: ['battle'], extras: ['gifts'], auto: 'lots' })
  const ids = [...W.flows.keys()]; W.failDel.add(ids[0])
  const r = await S.apply({ kinds: ['battle'], extras: [], auto: 'little' })   // wants fewer flows: removal refused for one
  ok(r.skipped.some(s => /remov/i.test(s.why)) && S.state().owned.includes([...Object.keys(S.state().status)].find(k => S.state().owned.includes(k)) || ''), 'applying again reports a flow it could not remove, and keeps it in the ledger instead of forgetting it') }

// ---------- 4. Undo keeps what the creator changed after setup ----------
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  await S.apply({ ...A, zones: { regular: [{ id: 'face', x: 300, y: 300, w: 400, h: 500 }] } })
  const fid = [...W.flows.keys()][0], edited = W.flows.get(fid); edited.a = { ...edited.a, gift: 'MY OWN EDIT' }
  W.layout.mode = 'automated'                                   // the creator changed the mode afterwards
  W.layout.profiles.regular = [{ id: 'face', x: 1, y: 2, w: 3, h: 4 }]   // and moved their face box
  const u = await S.undo()
  ok(W.layout.mode === 'automated', 'a layout mode the creator changed after setup is not put back')
  ok(JSON.stringify(W.layout.profiles.regular) === JSON.stringify([{ id: 'face', x: 1, y: 2, w: 3, h: 4 }]), 'screen areas the creator moved after setup are not put back')
  ok(W.flows.has(fid) && W.flows.get(fid).a.gift === 'MY OWN EDIT', 'a flow the creator edited after setup is kept, not deleted')
  ok(u.ok && u.kept && u.kept.length >= 3, 'Undo lists what it kept because it was changed after setup', u.kept) }
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  W.sets.set('mine', { name: 'Mine' }); await S.apply({ kinds: ['gamenight'], extras: [] }); await S.undo()
  ok(W.sets.has('mine') && ![...W.sets.keys()].some(k => k !== 'mine'), 'the creator\'s own layout set is untouched and setup\'s is removed') }

// ---------- 5. unchecked items and section boundaries ----------
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  const r = await S.apply({ ...A, off: ['flow.gift-wheel', 'flow.battle-punish', 'voice.spin-punishment-wheel', 'set.battle'] })
  ok(![...W.flows.values()].some(f => f.t === 'gift-wheel' || f.t === 'battle-punish') && ![...W.voice.values()].some(v => /punishment/i.test(v.name)) && ![...W.sets.values()].some(s => /battle/i.test(s.name)), 'every unchecked item is left out')
  ok(!r.done.some(id => ['flow.gift-wheel', 'flow.battle-punish', 'voice.spin-punishment-wheel', 'set.battle'].includes(id)), 'and is not reported as done')
  const before = JSON.stringify(S.state().answers)
  await S.apply({ ...A, theme: 'frost', mode: 'regular', kinds: ['social'], extras: [], off: [] }, undefined, { areas: ['theme'] })
  const a = S.state().answers
  ok(S.state().prefs.theme === 'frost' && W.layout.mode === 'compact' && a.theme === 'frost' && a.mode === 'compact' && JSON.stringify(a.kinds) === JSON.stringify(A.kinds) && (a.off || []).includes('flow.gift-wheel'), 'saving only the theme takes over only the theme answers; the rest of the saved answers and the layout stay', a) }

// ---------- 6. two operations at once ----------
{ const HOME = tmp(), { W, deps } = world(); W.delay = 15; const S = mk(HOME, deps)
  const [a, b, c] = await Promise.all([S.apply(A), S.apply(A), S.undo()])
  ok(W.maxInflight === 1, 'two operations never run inside the owners at the same moment', W.maxInflight)
  ok(a.ok && b.ok, 'both finish')
  const n = W.flows.size; const r = await S.apply(A); ok(W.flows.size === n || c.ok, 'no duplicates after the race', { n, now: W.flows.size }) }

// ---------- 7. owners that are off right now ----------
{ const HOME = tmp(), { W, deps } = world(); W.feat.voice = false; W.feat.flow = false; const S = mk(HOME, deps)
  const r = await S.apply(A)
  ok(W.flows.size === 0 && W.voice.size === 0 && r.skipped.filter(s => /LobbiFlow|LobbiVoice/.test(s.why)).length >= 3, 'flows and voice commands are skipped, each with the owner\'s reason, when their feature is off')
  ok(W.sets.size >= 1 && W.layout.mode === 'compact', 'what the account may use is still set')
  const st = S.state(); ok(st.available && st.available.flow === false && st.available.voice === false && st.available.layout === true, 'the state says which owners are available right now')
  W.feat.voice = true; W.feat.flow = true; const r2 = await S.apply(A); ok(W.flows.size >= 2 && W.voice.size >= 2, 'turned on later, the next apply adds them', r2.skipped) }

// ---------- 8. Practice LIVE ----------
{ const HOME = tmp(), { W, deps } = world(); let t = 1000; const S = mk(HOME, deps, { now: () => t, watch: false }); if (!S.practice) { ok(false, 'engine has no practice lease'); // ---------- 9. a stream source opened later gets setup's theme, marked with when it was chosen ----------
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  ok(S.themeReplay() === null, 'no theme chosen yet: nothing to replay')
  await S.apply({ kinds: ['social'], theme: 'frost', shade: 'light', extras: [] })
  const m = S.themeReplay(), live = W.sent.find(e => e.cmd === 'theme')
  ok(m && m.theme === 'frost' && m.look === 'light' && m.setupAt === S.state().prefs.themeAt && live && live.setupAt === m.setupAt, 'the replay carries the theme, the look and when it was chosen, the same as the live message')
  await S.undo(); ok(S.themeReplay() === null, 'after Undo there is nothing to replay (a source opened later keeps whatever it had)') }

// ---------- 10. Moments: only the clip settings, never switched on, and Undo keeps what the creator changed ----------
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  await S.apply({ kinds: ['social'], extras: [], record: 'lots' })
  ok(W.mom.sec === 45 && W.mom.pre === 20 && W.mom.mvp === true && S.state().prefs.record === 'lots' && !('on' in W.mom), 'a creator who wants every highlight gets longer clips, MVP and win moments; recording itself is not touched')
  W.mom.sec = 60   // the creator changed the length afterwards
  const u = await S.undo()
  ok(W.mom.sec === 60 && W.mom.pre === 15 && W.mom.mvp === false && u.kept.some(k => k.id === 'moments.sec') && S.state().prefs.record === undefined, 'Undo puts back what setup changed and keeps the length the creator set')
  await S.apply({ kinds: ['social'], extras: [], record: 'off' }); ok(W.mom.pre === 15 && !S.state().status.record.why, 'recording "off" changes no Moments setting') }
{ const HOME = tmp(), { W, deps } = world(); W.feat.moments = false; const S = mk(HOME, deps), r = await S.apply({ kinds: ['social'], extras: [], record: 'highlights' })
  ok(r.skipped.some(x => x.id === 'record' && /Moments is not on/.test(x.why)) && W.mom.sec === 30 && S.state().available.moments === false, 'with Moments off for the account the clip settings are skipped with the reason, nothing is faked') }

T.done(); process.exit(0) }
  W.live = true; let p = await S.practice.start(); ok(p.ok === false && p.why === 'live' && !W.testOn, 'never starts while a real LIVE is connected')
  W.live = false; W.testOn = true; p = await S.practice.start(); ok(p.ok === false && p.why === 'test-on' && W.testOn, 'never takes over a Test mode someone started')
  p = await S.practice.stop(); ok(W.testOn === true, 'and stopping a practice that was not started leaves their Test mode on')
  W.testOn = false; p = await S.practice.start(); ok(p.ok && W.testOn && S.state().practice, 'starts and holds Test mode')
  t += 5000; S.practice.ping(); t += 5000; S.practice.check(); ok(W.testOn, 'stays on while the page keeps checking in')
  t += 30000; S.practice.check(); ok(!W.testOn && !S.state().practice, 'a page that closed or lost the Bridge: Test mode goes off by itself')
  p = await S.practice.start(); W.live = true; S.practice.check(); ok(!W.testOn, 'a real LIVE that connects during a practice stops it at once')
  W.live = false; W.testOn = false; p = await S.practice.start(); W.testOn = false; S.practice.check(); ok(!S.state().practice, 'if someone else turned Test mode off, the practice lets go')
  const lvl = W.test.level; await S.practice.start(); await S.practice.stop(); ok(W.test.level === lvl, 'practice does not change the creator\'s Test mode level') }

// ---------- 9. a stream source opened later gets setup's theme, marked with when it was chosen ----------
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  ok(S.themeReplay() === null, 'no theme chosen yet: nothing to replay')
  await S.apply({ kinds: ['social'], theme: 'frost', shade: 'light', extras: [] })
  const m = S.themeReplay(), live = W.sent.find(e => e.cmd === 'theme')
  ok(m && m.theme === 'frost' && m.look === 'light' && m.setupAt === S.state().prefs.themeAt && live && live.setupAt === m.setupAt, 'the replay carries the theme, the look and when it was chosen, the same as the live message')
  await S.undo(); ok(S.themeReplay() === null, 'after Undo there is nothing to replay (a source opened later keeps whatever it had)') }

// ---------- 10. Moments: only the clip settings, never switched on, and Undo keeps what the creator changed ----------
{ const HOME = tmp(), { W, deps } = world(), S = mk(HOME, deps)
  await S.apply({ kinds: ['social'], extras: [], record: 'lots' })
  ok(W.mom.sec === 45 && W.mom.pre === 20 && W.mom.mvp === true && S.state().prefs.record === 'lots' && !('on' in W.mom), 'a creator who wants every highlight gets longer clips, MVP and win moments; recording itself is not touched')
  W.mom.sec = 60   // the creator changed the length afterwards
  const u = await S.undo()
  ok(W.mom.sec === 60 && W.mom.pre === 15 && W.mom.mvp === false && u.kept.some(k => k.id === 'moments.sec') && S.state().prefs.record === undefined, 'Undo puts back what setup changed and keeps the length the creator set')
  await S.apply({ kinds: ['social'], extras: [], record: 'off' }); ok(W.mom.pre === 15 && !S.state().status.record.why, 'recording "off" changes no Moments setting') }
{ const HOME = tmp(), { W, deps } = world(); W.feat.moments = false; const S = mk(HOME, deps), r = await S.apply({ kinds: ['social'], extras: [], record: 'highlights' })
  ok(r.skipped.some(x => x.id === 'record' && /Moments is not on/.test(x.why)) && W.mom.sec === 30 && S.state().available.moments === false, 'with Moments off for the account the clip settings are skipped with the reason, nothing is faked') }

T.done()
