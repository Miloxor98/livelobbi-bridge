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
// Contract (see QA/GUIDED_SETUP.md in the site repo):
//   answers  cleanAnswers(raw)        what the creator said; only questions that change the plan are asked (QUESTIONS[].show)
//   plan     makePlan(answers, ctx)   { items: [{ id, area, title, detail, op, args }], prefs } built from PROFILES, merged
//   apply    S.apply(answers)         runs every item through its owner, collects the inverse of each into a restore point
//   undo     S.undo(id?)              runs a restore point's inverses in reverse; anything already gone is skipped
// What it never touches: sign-in, memberships, purchases, private links, credentials, the creator's own flows, commands and
// sets (it only ADDS its own, tagged, and Undo removes only those), and settings of areas the answers do not touch.
import fs from 'fs'
import path from 'path'
import { writeAtomic } from './safefile.mjs'

// ---------- the questions ----------
// show(a): asked only when the answer can change the plan. opts: [value, label, hint]
export const QUESTIONS = [
  { id: 'kinds', t: 'What kind of streamer are you?', help: 'Pick one or more.', multi: true, opts: [['battle', 'Battle creator', 'I do TikTok battles and want my score, MVPs and punishments on screen'], ['gamenight', 'Game Night host', 'My viewers play games with me in chat'], ['social', 'Social and community', 'I talk, hang out and celebrate my viewers']] },
  { id: 'battles', t: 'Do you do TikTok battles too?', show: a => !a.kinds.includes('battle'), opts: [['often', 'Often'], ['sometimes', 'Sometimes'], ['never', 'Never']] },
  { id: 'style', t: 'What carries your stream most?', show: a => a.kinds.includes('social') && (a.kinds.includes('gamenight') || a.kinds.includes('battle')), opts: [['games', 'Games and battles'], ['talk', 'Talking with chat'], ['mix', 'An even mix']] },
  { id: 'auto', t: 'How much should LiveLobbi do by itself?', opts: [['little', 'Only what I press', 'Nothing starts by itself'], ['some', 'A little help', 'Thank-yous and celebrations start by themselves'], ['lots', 'Run the show', 'Gifts and chat start games and effects too']] },
  { id: 'look', t: 'Which look suits your stream?', opts: [['bold', 'Bold and fiery'], ['royal', 'Royal and gold'], ['clean', 'Clean and bright'], ['cute', 'Soft and cute']] },
  { id: 'extras', t: 'What do you want on?', multi: true, opts: [['alerts', 'Gift and follow alerts'], ['gifts', 'Gifts that start things', 'Viewers use gifts to spin wheels and start games'], ['voice', 'Voice commands', 'Say "Lobbi, play trivia"']] },
  { id: 'record', t: 'Should LiveLobbi save your best moments?', opts: [['off', 'No'], ['highlights', 'Big moments only'], ['lots', 'Every highlight']] },
  { id: 'calibrate', t: 'Mark the parts of your screen to keep clear?', help: 'Your face and TikTok\'s own buttons. It takes a minute and every game then stays out of the way.', show: (a, ctx) => !(ctx && ctx.calibrated), opts: [['now', 'Yes, mark them now'], ['later', 'Later']] }
]
const QIDS = QUESTIONS.map(q => q.id)

export function cleanAnswers(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}, pick = (id, v, d) => { const q = QUESTIONS.find(x => x.id === id); return q.opts.some(o => o[0] === v) ? v : d }
  const kinds = [...new Set((Array.isArray(r.kinds) ? r.kinds : []).filter(k => ['battle', 'gamenight', 'social'].includes(k)))]
  const a = { v: 1, kinds: kinds.length ? kinds : ['social'] }
  a.battles = a.kinds.includes('battle') ? 'often' : pick('battles', r.battles, 'never')
  a.style = a.kinds.length === 1 ? (a.kinds[0] === 'social' ? 'talk' : 'games') : QUESTIONS[2].show(a) ? pick('style', r.style, 'mix') : 'games'
  a.auto = pick('auto', r.auto, 'some'); a.look = pick('look', r.look, 'bold')
  a.extras = [...new Set((Array.isArray(r.extras) ? r.extras : ['alerts']).filter(x => ['alerts', 'gifts', 'voice'].includes(x)))]
  a.record = pick('record', r.record, 'highlights'); a.calibrate = pick('calibrate', r.calibrate, 'later')
  return a
}
// the questions to show now, given the answers so far (adapts as they answer)
export const questionsFor = (raw, ctx = {}) => { const a = cleanAnswers(raw); return QUESTIONS.filter(q => !q.show || q.show(a, ctx)).map(({ show, ...q }) => q) }

