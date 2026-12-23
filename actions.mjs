// One action system for every way of telling LiveLobbi to do something: Control Center buttons, keyboard hotkeys, Stream
// Deck, LobbiVoice, layout sets and, later, automations. Each action is registered once here and every input runs it the
// same way, with the same cooldown, the same duplicate guard and one history for troubleshooting.
//   A.register('es.flash', { name: 'Flash text', group: 'Essentials', args: { text: 'string', sec: 'number' } }, args => ...)
//   A.run('es.flash', { text: 'x2' }, { src: 'voice', id: 'cmd-12' })
// Sensitive actions (deleting, account or purchase steps, resets) are marked sensitive and never run from voice or from
// a link: only from a button the creator presses in the app.
// can(feature): actions belong to a feature (es.* to essentials, moment.* to moments, voice.* to voice) and are refused,
// and left out of every list, while that feature is not available to this account.
export function makeActions({ send = () => {}, now = () => Date.now(), can = () => true } = {}) {
  const FEAT = { es: 'essentials', moment: 'moments', voice: 'voice' }, open = a => !a.feature || can(a.feature)
  const REG = new Map(), last = new Map(), hist = []
  const SOURCES = ['button', 'hotkey', 'deck', 'voice', 'typed', 'set', 'auto', 'test']   // typed: a command typed in the voice page
  function register(id, meta, fn) {
    if (!/^[a-z][a-z0-9]*(\.[a-z0-9]+)*$/.test(id)) throw new Error('bad action id ' + id)
    REG.set(id, { id, name: meta.name || id, group: meta.group || 'Other', args: meta.args || {}, cooldown: meta.cooldown ?? 700, sensitive: !!meta.sensitive, visual: !!meta.visual, feature: meta.feature || FEAT[id.split('.')[0]] || '', fn })
  }
  // run an action. src: where it came from; key: a caller's id for the request, so the same request twice runs once
  function run(id, args = {}, { src = 'button', key = '' } = {}) {
    const a = REG.get(id), t = now()
    const log = (ok, why) => { hist.unshift({ at: t, id, src, ok, why: why || '', args: brief(args) }); hist.length = Math.min(hist.length, 60); return { ok, why: why || '' } }
    if (!a || !open(a)) return log(false, 'unknown action')
    if (!SOURCES.includes(src)) return log(false, 'unknown source')
    if (a.sensitive && !['button', 'test'].includes(src)) return log(false, 'this one only runs from a button in the app')
    if (key) { if (last.get('k:' + key)) return log(false, 'duplicate'); last.set('k:' + key, t); if (last.size > 500) for (const [k, v] of last) if (t - v > 600000) last.delete(k) }
    const ck = id + '|' + JSON.stringify(args || {})
    if (a.cooldown && last.has(ck) && t - last.get(ck) < a.cooldown) return log(false, 'cooldown')
    const prev = last.get(ck); last.set(ck, t)
    // a run that was refused or did nothing does not start the cooldown (a refused voice command must not block the button)
    const undo = () => { if (prev === undefined) last.delete(ck); else last.set(ck, prev) }
    let r; try { r = a.fn(args || {}, { src }) } catch (e) { undo(); return log(false, 'failed: ' + String(e && e.message || e).slice(0, 80)) }
    if (r === false) { undo(); return log(false, 'nothing to do') }
    send({ type: 'llaction', id, src, at: t })
    return log(true)
  }
  const brief = o => { try { const s = JSON.stringify(o); return s.length > 160 ? s.slice(0, 160) + '...' : s } catch { return '' } }
  const list = () => [...REG.values()].filter(open).map(({ id, name, group, args, sensitive, visual, cooldown }) => ({ id, name, group, args, sensitive, visual, cooldown }))
  // GET /api/act/list, GET /api/act/history, POST /api/act {id, args, src, key}
  function route(url, req, res, cors, { okOrigin = () => true, token = () => '' } = {}) {
    const p = url.pathname; if (!p.startsWith('/api/act')) return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.method === 'GET' && p === '/api/act/list') return json({ actions: list() }), true
    if (req.method === 'GET' && p === '/api/act/history') return json({ items: hist }), true
    if (req.method !== 'POST' || p !== '/api/act') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 20000) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      // LiveLobbi pages may run actions; anything else needs the Stream Deck key from Control Center
      const page = okOrigin(req)
      if (!page && String(j.k || '') !== token()) return json({ ok: false, why: 'wrong key' }, 403)
      // a request that came in with the Stream Deck key (not from a LiveLobbi page) is a deck press: it can never call itself
      // a button or the test harness, so a sensitive action can never run from a link (ACT-1)
      const src = !page ? (j.src === 'voice' || j.src === 'hotkey' ? j.src : 'deck')
        : j.src === 'test' || j.src === 'voice' || j.src === 'deck' || j.src === 'hotkey' ? j.src : 'button'
      json(run(String(j.id || ''), j.args && typeof j.args === 'object' ? j.args : {}, { src, key: String(j.key || '').slice(0, 80) }))
    })
    return true
  }
  return { register, run, list, history: () => hist, route, has: id => REG.has(id) }
}

