// LiveLobbi Bridge: reads a TikTok LIVE chat and passes it to LiveLobbi games on this computer.
// Double-click to start. A setup page opens in your browser. Keep it running while you are live.
import http from 'http'
import { fileURLToPath } from 'url'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { exec } from 'child_process'
import { WebSocketServer, WebSocket as WS } from 'ws'
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector'
import { makeFx } from './fx.mjs'
import { createClient } from '@supabase/supabase-js'

const VERSION = process.env.LL_VERSION || '2.4.1'
const DESK = globalThis.LLD || null   // set by the desktop app (Electron); null when run as a plain program
const PORT = 8787
const HOME = path.join(os.homedir(), '.livelobbi')
const UI_DIR = process.env.LL_UI_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui')
fs.mkdirSync(HOME, { recursive: true })
const CFG_FILE = path.join(HOME, 'bridge.json')
let cfg = {}
try { cfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) } catch {}
const saveCfg = () => { try { fs.writeFileSync(CFG_FILE, JSON.stringify(cfg)) } catch {} }
const clean = s => String(s || '').trim().replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '').toLowerCase().slice(0, 24)

let username = clean(cfg.username)
let hostPic = cfg.avatar && cfg.avatarFor === username ? cfg.avatar : ''
let state = username ? 'connecting' : 'setup'   // setup | connecting | live | offline
let lastError = ''
let testT = null

// ---------- friendly console ----------
const LOG = []
const say = (...a) => { console.log(...a); LOG.push(a.join(' ')); if (LOG.length > 200) LOG.shift() }
function banner() {
  console.clear?.()
  say('')
  say('   LiveLobbi Bridge is running')
  say('')
  say('   Keep this window open while you are live.')
  say('   (You can make it small, just do not close it.)')
  say('')
  say(`   Setup page: http://localhost:${PORT}`)
  say('')
}

// ---------- your own game folders (optional): ~/tiktok-tracker/games or ~/.livelobbi/games ----------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.json': 'application/json', '.woff2': 'font/woff2' }
const ROOTS = [path.join(os.homedir(), 'tiktok-tracker', 'games'), path.join(HOME, 'games')].filter(d => { try { return fs.statSync(d).isDirectory() } catch { return false } })
function staticFile(p) {
  let rel; try { rel = decodeURIComponent(p) } catch { return null }
  for (const root of ROOTS) {
    let f = path.normalize(path.join(root, rel)); if (!f.startsWith(root + path.sep)) continue
    try { const st = fs.statSync(f); if (st.isDirectory()) { if (!p.endsWith('/')) return false; f = path.join(f, 'index.html'); fs.statSync(f) } return f } catch {}
  }
  return null
}

// ---------- LiveLobbi games, fetched from livelobbi.com and kept in memory ----------
const SITE = process.env.LL_SITE || 'https://livelobbi.com'
const cache = new Map()
async function proxy(url, res) {
  let p = url.pathname
  if (p.endsWith('/')) p += 'index.html'
  if (!path.extname(p)) { res.writeHead(301, { Location: url.pathname + '/' + url.search }); return res.end() }
  const isPage = /\.(html|js|json|css)$/.test(p)
  const hit = cache.get(p)
  if (hit && (!isPage || Date.now() - hit.t < 60000)) { res.writeHead(200, { 'Content-Type': hit.type, 'Cache-Control': 'no-cache' }); return res.end(hit.buf) }
  try {
    const r = await fetch(SITE + p)
    if (!r.ok) throw new Error(r.status)
    const buf = Buffer.from(await r.arrayBuffer()), type = r.headers.get('content-type') || TYPES[path.extname(p)] || 'application/octet-stream'
    cache.set(p, { buf, type, t: Date.now() })
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(buf)
  } catch (e) {
    if (hit) { res.writeHead(200, { 'Content-Type': hit.type }); return res.end(hit.buf) }
    res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Could not load this game from livelobbi.com. Check your internet and refresh.')
  }
}