// ---------- presentation profiles (shared contract; games adopt it through LL_PLACE.panels) ----------
// For each moment of a game, which panels show in each mode. 'immersive' is reserved (paused): it behaves as 'automated'.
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
const THEME = { bold: 'inferno', royal: 'gold', clean: 'pearl', cute: 'blush' }
const GAMES = { battle: ['battle', 'scoreboard', 'wheel'], gamenight: ['gamenight', 'trivia', 'hangon', 'wordrace', 'scramble', 'feud'], social: ['essentials', 'wheel', 'hottakes', 'likely', 'overlays'] }
const F = (id, answers, why) => ({ op: 'flow', args: { template: id, answers }, why })
export function makePlan(raw, ctx = {}) {
  const a = cleanAnswers(raw), items = [], add = (area, id, title, detail, op, args) => { if (!items.some(i => i.id === id)) items.push({ id, area, title, detail, op, args }) }
  const battle = a.kinds.includes('battle') || a.battles !== 'never', gn = a.kinds.includes('gamenight'), social = a.kinds.includes('social')
  const autoOn = a.auto !== 'little', lots = a.auto === 'lots', gifts = a.extras.includes('gifts'), alerts = a.extras.includes('alerts')
  // presentation and layout
  const mode = a.style === 'talk' ? 'compact' : lots ? 'automated' : a.style === 'mix' ? 'automated' : 'regular'
  add('layout', 'layout.mode', 'Game layout: ' + { regular: 'Regular', compact: 'Compact', automated: 'Automated' }[mode],
    { regular: 'Full-size boards, placed around your face and TikTok\'s buttons.', compact: 'Smaller cards in the corners, so you stay the star.', automated: 'Full size while something happens, small while the game waits.' }[mode], 'layout', { mode })
  if (a.calibrate === 'now') add('layout', 'layout.calibrate', 'Mark your screen', 'Opens the screen marker after setup: drag boxes over your face and TikTok\'s parts.', 'note', { open: '/play/layout/control.html' })
  // theme, favorites, recommended games
  const fav = [...new Set([].concat(battle ? GAMES.battle : [], gn ? GAMES.gamenight : [], social ? GAMES.social : []))]
  add('theme', 'theme', 'Theme: ' + { inferno: 'Inferno', gold: 'Royal Gold', pearl: 'Pearl', blush: 'Blush' }[THEME[a.look]], 'New overlays you add start in this theme. You can still switch any game.', 'prefs', { theme: THEME[a.look] })
  add('games', 'favorites', 'Favorites', 'Pinned in the Control Center: ' + fav.slice(0, 6).join(', ') + '.', 'prefs', { favorites: fav.slice(0, 8), recommended: fav.slice(0, 4) })
  // the screen to start with: one layout set per kind (the Control Center's "Layout sets", switched with a hotkey or chat)
  if (battle) add('sets', 'set.battle', 'Layout set: Battle', 'Battle Scoreboard on stream with Battle Tools (MVP, punishment wheel) as a layer.', 'set', { name: 'Battle', onAir: 'scoreboard', extra: ['battle'].concat(alerts ? ['essentials'] : []) })
  if (gn) add('sets', 'set.games', 'Layout set: Game Night', 'Game Night on stream' + (alerts ? ' with alerts as a layer.' : '.'), 'set', { name: 'Game Night', onAir: 'gamenight', extra: alerts ? ['essentials'] : [] })
  if (social) add('sets', 'set.social', 'Layout set: Hang out', 'Essentials (alerts, goals, chat on screen) with the wheel ready.', 'set', { name: 'Hang out', onAir: 'essentials', extra: [] })
  // LobbiFlow: what starts by itself
  if (autoOn && battle) add('flows', 'flow.battle-win', 'When you win a battle', 'Big WE WON! words and an effect, by itself.', 'flow', { template: 'battle-win', answers: { how: 'auto', text: 'WE WON!', effect: 'random' } })
  if (autoOn && alerts) { add('flows', 'flow.follow-thanks', 'A follow says thanks', 'A short thank-you on screen.', 'flow', { template: 'follow-thanks', answers: {} }); if (social) add('flows', 'flow.share-thanks', 'A share says thanks', 'A short thank-you on screen.', 'flow', { template: 'share-thanks', answers: {} }) }
  if (autoOn && social) add('flows', 'flow.sub-celebrate', 'New subscriber celebration', 'A celebration with their name.', 'flow', { template: 'sub-celebrate', answers: {} })
  if (gifts && battle) add('flows', 'flow.battle-punish', 'A Galaxy spins the punishment wheel', 'During a battle, a Galaxy spins the punishment wheel.', 'flow', { template: 'battle-punish', answers: { gift: 'Galaxy' } })
  if (gifts && social) add('flows', 'flow.gift-wheel', 'A Doughnut spins the wheel', 'Puts Spin the Wheel on, spins it, then puts back what was on.', 'flow', { template: 'gift-wheel', answers: { gift: 'Doughnut', back: 'before' } })
  if (gifts && gn && lots) add('flows', 'flow.gift-next', 'A Galaxy moves Game Night on', 'Skips to the next game in the plan.', 'flow', { template: 'gift-next', answers: { gift: 'Galaxy' } })
  if (lots && gn) add('flows', 'flow.chat-game', 'Chat types !trivia to start Trivia', 'Anyone can start a round when nothing is on.', 'flow', { template: 'chat-game', answers: { word: '!trivia', game: 'trivia' } })
  if (lots && alerts) add('flows', 'flow.gift-effect', 'A big gift plays an effect', 'A Lion or bigger plays an Overlay FX effect.', 'flow', { template: 'gift-effect', answers: { minCoins: 29999 } })
  if (a.record !== 'off') add('flows', 'flow.gift-moment', 'A big gift saves a Moment', 'Saves the last seconds as a clip when a big gift lands.', 'flow', { template: 'gift-moment', answers: { minCoins: a.record === 'lots' ? 1000 : 29999 } })
  // LobbiVoice: ready-made commands that fit
  if (a.extras.includes('voice')) {
    const V = [['next game', 'gn.nextgame', {}, gn], ['spin punishment wheel', 'tool.battle', {}, battle], ['play trivia', 'game.play', { id: 'trivia' }, gn], ['spin the wheel', 'game.play', { id: 'wheel' }, social || gifts], ['go back', 'game.back', {}, true], ['clear the screen', 'screen.hide', {}, true]]
    for (const [ph, id, args, on] of V) if (on) add('voice', 'voice.' + ph.replace(/ /g, '-'), 'Voice: "Lobbi, ' + ph + '"', '', 'voice', { name: ph[0].toUpperCase() + ph.slice(1), phrase: ph, action: { id, args } })
  }
  // recording
  add('recording', 'record', 'Moments: ' + { off: 'off', highlights: 'big moments only', lots: 'every highlight' }[a.record], a.record === 'off' ? 'Nothing is saved by itself.' : 'Clips stay on this computer.', 'prefs', { record: a.record })
  // the demo: Test mode at a level that fits
  add('demo', 'test.level', 'Practice LIVE: ' + (lots ? 'busy' : 'normal'), 'The simulated LIVE at the end uses this level. Nothing reaches TikTok.', 'test', { level: lots ? 'busy' : 'normal' })
  const prefs = { theme: THEME[a.look], present: mode, favorites: fav.slice(0, 8), recommended: fav.slice(0, 4), kinds: a.kinds }
  return { answers: a, items, prefs }
}

