// Guided Setup (dev only, feature 'setup'): a few questions, then one plan that configures the existing systems together,
// a restore point, and Undo. It owns NO settings of its own except its answers, the restore points and "prefs" (the
// presentation profile, theme, favorites and recommended games other pages read). Everything else is changed through the
// systems that already own it, never by writing their files:
//   LobbiFlow rules        FLOWCAT.ops.fromTemplate / FLOW.remove        (flowcat.mjs, flow.mjs)
//   LobbiVoice commands    VOICE.command({ op: 'add' | 'del' })          (voice.mjs)
//   Layouts (safe zones)   LAYOUT.get / LAYOUT.set({ mode })              (layout.mjs; the zones themselves are marked by the creator)
//   Layout sets            LIVE.sets.save / LIVE.sets.del                 (live.mjs: favorites, what goes on stream)
//   Test Mode              TM.config / TM.configure / TM.set              (testmode.mjs: the simulated LIVE demo)
//   Moments (recording)    through the 'A big gift saves a Moment' flow; the preference itself is kept in prefs.record
//   Safe-zone guide        prefs.guide + the 'llguide' message every tool already follows (site assets/layoutguide.js);
//                          the Control Center's editor (assets/cc-guide.js) adopts a newer guide from here
//   LobbiView workspace    prefs.lobbiview (LobbiView is a browser page: the setup page seeds it, see QA/GUIDED_SETUP.md)
// Contract (see QA/GUIDED_SETUP.md in the site repo):
//   answers  cleanAnswers(raw)        what the creator said; only questions that change the plan are asked (QUESTIONS[].show)
//   plan     makePlan(answers, ctx)   { items: [{ id, area, title, detail, op, args }], prefs } built from PROFILES, merged
//   apply    S.apply(answers, only?, { areas? })   every item through its owner. Setup keeps a LEDGER of what it owns
//                                     (owned[item id] = { item, inv }): running it again REPLACES its own flow, command or
//                                     layout set instead of adding a second one, and an item no longer wanted is removed.
//                                     areas=['flows'] applies one section only (refine later without redoing the rest).
//   undo     S.undo(id?)              puts back exactly what that apply changed: what it added goes, what it replaced or
//                                     removed comes back, changed values return. Anything already gone is skipped.
// What it never touches: sign-in, memberships, purchases, private links, credentials, the creator's own flows, commands and
// sets (it only ADDS its own, tagged, and Undo removes only those), and settings of areas the answers do not touch.
import fs from 'fs'
import path from 'path'
import { writeAtomic } from './safefile.mjs'