// ---------- tiny local web page ----------
function page() { return PAGE_HTML }

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  // the LiveLobbi website may ask this computer if the bridge is running
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-cache' }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
  if (url.pathname === '/api/state') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ app: 'livelobbi-bridge', version: VERSION, update: DESK ? '' : latest, desk: DESK ? DESK.info() : null, fxDev: FX.isDev(), username, avatar: hostPic, state, test: testOn, cloud: roomOk, error: lastError, games: wss.clients.size }))
  }
  if (url.pathname === '/api/user' && req.method === 'POST') {
    let body = ''
    req.on('data', d => { body += d; if (body.length > 2000) req.destroy() })
    req.on('end', () => {
      let u = ''
      try { u = clean(JSON.parse(body).username) } catch {}
      res.writeHead(u ? 200 : 400, { ...cors, 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: !!u, username: u }))
      if (u && u !== username) { username = u; cfg.username = u; hostPic = ''; saveCfg(); startLive(); findPic() }
    })
    return
  }
  if (url.pathname === '/api/quit' && req.method === 'POST') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end('{"ok":true}')
    say('   Bridge turned off. Bye!'); setTimeout(() => DESK ? DESK.quit() : process.exit(0), 300); return
  }
  if (DESK && req.method === 'POST' && ['/api/install', '/api/login', '/api/open', '/api/check'].includes(url.pathname)) {
    let body = ''
    req.on('data', d => { body += d; if (body.length > 2000) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      // only the Bridge's own window may use these
      if (!String(req.headers['user-agent'] || '').includes('LiveLobbiBridge')) { res.writeHead(403, cors); return res.end() }
      if (url.pathname === '/api/install') DESK.install()
      if (url.pathname === '/api/login') DESK.setLogin(!!j.on)
      if (url.pathname === '/api/check') DESK.check()
      if (url.pathname === '/api/open' && j.url === 'studio') DESK.openStudio()
      else if (url.pathname === '/api/open' && (j.url === 'update' || /^https:\/\/livelobbi\.com\//.test(j.url || ''))) DESK.open(j.url)
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end('{"ok":true}')
    })
    return
  }
  if (url.pathname === '/api/test' && req.method === 'POST') {
    setTest(!testOn)
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, test: testOn }))
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
    return res.end(page())
  }
  const file = staticFile(url.pathname)
  if (file) { res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); return fs.createReadStream(file).pipe(res) }
  if (file === false) { res.writeHead(301, { Location: url.pathname + '/' }); return res.end() }
  if (FX.route(url, req, res, cors, r => String(r.headers['user-agent'] || '').includes('LiveLobbiBridge'), DESK)) return
  // the Bridge's own pictures, shipped inside the app
  if (url.pathname.startsWith('/ui/') && /^\/ui\/[a-z0-9_]+\.webp$/.test(url.pathname)) {
    const f = path.join(UI_DIR, path.basename(url.pathname))
    try { const buf = fs.readFileSync(f); res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'max-age=86400' }); return res.end(buf) } catch {}
  }
  // LiveLobbi games load through the Bridge (http://localhost:8787/play/...) so the browser never blocks the chat connection
  if (/^\/(play|assets)\//.test(url.pathname)) return proxy(url, res)
  res.writeHead(404, cors); res.end('Not found')
})

// ---------- websocket for the games ----------
const wss = new WebSocketServer({ server })
const safe = (k, v) => typeof v === 'bigint' ? v.toString() : v
let likeTotal = 0
let testOn = false
const send = ev => { ev.time = Date.now(); const msg = JSON.stringify(ev, safe); for (const c of wss.clients) if (c.readyState === 1) c.send(msg); cloudSend(ev) }
const FX = makeFx({ HOME, send: ev => send(ev), getUser: () => username })

// ---------- LiveLobbi cloud room: games anywhere (LIVE Studio, OBS, phones) get chat from here ----------
const SB_URL = 'https://towipxebbouslkhygfvb.supabase.co', SB_KEY = 'sb_publishable_4h1QuVszyMvqKJGjlAsWqg_itsdlEPG'
const sbc = createClient(SB_URL, SB_KEY, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { transport: WS } })
let room = null, roomName = '', roomOk = false, likeBuf = null, likeT = null
function joinRoom() {
  if (roomName === username) return
  if (room) { try { sbc.removeChannel(room) } catch {} room = null; roomOk = false }
  roomName = username
  if (!username) return
  const ch = sbc.channel('room:' + username, { config: { broadcast: { self: false, ack: false } } })
  ch.on('broadcast', { event: 'm' }, ({ payload: m }) => {
    if (!m) return
    if (m.type === 'bridgeHello?') cloudHello()
    if (m.type === 'reconnect') startLive()
  })
  ch.subscribe(st => { roomOk = st === 'SUBSCRIBED'; if (roomOk) cloudHello() })
  room = ch
}
function cloudHello() { cloudSend({ type: 'hello', mode: testOn ? 'test' : 'live', app: 'livelobbi-bridge', version: VERSION, update: latest, username, state: state === 'live' ? 'live' : 'connecting', likeTotal, time: Date.now() }) }
function cloudSend(ev) {
  if (!room || !roomOk) return
  if (ev.type === 'giftTap') return                      // only the final gift goes up, taps stay local
  if (ev.type === 'like') {                              // likes are bundled every 2 seconds
    // keep who tapped: games that split likes by viewer (Tug of War) read the 'by' list
    if (!likeBuf) likeBuf = { ...ev, count: 0, by: {} }
    likeBuf.count += ev.count
    const u = ev.user || {}, k = String(u.id || u.handle || '')
    if (k) { const b = likeBuf.by[k] || (likeBuf.by[k] = { ...u, count: 0 }); b.count += ev.count }
    if (!likeT) likeT = setTimeout(() => { const b = likeBuf; b.by = Object.values(b.by).slice(0, 200); likeBuf = null; likeT = null; room && room.send({ type: 'broadcast', event: 'm', payload: JSON.parse(JSON.stringify(b, safe)) }) }, 2000)
    return
  }
  try { room.send({ type: 'broadcast', event: 'm', payload: JSON.parse(JSON.stringify(ev, safe)) }) } catch {}
}
setInterval(() => { joinRoom(); if (roomOk) cloudHello() }, 10000)
wss.on('connection', ws => {
  ws.send(JSON.stringify({ type: 'hello', mode: 'live', app: 'livelobbi-bridge', version: VERSION, update: latest, username, state: state === 'live' ? 'live' : 'connecting', likeTotal, time: Date.now() }))
  ws.on('message', raw => {
    try {
      const m = JSON.parse(raw)
      if (m.type === 'sim' && m.event?.type) send({ ...m.event, sim: true })
      if (m.type === 'reconnect') startLive()
    } catch {}
  })
})

