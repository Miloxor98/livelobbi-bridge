// This LIVE: one shared count for every tool (coins each viewer sent, likes, follows, songs played, game winners,
// battles), the LIVE recap, saved layout sets across tools, and hotkeys (keyboard, Stream Deck, global).
import fs from 'fs'
import { writeAtomic } from './safefile.mjs'
import path from 'path'
import crypto from 'crypto'

const QUIET = 4 * 3600000            // only when TikTok never said which LIVE this is: a new one starts after 4 quiet hours
const MSG = { hangon: 'hh', trivia: 'tq', battle: 'bt', battlegames: 'bg', describe: 'di', draw: 'dw', feud: 'fb', higher: 'hl', hottakes: 'ht', nameit: 'ni', overlays: 'ov', puzzle: 'pz', scramble: 'ws', sounds: 'gs', tug: 'tug', wheel: 'wh', dice: 'dc', wordchain: 'wc', wordrace: 'wr', zoom: 'zm', songs: 'songs', texthooks: 'texthooks', tts: 'tts', essentials: 'es', scoreboard: 'sb', gamenight: 'gn',
  draw: 'dw', hottakes: 'ht', feud: 'fb', minority: 'mr', capfact: 'cf', emoji: 'ed', doors: 'pd', price: 'np', memory: 'mm', knowme: 'ky', crack: 'cc', treasure: 'th', vschat: 'sv', choose: 'ch', lyric: 'fl', likely: 'ml', hotseat: 'hs', truths: 'tt', guessme: 'gm', dares: 'dr', dontmove: 'dm', passbomb: 'pb', king: 'kl', connect4: 'c4', tictactoe: 'xo', decides: 'dd' }
const KEYS_DEF = { on: true, mac: process.platform === 'darwin' }
// global shortcuts: Ctrl+Alt (Windows) or Cmd+Option (Mac) plus a key, so they never clash with typing
export const HOTKEYS = [['clear', 'X', 'Clear screen (tap again to bring it all back)'], ['skip', 'S', 'Skip song'], ['hook', 'H', 'Next hook'], ['setnext', '0', 'Next layout set']].concat([1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ['set' + n, String(n), 'Layout set ' + n]))