// ---------- the questions ----------
// show(a): asked only when the answer can change the plan. opts: [value, label, hint]. The look (theme), the screen
// (camera and safe zones), the layout mode, the automations and LobbiView are not questions: they are their own sections
// of the setup page, with live previews, and arrive in the answers as theme, shade, zones, guide, mode, custom, lobbiview.
export const QUESTIONS = [
  { id: 'kinds', t: 'What kind of streamer are you?', help: 'Pick one or more.', multi: true, opts: [['battle', 'Battle creator', 'I do TikTok battles and want my score, MVPs and punishments on screen'], ['gamenight', 'Game Night host', 'My viewers play games with me in chat'], ['social', 'Social and community', 'I talk, hang out and celebrate my viewers']] },
  { id: 'battles', t: 'Do you do TikTok battles too?', show: a => !a.kinds.includes('battle'), opts: [['often', 'Often'], ['sometimes', 'Sometimes'], ['never', 'Never']] },
  { id: 'style', t: 'What carries your stream most?', show: a => a.kinds.includes('social') && (a.kinds.includes('gamenight') || a.kinds.includes('battle')), opts: [['games', 'Games and battles'], ['talk', 'Talking with chat'], ['mix', 'An even mix']] },
  { id: 'auto', t: 'How much should LiveLobbi do by itself?', opts: [['little', 'Only what I press', 'Nothing starts by itself'], ['some', 'A little help', 'Thank-yous and celebrations start by themselves'], ['lots', 'Run the show', 'Gifts and chat start games and effects too']] },
  { id: 'extras', t: 'What do you want on?', multi: true, opts: [['alerts', 'Gift and follow alerts'], ['gifts', 'Gifts that start things', 'Viewers use gifts to spin wheels and start games'], ['voice', 'Voice commands', 'Say "Lobbi, play trivia"']] },
  { id: 'record', t: 'Should LiveLobbi save your best moments?', opts: [['off', 'No'], ['highlights', 'Big moments only'], ['lots', 'Every highlight']] }
]
const LEGACY_LOOK = { bold: 'inferno', royal: 'gold', clean: 'pearl', cute: 'blush' }
// LobbiView workspace templates -> the ready-made workspace LobbiView already has ('' = its plain default)
export const LV_TEMPLATES = { battle: ['Battle monitoring', 'Battle View'], gamenight: ['Game Night', 'All-in-One View'], community: ['Community and conversation', 'Community View'], minimal: ['Minimal', 'Chat View'], full: ['Comprehensive', 'All-in-One View'], scratch: ['Start from scratch', ''] }
const MODES = ['regular', 'compact', 'automated']
const ZONE_IDS = ['face', 'top', 'right', 'bottom', 'opp', 'input', 'keep1', 'keep2', 'keep3'], SPOTS = ['game', 'titles', 'leaderboards', 'alerts']
const box = (z, name) => { const n = v => Math.round(Number(v)); if (!z || ![z.x, z.y, z.w, z.h].every(v => Number.isFinite(Number(v)))) return null
  const x = Math.max(0, Math.min(1040, n(z.x))), y = Math.max(0, Math.min(1880, n(z.y))); return Object.assign({ x, y, w: Math.max(40, Math.min(1080 - x, n(z.w))), h: Math.max(40, Math.min(1920 - y, n(z.h))) }, name ? { name } : {}) }
const prim = v => typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' ? v : typeof v === 'string' ? v.slice(0, 80) : undefined

export function cleanAnswers(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}, pick = (id, v, d) => { const q = QUESTIONS.find(x => x.id === id); return q.opts.some(o => o[0] === v) ? v : d }
  const kinds = [...new Set((Array.isArray(r.kinds) ? r.kinds : []).filter(k => ['battle', 'gamenight', 'social'].includes(k)))]
  const a = { v: 2, kinds: kinds.length ? kinds : ['social'] }
  a.battles = a.kinds.includes('battle') ? 'often' : pick('battles', r.battles, 'never')
  a.style = a.kinds.length === 1 ? (a.kinds[0] === 'social' ? 'talk' : 'games') : QUESTIONS[2].show(a) ? pick('style', r.style, 'mix') : 'games'
  a.auto = pick('auto', r.auto, 'some')
  a.extras = [...new Set((Array.isArray(r.extras) ? r.extras : ['alerts']).filter(x => ['alerts', 'gifts', 'voice'].includes(x)))]
  a.record = pick('record', r.record, 'highlights')
  // the sections with previews
  a.theme = /^[a-z0-9][a-z0-9-]{1,30}$/.test(String(r.theme || '')) ? String(r.theme) : LEGACY_LOOK[r.look] || (a.kinds.includes('battle') ? 'inferno' : a.kinds.includes('gamenight') ? 'red' : 'pearl')
  a.shade = r.shade === 'light' ? 'light' : 'dark'
  a.mode = MODES.includes(r.mode) ? r.mode : ''
  a.lobbiview = Object.prototype.hasOwnProperty.call(LV_TEMPLATES, r.lobbiview) ? r.lobbiview : a.kinds.includes('battle') ? 'battle' : a.kinds.includes('gamenight') ? 'gamenight' : 'community'
  // the screen as the creator marked it: protected zones per profile (layout.mjs ids), and the guide (keep-clear boxes and
  // preferred spots) every tool follows. Absent: that part of the setup is left exactly as it is.
  if (r.zones && typeof r.zones === 'object') { a.zones = {}; for (const k of ['regular', 'battle']) if (Array.isArray(r.zones[k])) { const seen = new Set(); a.zones[k] = r.zones[k].slice(0, 10).map(z => { const b = z && ZONE_IDS.includes(z.id) && !seen.has(z.id) && box(z); if (b) seen.add(z.id); return b ? { id: z.id, ...b } : null }).filter(Boolean) } }
  if (r.guide && typeof r.guide === 'object') { a.guide = { rects: (Array.isArray(r.guide.rects) ? r.guide.rects : []).slice(0, 8).map(z => box(z, String(z && z.name || 'Keep clear').slice(0, 24))).filter(Boolean), regions: {} }
    for (const k of SPOTS) { const b = box((r.guide.regions || {})[k]); if (b) a.guide.regions[k] = b } }
  // the creator's own settings for an item (a flow's gift, cooldown, what happens when busy ...), checked again by the owner
  a.custom = {}
  if (r.custom && typeof r.custom === 'object') for (const id of Object.keys(r.custom).slice(0, 40)) if (/^[a-z0-9.-]{3,40}$/.test(id) && r.custom[id] && typeof r.custom[id] === 'object') {
    const o = {}; for (const k of Object.keys(r.custom[id]).slice(0, 12)) { const v = prim(r.custom[id][k]); if (/^[a-zA-Z]{1,20}$/.test(k) && v !== undefined) o[k] = v } a.custom[id] = o }
  a.off = [...new Set((Array.isArray(r.off) ? r.off : []).filter(x => typeof x === 'string' && /^[a-z0-9.!-]{3,50}$/.test(x)))].slice(0, 60)
  return a
}
// the questions to show now, given the answers so far (adapts as they answer)
export const questionsFor = (raw, ctx = {}) => { const a = cleanAnswers(raw); return QUESTIONS.filter(q => !q.show || q.show(a, ctx)).map(({ show, ...q }) => q) }