// ---------- apply, restore points, undo ----------
// deps: { flow: { fromTemplate(template, answers) -> { id }, remove(id) }, voice: { add(cmd) -> { id }, del(id) } | null,
//         layout: { get(), set(p) } | null, sets: { save(j) -> { id }, del(id) } | null, test: { config(), configure(j) } | null,
//       }. Any missing system: its items are skipped and reported, never faked.
export function makeSetup({ HOME, deps = {}, now = () => Date.now(), can = () => true }) {
  const FILE = path.join(HOME, 'setup.json'), KEEP = 5
  let D = (() => { try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return j && typeof j === 'object' ? j : null } catch { return null } })() || { v: 1, answers: null, prefs: {}, points: [] }
  const save = () => { try { writeAtomic(FILE, JSON.stringify(D)) } catch {} }
  const copy = o => JSON.parse(JSON.stringify(o))
  // one item through its owner; returns its inverse (what Undo runs), or throws with a plain reason
  async function run(it) {
    const A = it.args
    if (it.op === 'note') return null
    if (it.op === 'prefs') { const was = copy(D.prefs); D.prefs = { ...D.prefs, ...A }; return { op: 'prefs', prefs: was } }
    if (it.op === 'layout') { if (!deps.layout) throw new Error('Layouts are not on for this account'); const was = deps.layout.get(); deps.layout.set({ mode: A.mode }); return { op: 'layout', mode: was && was.mode } }
    if (it.op === 'set') { if (!deps.sets) throw new Error('Layout sets are not available'); const r = await deps.sets.save(A); if (!r || r.ok === false) throw new Error(r && r.error || 'not saved'); return { op: 'set', id: r.id } }
    if (it.op === 'flow') { if (!deps.flow) throw new Error('LobbiFlow is not on for this account'); const r = await deps.flow.fromTemplate(A.template, A.answers); return { op: 'flow', id: r.id } }
    if (it.op === 'voice') { if (!deps.voice) throw new Error('LobbiVoice is not on for this account'); const r = await deps.voice.add({ name: A.name, phrases: [A.phrase], action: A.action, tag: 'setup' }); if (!r || r.error) throw new Error(r && r.error || 'not added'); return { op: 'voice', id: r.id } }
    if (it.op === 'test') { if (!deps.test) throw new Error('Test mode is not available'); const was = copy(deps.test.config()); deps.test.configure({ ...was, level: A.level }); return { op: 'test', cfg: was } }
    throw new Error('unknown step')
  }
  async function inverse(u) {
    if (u.op === 'prefs') D.prefs = u.prefs
    else if (u.op === 'layout' && deps.layout && u.mode) deps.layout.set({ mode: u.mode })
    else if (u.op === 'set' && deps.sets) await deps.sets.del(u.id)
    else if (u.op === 'flow' && deps.flow) await deps.flow.remove(u.id)
    else if (u.op === 'voice' && deps.voice) await deps.voice.del(u.id)
    else if (u.op === 'test' && deps.test) deps.test.configure(u.cfg)
  }
  const api = {
    state: () => ({ answers: D.answers, prefs: D.prefs, points: D.points.map(p => ({ id: p.id, at: p.at, done: p.done.length, skipped: p.skipped.length, undone: !!p.undone })), questions: QUESTIONS.map(({ show, ...q }) => q) }),
    questions: (raw, ctx) => questionsFor(raw, ctx || { calibrated: !!(deps.layout && (deps.layout.get() || {}).calibrated) }),
    plan: raw => makePlan(raw, { calibrated: !!(deps.layout && (deps.layout.get() || {}).calibrated) }),
    // only=[item ids] applies just those (the creator can untick items in the preview)
    async apply(raw, only) {
      const P = api.plan(raw), pick = Array.isArray(only) ? new Set(only) : null
      const pt = { id: 'r' + now().toString(36), at: now(), answers: P.answers, undo: [], done: [], skipped: [] }
      for (const it of P.items) {
        if (pick && !pick.has(it.id)) continue
        try { const u = await run(it); if (u) pt.undo.push(u); pt.done.push(it.id) } catch (e) { pt.skipped.push({ id: it.id, why: String(e && e.message || e).slice(0, 120) }) }
      }
      D.answers = P.answers; D.prefs = { ...D.prefs, present: P.prefs.present, kinds: P.prefs.kinds }
      D.points.push(pt); while (D.points.length > KEEP) D.points.shift(); save()
      return { ok: true, point: pt.id, done: pt.done, skipped: pt.skipped }
    },
    // undo the newest restore point not yet undone (or the one named): everything it added goes, everything it changed comes back
    async undo(id) {
      const pt = id ? D.points.find(p => p.id === id && !p.undone) : [...D.points].reverse().find(p => !p.undone)
      if (!pt) return { ok: false, why: 'Nothing to undo.' }
      const errs = []; for (const u of [...pt.undo].reverse()) { try { await inverse(u) } catch (e) { errs.push(u.op) } }
      pt.undone = now(); save(); return { ok: true, point: pt.id, errors: errs }
    }
  }
  // GET /api/setup (state), POST /api/setup { op: 'questions' | 'plan' | 'apply' | 'undo', answers, only, id }
  function route(url, req, res, cors, { okOrigin = () => true } = {}) {
    if (url.pathname !== '/api/setup') return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.headers.origin && !okOrigin(req)) return json({ error: 'not allowed' }, 403), true
    if (!can()) return json({ ok: false, why: 'off' }), true
    if (req.method === 'GET') return json(api.state()), true
    if (req.method !== 'POST') return json({ error: 'unknown' }, 405), true
    let body = ''; req.on('data', d => { body += d; if (body.length > 20000) req.destroy() })
    req.on('end', async () => { let j; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      try {
        if (j.op === 'questions') return json({ questions: api.questions(j.answers) })
        if (j.op === 'plan') return json(api.plan(j.answers))
        if (j.op === 'apply') return json(await api.apply(j.answers, j.only))
        if (j.op === 'undo') return json(await api.undo(j.id))
        json({ error: 'unknown op' }, 400)
      } catch (e) { json({ ok: false, error: String(e && e.message || e).slice(0, 160) }, 500) } })
    return true
  }
  return { route, ...api }
}