process.on('unhandledRejection', e => { lastError = String(e?.message ?? e) })
process.on('uncaughtException', e => {
  if (e?.code === 'EADDRINUSE') { busy(); return }
  lastError = String(e?.message ?? e)
})


// ---------- updates: tell the streamer the moment a new Bridge is out ----------
let latest = ''
const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) > (y[i] || 0)) return true; if ((x[i] || 0) < (y[i] || 0)) return false } return false }
async function checkUpdate() {
  try {
    const r = await fetch('https://livelobbi.com/downloads/latest.json?t=' + Date.now(), { cache: 'no-store' }); const j = await r.json()
    if (j && j.version && newer(j.version, VERSION)) {
      if (latest !== j.version) {
        latest = j.version
        say('\n   ==============================================================')
        say(`   NEW LIVELOBBI BRIDGE ${latest} IS OUT. You have ${VERSION}.`)
        say('   Download it at livelobbi.com/bridge, then quit this one.')
        say('   ==============================================================\n')
        try { cloudHello() } catch {}
      }
    } else latest = ''
  } catch {}
}
if (!DESK) { setTimeout(checkUpdate, 4000); setInterval(checkUpdate, 30 * 60 * 1000) }

// ---------- the streamer's own profile picture, shown in the Bridge window ----------
function setPic(url) { if (!url || url === hostPic) return; hostPic = url; cfg.avatar = url; cfg.avatarFor = username; saveCfg() }
async function findPic() {
  const u = username; if (!u) return
  try {
    const r = await fetch('https://www.tiktok.com/@' + encodeURIComponent(u), { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'en-US' } })
    const html = await r.text()
    const m = html.match(/"avatar(?:Medium|Thumb|Larger)":"(https:[^"]+)"/)
    if (m && u === username) setPic(JSON.parse('"' + m[1] + '"'))
  } catch {}
}
if (username && !hostPic) setTimeout(findPic, 2000)