// ---------- presentation profiles (shared contract; games adopt it through LL_PLACE.panels) ----------
// For each moment of a game, which panels show in each mode. 'immersive' is reserved (paused): it behaves as 'automated'.
// The site keeps the same table in assets/setup-stage.js (LLStage.PRESENT); test/setup.mjs compares the two.
export const MOMENTS = ['rules', 'playing', 'between', 'winner', 'idle']
export const PRESENT = {
  regular: { rules: ['board', 'rules', 'title'], playing: ['board', 'title', 'leaderboard', 'timer'], between: ['board', 'title', 'leaderboard'], winner: ['board', 'winner', 'leaderboard'], idle: ['board', 'title', 'leaderboard'] },
  compact: { rules: ['board', 'rules'], playing: ['board', 'timer'], between: ['leaderboard'], winner: ['winner'], idle: ['board'] },
  automated: { rules: ['rules', 'title'], playing: ['board', 'timer'], between: ['leaderboard'], winner: ['winner'], idle: [] }
}
// one moment, one big announcement: when two want the screen, the higher one wins and the other waits
export const PRIORITY = { winner: 5, battle: 4, alert: 3, rules: 2, leaderboard: 1 }
export const presentFor = mode => PRESENT[mode === 'immersive' ? 'automated' : mode] || PRESENT.regular

