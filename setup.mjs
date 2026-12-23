// Guided Setup (dev only, feature 'setup'): a few questions, then one plan that configures the existing systems together,
// a restore point, and Undo. It owns NO settings of its own except its answers, the restore points and "prefs" (the
// presentation profile, theme, favorites and recommended games other pages read). Everything else is changed through the
// systems that already own it, never by writing their files:
//   LobbiFlow rules        FLOWCAT.ops.fromTemplate / FLOW.remove        (flowcat.mjs, flow.mjs)
//   LobbiVoice commands    VOICE.command({ op: 'add' | 'del' })          (voice.mjs)
//   Layouts (safe zones)   LAYOUT.get / LAYOUT.set({ mode })              (layout.mjs; the zones themselves are marked by the creator)
//   Layout sets            LIVE.sets.save / LIVE.sets.del                 (live.mjs: favorites, what goes on stream)
//   Test Mode              TM.config / TM.configure / TM.set              (testmode.mjs: the simulated LIVE demo)
//   Battle Tools           BT.set / BT.restore                            (battletools.mjs: MVP celebration, punishment wheel, battle end, snipe alert)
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
import { cleanPatch } from './battletools.mjs'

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
  // Battle Tools: only when the creator chose something; absent means their Battle Tools stay as they are
  if (r.battle && typeof r.battle === 'object') { const b = {}, B = r.battle
    if (['off', 'win', 'winDraw', 'every'].includes(B.mvp)) b.mvp = B.mvp
    if (['off', 'lose', 'win', 'every'].includes(B.wheel)) b.wheel = B.wheel
    if (B.snipe === true || B.snipe === false) b.snipe = B.snipe
    if (Array.isArray(B.punish)) { const P = cleanPatch({ punish: B.punish }).punish; if (P) b.punish = P }
    if (Object.keys(b).length) a.battle = b }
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
// the Control Center's own game ids (its LobbiPlay Favorites shows only audience games)
const GAMES = { battle: ['wheel', 'tug', 'trivia'], gamenight: ['trivia', 'hangon', 'wordrace', 'scramble', 'feud'], social: ['wheel', 'hottakes', 'draw', 'nameit'] }
export const AREAS = ['screen', 'theme', 'layout', 'games', 'battle', 'sets', 'flows', 'voice', 'lobbiview', 'recording', 'demo']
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
  // Battle Tools: what happens when a battle ends (MVP celebration, punishment wheel), only what the creator chose
  if (a.battle && a.battle.mvp !== undefined) add('battle', 'battle.mvp', 'Battle MVP celebration: ' + { off: 'off', win: 'when you win', winDraw: 'when you win or draw', every: 'after every battle' }[a.battle.mvp], 'Your top supporter gets a celebration when the battle ends.', 'battle', { patch: a.battle.mvp === 'off' ? { mvpAlert: false } : { mvpAlert: true, mvpOn: a.battle.mvp } })
  if (a.battle && (a.battle.wheel !== undefined || a.battle.punish)) add('battle', 'battle.wheel', 'Punishment wheel: ' + { off: 'off', lose: 'when you lose', win: 'when you win (the other side gets one)', every: 'after every battle' }[a.battle.wheel || 'lose'], 'The wheel spins by itself when a battle ends' + (a.battle.punish ? ', with your list of punishments.' : ', with the punishments you already have.'), 'battle', { patch: Object.assign(a.battle.wheel === 'off' ? { wheel: false } : a.battle.wheel ? { wheel: true, wheelOn: a.battle.wheel } : {}, a.battle.punish ? { punish: a.battle.punish } : {}) })
  if (a.battle && a.battle.snipe !== undefined) add('battle', 'battle.snipe', 'Snipe alert: ' + (a.battle.snipe ? 'on' : 'off'), 'Warns you when someone takes the lead in the last seconds.', 'battle', { patch: { snipeAlert: a.battle.snipe } })
  // the screen to start with: one layout set per kind (the Control Center's "Layout sets", switched with a hotkey or chat)
  if (battle) add('sets', 'set.battle', 'Layout set: Battle', 'Battle Scoreboard on stream with Battle Tools (MVP, punishment wheel) as a layer.', 'set', { name: 'Battle', onAir: 'scoreboard', extra: ['battle'].concat(alerts ? ['essentials'] : []) })
  if (gn) add('sets', 'set.games', 'Layout set: Game Night', 'Game Night on stream' + (alerts ? ' with alerts as a layer.' : '.'), 'set', { name: 'Game Night', onAir: 'gamenight', extra: alerts ? ['essentials'] : [] })
  if (social) add('sets', 'set.social', 'Layout set: Hang out', 'Essentials (alerts, goals, chat on screen) with the wheel ready.', 'set', { name: 'Hang out', onAir: 'essentials', extra: [] })
  // LobbiFlow: what starts by itself. try: what a practice LIVE sends to show it working ({ kind, gift?, text? } or a battle)
  const flow = (id, title, detail, template, answers, tryIt) => add('flows', id, title, detail, 'flow', { template, answers: Object.assign({}, answers, a.custom[id] || {}) }, { template, try: tryIt })
  if (autoOn && battle) flow('flow.battle-win', 'When you win a battle', 'Big WE WON! words and an effect, by itself.', 'battle-win', { how: 'auto', text: 'WE WON!', effect: 'random' }, { battle: 'win' })
  if (autoOn && alerts) { flow('flow.follow-thanks', 'A follow says thanks', 'A short thank-you on screen.', 'follow-thanks', {}, { kind: 'follow' }); if (social) flow('flow.share-thanks', 'A share says thanks', 'A short thank-you on screen.', 'share-thanks', {}, { kind: 'share' }) }
  if (autoOn && social) flow('flow.sub-celebrate', 'New subscriber celebration', 'Big words when someone subscribes.', 'sub-celebrate', {}, { kind: 'sub' })
  // each gift does one thing: the defaults never share a gift, and conflicts() below catches a pick that would (REL-3)
  const giftOf = (id, def) => String((a.custom[id] || {}).gift || def), nextGift = gifts && battle ? 'Money Gun' : 'Galaxy'
  const punishAny = (a.custom['flow.battle-punish'] || {}).during === 'any'
  if (gifts && battle) flow('flow.battle-punish', 'A gift spins the punishment wheel', giftOf('flow.battle-punish', 'Galaxy') + ' spins the punishment wheel' + (punishAny ? '.' : ', only during a battle and for 3 minutes after.'), 'battle-punish', { gift: 'Galaxy', during: 'battle' }, { kind: 'gift', gift: 'Galaxy', ...(punishAny ? {} : { during: 'battle' }) })
  if (gifts && social) flow('flow.gift-wheel', 'A gift spins the wheel', giftOf('flow.gift-wheel', 'Doughnut') + ' puts Spin the Wheel on, spins it, then puts back what was on.', 'gift-wheel', { gift: 'Doughnut', back: 'before' }, { kind: 'gift', gift: 'Doughnut' })
  if (gifts && gn && lots) flow('flow.gift-next', 'A gift moves Game Night on', giftOf('flow.gift-next', nextGift) + ' skips to the next game in your Game Night plan, only while Game Night is on.', 'gift-next', { gift: nextGift, tool: 'gamenight-nextgame' }, { kind: 'gift', gift: nextGift, moves: 'gamenight' })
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
  // Moments: only the clip lengths and what is clipped by itself. Recording is never switched on here (that needs the creator's own OBS or folder).
  const CLIP = { highlights: { pre: 15, post: 15, sec: 30, mvp: true, win: true }, lots: { pre: 20, post: 20, sec: 45, mvp: true, win: true } }
  add('recording', 'record', 'Moments: ' + { off: 'off', highlights: 'big moments only', lots: 'every highlight' }[a.record], a.record === 'off' ? 'Nothing is saved by itself.' : 'Clips of ' + CLIP[a.record].sec + ' seconds, and your MVP and win moments. Clips stay on this computer. Recording itself you switch on in Moments.', a.record === 'off' ? 'prefs' : 'moments', a.record === 'off' ? { record: a.record } : { record: a.record, clip: CLIP[a.record] })
  // the demo: Test mode at a level that fits
  add('demo', 'test.level', 'Practice LIVE: ' + (lots ? 'busy' : 'normal'), 'The practice LIVE uses this level. Nothing reaches TikTok.', 'test', { level: lots ? 'busy' : 'normal' })
  const prefs = { theme: a.theme, shade: a.shade, present: mode, favorites: fav.slice(0, 8), recommended: fav.slice(0, 4), kinds: a.kinds }
  return { answers: a, items, prefs, mode, conflicts: conflictsOf(items.filter(i => i.on)) }
}
// two automations that wait for the same gift: both would start from one gift, so only the first may have it. own: the flows
// the creator made themselves ([{ name, gift, on }]); those come first. Flows that only watch the size of a gift (save a
// Moment, play an effect) share a gift with anything.
export function conflictsOf(items, own = []) {
  const taken = new Map(), out = [], k = g => String(g || '').trim().toLowerCase()
  for (const r of own) if (r && r.on !== false && k(r.gift) && !taken.has(k(r.gift))) taken.set(k(r.gift), { id: '', title: r.name, own: true })
  for (const it of items) { if (it.op !== 'flow') continue
    const g = it.args && it.args.answers && it.args.answers.gift; if (!k(g)) continue
    const first = taken.get(k(g)); if (!first) { taken.set(k(g), { id: it.id, title: it.title }); continue }
    out.push({ id: it.id, title: it.title, gift: String(g), with: first.id, withTitle: first.title, own: !!first.own, why: g + ' already sets off ' + (first.own ? 'your own flow "' + first.title + '"' : '"' + first.title + '"') + '. Pick a different gift for this one.' }) }
  return out
}