// ---------- TikTok ----------
const nameOf = u => u.nickname || u.uniqueId || 'viewer'
const who = u => ({
  id: String(u.userId ?? u.id ?? u.uniqueId ?? ''),
  handle: u.displayId || u.uniqueId || '',
  name: nameOf(u),
  avatar: pic(u),
  ...badgesOf(u)
})
// profile picture: a size browsers can show (TikTok sometimes lists a .heic first, which most browsers can't)
function pic(u) {
  const lists = [u.profilePictureMedium?.url, u.profilePicture?.url, u.profilePictureLarge?.url, u.avatarThumb?.urlList, u.avatarThumb?.url_list].filter(Array.isArray)
  for (const L of lists) { const ok = L.find(x => x && !/\.heic(\?|$)/i.test(x)); if (ok) return ok }
  return u.profilePictureUrl || (typeof u.avatar === 'string' ? u.avatar : '') || ''
}
// gifter level (0 to 50), fan club level, moderator, subscriber, follows you
function badgesOf(u) {
  const o = {}
  try {
    const L = Array.isArray(u.badgeList) ? u.badgeList : Array.isArray(u.badges) ? u.badges : []
    for (const b of L) {
      const sc = Number(b.badgeSceneType ?? b.sceneType ?? 0), lv = parseInt(b.privilegeLogExtra?.level ?? b.level ?? 0) || 0
      if (sc === 8 && lv) o.lvl = lv
      else if (sc === 10 && lv) o.fan = lv
      else if (sc === 1) o.mod = true
      else if (sc === 4 || sc === 7) o.sub = true
    }
    if (u.gifterLevel) o.lvl = Number(u.gifterLevel)
    if (u.teamMemberLevel) o.fan = Number(u.teamMemberLevel)
    if (u.isModerator) o.mod = true
    if (u.isSubscriber) o.sub = true
    const fs = Number(u.followInfo?.followStatus ?? u.followRole ?? 0)
    if (fs) o.fol = fs
  } catch {}
  return o
}
let conn = null, gen = 0, retryT = null, last = Date.now(), retry = 0
function setState(st, err = '') {
  state = st; lastError = err
  send({ type: st === 'live' ? 'connected' : 'disconnected', username, state: st === 'live' ? 'live' : 'connecting' })
}
function startLive() {
  clearTimeout(retryT)
  const my = ++gen
  try { conn?.removeAllListeners?.() } catch {}
  try { Promise.resolve(conn?.disconnect?.()).catch(() => {}) } catch {}
  conn = null
  joinRoom()
  if (!username) return setState('setup')
  setState('connecting')
  const c = new TikTokLiveConnection(username, { processInitialData: false })
  conn = c
  const on = (ev, fn) => c.on(ev, d => { if (my !== gen) return; last = Date.now(); try { fn(d) } catch {} })
  on(WebcastEvent.CHAT, d => send({ type: 'chat', user: who(d.user ?? d), text: d.comment || d.content || '' }))
  on(WebcastEvent.GIFT, d => {
    const g = d.giftDetails ?? d.gift ?? {}, streaking = (g.giftType ?? d.giftType) === 1, count = Number(d.repeatCount ?? 1), each = Number(g.diamondCount ?? d.diamondCount ?? 0)
    const base = { user: who(d.user ?? d), giftId: Number(d.giftId ?? g.id ?? 0), gift: g.giftName ?? g.name ?? 'gift', coinsEach: each, image: g.icon?.url?.[0] ?? '' }
    if (streaking && !d.repeatEnd) return send({ type: 'giftTap', ...base, count })
    send({ type: 'gift', ...base, count, coins: each * count })
  })
  on(WebcastEvent.LIKE, d => { const n = Number(d.likeCount ?? 0); likeTotal = Number(d.totalLikeCount ?? likeTotal + n); send({ type: 'like', user: who(d.user ?? d), count: n, total: likeTotal }) })
  // battle extras: power-up cards, battle tasks (like 2x and 3x windows) and boosts, for Overlay FX triggers
  const brief = d => { try { return JSON.stringify(d, (k, v) => typeof v === 'bigint' ? v.toString() : v).slice(0, 2500) } catch { return '' } }
  on(WebcastEvent.LINK_MIC_BATTLE_ITEM_CARD, d => send({ type: 'battleItem', text: brief(d) }))
  on(WebcastEvent.LINK_MIC_BATTLE_TASK, d => send({ type: 'battleTask', text: brief(d) }))
  on(WebcastEvent.BOOST_CARD, d => send({ type: 'boost', text: brief(d) }))
  c.on(ControlEvent.DECODED_DATA, (method, dd) => { if (my === gen) FX.onDecoded(method, dd) })
  on(WebcastEvent.FOLLOW, d => send({ type: 'follow', user: who(d.user ?? d) }))
  on(WebcastEvent.SHARE, d => send({ type: 'share', user: who(d.user ?? d) }))
  on(WebcastEvent.MEMBER, d => send({ type: 'join', user: who(d.user ?? d) }))
  on(WebcastEvent.ROOM_USER, d => { const n = Number(d.viewerCount ?? d.totalUser ?? 0); if (n) send({ type: 'viewers', count: n }) })
  const done = new Set(), RES = { 0: 'win', 1: 'lose', 2: 'draw' }, anchorsSeen = {}
  on(WebcastEvent.LINK_MIC_BATTLE, d => {
    const anchors = {}
    for (const a of d.anchorsInfo ?? []) { const u = a?.value?.user; if (u) anchors[String(u.userId ?? a.key)] = { name: u.nickName || u.displayId || 'Host', handle: u.displayId || '' } }
    Object.assign(anchorsSeen, anchors)
    const results = Object.entries(d.battleResult ?? {}).map(([k, r]) => { const id = String(r?.userId || k), a = anchors[id] ?? {}; return { userId: id, name: a.name ?? '', handle: a.handle ?? '', result: RES[r?.result] ?? 'unknown', score: Number(r?.score ?? 0) } })
    const id = String(d.battleId ?? '')
    if (results.length && !done.has(id)) { done.add(id); send({ type: 'battleEnd', battleId: id, results }) }
    else if (!results.length && Object.keys(anchors).length) send({ type: 'battleStart', battleId: id, anchors: Object.entries(anchors).map(([userId, a]) => ({ userId, ...a })) })
  })
  // live battle points: each host's score and their top supporters
  on(WebcastEvent.LINK_MIC_ARMIES, d => {
    const hosts = Object.entries(d.armies ?? {}).map(([k, v]) => {
      const id = String(v?.anchorIdStr || k), a = anchorsSeen[id] ?? {}
      const top = (v?.userArmies ?? []).map(u => ({ id: String(u.userIdStr || u.userId || ''), name: u.nickname || 'Viewer', avatar: u.avatarThumb?.url?.[0] ?? '', score: Number(u.score ?? 0) })).sort((x, y) => y.score - x.score).slice(0, 10)
      return { userId: id, name: a.name ?? '', handle: a.handle ?? '', score: Number(v?.hostscore ?? 0), top }
    })
    const st = d.battleSettings ?? {}, start = Number(st.startTimeMs ?? 0), dur = Number(st.duration ?? 0)
    if (hosts.length) send({ type: 'battleScore', battleId: String(d.battleId ?? st.battleId ?? ''), hosts, start, end: Number(st.endTimeMs ?? 0) || (start && dur ? start + dur * 1000 : 0) })
  })
  on(WebcastEvent.STREAM_END, () => { send({ type: 'streamEnd' }); setState('offline') ; retryT = setTimeout(startLive, 20000) })
  c.on(WebcastEvent.DISCONNECTED, () => { if (my !== gen) return; setState('offline'); retryT = setTimeout(startLive, 4000) })
  c.connect()
    .then(st => { if (my !== gen) return; try { const o = st?.roomInfo?.owner || st?.roomInfo?.data?.owner, p = o?.avatar_thumb?.url_list || o?.avatar_medium?.url_list; const url = Array.isArray(p) && p.find(x => !/\.heic/i.test(x)); if (url) setPic(url) } catch {} retry = 0; last = Date.now(); setState('live'); say(`   Connected to @${username}'s LIVE. Chat is flowing to your games.`) })
    .catch(err => {
      if (my !== gen) return
      retry++
      const wait = Math.min(30, 5 * retry)
      const msg = String(err?.message || err)
      setState('offline', /room id|offline|not live|user_not_found/i.test(msg) ? 'not-live' : msg)
      retryT = setTimeout(startLive, wait * 1000)
    })
}
// TikTok can go quiet without saying so: reconnect if nothing arrives for a while
setInterval(() => { if (state === 'live' && Date.now() - last > 45000) startLive() }, 5000)