// ---------- the three profiles: what each brings ----------
const GAMES = { battle: ['battle', 'scoreboard', 'wheel'], gamenight: ['gamenight', 'trivia', 'hangon', 'wordrace', 'scramble', 'feud'], social: ['essentials', 'wheel', 'hottakes', 'likely', 'overlays'] }
export const AREAS = ['screen', 'theme', 'layout', 'games', 'sets', 'flows', 'voice', 'lobbiview', 'recording', 'demo']
export function makePlan(raw) {
  const a = cleanAnswers(raw), items = []
  const add = (area, id, title, detail, op, args, more) => { if (!items.some(i => i.id === id)) items.push(Object.assign({ id, area, title, detail, op, args, on: !a.off.includes(id) }, more || {})) }
  const battle = a.kinds.includes('battle') || a.battles !== 'never', gn = a.kinds.includes('gamenight'), social = a.kinds.includes('social')
  const autoOn = a.auto !== 'little', lots = a.auto === 'lots', gifts = a.extras.includes('gifts'), alerts = a.extras.includes('alerts')
  // the screen: what the creator marked (only when they did)
  if (a.zones && (a.zones.regular || a.zones.battle)) add('screen', 'zones', 'Your protected areas', [a.zones.regular && a.zones.regular.length + ' in your normal layout', a.zones.battle && a.zones.battle.length + ' in your battle layout'].filter(Boolean).join(', ') + '. Every game stays out of them.', 'zones', { profiles: a.zones })
  if (a.guide && (a.guide.rects.length || Object.keys(a.guide.regions).length)) add('screen', 'guide', 'Where things go', 'Preferred spots: ' + (Object.keys(a.guide.regions).map(k => ({ game: 'games', titles: 'titles', leaderboards: 'leaderboards', alerts: 'alerts' }[k])).join(', ') || 'none yet') + '.', 'guide', { rects: a.guide.rects, regions: a.guide.regions })
  // presentation and layout: the creator's own pick wins, else what fits how they stream
  const mode = a.mode || (a.style === 'talk' ? 'compact' : lots || a.style === 'mix' ? 'automated' : 'regular')
  add('layout', 'layout.mode', 'Game layout: ' + { regular: 'Regular', compact: 'Compact', automated: 'Automated' }[mode],
    { regular: 'Full-size boards, placed around your face and TikTok\'s buttons.', compact: 'Smaller cards in the corners, so you stay the star.', automated: 'Full size while something happens, small while the game waits.' }[mode], 'layout', { mode })
  // theme, favorites, recommended games
  const fav = [...new Set([].concat(battle ? GAMES.battle : [], gn ? GAMES.gamenight : [], social ? GAMES.social : []))]
  add('theme', 'theme', 'Theme on every tool', 'Every game and tool on your stream switches to this theme' + (a.shade === 'light' ? ', Light look' : '') + '. You can still switch any single game. A Premium theme shows once the account has Premium.', 'theme', { theme: a.theme, shade: a.shade })
  add('games', 'favorites', 'Favorites', 'Suggested in the Control Center: ' + fav.slice(0, 6).join(', ') + '.', 'prefs', { favorites: fav.slice(0, 8), recommended: fav.slice(0, 4) })
  // the screen to start with: one layout set per kind (the Control Center's "Layout sets", switched with a hotkey or chat)
  if (battle) add('sets', 'set.battle', 'Layout set: Battle', 'Battle Scoreboard on stream with Battle Tools (MVP, punishment wheel) as a layer.', 'set', { name: 'Battle', onAir: 'scoreboard', extra: ['battle'].concat(alerts ? ['essentials'] : []) })
  if (gn) add('sets', 'set.games', 'Layout set: Game Night', 'Game Night on stream' + (alerts ? ' with alerts as a layer.' : '.'), 'set', { name: 'Game Night', onAir: 'gamenight', extra: alerts ? ['essentials'] : [] })
  if (social) add('sets', 'set.social', 'Layout set: Hang out', 'Essentials (alerts, goals, chat on screen) with the wheel ready.', 'set', { name: 'Hang out', onAir: 'essentials', extra: [] })
  // LobbiFlow: what starts by itself. try: what a practice LIVE sends to show it working ({ kind, gift?, text? } or a battle)
  const flow = (id, title, detail, template, answers, tryIt) => add('flows', id, title, detail, 'flow', { template, answers: Object.assign({}, answers, a.custom[id] || {}) }, { template, try: tryIt })
  if (autoOn && battle) flow('flow.battle-win', 'When you win a battle', 'Big WE WON! words and an effect, by itself.', 'battle-win', { how: 'auto', text: 'WE WON!', effect: 'random' }, { battle: 'win' })
  if (autoOn && alerts) { flow('flow.follow-thanks', 'A follow says thanks', 'A short thank-you on screen.', 'follow-thanks', {}, { kind: 'follow' }); if (social) flow('flow.share-thanks', 'A share says thanks', 'A short thank-you on screen.', 'share-thanks', {}, { kind: 'share' }) }
  if (autoOn && social) flow('flow.sub-celebrate', 'New subscriber celebration', 'A celebration with their name.', 'sub-celebrate', {}, { kind: 'sub' })
  if (gifts && battle) flow('flow.battle-punish', 'A gift spins the punishment wheel', 'A Galaxy spins the punishment wheel.', 'battle-punish', { gift: 'Galaxy' }, { kind: 'gift', gift: 'Galaxy' })
  if (gifts && social) flow('flow.gift-wheel', 'A gift spins the wheel', 'Puts Spin the Wheel on, spins it, then puts back what was on.', 'gift-wheel', { gift: 'Doughnut', back: 'before' }, { kind: 'gift', gift: 'Doughnut' })
  if (gifts && gn && lots) flow('flow.gift-next', 'A gift moves Game Night on', 'Skips to the next game in the plan.', 'gift-next', { gift: 'Galaxy' }, { kind: 'gift', gift: 'Galaxy' })
  if (lots && gn) flow('flow.chat-game', 'Chat starts a game', 'Anyone typing the word starts a round when nothing is on.', 'chat-game', { word: '!trivia', game: 'trivia' }, { kind: 'chat', text: '!trivia' })
  if (lots && alerts) flow('flow.gift-effect', 'A big gift plays an effect', 'A Lion or bigger plays an Overlay FX effect.', 'gift-effect', { minCoins: 29999 }, { kind: 'gift', gift: 'Lion' })
  if (a.record !== 'off') flow('flow.gift-moment', 'A big gift saves a Moment', 'Saves the last seconds as a clip when a big gift lands.', 'gift-moment', { minCoins: a.record === 'lots' ? 1000 : 29999 }, { kind: 'gift', gift: a.record === 'lots' ? 'Galaxy' : 'Lion' })
  // a flow's own "try" follows the gift or word the creator chose for it
  for (const it of items) if (it.op === 'flow' && it.try) { const an = it.args.answers; if (it.try.kind === 'gift' && an.gift) it.try.gift = String(an.gift); if (it.try.kind === 'chat' && an.word) it.try.text = String(an.word) }
  // LobbiVoice: ready-made commands that fit
  if (a.extras.includes('voice')) {
    const V = [['next game', 'gn.nextgame', {}, gn], ['spin punishment wheel', 'tool.battle', {}, battle], ['play trivia', 'game.play', { id: 'trivia' }, gn], ['spin the wheel', 'game.play', { id: 'wheel' }, social || gifts], ['go back', 'game.back', {}, true], ['clear the screen', 'screen.hide', {}, true]]
    for (const [ph, id, args, on] of V) if (on) add('voice', 'voice.' + ph.replace(/ /g, '-'), 'Voice: "Lobbi, ' + ph + '"', '', 'voice', { name: ph[0].toUpperCase() + ph.slice(1), phrase: ph, action: { id, args } })
  }
  // LobbiView: the workspace it opens with
  add('lobbiview', 'lobbiview', 'LobbiView: ' + LV_TEMPLATES[a.lobbiview][0], a.lobbiview === 'scratch' ? 'LobbiView opens plain; arrange it yourself.' : 'LobbiView opens in its "' + LV_TEMPLATES[a.lobbiview][1] + '" workspace. Change it there any time.', 'prefs', { lobbiview: a.lobbiview, lobbiviewWs: LV_TEMPLATES[a.lobbiview][1] })
  // recording
  add('recording', 'record', 'Moments: ' + { off: 'off', highlights: 'big moments only', lots: 'every highlight' }[a.record], a.record === 'off' ? 'Nothing is saved by itself.' : 'Clips stay on this computer.', 'prefs', { record: a.record })
  // the demo: Test mode at a level that fits
  add('demo', 'test.level', 'Practice LIVE: ' + (lots ? 'busy' : 'normal'), 'The practice LIVE uses this level. Nothing reaches TikTok.', 'test', { level: lots ? 'busy' : 'normal' })
  const prefs = { theme: a.theme, shade: a.shade, present: mode, favorites: fav.slice(0, 8), recommended: fav.slice(0, 4), kinds: a.kinds }
  return { answers: a, items, prefs, mode }
}