export function makeLive({ HOME, send, isTest, songs, act = null, actsOk = () => true }) {
  const F = path.join(HOME, 'live.json'), FS = path.join(HOME, 'sets.json'), FH = path.join(HOME, 'live_history.json')
  // past LIVEs: the recap of each one, newest first, so LobbiView can show session history
  let H = []; try { H = JSON.parse(fs.readFileSync(FH, 'utf8')) || [] } catch {}
  function archive() {
    try { const r = recap(); if (!(r.total > 0 || r.follows > 0 || r.shares > 0 || S.battles.length || S.wins.length || S.songs.length || r.mins >= 5) || H.some(x => x.sid === r.sid)) return; H.unshift(r); H = H.slice(0, 40); writeAtomic(FH, JSON.stringify(H)) } catch {}
  }
  const fresh = () => ({ sid: crypto.randomBytes(4).toString('hex'), since: Date.now(), last: Date.now(), ended: 0, coins: {}, total: 0, likes: 0, follows: 0, shares: 0, peak: 0, gifts: 0, likeN: 0, viewN: 0, viewSum: 0, songs: [], wins: [], battles: [], order: [] })
  let S = fresh(); try { const raw = JSON.parse(fs.readFileSync(F, 'utf8')); S = Object.assign(fresh(), raw); if (!('likeN' in raw)) { delete S.likeN; delete S.viewN } } catch {}
  let SETS = { list: [], cur: '', token: '', keys: KEYS_DEF }; try { SETS = Object.assign(SETS, JSON.parse(fs.readFileSync(FS, 'utf8'))) } catch {}
  if (!SETS.token) { SETS.token = crypto.randomBytes(9).toString('base64url'); saveSets() }
  SETS.keys = Object.assign({}, KEYS_DEF, SETS.keys || {})
  let saveT = 0
  // at most 0.8 s behind: the timer is not started over by the next event, or a busy LIVE would never be saved (SAVE-1)
  function save() { if (!saveT) saveT = setTimeout(() => { saveT = 0; try { writeAtomic(F, JSON.stringify(S)) } catch {} }, 800) }
  function saveSets() { try { writeAtomic(FS, JSON.stringify(SETS)) } catch {} }
  const uid = u => String(u?.id || u?.handle || u?.name || '').toLowerCase()
  function touch() { if (!S.room && Date.now() - S.last > QUIET) reset(true); S.last = Date.now() }
  function reset(quiet) { archive(); const r = S.room; S = fresh(); if (r) S.room = r   // started over by hand: still the same LIVE (QA-26)
    coinN = 0; save(); top(true); send({ type: 'liveReset', sid: S.sid }); if (!quiet && songs()) songs().fresh() }
  // One recap per LIVE (Milo, 2026-12-26). TikTok gives every LIVE its own number, told here at each connection: another number than
  // the recap has is a new LIVE. The same one (a dropped connection, a Bridge that was closed and opened) goes on where it was.
  function room(id) {
    id = String(id ?? ''); if (!id || id === '0') return false
    if (id === S.room) { if (S.ended) { S.ended = 0; save() } return false }   // it goes on after all
    const next = S.room ? true : !!S.ended || Date.now() - S.last > QUIET   // a recap from a Bridge that did not keep the number yet
    if (next) { reset(true); const s = songs(); if (s && s.newLive) s.newLive() }
    S.room = id; if (next || S.total > 0) save(); return next
  }
  const coinsOf = id => (S.coins[String(id || '').toLowerCase()] || {}).c || 0
  const topList = n => Object.entries(S.coins).map(([id, p]) => ({ id, name: p.name, avatar: p.avatar, coins: p.c })).sort((a, b) => b.coins - a.coins).slice(0, n)
  // the whole LIVE in numbers, for a LobbiView that opens late (lvsync.mjs)
  const totals = (n = 300) => S.total > 0 || S.follows > 0 || S.shares > 0 || S.battles.length ? { sid: S.sid, since: S.since, coins: S.total, gifts: S.gifts, follows: S.follows, shares: S.shares, peak: S.peak, battles: S.battles.slice(-200).map(b => [b.id, b.res]), bt: { w: S.battles.filter(b => b.res === 'win').length, l: S.battles.filter(b => b.res === 'lose').length, d: S.battles.filter(b => b.res === 'draw').length, streak: streaks().now, ...tail() }, users: topList(n) } : null
  let topT = 0, topKey = ''
  function top(now) {
    const go = () => { topT = 0; const list = topList(10), k = JSON.stringify(list.map(p => p.id + p.coins)); if (!now && k === topKey) return; topKey = k; send({ type: 'liveTop', sid: S.sid, top: list, total: S.total, since: S.since }) }
    if (now) { clearTimeout(topT); return go() }
    if (!topT) topT = setTimeout(go, 600)
  }

  const CHATS = new Map(), NAMES = new Map()
  // coins per viewer: the recap and the top gifters need the biggest ones. A LIVE with more than COINS_MAX different gifters
  // keeps the biggest 80% of that many (the LIVE's coin total is never touched), so the table and the file saved after every
  // gift cannot grow without end in a very long LIVE
  const COINS_MAX = 10000
  let coinN = Object.keys(S.coins || {}).length
  function trimCoins() { const keep = Object.entries(S.coins).sort((a, b) => b[1].c - a[1].c).slice(0, Math.floor(COINS_MAX * 0.8)); S.coins = Object.fromEntries(keep); coinN = keep.length + 1 }
  // the last battles in the order they were fought, results still to come included, and the streak before them (QA-28)
  function tail() { const O = S.order || [], k = Math.max(0, O.length - 30), res = Object.fromEntries(S.battles.map(b => [b.id, b.res])); let hb = 0; for (const id of O.slice(0, k)) hb = res[id] === 'win' ? hb + 1 : res[id] === 'lose' ? 0 : hb; return { h: O.slice(k).map(id => [id, res[id] || '']), hb } }
  function began(id) { if (!Array.isArray(S.order)) S.order = S.battles.map(b => b.id); if (id && !S.order.includes(id)) { S.order.push(id); save() } }
  function onEvent(ev) {
    if (!ev || !ev.type) return
    if (ev.type === 'liveTop?') return top(true)
    // pretend activity never reaches the recap: a winner from Bridge Test mode or from pretend viewers, and moderation rows
    // that came from a page's test buttons (real ones only ever come from TikTok itself, never relayed by a page)
    if (ev.type === 'llwin') return (ev.test || isTest()) ? undefined : win(ev)
    // (everything Practice makes is marked test: a real gift that arrives while Practice is on still counts, PRAC-1)
    if (ev.test) return
    if (ev.type === 'mod' && ev.sim) return
    // moderation activity (private to the creator): who a deleted message belonged to is looked up from the message id,
    // never guessed; `by` stays null when TikTok did not say who acted
    if (ev.type === 'chat' && ev.mid) { CHATS.set(ev.mid, { id: ev.user?.id || '', name: ev.user?.name || ev.user?.handle || '' }); if (CHATS.size > 600) CHATS.delete(CHATS.keys().next().value); if (ev.user?.id) NAMES.set(String(ev.user.id), ev.user.name || ev.user.handle || ''); if (NAMES.size > 3000) NAMES.delete(NAMES.keys().next().value) }
    if (ev.type === 'mod') {
      const P = u => u ? (u.tiktok ? { tiktok: true, name: 'TikTok' } : { id: String(u.id || ''), name: String(u.name || u.handle || '').slice(0, 60), mod: !!u.mod }) : null
      let target = P(ev.target), n = 1
      if (ev.kind === 'delete') { const t = (ev.msgIds || []).map(m => CHATS.get(m)).find(Boolean); n = (ev.msgIds || []).length || 1; if (t) target = { id: t.id, name: t.name }; else if ((ev.userIds || [])[0]) { const id = String(ev.userIds[0]); target = { id, name: NAMES.get(id) || '' }; ev.all = true } }
      const row = { t: Date.now(), kind: String(ev.kind).slice(0, 20), by: P(ev.by), target, n, ...(ev.all ? { all: true } : {}), ...(ev.text ? { text: String(ev.text).slice(0, 200) } : {}), ...(ev.reason ? { reason: String(ev.reason).slice(0, 160) } : {}), ...(ev.duration ? { duration: +ev.duration } : {}) }
      ;(S.mod = S.mod || []).push(row); if (S.mod.length > 400) S.mod.shift(); save()
      return row
    }
    if (ev.sim && !['llwin'].includes(ev.type)) return
    if (ev.type === 'gift') {
      touch(); const id = uid(ev.user); if (!id) return
      if (!S.coins[id] && ++coinN > COINS_MAX) trimCoins()
      const p = S.coins[id] || (S.coins[id] = { name: ev.user.name || ev.user.handle || id, avatar: '', c: 0 })
      p.c += Number(ev.coins) || 0; if (ev.user.avatar) p.avatar = ev.user.avatar; p.name = ev.user.name || p.name
      S.total += Number(ev.coins) || 0; S.gifts += Number(ev.count) || 1; save(); top()
    }
    else if (ev.type === 'like') { touch(); S.likeN = (S.likeN || 0) + 1; const n = Number(ev.count) || 0, tot = Number(ev.total) || 0; S.likeSum = (S.likeSum ?? S.likes ?? 0) + n; if (tot > 0) { if (S.likeBase === undefined) S.likeBase = Math.max(0, tot - n); S.likeGain = Math.max(S.likeGain || 0, tot - S.likeBase) } S.likes = Math.max(S.likeSum, S.likeGain || 0); save() }   // TikTok's room total counts every tap; named likes alone undercount
    else if (ev.type === 'follow') { touch(); S.follows++; save() }
    else if (ev.type === 'share') { touch(); S.shares++; save() }
    else if (ev.type === 'viewers') { const n = Number(ev.count) || 0, c = Number(ev.came) || 0; S.peak = Math.max(S.peak, n); if (c) S.came = Math.max(S.came || 0, c); if (n) { S.viewN = (S.viewN || 0) + 1; S.viewSum = (S.viewSum || 0) + n } save() }
    else if (ev.type === 'battleStart' || ev.type === 'battleScore') began(ev.battleId)
    else if (ev.type === 'battleEnd') {
      began(ev.battleId)
      touch(); const r = (ev.results || []).find(x => x.me) || null, them = (ev.results || []).filter(x => x !== r).sort((a, b) => b.score - a.score)[0]
      if (r && !S.battles.some(b => b.id === ev.battleId)) { S.battles.push({ id: ev.battleId, res: r.result, us: r.score, them: them ? them.score : 0, vs: them ? (them.name || them.handle) : '', at: Date.now() }); S.battles.sort((a, b) => S.order.indexOf(a.id) - S.order.indexOf(b.id)); save() }
    }
    else if (ev.type === 'streamEnd') { S.ended = Date.now(); save(); send({ type: 'liveEnd', sid: S.sid }) }
  }
  function win(ev) {
    const name = String(ev.name || '').slice(0, 40); if (!name) return
    const game = String(ev.game || '').slice(0, 30), what = String(ev.what || '').slice(0, 40)
    if (S.wins.some(w => w.game === game && w.name === name && Date.now() - w.at < 8000)) return
    touch(); S.wins.push({ game, name, avatar: String(ev.avatar || '').slice(0, 400), what, at: Date.now() }); S.wins = S.wins.slice(-60); save()
  }
  function song(s) { if (!s || !s.by) return; touch(); if (S.songs.some(x => x.id === s.id && Date.now() - x.at < 600000)) return; S.songs.push({ id: s.id, name: s.name, artist: s.artist, art: s.art, by: s.by.name, at: Date.now() }); S.songs = S.songs.slice(-80); save() }

  // a stat TikTok never sent during a LIVE of 10 minutes or more is 'not available', not a real 0 (older saves: unknown)
  const seen = mins => { const long = mins >= 10; return { // a LIVE of 10+ minutes with 0 taps means TikTok's taps never reached us (Bridge before 3.3.4 read the wrong field), not
    // that nobody tapped, so it is shown as not available instead of 0
    likes: long && !(S.likes > 0) ? false : S.likeN === undefined ? undefined : true, viewers: S.viewN === undefined ? undefined : !long || S.viewN > 0 || S.peak > 0 } }
  // in the order they were fought (S.order), also when a result came in late (QA-17). A draw leaves the streak alone, like Battle Tools
  const streaks = () => { let best = 0, run = 0; S.battles.forEach(b => { run = b.res === 'win' ? run + 1 : b.res === 'lose' ? 0 : run; best = Math.max(best, run) }); return { best, now: run } }
  const recap = () => {
    const w = {}; S.wins.forEach(x => { const k = x.name.toLowerCase(); (w[k] = w[k] || { name: x.name, avatar: x.avatar, n: 0, games: [] }).n++; if (!w[k].games.includes(x.game)) w[k].games.push(x.game) })
    return { sid: S.sid, since: S.since, until: S.ended || S.last, ended: !!S.ended, mins: Math.max(1, Math.round(((S.ended || S.last) - S.since) / 60000)), total: S.total, gifts: S.gifts, likes: S.likes, follows: S.follows, shares: S.shares, peak: S.peak, came: S.came || undefined, mod: (S.mod || []).slice(-400),
      top: topList(10), songs: S.songs.slice(-40), wins: S.wins.slice(-40), champs: Object.values(w).sort((a, b) => b.n - a.n).slice(0, 5),
      seen: seen(Math.round(((S.ended || S.last) - S.since) / 60000)), avgViewers: S.viewN ? Math.round(S.viewSum / S.viewN) : null,
      battles: { bestStreak: streaks().best, streak: streaks().now, w: S.battles.filter(b => b.res === 'win').length, l: S.battles.filter(b => b.res === 'lose').length, d: S.battles.filter(b => b.res === 'draw').length, list: S.battles.slice(-20) } }
  }

  // ---------- layout sets: which tools are on stream, and where every piece sits, in one tap ----------
  let applyT = []
  function apply(id) {
    const s = SETS.list.find(x => x.id === id); if (!s) return false
    applyT.forEach(clearTimeout); applyT = []
    SETS.cur = s.id; saveSets()
    send({ type: 'livesrc', cmd: 'clear', on: false })
    send({ type: 'livesrc', cmd: 'game', game: s.onAir || '' })
    send({ type: 'livesrc', cmd: 'layers', extra: s.extra || [], always: s.always || {} })
    // tools still loading miss the first round, so the layouts go out twice, spaced so the cloud relay keeps up
    const msgs = Object.entries(s.lay || {}).filter(([k]) => /^[a-z][a-z0-9]{1,11}$/.test(k)).map(([k, ls]) => ({ type: k, cmd: 'layoutMany', ls, save: true }))
    ;[600, 6000].forEach(at => msgs.forEach((m, i) => applyT.push(setTimeout(() => send(m), at + i * 200))))
    send({ type: 'liveSet', id: s.id, name: s.name })
    return true
  }
  // the shared action system runs every hotkey (keyboard, Stream Deck, voice): same cooldowns, one history
  const HK2ACT = { clear: 'screen.clear', skip: 'song.skip', hook: 'hook.next', setnext: 'set.next' }
  if (act) {
    act.register('screen.clear', { name: 'Clear screen (again brings it back)', group: 'Stream', visual: true }, () => send({ type: 'livesrc', cmd: 'clear' }))
    // the same, as two separate commands, so "clear the screen" can never bring it back by accident (and the other way)
    act.register('screen.hide', { name: 'Clear screen', group: 'Stream', visual: true }, () => send({ type: 'livesrc', cmd: 'clear', on: true }))
    act.register('screen.show', { name: 'Bring screen back', group: 'Stream', visual: true }, () => send({ type: 'livesrc', cmd: 'clear', on: false }))
    act.register('song.skip', { name: 'Skip song', group: 'Song Requests' }, (args, { src } = {}) => {
      const s = songs(); if (!s) return false
      // the action stays for every source; the music provider decides whether a voice may use it (Spotify: no, policy III.3)
      if (src === 'voice' && s.allows && !s.allows('voice')) throw new Error('Spotify does not allow skipping by voice. Use a button or hotkey.')
      s.act({ do: 'skip' }); return true
    })
    act.register('hook.next', { name: 'Next hook', group: 'TextHooks', visual: true }, () => send({ type: 'texthooks', cmd: 'next' }))
    act.register('set.next', { name: 'Next layout set', group: 'Layout sets' }, () => hotkeyRaw('setnext'))
    for (let n = 1; n <= 9; n++) act.register('set.' + n, { name: 'Layout set ' + n, group: 'Layout sets' }, () => hotkeyRaw('set' + n))
  }
  function hotkey(what, src = 'hotkey', args = {}) {
    if (act) { const id = HK2ACT[what] || (/^set[1-9]$/.test(what) ? 'set.' + what.slice(3) : what); if (act.has(id)) return act.run(id, args, { src }).ok }
    return hotkeyRaw(what)
  }
  function hotkeyRaw(what) {
    if (what === 'clear') return send({ type: 'livesrc', cmd: 'clear' }), true
    if (what === 'skip') return songs() ? (songs().act({ do: 'skip' }), true) : false
    if (what === 'hook') return send({ type: 'texthooks', cmd: 'next' }), true
    if (what === 'setnext') { const L = SETS.list; if (!L.length) return false; const i = L.findIndex(x => x.id === SETS.cur); return apply(L[(i + 1) % L.length].id) }
    const m = /^set([1-9])$/.exec(what || ''); if (m) { const s = SETS.list[+m[1] - 1]; return s ? apply(s.id) : false }
    return false
  }
  // Your own shortcuts: any shared action (a game's main button, an Essentials element, Save a moment, LobbiVoice) on
  // Ctrl+Alt+Shift (Cmd+Option+Shift on a Mac) plus a letter, a number or F1 to F12, so they never clash with the 13 above.
  const KEY_OK = /^([A-Z0-9]|F([1-9]|1[0-2]))$/
  // shared actions are team-only while they are new: without that access your own shortcuts are kept but not registered
  const customKeys = () => !actsOk() ? [] : (Array.isArray(SETS.keys.custom) ? SETS.keys.custom : []).filter(c => c && KEY_OK.test(c.key) && typeof c.act === 'string')
  function setCustom(list) {
    const out = [], used = new Set()
    for (const c of Array.isArray(list) ? list.slice(0, 40) : []) {
      const key = String(c && c.key || '').toUpperCase(), id = String(c && c.act || '')
      if (!KEY_OK.test(key) || used.has(key) || !/^[a-z]{2,10}\.[A-Za-z0-9.]{1,40}$/.test(id) || (act && !act.has(id))) continue
      const args = {}; if (c.args && typeof c.args === 'object') for (const [k, v] of Object.entries(c.args).slice(0, 6)) if (/^[a-z]{1,12}$/.test(k)) args[k] = typeof v === 'boolean' ? v : String(v).slice(0, 200)
      used.add(key); out.push({ key, act: id, args })
    }
    SETS.keys.custom = out; saveSets(); syncKeys(); return out
  }
  function syncKeys() {
    const own = customKeys().map(c => ({ id: 'c:' + c.key, key: 'CommandOrControl+Alt+Shift+' + c.key }))
    const run = id => { if (id.startsWith('c:')) { const c = customKeys().find(x => 'c:' + x.key === id); return c && act ? act.run(c.act, c.args || {}, { src: 'hotkey' }).ok : false } return hotkey(id) }
    try { const L = globalThis.LLD; if (L && L.setKeyGroup) L.setKeyGroup('live', SETS.keys.on ? HOTKEYS.map(([id, k]) => ({ id, key: 'CommandOrControl+Alt+' + k })).concat(own) : [], run) } catch {}
  }
  setTimeout(syncKeys, 1500)

  // ---------- http ----------
  const OK_ORIGIN = new RegExp('^(https://(www\\.)?livelobbi\\.com|http://(localhost|127\\.0\\.0\\.1):8787' + (process.env.LL_DEV_ORIGIN ? '|' + process.env.LL_DEV_ORIGIN : '') + ')$')
  function route(url, req, res, cors) {
    const p = url.pathname
    const ok = o => { res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    // Stream Deck (Website action, "GET request in background") and other apps: /api/hotkey/clear?k=your-key
    // Any shared action has an address too (a dotted name: tool.trivia, es.hideall, moment.save, voice.mute). What it needs
    // (an element's name, a preset) goes after the key: /api/hotkey/es.toggle?k=your-key&name=Webcam frame
    const hk = /^\/api\/hotkey\/([a-z0-9]{3,8}|[a-z]{2,10}\.[A-Za-z0-9.]{1,40})$/.exec(p)
    if (hk && hk[1].includes('.') && !actsOk()) { res.writeHead(404, cors); res.end(); return true }
    if (hk) { if (url.searchParams.get('k') !== SETS.token) { res.writeHead(403, cors); res.end('Wrong key. Copy the link again from the Control Center.'); return true }
      const args = {}; for (const [k, v] of url.searchParams) if (k !== 'k' && /^[a-z]{1,12}$/.test(k)) args[k] = String(v).slice(0, 200)
      ok({ ok: !!hotkey(hk[1], 'deck', args) }); return true }
    if (!p.startsWith('/api/live')) return false
    const origin = String(req.headers.origin || '')
    if (origin && !OK_ORIGIN.test(origin)) { res.writeHead(403, cors); res.end(); return true }
    if (req.method === 'GET') {
      if (p === '/api/live/history') { ok({ items: H }); return true }
      if (p === '/api/live') { ok({ recap: recap(), sets: SETS.list.map(({ id, name, onAir, extra, always }) => ({ id, name, onAir, extra, always })), cur: SETS.cur, keys: SETS.keys, hotkeys: HOTKEYS, token: SETS.token, desk: !!globalThis.LLD }); return true }
      res.writeHead(404, cors); res.end(); return true
    }
    let body = ''
    req.on('data', d => { body += d; if (body.length > 400000) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      if (p === '/api/live/reset') { reset(false); return ok({ ok: true, recap: recap() }) }
      if (p === '/api/live/hotkey') return ok({ ok: hotkey(String(j.do || '')) })
      if (p === '/api/live/keys') { if ('on' in j) SETS.keys.on = !!j.on; if ('custom' in j && actsOk()) setCustom(j.custom); else { saveSets(); syncKeys() } return ok({ ok: true, keys: SETS.keys }) }
      if (p === '/api/live/token') { SETS.token = crypto.randomBytes(9).toString('base64url'); saveSets(); return ok({ ok: true, token: SETS.token }) }
      if (p === '/api/live/sets/save') return ok(saveSet(j))
      if (p === '/api/live/sets/apply') return ok({ ok: apply(String(j.id || '')) })
      if (p === '/api/live/sets/delete') { SETS.list = SETS.list.filter(x => x.id !== j.id); saveSets(); return ok({ ok: true }) }
      if (p === '/api/live/sets/move') { const i = SETS.list.findIndex(x => x.id === j.id), k = i + (j.dir < 0 ? -1 : 1); if (i >= 0 && k >= 0 && k < SETS.list.length) { const [x] = SETS.list.splice(i, 1); SETS.list.splice(k, 0, x); saveSets() } return ok({ ok: true }) }
      res.writeHead(404, cors); res.end()
    })
    return true
  }
  // one layout set saved (the Control Center's Save, and Guided Setup through sets.save)
  function saveSet(j, opts = {}) {
      const name = String(j.name || '').trim().slice(0, 30) || 'Layout set'
      const s = { id: j.id && SETS.list.some(x => x.id === j.id) ? j.id : crypto.randomBytes(4).toString('hex'), name, onAir: String(j.onAir || '').slice(0, 20), extra: (Array.isArray(j.extra) ? j.extra : []).map(String).slice(0, 8), always: j.always && typeof j.always === 'object' ? j.always : {}, lay: {} }
      for (const k in (j.lay || {})) if (/^[a-z][a-z0-9]{1,11}$/.test(k) && j.lay[k] && typeof j.lay[k] === 'object') {
        s.lay[k] = {}; for (const pc in j.lay[k]) { const l = j.lay[k][pc]; if (/^[a-zA-Z0-9_]{1,20}$/.test(pc) && l) s.lay[k][pc] = { x: Math.round(+l.x || 0), y: Math.round(+l.y || 0), s: +(+l.s || 1).toFixed(3), hide: !!l.hide } }
      }
      const i = SETS.list.findIndex(x => x.id === s.id); if (i >= 0) SETS.list[i] = s; else { if (SETS.list.length >= 9) return { ok: false, error: 'You can keep 9 layout sets. Delete one first.' }; SETS.list.push(s) }
    if (!(opts.keep && SETS.cur && SETS.list.some(x => x.id === SETS.cur && x.id !== s.id))) SETS.cur = s.id   // Guided Setup passes keep: a set it adds never switches the one the creator is using
    saveSets(); return { ok: true, id: s.id }
  }
  return { room, sid: () => S.sid, sets: { save: saveSet, get: id => SETS.list.find(x => x.id === id) || null, del: id => { SETS.list = SETS.list.filter(x => x.id !== id); saveSets(); return { ok: true } }, list: () => SETS.list.map(x => ({ id: x.id, name: x.name })) }, onEvent, route, syncKeys, coinsOf, song, top, recap, totals, reset: () => reset(true), info: () => ({ sid: S.sid, ended: S.ended, since: S.since, set: SETS.cur }), MSG, token: () => SETS.token, okOrigin: r => OK_ORIGIN.test(String(r.headers.origin || '')) }
}