// ---------- apply, the ledger, restore points, undo ----------
// deps: { flow: { fromTemplate(template, answers) -> { id }, remove(id), fp?(id) }, voice: { add(cmd) -> { id }, del(id), fp?(id) } | null,
//         layout: { get(), set(p) } | null, sets: { save(j) -> { id }, del(id), fp?(id) } | null,
//         moments: { get(), set(p) } | null (clip lengths only), test: { config(), configure(j), on?(), set?(on, level), live?() }, send(ev) }.
//         flow may also have list() -> [{ id, name, on, gift }] (the creator's own flows, for conflicts) and settle() (end what a practice started);
//         stream: { get() -> { game, extra, always, cleared } | null } what the one stream source last reported.
// Each dep is looked at when it is used (a getter may answer null while its feature is off), never once at start.
// Any missing system: its items are skipped and reported, never faked.
//   fp(id) is a fingerprint of what the owner holds for that id. Setup stores it when it adds something. At Undo (or when setup
//   replaces it) a different fingerprint means the creator edited it afterwards: it is kept, not deleted.
const OWNED = ['flow', 'voice', 'set']   // things setup adds (the ledger); every other op changes a value and remembers the old one
const DEPKEY = { flow: 'flow', voice: 'voice', set: 'sets' }
// which saved answers each section owns (a section's Save never rewrites the answers of another section)
const AREA_KEYS = { screen: ['zones', 'guide'], theme: ['theme', 'shade'], layout: ['mode'], games: ['kinds', 'battles', 'style'], battle: ['battle'], sets: ['kinds', 'battles', 'style'], flows: ['kinds', 'battles', 'style', 'auto', 'extras'], voice: ['extras'], lobbiview: ['lobbiview'], recording: ['record'], demo: [] }
const LEASE_MS = 20000   // Practice LIVE: a page that has not checked in for this long has gone, so Test mode goes off
const msg = e => String(e && e.message || e).slice(0, 120)
export function makeSetup({ HOME, deps = {}, now = () => Date.now(), can = () => true, watch = true }) {
  const FILE = path.join(HOME, 'setup.json'), KEEP = 5
  let D = (() => { try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return j && typeof j === 'object' ? j : null } catch { return null } })() || {}
  D = Object.assign({ v: 2, answers: null, prefs: {}, points: [], owned: {}, status: {} }, D); if (!D.owned) D.owned = {}; if (!D.status) D.status = {}; if (!Array.isArray(D.points)) D.points = []
  const persist = () => { writeAtomic(FILE, JSON.stringify(D)) }   // throws when the disk refuses: nothing is ever saved silently
  let lost = false   // a later save failed while changes were already being made: the result says so
  const jr = () => { try { persist(); return true } catch { lost = true; return false } }
  const copy = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o))
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const dep = k => { try { return deps[k] || null } catch { return null } }
  const guideOut = g => { try { deps.send && deps.send({ type: 'llguide', rects: g.rects || [], regions: g.regions || {}, at: g.at || now(), sim: true }) } catch {} }
  const themeOut = t => { try { deps.send && deps.send({ type: 'livesrc', cmd: 'theme', theme: t.theme, look: t.shade === 'light' ? 'light' : 'dark', setupAt: D.prefs.themeAt }) } catch {} }
  // one operation at a time: apply, Undo and recovery queue behind each other
  let chain = Promise.resolve(), busy = false
  const lock = fn => { const run = chain.then(async () => { busy = true; try { return await fn() } finally { busy = false } }); chain = run.catch(() => {}); return run }
  const fpOf = inv => { const o = dep(DEPKEY[inv.op]); try { return o && o.fp ? o.fp(inv.id) : undefined } catch { return undefined } }
  // an owned thing: add it through its owner, get the inverse back (with its fingerprint)
  async function addOwned(it) {
    const A = it.args; let inv
    if (it.op === 'set') { const o = dep('sets'); if (!o) throw new Error('Layout sets are not available'); const r = await o.save(A); if (!r || r.ok === false) throw new Error(r && r.error || 'not saved'); inv = { op: 'set', id: r.id } }
    else if (it.op === 'flow') { const o = dep('flow'); if (!o) throw new Error('LobbiFlow is not on for this account'); const r = await o.fromTemplate(A.template, A.answers); inv = { op: 'flow', id: r.id } }
    else if (it.op === 'voice') { const o = dep('voice'); if (!o) throw new Error('LobbiVoice is not on for this account'); const r = await o.add({ name: A.name, phrases: [A.phrase], action: A.action }); if (!r || r.error) throw new Error(r && r.error || 'not added'); inv = { op: 'voice', id: r.id } }
    else throw new Error('unknown step')
    const fp = fpOf(inv); if (fp !== undefined) inv.fp = fp
    return inv
  }
  // 'removed' | 'gone' (the creator already deleted it) | 'edited' (the creator changed it since: left alone). Throws when the owner refuses.
  async function dropOwned(inv) {
    const o = dep(DEPKEY[inv.op]); if (!o) throw new Error('its owner is not available right now')
    if (inv.fp !== undefined) { const cur = fpOf(inv); if (cur === undefined) return 'gone'; if (cur !== inv.fp) return 'edited' }
    if (inv.op === 'flow') await o.remove(inv.id); else await o.del(inv.id)
    return 'removed'
  }
  // a value: work out what it was and what setup writes (journalled before the change), then run it through its owner
  function valueStep(it) {
    const A = it.args
    if (it.op === 'note') return null
    if (it.op === 'prefs') { const was = {}; for (const k of Object.keys(A)) was[k] = copy(D.prefs[k]) ?? null; return { u: { op: 'prefs', was }, run: () => { Object.assign(D.prefs, copy(A)) } } }
    // the theme of every tool: the one LiveLobbi source applies it (the same message the Control Center's theme picker sends).
    // The source does not report its theme, so Undo can only go back to a theme setup itself set before.
    if (it.op === 'theme') { const was = D.prefs.theme ? { theme: D.prefs.theme, shade: D.prefs.shade || 'dark' } : null; return { u: { op: 'theme', was }, run: () => { D.prefs.theme = A.theme; D.prefs.shade = A.shade; D.prefs.themeAt = now(); themeOut(A) } } }
    if (it.op === 'layout') { const L = dep('layout') && dep('layout').get(); if (!L) throw new Error('Layouts are not on for this account'); return { u: { op: 'layout', mode: L.mode, wrote: A.mode }, run: () => dep('layout').set({ mode: A.mode }) } }
    if (it.op === 'zones') { const L = dep('layout') && dep('layout').get(); if (!L) throw new Error('Layouts are not on for this account'); const was = {}; for (const k of Object.keys(A.profiles)) was[k] = copy(L.profiles[k]) ?? null
      return { u: { op: 'zones', profiles: was, wrote: copy(A.profiles) }, run: () => dep('layout').set({ profiles: A.profiles }) } }
    if (it.op === 'moments') { const M = dep('moments'); if (!M) throw new Error('Moments is not on for this account yet, so clip settings were left as they are'); const was = copy(M.get()), rec = copy(D.prefs.record) ?? null
      return { u: { op: 'moments', was, rec, wrote: copy(A.clip) }, run: () => { M.set(A.clip); D.prefs.record = A.record } } }
    if (it.op === 'guide') { const was = copy(D.prefs.guide) ?? null; return { u: { op: 'guide', was }, run: () => { D.prefs.guide = { rects: copy(A.rects), regions: copy(A.regions), at: now() }; guideOut(D.prefs.guide) } } }
    if (it.op === 'battle') { const B = dep('battle'); if (!B) throw new Error('Battle Tools settings are not available'); const box = {}
      return { u: box, run: () => { const mine = copy(D.btWrote) || {}, r = B.set(A.patch, { mine }); if (!r || r.ok === false) throw new Error(r && r.error || 'could not save'); Object.assign(box, { op: 'battle', wrote: r.wrote, kept: r.kept || [], pending: !!r.pending, mine }); D.btWrote = Object.assign({}, mine, Object.fromEntries(Object.entries(r.wrote || {}).map(([f, w]) => [f, w[1]]))) } } }
    if (it.op === 'test') { const T = dep('test'); if (!T) throw new Error('Test mode is not available'); const was = copy(T.config()); return { u: { op: 'test', cfg: was, wrote: A.level }, run: () => T.configure({ ...was, level: A.level }) } }
    throw new Error('unknown step')
  }
  // put one value back, unless the creator changed it after setup (then it is kept and listed)
  async function unsetValue(u, kept) {
    if (u.op === 'prefs') { for (const k of Object.keys(u.was)) { if (u.was[k] === null) delete D.prefs[k]; else D.prefs[k] = u.was[k] } return }
    if (u.op === 'theme') { if (u.was) { D.prefs.theme = u.was.theme; D.prefs.shade = u.was.shade; D.prefs.themeAt = now(); themeOut(u.was) } else { delete D.prefs.theme; delete D.prefs.shade; delete D.prefs.themeAt } return }
    if (u.op === 'guide') { D.prefs.guide = u.was ? Object.assign({}, u.was, { at: now() }) : { rects: [], regions: {}, at: now() }; guideOut(D.prefs.guide); return }   // empty and dated, so pages holding an older guide take this over
    if (u.op === 'layout') { const L = dep('layout'), cur = L && L.get(); if (!cur) throw new Error('Layouts are not on for this account')
      if (u.mode && u.wrote !== undefined && cur.mode !== u.wrote) kept.push({ id: 'layout', why: 'You changed the layout mode after setup, so it stays as you set it.' }); else if (u.mode) L.set({ mode: u.mode }); return }
    if (u.op === 'zones') { const L = dep('layout'), cur = L && L.get(); if (!cur) throw new Error('Layouts are not on for this account'); const back = {}
      for (const k of Object.keys(u.wrote || u.profiles)) { if (u.wrote && !same(cur.profiles[k], u.wrote[k])) kept.push({ id: 'zones.' + k, why: 'You moved your ' + k + ' screen areas after setup, so they stay as you set them.' }); else back[k] = u.profiles[k] }
      if (Object.keys(back).length) L.set({ profiles: back }); return }
    if (u.op === 'moments') { const M = dep('moments'); if (!M) throw new Error('Moments is not on for this account'); const cur = M.get() || {}, back = {}
      for (const k of Object.keys(u.wrote || {})) { if (cur[k] !== u.wrote[k]) kept.push({ id: 'moments.' + k, why: 'You changed the Moments ' + k + ' setting after setup, so it stays as you set it.' }); else back[k] = u.was[k] }
      if (Object.keys(back).length) M.set(back); if (u.rec === null) delete D.prefs.record; else D.prefs.record = u.rec; return }
    if (u.op === 'battle') { const B = dep('battle'); if (!B) throw new Error('Battle Tools settings are not available'); const r = B.restore(u.wrote || {}); if (!r || r.ok === false) throw new Error(r && r.error || 'could not put back'); if (u.mine) D.btWrote = u.mine; for (const k of r.kept || []) kept.push({ id: 'battle.' + k.field, why: k.why }); return }
    if (u.op === 'test') { const T = dep('test'); if (!T) throw new Error('Test mode is not available')
      if (u.wrote !== undefined && (T.config() || {}).level !== u.wrote) kept.push({ id: 'test', why: 'You changed the Test mode level after setup, so it stays as you set it.' }); else T.configure(u.cfg); return }
  }
  const ctx = () => ({ calibrated: !!(dep('layout') && (dep('layout').get() || {}).calibrated) })
  // the creator's own flows (not the ones setup added), so setup never gives one of their gifts a second job
  const ownFlows = () => { const F = dep('flow'); if (!F || !F.list) return []; try { const mine = new Set(Object.values(D.owned).filter(o => o.inv && o.inv.op === 'flow').map(o => o.inv.id)); return F.list().filter(r => !mine.has(r.id)) } catch { return [] } }
  const interrupted = () => { const p = D.points.find(x => x.pending && !x.undone); return p && !busy ? { id: p.id, at: p.at } : null }

  // undo one restore point. What worked is taken off the point as it goes, so a partial Undo can be tried again.
  async function undoPoint(pt) {
    const errs = [], kept = []
    for (const iid of Object.keys(pt.before || {})) {
      const cur = D.owned[iid], was = pt.before[iid]
      try {
        if (cur) { const r = await dropOwned(cur.inv); delete D.owned[iid]
          if (r === 'edited') { kept.push({ id: iid, why: 'You edited it after setup, so it was kept.' }); delete D.status[iid]; delete pt.before[iid]; jr(); continue } }
        delete D.status[iid]
        if (was) { const inv = await addOwned(was.item); D.owned[iid] = { item: was.item, inv }; D.status[iid] = { ok: true, at: now() } }
        delete pt.before[iid]; jr()
      } catch (e) { errs.push({ id: iid, why: msg(e) }) }
    }
    for (const u of [...(pt.values || [])].reverse()) {
      try { await unsetValue(u, kept); pt.values.splice(pt.values.indexOf(u), 1); jr() } catch (e) { errs.push({ id: u.op, why: msg(e) }) }
    }
    for (const it of pt.done) if (!D.owned[it]) delete D.status[it]
    if (errs.length) { jr(); return { ok: false, partial: true, point: pt.id, errors: errs, kept, persist: !lost } }
    D.answers = pt.answers || null; pt.undone = now(); delete pt.pending
    const saved = jr(); return { ok: true, point: pt.id, errors: [], kept, persist: saved }
  }

  const api = {
    // status[item id] = { ok, why?, at }: what really happened the last time that item was applied (the review shows this,
    // so nothing is called ready because a preference was saved)
    state: () => ({ answers: D.answers, prefs: D.prefs, status: D.status, owned: Object.keys(D.owned), calibrated: ctx().calibrated, interrupted: interrupted(), practice: !!PR,
      battle: (() => { try { const B = dep('battle'); return B ? B.get() : null } catch { return null } })(),
      available: { flow: !!dep('flow'), voice: !!dep('voice'), sets: !!dep('sets'), layout: !!dep('layout'), test: !!dep('test'), battle: !!dep('battle'), moments: !!dep('moments') },
      points: D.points.map(p => ({ id: p.id, at: p.at, areas: p.areas || null, done: p.done.length, skipped: p.skipped.length, undone: !!p.undone, pending: !!p.pending })), questions: QUESTIONS.map(({ show, ...q }) => q), lobbiview: LV_TEMPLATES, areas: AREAS }),
    // a stream source that opens later gets the theme setup chose, marked with when it was chosen, so it never replaces a theme picked after that
    themeReplay: () => D.prefs.theme && D.prefs.themeAt ? { type: 'livesrc', cmd: 'theme', theme: D.prefs.theme, look: D.prefs.shade === 'light' ? 'light' : 'dark', setupAt: D.prefs.themeAt } : null,
    questions: (raw, c) => questionsFor(raw, c || ctx()),
    plan: raw => { const P = makePlan(raw); P.conflicts = conflictsOf(P.items.filter(i => i.on), ownFlows()); return P },
    // only=[item ids] (else every item not in answers.off); areas=[area ids] limits the whole apply to those sections
    apply: (raw, only, opts) => lock(() => applyNow(raw, only, opts || {})),
    // undo the newest restore point not yet undone (or the one named); a partial Undo is finished by calling it again
    undo: id => lock(async () => {
      const pt = id ? D.points.find(p => p.id === id && !p.undone) : [...D.points].reverse().find(p => !p.undone)
      if (!pt) return { ok: false, why: 'Nothing to undo.' }
      return undoPoint(pt)
    }),
    // after a crash or a closed Bridge in the middle of a setup: put back what that setup had already changed
    recover: () => lock(async () => { const pt = D.points.find(x => x.pending && !x.undone); if (!pt) return { ok: true, why: 'Nothing to recover.' }; return undoPoint(pt) })
  }
  async function applyNow(raw, only, { areas } = {}) {
    lost = false
    const P = api.plan(raw), scope = Array.isArray(areas) && areas.length ? new Set(areas.filter(x => AREAS.includes(x))) : null
    const inScope = it => !scope || scope.has(it.area), want = new Set((Array.isArray(only) ? P.items.filter(it => only.includes(it.id)) : P.items.filter(it => it.on)).filter(inScope).map(it => it.id))
    // an earlier setup that was cut off is put back first, so this one starts from a known state
    const stale = D.points.find(x => x.pending && !x.undone)
    if (stale) { const r = await undoPoint(stale); if (!r.ok) return { ok: false, interrupted: true, error: 'An earlier setup was cut off and could not be fully put back yet. Try again.', errors: r.errors } }
    const pt = { id: 'r' + now().toString(36) + Math.random().toString(36).slice(2, 5), at: now(), areas: scope ? [...scope] : null, answers: copy(D.answers), pending: true, before: {}, values: [], done: [], skipped: [] }
    // the restore point goes to disk BEFORE anything changes; if it cannot be saved, nothing is changed
    D.points.push(pt)
    try { persist() } catch { D.points.pop(); return { ok: false, persist: false, error: 'Could not save the restore point, so nothing was changed. Check that this computer has free space and try again.' } }
    const kept = [], mark = (id, ok, why) => { D.status[id] = Object.assign({ ok, at: now() }, why ? { why } : {}) }
    const skip = (id, why) => { pt.skipped.push({ id, why }); mark(id, false, why) }
    // an automation whose gift already does something else is left out, and its earlier version goes away with step 1
    const clash = conflictsOf(P.items.filter(i => want.has(i.id)), ownFlows()); for (const c of clash) want.delete(c.id)
    // 1. owned things in scope that are no longer wanted go away (the ones that cannot be removed stay, and are reported)
    for (const id of Object.keys(D.owned)) { const o = D.owned[id]; if (want.has(id) || (scope && !scope.has(o.item.area))) continue
      pt.before[id] = copy(o); jr()
      try { const r = await dropOwned(o.inv); delete D.owned[id]; delete D.status[id]; if (r === 'edited') { kept.push({ id, why: 'You edited it after setup, so setup left it alone.' }); delete pt.before[id] } jr() }
      catch (e) { delete pt.before[id]; skip(id, 'Could not remove it: ' + msg(e)); jr() } }
    for (const c of clash) { skip(c.id, c.why); jr() }
    // 2. every wanted item, through its owner; an owned one replaces setup's earlier version of itself
    for (const it of P.items) {
      if (!want.has(it.id)) { if (inScope(it) && !OWNED.includes(it.op) && !clash.some(c => c.id === it.id) && !D.owned[it.id]) delete D.status[it.id]; continue }
      try {
        if (OWNED.includes(it.op)) {
          const old = D.owned[it.id]
          if (old && same(old.item.args, it.args)) { pt.done.push(it.id); mark(it.id, true); continue }   // unchanged: left alone
          pt.before[it.id] = old ? copy(old) : null; jr()
          if (old) { let r; try { r = await dropOwned(old.inv) } catch (e) { delete pt.before[it.id]; skip(it.id, 'Could not replace the earlier version: ' + msg(e)); jr(); continue }
            delete D.owned[it.id]
            if (r === 'edited') { delete pt.before[it.id]; kept.push({ id: it.id, why: 'You edited it after setup, so setup left it as it is.' }); mark(it.id, true, 'Yours now: you edited it after setup'); jr(); continue } }
          let inv; try { inv = await addOwned(it) } catch (e) { if (!old) delete pt.before[it.id]; throw e }
          D.owned[it.id] = { item: { id: it.id, area: it.area, op: it.op, args: copy(it.args) }, inv }
        } else {
          const st = valueStep(it)
          if (st) { pt.values.push(st.u); jr(); try { await st.run() } catch (e) { pt.values.pop(); jr(); throw e }; if (st.u.op === 'battle') for (const k of st.u.kept || []) kept.push({ id: it.id, why: 'Battle Tools ' + k.field + ': ' + k.why }) }
        }
        pt.done.push(it.id); mark(it.id, true); jr()
      } catch (e) { skip(it.id, msg(e)); jr() }
    }
    // answers: a section's Save takes over only that section's answers (and the unchecked boxes of its own items)
    if (!scope || !D.answers) D.answers = P.answers
    else { const A0 = copy(D.answers), ids = new Set(P.items.filter(inScope).map(i => i.id)); for (const ar of scope) for (const k of AREA_KEYS[ar] || []) { if (P.answers[k] === undefined) delete A0[k]; else A0[k] = P.answers[k] }
      A0.off = (A0.off || []).filter(x => !ids.has(x.replace(/^!/, ''))).concat((P.answers.off || []).filter(x => ids.has(x.replace(/^!/, '')))); A0.custom = Object.assign({}, A0.custom, Object.fromEntries(Object.entries(P.answers.custom || {}).filter(([k]) => ids.has(k)))); D.answers = A0 }
    if (!scope || scope.has('layout')) D.prefs.present = P.prefs.present
    if (!scope || ['games', 'sets', 'flows', 'voice'].some(a => scope.has(a))) D.prefs.kinds = P.prefs.kinds
    delete pt.pending; while (D.points.length > KEEP) D.points.shift()
    const saved = jr()
    return Object.assign({ ok: true, point: pt.id, done: pt.done, skipped: pt.skipped, kept, status: D.status }, saved && !lost ? {} : { persist: false, warning: 'Setup was applied, but its restore point could not be fully saved. Undo may not work after the Bridge restarts.' })
  }

  // ---------- Practice LIVE: Test mode on loan ----------
  // The page asks for it, keeps checking in, and the Bridge turns Test mode off by itself when the page goes quiet, when a real LIVE
  // starts, or when someone else turned Test mode off. It never starts during a real LIVE and never takes over Test mode that
  // someone else started.
  // What was on stream (the game, the layers, whether the screen was cleared) and the layout mode are remembered at the start
  // and put back at the end, then compared with what the stream source reports (REL-9). Not when a real LIVE connects: from
  // then on the stream is the creator's, so only what the practice itself started is ended.
  let PR = null, restoring = null
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const streamNow = () => { const s = dep('stream'); try { const o = s && s.get(); return o && typeof o.game === 'string' ? { game: o.game, extra: [...(o.extra || [])], always: { ...(o.always || {}) }, cleared: !!o.cleared } : null } catch { return null } }
  const modeNow = () => { try { const L = dep('layout') && dep('layout').get(); return L ? L.mode : null } catch { return null } }
  const diffs = (was, cur) => { const out = []; if (!was || !cur) return out
    if (was.game !== cur.game) out.push('the game on stream'); if ([...was.extra].sort().join() !== [...cur.extra].sort().join()) out.push('the layers on stream')
    if (Object.keys(was.always).some(k => !!was.always[k] !== !!cur.always[k])) out.push('the tools that are always on'); if (was.cleared !== cur.cleared) out.push('the cleared screen'); return out }
  async function putBack(P0) {
    const F = dep('flow'); try { if (F && F.settle) F.settle() } catch {}
    const was = P0.stream, lay = () => P0.mode !== null && modeNow() !== null && modeNow() !== P0.mode ? ['the layout mode'] : []
    if (!was) return { stream: 'unknown', left: lay() }
    await sleep(P0.settleMs)                       // the source reports a moment after each change
    let d = diffs(was, streamNow()); const changed = d.length > 0
    for (let n = 0; n < 2 && d.length; n++) {
      for (const m of [{ cmd: 'layers', extra: was.extra, always: was.always }, { cmd: 'game', game: was.game }, { cmd: 'clear', on: was.cleared }]) try { deps.send && deps.send({ type: 'livesrc', ...m }) } catch {}
      for (let i = 0; i < 8 && d.length; i++) { await sleep(P0.settleMs / 2); d = diffs(was, streamNow()) }
    }
    return { stream: d.length ? 'different' : changed ? 'restored' : 'same', left: d.concat(lay()) }
  }
  const T = () => dep('test')
  const practice = {
    async start({ level, settleMs = 1500 } = {}) {
      if (restoring) await restoring
      const t = T(); if (!t || !t.set) return { ok: false, why: 'unavailable', error: 'Test mode is not available.' }
      if (PR) { PR.last = now(); return { ok: true, again: true, source: !!PR.stream } }
      if (t.live && t.live()) return { ok: false, why: 'live', error: 'You are LIVE right now, so Practice LIVE stays off.' }
      if (t.on && t.on()) return { ok: false, why: 'test-on', error: 'Test mode is already on, so Practice LIVE did not take it over.' }
      const was = level && t.config ? (t.config() || {}).level : undefined
      // is a stream source open right now? It answers a hello; without an answer nothing on stream can be shown or put back,
      // and the page says so instead of "watch your overlays" (REL-12)
      const src = dep('stream'), t0 = Date.now(); let open = false
      if (src) { try { deps.send && deps.send({ type: 'livesrc', cmd: 'hello' }) } catch {} for (let i = 0; i < 12 && !open; i++) { const o = src.get(); open = !!o && (o.at === undefined || o.at >= t0); if (!open) await sleep(settleMs / 12) } }
      const before = open ? streamNow() : null
      t.set(true, level); PR = { since: now(), last: now(), level: was, stream: before, mode: modeNow(), settleMs }
      return { ok: true, source: open }
    },
    ping() { if (PR) PR.last = now(); return { ok: !!PR } },
    async stop({ live = false } = {}) {
      if (!PR) { if (restoring) return restoring; return { ok: true, idle: true } }
      const t = T(), P0 = PR; PR = null; try { if (t && t.set) t.set(false, P0.level) } catch {}
      if (live) { const F = dep('flow'); try { if (F && F.settle) F.settle() } catch {} return { ok: true } }
      restoring = putBack(P0).then(r => ({ ok: true, ...r })).catch(() => ({ ok: true, stream: 'unknown', left: [] })).finally(() => { restoring = null })
      return restoring
    },
    check() {
      if (!PR) return
      const t = T(); if (!t) { PR = null; return }
      if (t.live && t.live()) { practice.stop({ live: true }); return }
      if (t.on && !t.on()) { PR = null; return }   // someone else turned it off: let go
      if (now() - PR.last > LEASE_MS) practice.stop()
    }
  }
  if (watch) { const iv = setInterval(() => practice.check(), 5000); if (iv.unref) iv.unref() }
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
        if (j.op === 'recover') return json(await api.recover())
        if (j.op === 'practice') return json(j.cmd === 'start' ? await practice.start({ level: j.level }) : j.cmd === 'ping' ? practice.ping() : j.cmd === 'finish' ? await practice.stop() : (practice.stop(), { ok: true }))   // 'stop' answers at once and puts the stream back behind it; 'finish' waits and says how that went
        json({ error: 'unknown op' }, 400)
      } catch (e) { json({ ok: false, error: String(e && e.message || e).slice(0, 160) }, 500) } })
    return true
  }
  return { route, practice, ...api }
}