// ---------- test mode: pretend viewers are chatting ----------
const FAKE = ['skypops', 'halo_queen', 'zay', 'cloudrider', 'milofan99', 'nova', 'kai', 'ava']
const WORDS = ['A', 'E', 'I', 'O', 'U', 'R', 'S', 'T', 'N', 'L', 'lets gooo', 'W stream', 'cat', 'pizza', 'guitar', 'angel', 'rocket', 'is it a dog', 'hello!']
function setTest(on) {
  testOn = on; clearInterval(testT)
  if (!on) { say('   Test mode off.'); return }
  say('   Test mode on: pretend viewers are chatting.')
  testT = setInterval(() => {
    const n = FAKE[Math.random() * FAKE.length | 0], t = WORDS[Math.random() * WORDS.length | 0]
    const u = { id: n, handle: n, name: n, avatar: '', lvl: FAKE.indexOf(n) * 6 + 1, fan: FAKE.indexOf(n) % 3 ? 0 : 12, mod: n === 'zay', fol: 1 }, r = Math.random()
    send({ type: 'chat', user: u, text: t, test: true })
    if (Math.random() < .08) send({ type: 'join', user: u, test: true })
    if (r < .06) send({ type: 'gift', user: u, gift: 'Rose', giftId: 5655, coinsEach: 1, count: 5, coins: 5, image: '', test: true })
    else if (r < .08) send({ type: 'gift', user: u, gift: 'Galaxy', giftId: 0, coinsEach: 1000, count: 1, coins: 1000, image: '', test: true })
    else if (r < .12) send({ type: 'follow', user: u, test: true })
    else if (r < .14) send({ type: 'share', user: u, test: true })
    if (Math.random() < .03) send({ type: 'viewers', count: 120 + (Math.random() * 60 | 0), test: true })
    if (Math.random() < .3) { likeTotal += 7; send({ type: 'like', user: u, count: 7, total: likeTotal, test: true }) }
  }, 1300)
}

let tries = 0
async function busy() {
  let mine = null
  try { const r = await fetch(`http://127.0.0.1:${PORT}/api/state`); const j = await r.json(); if (j.app === 'livelobbi-bridge') mine = j } catch {}
  if (mine && DESK && tries++ < 6) {
    // an older Bridge is still running: turn it off and take its place, so only one is ever running
    say(`   Replacing the older Bridge (${mine.version || 'old version'}) that was still running...`)
    try { await fetch(`http://127.0.0.1:${PORT}/api/quit`, { method: 'POST' }) } catch {}
    setTimeout(() => server.listen(PORT), 1500); return
  }
  if (mine) {
    say('\n   LiveLobbi Bridge is already open on this computer.')
    say('   You can close this window. Opening the setup page for you...\n')
    openBrowser(); setTimeout(() => process.exit(0), 4000); return
  }
  if (DESK) { DESK.blocked(); return }
  say('\n   Another chat bridge is already running on this computer.')
  say('   Close it (in Terminal press Ctrl + C), then open LiveLobbi Bridge again.\n')
  const help = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(BUSY_HTML) })
  help.listen(8799, () => exec(process.platform === 'win32' ? 'start "" "http://localhost:8799"' : process.platform === 'darwin' ? 'open "http://localhost:8799"' : 'xdg-open "http://localhost:8799"', () => {}))
  setTimeout(() => process.exit(0), 120000)
}

function openBrowser() {
  const u = `http://localhost:${PORT}`
  const cmd = process.platform === 'win32' ? `start "" "${u}"` : process.platform === 'darwin' ? `open "${u}"` : `xdg-open "${u}"`
  exec(cmd, () => {})
}

let started = false
server.on('listening', () => {
  if (started) return; started = true
  if (!DESK) banner()
  if (!DESK && !process.env.LL_NO_OPEN) openBrowser()
  DESK && DESK.ready(PORT)
  startLive()
})
server.listen(PORT)