// ---------- apply, the ledger, restore points, undo ----------
// deps: { flow: { fromTemplate(template, answers) -> { id }, remove(id) }, voice: { add(cmd) -> { id }, del(id) } | null,
//         layout: { get(), set(p) } | null, sets: { save(j) -> { id }, del(id) } | null, test: { config(), configure(j) } | null,
//         send(ev) }. Any missing system: its items are skipped and reported, never faked.
const OWNED = ['flow', 'voice', 'set']   // things setup adds (the ledger); every other op changes a value and remembers the old one
export function makeSetup({ HOME, deps = {}, now = () => Date.now(), can = () => true }) {
  const FILE = path.join(HOME, 'setup.json'), KEEP = 5
  let D = (() => { try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return j && typeof j === 'object' ? j : null } catch { return null } })() || {}
  D = Object.assign({ v: 2, answers: null, prefs: {}, points: [], owned: {}, status: {} }, D); if (!D.owned) D.owned = {}; if (!D.status) D.status = {}
  const save = () => { try { writeAtomic(FILE, JSON.stringify(D)) } catch {} }
  const copy = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o))
  const guideOut = g => { try { deps.send && deps.send({ type: 'llguide', rects: g.rects || [], regions: g.regions || {}, at: g.at || now(), sim: true }) } catch {} }
  const themeOut = t => { try { deps.send && deps.send({ type: 'livesrc', cmd: 'theme', theme: t.theme, look: t.shade === 'light' ? 'light' : 'dark' }) } catch {} }
  // an owned thing: add it through its owner, get the inverse back
  async function addOwned(it) {
    const A = it.args
    if (it.op === 'set') { if (!deps.sets) throw new Error('Layout sets are not available'); const r = await deps.sets.save(A); if (!r || r.ok === false) throw new Error(r && r.error || 'not saved'); return { op: 'set', id: r.id } }
    if (it.op === 'flow') { if (!deps.flow) throw new Error('LobbiFlow is not on for this account'); const r = await deps.flow.fromTemplate(A.template, A.answers); return { op: 'flow', id: r.id } }
    if (it.op === 'voice') { if (!deps.voice) throw new Error('LobbiVoice is not on for this account'); const r = await deps.voice.add({ name: A.name, phrases: [A.phrase], action: A.action }); if (!r || r.error) throw new Error(r && r.error || 'not added'); return { op: 'voice', id: r.id } }
    throw new Error('unknown step')
  }
  async function dropOwned(inv) {
    if (inv.op === 'set' && deps.sets) await deps.sets.del(inv.id)
    else if (inv.op === 'flow' && deps.flow) await deps.flow.remove(inv.id)
    else if (inv.op === 'voice' && deps.voice) await deps.voice.del(inv.id)
  }
  // a value: set it through its owner, return what it was
  async function setValue(it) {
    const A = it.args
    if (it.op === 'note') return null
    if (it.op === 'prefs') { const was = {}; for (const k of Object.keys(A)) was[k] = copy(D.prefs[k]) ?? null; Object.assign(D.prefs, copy(A)); return { op: 'prefs', was } }
    // the theme of every tool: the one LiveLobbi source applies it (the same message the Control Center's theme picker sends).
    // The source does not report its theme, so Undo can only go back to a theme setup itself set before.
    if (it.op === 'theme') { const was = D.prefs.theme ? { theme: D.prefs.theme, shade: D.prefs.shade || 'dark' } : null; D.prefs.theme = A.theme; D.prefs.shade = A.shade; themeOut(A); return { op: 'theme', was } }
    if (it.op === 'layout') { const L = deps.layout && deps.layout.get(); if (!L) throw new Error('Layouts are not on for this account'); deps.layout.set({ mode: A.mode }); return { op: 'layout', mode: L.mode } }
    if (it.op === 'zones') { const L = deps.layout && deps.layout.get(); if (!L) throw new Error('Layouts are not on for this account'); const was = {}; for (const k of Object.keys(A.profiles)) was[k] = copy(L.profiles[k]); deps.layout.set({ profiles: A.profiles }); return { op: 'zones', profiles: was } }
    if (it.op === 'guide') { const was = copy(D.prefs.guide) ?? null; D.prefs.guide = { rects: copy(A.rects), regions: copy(A.regions), at: now() }; guideOut(D.prefs.guide); return { op: 'guide', was } }
    if (it.op === 'test') { if (!deps.test) throw new Error('Test mode is not available'); const was = copy(deps.test.config()); deps.test.configure({ ...was, level: A.level }); return { op: 'test', cfg: was } }
    throw new Error('unknown step')
  }
  async function unsetValue(u) {
    if (u.op === 'prefs') for (const k of Object.keys(u.was)) { if (u.was[k] === null) delete D.prefs[k]; else D.prefs[k] = u.was[k] }
    else if (u.op === 'theme') { if (u.was) { D.prefs.theme = u.was.theme; D.prefs.shade = u.was.shade; themeOut(u.was) } else { delete D.prefs.theme; delete D.prefs.shade } }
    else if (u.op === 'layout' && deps.layout && u.mode) deps.layout.set({ mode: u.mode })
    else if (u.op === 'zones' && deps.layout) deps.layout.set({ profiles: u.profiles })
    else if (u.op === 'guide') { if (u.was) { D.prefs.guide = Object.assign({}, u.was, { at: now() }); guideOut(D.prefs.guide) } else { D.prefs.guide = { rects: [], regions: {}, at: now() }; guideOut(D.prefs.guide) } }   // empty and dated, so pages holding an older guide take this over
    else if (u.op === 'test' && deps.test) deps.test.configure(u.cfg)
  }
  const ctx = () => ({ calibrated: !!(deps.layout && (deps.layout.get() || {}).calibrated) })
  const api = {
    // status[item id] = { ok, why?, at }: what really happened the last time that item was applied (the review shows this,
    // so nothing is called ready because a preference was saved)
    state: () => ({ answers: D.answers, prefs: D.prefs, status: D.status, owned: Object.keys(D.owned), calibrated: ctx().calibrated,
      points: D.points.map(p => ({ id: p.id, at: p.at, areas: p.areas || null, done: p.done.length, skipped: p.skipped.length, undone: !!p.undone })), questions: QUESTIONS.map(({ show, ...q }) => q), lobbiview: LV_TEMPLATES, areas: AREAS }),
    questions: (raw, c) => questionsFor(raw, c || ctx()),
    plan: raw => makePlan(raw),
    // only=[item ids] (else every item not in answers.off); areas=[area ids] limits the whole apply to those sections
    async apply(raw, only, { areas } = {}) {
      const P = api.plan(raw), scope = Array.isArray(areas) && areas.length ? new Set(areas.filter(x => AREAS.includes(x))) : null
      const inScope = it => !scope || scope.has(it.area), want = new Set((Array.isArray(only) ? P.items.filter(it => only.includes(it.id)) : P.items.filter(it => it.on)).filter(inScope).map(it => it.id))
      const pt = { id: 'r' + now().toString(36) + Math.random().toString(36).slice(2, 5), at: now(), areas: scope ? [...scope] : null, answers: copy(D.answers), before: {}, values: [], done: [], skipped: [] }
      const mark = (id, ok, why) => { D.status[id] = Object.assign({ ok, at: now() }, why ? { why } : {}) }
      // 1. owned things in scope that are no longer wanted go away
      for (const id of Object.keys(D.owned)) { const o = D.owned[id]; if (want.has(id) || (scope && !scope.has(o.item.area))) continue
        pt.before[id] = copy(o); try { await dropOwned(o.inv) } catch {} delete D.owned[id]; delete D.status[id] }
      // 2. every wanted item, through its owner; an owned one replaces setup's earlier version of itself
      for (const it of P.items) {
        if (!want.has(it.id)) { if (inScope(it) && !OWNED.includes(it.op)) delete D.status[it.id]; continue }
        try {
          if (OWNED.includes(it.op)) {
            const old = D.owned[it.id]; if (!(it.id in pt.before)) pt.before[it.id] = old ? copy(old) : null
            if (old && JSON.stringify(old.item.args) === JSON.stringify(it.args)) { pt.done.push(it.id); mark(it.id, true); continue }   // unchanged: left alone
            if (old) { try { await dropOwned(old.inv) } catch {} delete D.owned[it.id] }
            const inv = await addOwned(it); D.owned[it.id] = { item: { id: it.id, area: it.area, op: it.op, args: copy(it.args) }, inv }
          } else { const u = await setValue(it); if (u) pt.values.push(u) }
          pt.done.push(it.id); mark(it.id, true)
        } catch (e) { const why = String(e && e.message || e).slice(0, 120); pt.skipped.push({ id: it.id, why }); mark(it.id, false, why) }
      }
      D.answers = P.answers; if (!scope || scope.has('layout')) { D.prefs.present = P.prefs.present } D.prefs.kinds = P.prefs.kinds
      D.points.push(pt); while (D.points.length > KEEP) D.points.shift(); save()
      return { ok: true, point: pt.id, done: pt.done, skipped: pt.skipped, status: D.status }
    },
    // undo the newest restore point not yet undone (or the one named)
    async undo(id) {
      const pt = id ? D.points.find(p => p.id === id && !p.undone) : [...D.points].reverse().find(p => !p.undone)
      if (!pt) return { ok: false, why: 'Nothing to undo.' }
      const errs = []
      for (const iid of Object.keys(pt.before || {})) {
        const cur = D.owned[iid], was = pt.before[iid]
        try { if (cur) { await dropOwned(cur.inv); delete D.owned[iid] } delete D.status[iid]
          if (was) { const inv = await addOwned(was.item); D.owned[iid] = { item: was.item, inv }; D.status[iid] = { ok: true, at: now() } } } catch (e) { errs.push(iid) }
      }
      for (const u of [...(pt.values || [])].reverse()) { try { await unsetValue(u) } catch (e) { errs.push(u.op) } }
      for (const it of pt.done) if (!D.owned[it]) delete D.status[it]
      D.answers = pt.answers || null; pt.undone = now(); save(); return { ok: true, point: pt.id, errors: errs }
    }
  }
  // GET /api/setup (state), POST /api/setup { op: 'questions' | 'plan' | 'apply' | 'undo', answers, only, areas, id }
  function route(url, req, res, cors, { okOrigin = () => true } = {}) {
    if (url.pathname !== '/api/setup') return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.headers.origin && !okOrigin(req)) return json({ error: 'not allowed' }, 403), true
    if (!can()) return json({ ok: false, why: 'off' }), true
    if (req.method === 'GET') return json(api.state()), true
    if (req.method !== 'POST') return json({ error: 'unknown' }, 405), true
    let body = ''; req.on('data', d => { body += d; if (body.length > 60000) req.destroy() })
    req.on('end', async () => { let j; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      try {
        if (j.op === 'questions') return json({ questions: api.questions(j.answers) })
        if (j.op === 'plan') return json(api.plan(j.answers))
        if (j.op === 'apply') return json(await api.apply(j.answers, j.only, { areas: j.areas }))
        if (j.op === 'undo') return json(await api.undo(j.id))
        json({ error: 'unknown op' }, 400)
      } catch (e) { json({ ok: false, error: String(e && e.message || e).slice(0, 160) }, 500) } })
    return true
  }
  return { route, ...api }
}
