// Test mode: a pretend LIVE for practice and testing. Pretend viewers chat, tap, gift, follow, share, arrive and get TikTok-style
// recognition; a pretend battle runs; and pretend contestants answer the game on screen the way real viewers would (a letter in
// Trivia, a letter in Hang On, a choice, a number or digits in the party games).
// Every event goes out exactly like a real one (same types and fields as the TikTok handlers in core.mjs send) and is marked
// test: true, so no real like total, win record, session, recap, gift credit, reward or paid voice ever counts it.
// Settings (names, how often each kind happens, speed, contestants) are kept in <home>/test.json.
import fs from 'fs'; import path from 'path'

export const FAKE = ['skypops', 'halo_queen', 'zay', 'cloudrider', 'milofan99', 'nova', 'kai', 'ava']
const LONG = ['ThisIsAVeryLongTikTokUsername_2026', '✨Princess Nessa 💖✨', 'official.dan.the.creator.real', '中文名字的观众', 'Big Yella 😩❤️']
const PLAYERS = ['ace.player', 'bea_plays', 'cody.k', 'dani.dee', 'eli_99', 'fran.tok', 'gus.gus', 'hana.b', 'ivy.rose', 'jay.dub', 'kemi', 'leo.l']
const WORDS = ['A', 'E', 'I', 'O', 'U', 'R', 'S', 'T', 'N', 'L', 'lets gooo', 'W stream', 'cat', 'pizza', 'guitar', 'angel', 'rocket', 'is it a dog', 'hello!']
const GUESS = ['pizza', 'cat', 'guitar', 'rocket', 'angel', 'sun', 'tiger', 'ocean', 'apple', 'music', 'star', 'cloud', 'dragon', 'coffee']
// how busy the pretend LIVE is: events per tick and ticks per second
export const LEVELS = {
  quiet:  { ms: 2600, n: 1, gift: .03, big: .002, join: .05, like: .2, battle: false, burst: 0 },
  normal: { ms: 1300, n: 1, gift: .06, big: .02, join: .08, like: .3, battle: false, burst: 0 },
  busy:   { ms: 450, n: 1, gift: .1, big: .03, join: .12, like: .5, battle: true, burst: 0 },
  viral:  { ms: 180, n: 2, gift: .14, big: .04, join: .2, like: .7, battle: true, burst: .01 },
  stress: { ms: 60, n: 3, gift: .2, big: .05, join: .3, like: .9, battle: true, burst: .02 }
}
const KINDS = ['chat', 'gift', 'tap', 'like', 'follow', 'share', 'join', 'recog']
export const GIFTS = { Rose: [5655, 1], 'Finger Heart': [5487, 5], Doughnut: [5879, 30], 'Money Gun': [7168, 500], Galaxy: [5600, 1000], Lion: [6369, 29999], 'TikTok Universe': [7934, 44999] }
const DEF = () => ({ level: 'normal', speed: 1, names: [], rates: Object.fromEntries(KINDS.map(k => [k, 1])), players: { on: true, n: 6, smart: 0.35 }, autoBattle: true })
const clamp = (v, a, b, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d }
const cleanName = s => String(s || '').replace(/[<>"'`\\\u0000-\u001f]/g, '').trim().slice(0, 32)
export function cleanCfg(j, base = DEF()) {
  const o = DEF(); j = j && typeof j === 'object' ? j : {}
  o.level = LEVELS[j.level] ? j.level : base.level
  o.speed = clamp(j.speed ?? base.speed, 0.25, 4, 1)
  const names = Array.isArray(j.names) ? j.names : typeof j.names === 'string' ? j.names.split(/[,\n]/) : base.names
  o.names = [...new Set(names.map(cleanName).filter(Boolean))].slice(0, 40)
  for (const k of KINDS) o.rates[k] = clamp((j.rates || {})[k] ?? (base.rates || {})[k], 0, 3, 1)
  const p = j.players || base.players || {}
  o.players = { on: p.on !== false, n: clamp(p.n, 1, 12, 6) | 0, smart: clamp(p.smart, 0, 1, 0.35) }
  o.autoBattle = (j.autoBattle ?? base.autoBattle) !== false
  return o
}

export function makeTestMode({ HOME, send, username = () => '', likeTotal = () => 0, say = () => {}, onChange = () => {} }) {
  const F = HOME ? path.join(HOME, 'test.json') : ''
  let C = cleanCfg((() => { try { return F && JSON.parse(fs.readFileSync(F, 'utf8')) } catch { return null } })())
  const save = () => { if (!F) return; try { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify(C)); fs.renameSync(F + '.tmp', F) } catch {} }
  let on = false, tickT = null, battleT = null, likes = 0, mid = 0, B = null
  const later = (fn, ms) => setTimeout(() => { if (on) fn() }, ms)
  const out = ev => send({ ...ev, test: true })
  const R = k => C.rates[k] ?? 1

  // ---------- pretend viewers ----------
  const easy = () => C.level === 'quiet' || C.level === 'normal'
  const hash = n => Math.abs([...n].reduce((a, c) => a * 31 + c.charCodeAt(0) | 0, 7))
  function userOf(n) {
    const k = hash(n), lvl = !C.names.length && easy() && FAKE.includes(n) ? FAKE.indexOf(n) * 6 + 1 : 1 + k % 50
    return { id: 'test_' + n, handle: n, name: n, avatar: '', lvl, fan: k % 3 ? 0 : 1 + k % 20, mod: n === 'zay', fol: 1, ...(k % 7 === 0 ? { sub: true } : {}) }
  }
  function fakeUser() {
    const pool = C.names.length ? C.names : easy() ? FAKE : FAKE.concat(LONG)
    return userOf(pool[Math.random() * pool.length | 0])
  }
  function gift(u, name = 'Rose', count = 1) {
    const [id, each] = GIFTS[name] || [0, 1], n = Math.max(1, count | 0)
    if (n > 3 && each < 10) for (let k = 1; k < n; k += 3) later(() => out({ type: 'giftTap', user: u, gift: name, giftId: id, coinsEach: each, count: k, image: '' }), k * 120)
    later(() => out({ type: 'gift', user: u, gift: name, giftId: id, coinsEach: each, count: n, coins: each * n, image: '' }), n > 3 && each < 10 ? n * 120 : 30)
  }
  // TikTok-style recognition, in the same shapes the Bridge sends for real ones (recog.mjs)
  function recog(u, kind) {
    kind = kind || ['gradeEnter', 'fanEnter', 'sub', 'levelup'][Math.random() * 4 | 0]
    if (kind === 'gradeEnter') out({ type: 'banner', kind, user: u, level: u.lvl || 20 })
    else if (kind === 'fanEnter') out({ type: 'banner', kind, user: { ...u, fan: u.fan || 8 }, level: u.fan || 8 })
    else if (kind === 'sub') out({ type: 'banner', kind: 'sub', user: { ...u, sub: true }, months: 1 })
    else if (kind === 'subGift') out({ type: 'banner', kind: 'subGift', user: u, count: 5 })
    else if (kind === 'levelup') out({ type: 'levelup', kind: Math.random() < .5 ? 'gifter' : 'fan', user: u, level: Math.min(50, (u.lvl || 1) + 1) })
    else if (kind === 'rank') out({ type: 'banner', kind: 'rank', text: '@' + u.handle + ' is now Top 3 in the room' })
  }
  function tick() {
    const L = LEVELS[C.level] || LEVELS.normal
    for (let i = 0; i < L.n; i++) {
      const u = fakeUser(), r = Math.random()
      if (Math.random() < Math.min(1, R('chat'))) out({ type: 'chat', user: u, text: WORDS[Math.random() * WORDS.length | 0], mid: 'test' + (++mid) })
      if (Math.random() < L.join * R('join')) out({ type: 'join', user: u })
      if (r < L.gift * R('gift')) gift(u, 'Rose', 1 + (Math.random() * (C.level === 'quiet' ? 3 : 15) | 0))
      else if (r < (L.gift * R('gift')) + L.big * R('gift')) gift(u, Math.random() < .5 ? 'Galaxy' : Math.random() < .7 ? 'Lion' : 'TikTok Universe', 1)
      if (Math.random() < .04 * R('follow')) out({ type: 'follow', user: u })
      if (Math.random() < .02 * R('share')) out({ type: 'share', user: u })
      if (Math.random() < .015 * R('recog')) recog(u)
      if (Math.random() < .03) out({ type: 'viewers', count: { quiet: 20, normal: 120, busy: 900, viral: 12000, stress: 40000 }[C.level] + (Math.random() * 60 | 0) })
      if (Math.random() < L.like * R('like')) { const c = ({ quiet: 3, normal: 7, busy: 15, viral: 40, stress: 90 }[C.level] || 7) * Math.max(1, R('tap')) | 0; likes += c; out({ type: 'like', user: u, count: c, total: likeTotal() + likes }) }   // the real like total is never touched
    }
    if (L.burst && Math.random() < L.burst) for (let k = 0; k < 30; k++) later(() => { const u = fakeUser(); out({ type: 'chat', user: u, text: 'W', mid: 'test' + (++mid) }); if (k % 5 === 0) gift(u, 'Finger Heart', 1) }, k * 40)
    if (C.players.on) contestants()
  }

  // ---------- pretend contestants: they answer the game that is on screen ----------
  // Games tell the Bridge what they are doing (their <game>state message). From that, a contestant knows what a fitting
  // answer is: a letter for Trivia, an unused letter for Hang On, a choice, a number, a code or a word in the party games.
  const WANT = new Map()   // game -> { want, at, round }
  const answered = new Map()   // round key -> Set of contestant names that answered
  function wantOf(type, s) {
    if (!s || typeof s !== 'object') return null
    if (type === 'tqstate') return s.phase === 'ask' && s.q && Array.isArray(s.q.opts) ? { k: 'choice', n: Math.min(4, s.q.opts.length), right: s.q.opts.findIndex(o => o && o.ok), round: 'tq' + s.n } : null
    if (type === 'hhstate') { if (s.over || !s.word) return null; const used = [...(s.guessed || []), ...(s.wrong || [])]; return { k: 'letter', used, word: String(s.word).toUpperCase(), solve: !!(s.opts && s.opts.solve), round: 'hh' + (s.gid || '') + s.word, multi: true } }
    if (s.kind && s.phase === 'open') {
      const it = s.item || {}, round = type + (s.round || 0) + (it.q || '')
      if (s.kind === 'choice') return { k: 'choice', n: Math.max(2, Math.min(4, (it.o || []).length || 2)), round }
      if (s.kind === 'number') return { k: 'number', round }
      if (s.kind === 'memory' || s.kind === 'code') return { k: 'digits', len: Math.max(3, String((it.tiles || []).length || 4) | 0), round }
      if (s.kind === 'text') return { k: 'text', round }
      if (s.kind === 'throne') return { k: 'say', words: ['claim'], round, multi: true }
      if (s.kind === 'bomb') return { k: 'say', words: ['hi', 'pass', 'me!'], round, multi: true }
      if (s.kind === 'light') return { k: 'say', words: ['go', 'step', 'move'], round, multi: true }
    }
    return null
  }
  function heard(ev) {
    if (!ev || typeof ev.type !== 'string' || !/state$/.test(ev.type)) return
    const w = wantOf(ev.type, ev.state)
    if (w) WANT.set(ev.type, { ...w, at: Date.now() }); else WANT.delete(ev.type)
  }
  const players = () => (C.names.length ? C.names : PLAYERS).slice(0, C.players.n)
  function answer(w, name) {
    const smart = Math.random() < C.players.smart
    if (w.k === 'choice') return 'ABCD'[smart && w.right >= 0 ? w.right : Math.random() * w.n | 0]
    if (w.k === 'letter') {
      const left = [...new Set(w.word.replace(/[^A-Z]/g, ''))].filter(c => !w.used.includes(c)), any = 'ETAOINSHRDLUCMFWYPBGVKQJXZ'.split('').filter(c => !w.used.includes(c))
      if (smart && w.solve && left.length <= 2 && Math.random() < .5) return w.word
      const pool = smart && left.length ? left : any; return pool.length ? pool[Math.random() * pool.length | 0] : ''
    }
    if (w.k === 'number') return String(1 + (Math.random() * 100 | 0))
    if (w.k === 'digits') return Array.from({ length: w.len }, () => Math.random() * 10 | 0).join('')
    if (w.k === 'text') return GUESS[Math.random() * GUESS.length | 0]
    if (w.k === 'say') return w.words[Math.random() * w.words.length | 0]
    return ''
  }
  function contestants() {
    const now = Date.now()
    for (const [g, w] of WANT) {
      if (now - w.at > 30000) { WANT.delete(g); continue }
      const seen = answered.get(w.round) || new Set(); answered.set(w.round, seen); if (answered.size > 60) answered.delete(answered.keys().next().value)
      for (const n of players()) {
        if (!w.multi && seen.has(n)) continue
        if (Math.random() > (w.multi ? .25 : .35)) continue   // not everyone at once: answers trickle in like real chat
        const text = answer(w, n); if (!text) continue
        seen.add(n); const u = userOf(n)
        // a simulated viewer who is still typing when the question closes or the game moves on says nothing (QA O07)
        later(() => { const cur = WANT.get(g); if (!cur || cur.round !== w.round) return; out({ type: 'chat', user: { ...u, id: 'test_p_' + n }, text, mid: 'test' + (++mid) }) }, Math.random() * 900 | 0)
        if (w.k === 'letter') w.used = [...w.used, text]
      }
    }
  }

  // ---------- pretend battle ----------
  function battleStart({ secs = 90, opponent = 'opponent.test' } = {}) {
    clearTimeout(battleT)
    const start = Date.now()
    B = { id: 'test' + start, start, end: start + clamp(secs, 20, 600, 90) * 1000, us: 0, them: 0, opp: cleanName(opponent) || 'opponent.test', manual: true }
    out({ type: 'battleStart', battleId: B.id, anchors: [{ userId: 'test_me', nickname: username() || 'You' }, { userId: 'test_opp', nickname: B.opp }] })
    battleScore(0, 0); battleLoop(); return B
  }
  const hosts = () => [{ userId: 'test_me', handle: username() || 'you', name: username() || 'You', score: B.us, me: true, top: [] }, { userId: 'test_opp', handle: B.opp, name: B.opp, score: B.them, top: [] }]
  function battleScore(us = 0, them = 0, set) {
    if (!B) return null
    if (set) { B.us = Math.max(0, us | 0); B.them = Math.max(0, them | 0) } else { B.us = Math.max(0, B.us + (us | 0)); B.them = Math.max(0, B.them + (them | 0)) }
    out({ type: 'battleScore', battleId: B.id, hosts: hosts(), start: B.start, end: B.end, now: Date.now() }); return B
  }
  // result: 'win' | 'lose' | 'draw' (or by the scores when not given)
  function battleEnd(result) {
    if (!B) return null
    clearTimeout(battleT)
    const r = result === 'win' || result === 'lose' || result === 'draw' ? result : B.us > B.them ? 'win' : B.us < B.them ? 'lose' : 'draw'
    const opp = r === 'win' ? 'lose' : r === 'lose' ? 'win' : 'draw'
    out({ type: 'battleEnd', battleId: B.id, results: [{ userId: 'test_me', handle: username() || 'you', name: username() || 'You', result: r, score: B.us }, { userId: 'test_opp', handle: B.opp, name: B.opp, result: opp, score: B.them }] })
    const done = { ...B, result: r }; B = null
    if (on && C.autoBattle && (LEVELS[C.level] || {}).battle) battleT = setTimeout(() => autoBattle(), 20000)
    return done
  }
  function battleLoop() {
    clearTimeout(battleT); if (!B) return
    battleT = setTimeout(() => {
      if (!B) return
      if (!B.manual) { battleScore(Math.random() * 400 | 0, Math.random() * 420 | 0); const o = userOf(FAKE[Math.random() * FAKE.length | 0]); if (Math.random() < .5) out({ type: 'oppChat', room: B.opp, user: o, text: 'push!' }); if (Math.random() < .2) out({ type: 'oppEv', kind: 'gift', room: B.opp, at: Date.now(), user: o, gift: 'Rose', coins: 5 }) }
      if (Date.now() - B.start > 30000 && Date.now() - B.start < 33000) out({ type: 'battleTask', kind: 'buff', multi: 2, shown: 2, result: 0, battleId: B.id })
      if (Date.now() >= B.end) battleEnd(); else battleLoop()
    }, 2000)
  }
  function autoBattle() { if (!on || !C.autoBattle || !(LEVELS[C.level] || {}).battle) return; battleStart(); B.manual = false }

  // ---------- switching on and off ----------
  function set(v, level) {
    if (level && LEVELS[level]) { C.level = level; save() }
    on = !!v; clearInterval(tickT); clearTimeout(battleT); likes = 0
    if (!on) { if (B) battleEnd(); B = null; say('   Test mode off.'); onChange(on, C.level); return }
    say('   Test mode on (' + C.level + '): pretend viewers are chatting.')
    tickT = setInterval(tick, Math.max(40, ((LEVELS[C.level] || LEVELS.normal).ms / C.speed) | 0))
    if (C.autoBattle && (LEVELS[C.level] || {}).battle) battleT = setTimeout(autoBattle, 3000)
    onChange(on, C.level)
  }
  function configure(j) { C = cleanCfg(j, C); save(); if (on) set(true) ; return C }

  // one event now, from Test mode's page (it works whether or not the pretend LIVE is running)
  function fire(kind, o = {}) {
    const u = o.name ? userOf(cleanName(o.name)) : fakeUser()
    if (o.level) u.lvl = clamp(o.level, 1, 50, u.lvl)
    if (o.fan) u.fan = clamp(o.fan, 1, 50, u.fan)
    if (kind === 'chat') { const text = String(o.text || '').slice(0, 300).trim(); if (!text) return false; send({ type: 'chat', user: u, text, mid: 'test' + (++mid), test: true }); return true }
    if (kind === 'gift') { const own = typeof o.gift === 'string' ? cleanName(o.gift) : '', g = Object.keys(GIFTS).find(k => k.toLowerCase() === own.toLowerCase()) || own || 'Rose'   // a gift not in the list goes out under its own name, so a flow set to it can be tried
      const n = clamp(o.count, 1, 99, 1) | 0, [id, each] = GIFTS[g] || [0, clamp(o.coins, 1, 44999, 1) | 0]; send({ type: 'gift', user: u, gift: g, giftId: id, coinsEach: each, count: n, coins: each * n, image: '', test: true }); return true }
    if (kind === 'tap') { const c = clamp(o.count, 1, 500, 15) | 0; likes += c; send({ type: 'like', user: u, count: c, total: likeTotal() + likes, test: true }); return true }
    if (kind === 'follow' || kind === 'share' || kind === 'join') { send({ type: kind, user: u, test: true }); return true }
    if (['gradeEnter', 'fanEnter', 'sub', 'subGift', 'levelup', 'rank'].includes(kind)) { const w = on; on = true; recog(u, kind); on = w; return true }
    return false
  }

  // ---------- the Bridge's address book for Test mode ----------
  // GET /test (the page); GET /api/test (state); POST /api/test {level} | {on:false} (the old switch, unchanged);
  // POST /api/test/config, /api/test/fire {kind,...}, /api/test/battle {action:'start'|'score'|'end', ...}
  function route(url, req, res, cors, { okOrigin = () => true, page = '' } = {}) {
    const p = url.pathname
    if (p === '/test' && req.method === 'GET' && page) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(page); return true }
    if (!p.startsWith('/api/test')) return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.headers.origin && !okOrigin(req)) return json({ error: 'not allowed' }, 403), true
    if (req.method === 'GET' && (p === '/api/test' || p === '/api/test/config')) return json(info()), true
    if (req.method !== 'POST') return json({ error: 'unknown' }, 405), true
    let b = ''; req.on('data', d => { b += d; if (b.length > 8000) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(b || '{}') } catch { return json({ error: 'bad json' }, 400) }
      if (p === '/api/test') { if (j.on === false) set(false); else if (j.level && LEVELS[j.level]) set(true, j.level); else set(!on); return json({ ok: true, test: on, level: C.level }) }
      if (p === '/api/test/config') return json({ ok: true, ...info(configure(j)) })
      if (p === '/api/test/fire') return json({ ok: fire(String(j.kind || ''), j) })
      if (p === '/api/test/battle') {
        const a = j.action, r = a === 'start' ? battleStart(j) : a === 'score' ? battleScore(j.us, j.them, !!j.set) : a === 'end' ? battleEnd(j.result) : null
        return json({ ok: !!r, battle: B ? { us: B.us, them: B.them, end: B.end, opp: B.opp } : null, result: r && r.result })
      }
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  const info = () => ({ test: on, level: C.level, config: C, battle: B ? { us: B.us, them: B.them, end: B.end, opp: B.opp } : null, games: [...WANT.keys()], kinds: KINDS, levels: Object.keys(LEVELS), gifts: Object.keys(GIFTS) })
  return { set, on: () => on, level: () => C.level, config: () => C, configure, fire, heard, route, info, battleStart, battleScore, battleEnd, _tick: tick, _contestants: contestants, _want: () => WANT }
}