// ---------- the setup page (shown in the browser) ----------
const PAGE_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LiveLobbi Bridge</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700;800&family=Fredoka:wght@600;700&display=swap">
<style>
*{box-sizing:border-box}[hidden]{display:none!important}
/* the desktop window can be dragged by any empty spot; buttons and fields stay clickable */
html{-webkit-app-region:drag}
button,a,input,select,label,.lnk,.tg,#upd,#u,.in{-webkit-app-region:no-drag}
html,body{margin:0;min-height:100%}
body{font:600 15px/1.45 Inter,system-ui,sans-serif;color:#fff;background:radial-gradient(90% 60% at 20% 0%,rgba(155,123,255,.35),transparent 70%),radial-gradient(80% 60% at 100% 100%,rgba(255,122,217,.22),transparent 70%),#0d0820;display:flex;justify-content:center;padding:22px 18px 28px;-webkit-user-select:none;user-select:none}
.app{width:100%;max-width:440px;display:flex;flex-direction:column;gap:14px}
.top{display:flex;align-items:center;justify-content:space-between}
.top img{height:30px}
.ver{font-size:12px;color:#cfc6f2;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.08)}
.card{border-radius:22px;padding:20px;background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,.03));box-shadow:inset 0 0 0 1px rgba(255,255,255,.12),0 20px 50px rgba(0,0,0,.35)}
.status{text-align:center;padding:26px 20px 22px}
.status .ic{width:96px;height:96px;object-fit:contain;filter:drop-shadow(0 10px 24px rgba(0,0,0,.45));animation:bob 3s ease-in-out infinite}
@keyframes bob{50%{transform:translateY(-5px)}}
.pill{display:inline-flex;align-items:center;gap:8px;margin-top:12px;padding:6px 14px;border-radius:999px;font-size:13px;font-weight:800;background:rgba(255,255,255,.1)}
.pill i{width:10px;height:10px;border-radius:50%;background:#ffd27a;box-shadow:0 0 10px #ffd27a}
.pill.green i{background:#46e08c;box-shadow:0 0 12px #46e08c}.pill.purple i{background:#b79bff;box-shadow:0 0 12px #b79bff}.pill.red i{background:#ff6b8a;box-shadow:0 0 12px #ff6b8a}
.pill.green{color:#9ef5c4}.pill.yellow{color:#ffe1a0}.pill.purple{color:#dccfff}.pill.red{color:#ffb3c2}
h1{margin:12px 0 6px;font:700 26px/1.15 Fredoka,Inter,sans-serif}
.status p{margin:0;color:#ddd6f5}
.who{display:flex;align-items:center;gap:12px}
.who .av img{width:100%;height:100%;border-radius:50%;object-fit:cover}
.who .av{flex:none;width:44px;height:44px;overflow:hidden;box-shadow:0 0 0 2px #ffd27a;border-radius:50%;display:grid;place-items:center;background:linear-gradient(180deg,#ffe39a,#e7a93a);color:#2a1a00;font:800 18px Inter}
.who>div:not(.av){flex:1;min-width:0}.who b{display:block;font-size:17px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.who span{font-size:12px;color:#cfc6f2}
.lnk{border:0;background:none;color:#ffd27a;font:800 13px Inter;cursor:pointer;padding:6px}
form{display:flex;flex-direction:column;gap:10px}
label.f{font-size:13px;color:#ddd6f5}
.in{display:flex;align-items:center;border-radius:14px;background:rgba(255,255,255,.08);box-shadow:inset 0 0 0 1px rgba(255,255,255,.18)}
.in span{padding:0 4px 0 14px;color:#cfc6f2;font-weight:800}
.in input{flex:1;min-width:0;border:0;background:none;color:#fff;font:700 17px Inter;padding:14px 14px 14px 2px;outline:none;-webkit-user-select:text;user-select:text}
.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;border:0;cursor:pointer;padding:14px 16px;border-radius:14px;font:800 15px Inter;color:#fff;background:rgba(255,255,255,.1);box-shadow:inset 0 0 0 1px rgba(255,255,255,.14);text-decoration:none}
.btn:hover{background:rgba(255,255,255,.16)}
.btn img{width:26px;height:26px;object-fit:contain}
.btn.gold{background:linear-gradient(180deg,#ffe39a,#e7a93a);color:#2a1a00;box-shadow:0 8px 24px rgba(231,169,58,.35)}
.row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.set{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 2px}
.set+.set{border-top:1px solid rgba(255,255,255,.08)}
.set b{display:block;font-size:14px}.set span{font-size:12px;color:#cfc6f2}
.tg{position:relative;flex:none;width:48px;height:28px;border-radius:999px;border:0;cursor:pointer;background:rgba(255,255,255,.18)}
.tg::after{content:"";position:absolute;left:3px;top:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:transform .2s}
.tg.on{background:#46c27f}.tg.on::after{transform:translateX(20px)}
#upd{display:flex;align-items:center;gap:12px;padding:14px 16px;border-radius:18px;background:linear-gradient(180deg,#ffe39a,#e7a93a);color:#2a1a00;box-shadow:0 0 0 2px #fff,0 0 40px rgba(255,200,80,.7);animation:glow 1.6s ease-in-out infinite}
@keyframes glow{50%{box-shadow:0 0 0 2px #fff,0 0 70px rgba(255,200,80,1)}}
#upd img{width:40px;height:40px}#upd div{flex:1}#upd b{display:block;font-size:16px}#upd span{font-size:13px}
#upd .col{width:32px;height:32px;padding:0;background:rgba(42,26,0,.14);color:#2a1a00;font-size:18px}
#upd.min{padding:8px 14px;border-radius:999px;cursor:pointer}#upd.min img,#upd.min #updS,#upd.min #updB,#upd.min .col{display:none}#upd.min b{font-size:14px}
#upd button,#upd a{flex:none;border:0;cursor:pointer;padding:10px 14px;border-radius:11px;font:800 13px Inter;background:#2a1a00;color:#ffe39a;text-decoration:none}
.foot{display:flex;justify-content:space-between;align-items:center;padding:0 4px}
.foot button{border:0;background:none;cursor:pointer;color:#ffb3c2;font:800 13px Inter;padding:6px}
.foot span{font-size:12px;color:#cfc6f2}
.note{font-size:12px;color:#cfc6f2;text-align:center}
</style></head><body><div class="app">
<div class="top"><img src="/ui/logo.webp" alt="LiveLobbi"><span class="ver" id="ver"></span></div>
<div id="upd" hidden><img src="/ui/e_download.webp" alt=""><div><b id="updT">New Bridge is out</b><span id="updS">Download it, then open the new one.</span></div><button id="updB">Update now</button><button class="col" id="updC" title="Make smaller" aria-label="Make smaller">&#8722;</button></div>
<div class="card" id="s1" hidden>
  <form id="f"><h1 style="margin-top:0">Connect your LIVE</h1><p style="margin:0 0 6px;color:#ddd6f5">Type your TikTok @. Your games and LobbiView get your chat, gifts and likes from here.</p>
  <label class="f" for="u">Your TikTok @</label><div class="in"><span>@</span><input id="u" autocomplete="off" spellcheck="false" placeholder="yourname" required></div>
  <button class="btn gold" type="submit">Save and connect</button></form>
</div>
<div id="s2" hidden>
  <div class="card status"><img class="ic" id="sIc" src="/ui/e_laptop.webp" alt=""><div><span class="pill yellow" id="pill"><i></i><span id="stxt">Starting</span></span></div><h1 id="title">Almost there</h1><p id="desc">Go LIVE on TikTok. This turns green by itself when your chat connects.</p></div>
  <div class="card who" style="margin-top:14px"><div class="av" id="avl">@</div><div><b id="who"></b><span>Connected TikTok account</span></div><button class="lnk" id="change">Change</button></div>
  <button class="btn gold" id="fxb" style="margin-top:14px" hidden><img src="/ui/e_sparkle.webp" alt=""><span>Overlay FX</span></button>
  <div class="row" style="margin-top:14px"><button class="btn" id="test"><img src="/ui/e_sparkle.webp" alt=""><span>Try a test</span></button><button class="btn" id="games"><img src="/ui/i_pad.webp" alt=""><span>Your games</span></button></div>
  <div class="card" id="sets" style="margin-top:14px;padding:8px 18px" hidden>
    <div class="set"><div><b>Open when my computer starts</b><span>Always ready before you go LIVE</span></div><button class="tg" id="login" aria-label="Open at login"></button></div>
    <div class="set"><div><b>Updates</b><span id="updInfo">Checks by itself</span></div><button class="lnk" id="check">Check now</button></div>
  </div>
</div>
<div class="foot"><span id="cloud"></span><button id="quit">Turn off the Bridge</button></div>
</div>
<script>
if(/Mac/.test(navigator.platform)&&/LiveLobbiBridge/.test(navigator.userAgent))document.body.style.paddingTop='44px'
const $=s=>document.querySelector(s)
const IC={live:'/ui/i_link.webp',wait:'/ui/e_laptop.webp',test:'/ui/e_sparkle.webp',off:'/ui/e_desktop.webp'}
let editing=false,S={}
const post=(u,b)=>fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})}).catch(()=>{})
function set(cls,ic,pill,title,desc){$('#pill').className='pill '+cls;$('#sIc').src=IC[ic];$('#stxt').textContent=pill;$('#title').textContent=title;$('#desc').textContent=desc}
async function poll(){
  try{
    const s=S=await (await fetch('/api/state',{cache:'no-store'})).json()
    $('#ver').textContent='Version '+s.version
    const d=s.desk
    $('#sets').hidden=!d
    if(d){
      $('#login').classList.toggle('on',!!d.login)
      const u=d.update||{}
      $('#upd').hidden=!(u.state==='ready'||u.state==='downloading'||u.state==='manual')
      if(u.state==='manual'){$('#updT').textContent='Bridge '+u.version+' is out';$('#updS').textContent='Tap Download, open the file and drag it into Applications. Choose Replace.';$('#updB').hidden=false;$('#updB').textContent='Download'}
      if(u.state==='downloading'){$('#updT').textContent='Downloading Bridge '+u.version;$('#updS').textContent=(u.progress||0)+'% done, keep this open';$('#updB').hidden=true}
      if(u.state==='ready'){$('#updT').textContent='Bridge '+u.version+' is ready';$('#updS').textContent='Restart to finish the update. Takes a few seconds.';$('#updB').hidden=false;$('#updB').textContent='Restart now'}
      $('#updInfo').textContent=u.state==='checking'?'Checking...':u.state==='none'?'You have the latest version':u.state==='error'?('Could not check right now'+(u.error?': '+u.error:'')):'Checks by itself'
    }else if(s.update){$('#upd').hidden=false;$('#updT').textContent='New Bridge '+s.update+' is out';$('#updS').textContent='Download it, then quit this one and open the new one.';$('#updB').textContent='Download'}
    else $('#upd').hidden=true
    $('#fxb').hidden=!(s.fxDev&&s.desk)
    $('#cloud').textContent=s.cloud?'Cloud room on':'Cloud room connecting'
    if(editing)return
    if(!s.username){$('#s1').hidden=false;$('#s2').hidden=true;return}
    $('#s1').hidden=true;$('#s2').hidden=false;$('#who').textContent='@'+s.username;if(s.avatar){if($('#avl').dataset.src!==s.avatar){$('#avl').dataset.src=s.avatar;$('#avl').innerHTML='<img src="'+s.avatar.replace(/"/g,'')+'" alt="" referrerpolicy="no-referrer" onerror="this.remove()">'}}else if(!$('#avl').querySelector('img'))$('#avl').textContent=s.username.charAt(0).toUpperCase()
    const live=s.state==='live'
    $('#test span').textContent=s.test?'Stop the test':'Try a test'
    if(live)set('green','live','Live','You’re connected','Chat from @'+s.username+' is flowing to your games. You can close this window, the Bridge keeps running.')
    else if(s.test)set('purple','test','Test mode','Test mode is on','Pretend viewers are chatting. Open a game and watch it react.')
    else if(s.error&&s.error!=='not-live')set('red','off','Trouble connecting','Retrying by itself','TikTok did not answer. Check your internet. It keeps trying every few seconds.')
    else set('yellow','wait','Waiting for your LIVE','Almost there','Go LIVE on TikTok. This turns green by itself when your chat connects.')
  }catch(e){}
}
$('#f').onsubmit=async e=>{e.preventDefault();editing=false;await post('/api/user',{username:$('#u').value});poll()}
$('#test').onclick=async()=>{await post('/api/test');poll()}
$('#games').onclick=()=>S.desk?post('/api/open',{url:'https://livelobbi.com/app/'}):window.open('https://livelobbi.com/app/','_blank')
$('#login').onclick=async()=>{await post('/api/login',{on:!$('#login').classList.contains('on')});poll()}
$('#updC').onclick=e=>{e.stopPropagation();$('#upd').classList.add('min')}
$('#upd').onclick=()=>{if($('#upd').classList.contains('min'))$('#upd').classList.remove('min')}
$('#fxb').onclick=()=>post('/api/open',{url:'studio'})
$('#check').onclick=async()=>{$('#updInfo').textContent='Checking...';await post('/api/check');setTimeout(poll,1500);setTimeout(poll,4000)}
$('#updB').onclick=()=>S.desk?(S.desk.update.state==='manual'?post('/api/open',{url:'update'}):post('/api/install')):window.open('https://livelobbi.com/bridge/','_blank')
$('#change').onclick=()=>{editing=true;$('#s2').hidden=true;$('#s1').hidden=false;$('#u').value=S.username||'';$('#u').focus()}
let qArm=false
$('#quit').onclick=async()=>{if(!qArm){qArm=true;$('#quit').textContent='Tap again to turn it off';setTimeout(()=>{qArm=false;$('#quit').textContent='Turn off the Bridge'},2500);return}await post('/api/quit');document.querySelector('.app').innerHTML='<div class="card status"><img class="ic" src="/ui/e_desktop.webp" alt=""><h1>Bridge is off</h1><p>Open LiveLobbi Bridge again next time you go LIVE.</p></div>'}
poll();setInterval(poll,2000)
</script></body></html>
`

const BUSY_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>LiveLobbi Bridge</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0820;color:#fff;font:600 16px/1.5 Inter,system-ui,sans-serif}.b{max-width:460px;padding:28px;border-radius:22px;background:rgba(255,255,255,.06)}h1{font-size:24px;margin:0 0 10px}p,li{color:#ddd6f5}</style></head><body><div class="b"><h1>Another chat bridge is already running</h1><p>Something else is using the chat connection on this computer, like an older bridge in a Terminal window.</p><ol><li>Find that window (it usually says <b>Bridge on ws://localhost:8787</b>).</li><li>Click it and press <b>Ctrl + C</b> (or just close it).</li><li>Open <b>LiveLobbi Bridge</b> again.</li></ol></div></body></html>`