// The one press each game and tool is run with (next question, spin the wheel, skip the voice), as shared actions, so a
// hotkey, a Stream Deck key, Float or a voice command can press it without the tool's control page being open.
// Each one is a plain message to the tool's overlay, { type, cmd }: the same message its control page sends. The list
// mirrors LLV2.MAIN in the site's assets/ctl.js (tool id: [message type, command, what it does]); keep the two in step.
export const MAIN = {
  // the board games and Chat Decides open, or start the next one
  connect4: ['c4', 'open', 'Open the game'], tictactoe: ['xo', 'open', 'Open the game'], decides: ['dd', 'open', 'Start the next question'],
  king: ['kl', 'next', 'Next round'],
  passbomb: ['pb', 'next', 'Next round'],
  dontmove: ['dm', 'next', 'Next round'],
  // the party games: Next round asks the next one (a game not started yet starts)
  minority: ['mr', 'next', 'Next round'], capfact: ['cf', 'next', 'Next round'], emoji: ['ed', 'next', 'Next round'], doors: ['pd', 'next', 'Next round'], price: ['np', 'next', 'Next round'], memory: ['mm', 'next', 'Next round'], knowme: ['ky', 'next', 'Next round'], crack: ['cc', 'next', 'Next round'], treasure: ['th', 'next', 'Next round'], vschat: ['sv', 'next', 'Next round'], choose: ['ch', 'next', 'Next round'], lyric: ['fl', 'next', 'Next round'], likely: ['ml', 'next', 'Next round'], hotseat: ['hs', 'next', 'Next round'], truths: ['tt', 'next', 'Next round'], guessme: ['gm', 'next', 'Next round'], dares: ['dr', 'next', 'Next round'],
  hottakes: ['ht', 'next', 'Next hot take'], higher: ['hl', 'start', 'New number'], describe: ['di', 'next', 'Next word'], nameit: ['ni', 'next', 'Next category'],
  puzzle: ['pz', 'next', 'Next puzzle'], zoom: ['zm', 'next', 'Next picture'], scramble: ['ws', 'next', 'Next word'], wordchain: ['wc', 'start', 'Start a chain'], wordrace: ['wr', 'next', 'Next round'],
  wheel: ['wh', 'spin', 'Spin the wheel'], tug: ['tug', 'start', 'Start pulling'], feud: ['fb', 'go', 'Next step of Chat Feud'], draw: ['dw', 'go', 'Start or end the drawing round'], battle: ['bt', 'spinWheel', 'Spin the punishment wheel'],
  battlegames: ['bg', 'toggle', 'Hide or show the battle rule'], overlays: ['ov', 'toggle', 'Pause or resume pop-up alerts'], texthooks: ['texthooks', 'next', 'Next hook'], tts: ['tts', 'skip', 'Skip the voice'],
  sounds: ['gs', 'mute', 'Mute or unmute gift sounds'], trivia: ['tq', 'next', 'Next question'], hangon: ['hh', 'newRound', 'New word'], scoreboard: ['sb', 'roundUp', 'Next round'], gamenight: ['gn', 'next', 'Next in Game Night']
}
// the games game.play may put on stream (the tools without a game of their own, like Battle Tools or Gift Sounds, are not games)
export const GAMES = new Set(['king', 'passbomb', 'dontmove', 'minority', 'capfact', 'emoji', 'doors', 'price', 'memory', 'knowme', 'crack', 'treasure', 'vschat', 'choose', 'lyric', 'likely', 'hotseat', 'truths', 'guessme', 'dares', 'hottakes', 'higher', 'describe', 'nameit', 'puzzle', 'zoom', 'scramble', 'wordchain', 'wordrace', 'wheel', 'tug', 'feud', 'draw', 'trivia', 'hangon', 'gamenight', 'connect4', 'tictactoe', 'decides'])
// registers tool.<id> for every entry. emit: how a message reaches the overlays (the Bridge's own send). A short cooldown
// keeps a double press, or a phrase heard twice, from skipping two questions.
export function registerMain(A, emit, { onAir = () => null, now = () => Date.now(), later = setTimeout } = {}) {
  for (const [id, [type, cmd, name]] of Object.entries(MAIN)) A.register('tool.' + id, { name, group: 'Games and tools', cooldown: 1200 }, () => {
    // the punishment wheel lives in Battle Tools: when the one LiveLobbi source says Battle Tools is not on stream, it is put
    // on as a layer first and the wheel spins once it has loaded ("spin the punishment wheel" used to do nothing then, A02-10g).
    // What is already on stays on. If the source never reported what is on, the press is sent as before.
    if (id === 'battle') { const o = onAir(); if (o && typeof o.game === 'string' && o.game !== 'battle' && !(o.extra || []).includes('battle')) {
      emit({ type: 'livesrc', cmd: 'layers', extra: (o.extra || []).concat('battle').slice(-8) }); later(() => emit({ type, cmd }), 2500); return } }
    emit({ type, cmd }) })
  // Game Night: straight to the next game in the plan (the game on now is scored; the standings card is skipped)
  A.register('gn.nextgame', { name: 'Next game in Game Night', group: 'Game Night', cooldown: 1500 }, () => { emit({ type: 'gn', cmd: 'nextGame' }) })
  // a compound command (Assignment 02 task 10): put a game on stream in the one LiveLobbi source, then press its main button
  // once it has loaded ("Lobbi play Hang On", "Lobbi spin the wheel").
  // What was on before is remembered, so game.back can put it back (temporary activities in LobbiFlow, "Lobbi go back";
  // A02-10A, FLOW-BACK-1). The source reports what is on a moment after each change, so for 3 seconds after our own
  // change we go by what we last asked for, not by its last report.
  let asked = null, before = null       // asked: { game, at } our last change; before: { game, mine } what game.back restores, and the game we put on
  const onNow = () => { if (asked && now() - asked.at < 3000) return asked.game; const o = onAir(); return o && typeof o.game === 'string' ? o.game : null }
  const put = game => { asked = { game, at: now() }; emit({ type: 'livesrc', cmd: 'game', game }) }
  A.register('game.play', { name: 'Show a game on stream and start it', group: 'Games and tools', visual: true, cooldown: 3000, args: { id: 'game' } }, a => {
    const id = String((a && a.id) || '').toLowerCase().replace(/[^a-z]/g, ''), m = MAIN[id]; if (!m || !GAMES.has(id)) return false
    const was = onNow(); if (was !== null && was !== id) before = { game: before && before.mine === was ? before.game : was, mine: id }; else if (before) before.mine = id   // a second game.play on top of the first still goes back to what the creator had on
    put(id); later(() => { if (!asked || asked.game === id) emit({ type: m[0], cmd: m[1] }) }, +(a && a.wait) > 0 ? Math.min(8000, +a.wait) : 2500); return true })
  // put back what was on stream before the last game.play (another game, or nothing). Once: a second press has nothing to
  // put back and says so. Unknown when the source never reported what was on.
  A.register('game.back', { name: 'Put back what was on stream before', group: 'Games and tools', visual: true, cooldown: 1000 }, () => {
    if (!before) return false
    // the creator changed the game by hand since: that choice stands, there is nothing of ours to put back
    const cur = onNow(); if (cur !== null && cur !== before.mine) { before = null; return false }
    const g = before.game; before = null; put(g); return true })
  // LobbiArcade: start (the game picked, or the one named), pause, resume, restart, through its stream page's own messages
  const arc = cmd => extra => emit(Object.assign({ type: 'arcade', cmd }, extra || {}))
  A.register('arcade.start', { name: 'Start the Arcade game', group: 'LobbiArcade', visual: true, cooldown: 1500, feature: 'arcade', args: { game: 'arcadegame' } }, a => { const g = String((a && a.game) || '').replace(/[^a-z]/g, ''); if (g) arc('game')({ game: g }); else arc('restart')(); arc('pause')({ on: false }) })
  A.register('arcade.pause', { name: 'Pause the Arcade game', group: 'LobbiArcade', visual: true, cooldown: 800, feature: 'arcade' }, () => arc('pause')({ on: true }))
  A.register('arcade.resume', { name: 'Resume the Arcade game', group: 'LobbiArcade', visual: true, cooldown: 800, feature: 'arcade' }, () => arc('pause')({ on: false }))
  A.register('arcade.restart', { name: 'Restart the Arcade game', group: 'LobbiArcade', visual: true, cooldown: 1500, feature: 'arcade' }, () => arc('restart')())
  return Object.keys(MAIN).map(id => 'tool.' + id).concat('gn.nextgame', 'game.play', 'game.back', 'arcade.start', 'arcade.pause', 'arcade.resume', 'arcade.restart')
}
