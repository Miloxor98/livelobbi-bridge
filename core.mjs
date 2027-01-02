// LiveLobbi Bridge: reads a TikTok LIVE chat and passes it to LiveLobbi games on this computer.
// Double-click to start. A setup page opens in your browser. Keep it running while you are live.
import { viewersOf } from './tkmap.mjs'
import { writeAtomic, keepGood } from './safefile.mjs'
import { makeLikeLedger, makeLikeBundler } from './likes.mjs'
import { makeGiftCombos } from './gifts.mjs'
import http from 'http'
import { fileURLToPath } from 'url'
import fs from 'fs'
import os from 'os'
import crypto from 'crypto'
import path from 'path'
import { exec, execFileSync } from 'child_process'
import { WebSocketServer, WebSocket as WS } from 'ws'
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector'
import { makeFx } from './fx.mjs'
import { makeSongs } from './songs.mjs'
import { makeLive } from './live.mjs'
import { makeOpp } from './opp.mjs'
import { makeTrack } from './track.mjs'
import { createClient } from '@supabase/supabase-js'
import net from 'net'
import { makeRelay, makeNeed, privateClient } from './relay.mjs'
import { makeHosts, makeOnce } from './giftTarget.mjs'
import { makeBattleOrder } from './battleOrder.mjs'
import { makeDevArt } from './devart.mjs'
import { makeMedia } from './media.mjs'
import { makeSchool } from './school.mjs'
import { makeMoments } from './moments.mjs'
import { makeFeatures } from './features.mjs'
import { makeStages } from './stages.mjs'
import { capsOf } from './caps.mjs'
import { makeSync } from './sync.mjs'
import { badgesOf, memberOf, barrageBannerOf, subNotifyOf, rankTextOf, fixResults } from './recog.mjs'
import { makeCatchup, makeAnswers } from './lvsync.mjs'
import { makeCloudSync } from './cloudsync.mjs'
import { makeSyncFiles } from './syncfiles.mjs'
import { makeActions, registerMain } from './actions.mjs'
import { makeFlow, makeMoment } from './flow.mjs'
import { makeCatalog } from './flowcat.mjs'
import { makeVoice, EAR_HTML } from './voice.mjs'
import { makeFloat } from './float.mjs'
import { makeLayout } from './layout.mjs'
import { makeSetup } from './setup.mjs'
import { makeBattleTools } from './battletools.mjs'
import { makeTestMode } from './testmode.mjs'
import { makeCapture, PAGE as CAPTURE_PAGE } from './capture.mjs'
const TEST_HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'testmode.html'), 'utf8')

// the app sets LL_VERSION; run on its own (tests, previews) it reads package.json, never a made-up number
const VERSION = process.env.LL_VERSION || (() => { try { return JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version } catch { return '0' } })()
// which build this is, so two builds with the same version can be told apart: build-info.json (written by the test app
// build), or for a Bridge run from its code folder, the commit it is on. Shown next to the version, never sent anywhere.
const BUILD = (() => { try { return JSON.parse(fs.readFileSync(new URL('./build-info.json', import.meta.url), 'utf8')).commit || '' } catch {} try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: path.dirname(fileURLToPath(import.meta.url)), stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).toString().trim() + ' (code folder)' } catch { return '' } })()
const DESK = globalThis.LLD || null   // set by the desktop app (Electron); null when run as a plain program
const PORT = 8787
let SONGS = null   // Song Requests (Spotify), set up below
let LIVE = null    // this LIVE's shared counts, recap, layout sets and hotkeys
let TRACK = null   // linked account and usage counts (never chat text)
// Staging mode (scripts/staging.mjs): every address must be given, none may be production's, and the data folder must be its own.
// If anything is missing the Bridge stops instead of quietly talking to production.
const STAGING = process.env.LL_STAGING === '1'
if (STAGING) {
  const bad = []
  if (!process.env.LL_SB_URL || /towipxebbouslkhygfvb/.test(process.env.LL_SB_URL)) bad.push('LL_SB_URL (a staging project, not production)')
  if (!process.env.LL_SB_KEY || process.env.LL_SB_KEY === 'sb_publishable_4h1QuVszyMvqKJGjlAsWqg_itsdlEPG') bad.push('LL_SB_KEY (the staging project\'s publishable key)')
  if (!process.env.LL_SITE || /livelobbi\.com/.test(process.env.LL_SITE)) bad.push('LL_SITE (the local staging site)')
  if (!process.env.LL_DATA) bad.push('LL_DATA (a separate data folder)')
  if (bad.length) { console.error('Staging Bridge not started. Missing or pointing at production: ' + bad.join('; ')); process.exit(3) }
  console.log('   STAGING Bridge: server ' + process.env.LL_SB_URL + ', site ' + process.env.LL_SITE + ', data ' + process.env.LL_DATA)
}
// LL_DATA: a separate data folder (staging runs never touch the real Bridge's settings, queue or key)
const HOME = process.env.LL_DATA || path.join(os.homedir(), '.livelobbi')
// before anything reads its settings: a damaged settings file is put back from its last good copy (safefile.mjs, UPG-2)
const RESCUED = (() => { try { return keepGood(HOME, { restore: true }) } catch { return [] } })()
if (RESCUED.length) console.log('   A damaged settings file was put back from its last good copy: ' + RESCUED.join(', '))
setInterval(() => { try { keepGood(HOME) } catch {} }, 600000).unref?.()
const FLOAT = makeFloat({ HOME, desk: DESK })   // Float's page and its preferences (float.mjs)
let SETUP = null
const LAYOUT = makeLayout({ HOME, who: () => username, send: ev => send(ev), every: setInterval })   // the creator's safe zones per computer (layout.mjs, dev only)
const UI_DIR = process.env.LL_UI_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui')
fs.mkdirSync(HOME, { recursive: true })
const DEVART = makeDevArt({ HOME, can: () => FEAT.can('diag') })
const MEDIA = makeMedia({ HOME }), SCHOOL = makeSchool({ HOME }), MOMENTS = makeMoments({ HOME, send: ev => send(ev), canExp: () => FEAT.can('capture'), fresh: () => conn ? conn.fetchRoomInfo() : null, liveSid: () => { try { return LIVE ? LIVE.info().sid : '' } catch { return '' } } })
let CLOUD = null   // settings between this account's computers, set up below once the link is known (cloudsync.mjs)
const SYNC = makeSync({ HOME, version: VERSION, send: ev => { send(ev); if (ev && ev.type === 'llsync') { try { if (typeof BT !== 'undefined') setImmediate(() => BT.arrived(ev.k)) } catch {} if (CLOUD) try { CLOUD.poke() } catch {} try { SYNCFILES.changed(ev.k) } catch {} } } })
// Layout sets, Song Requests options, Moments preferences and Float's pins live in files of their own: syncfiles.mjs keeps
// a copy of each in the settings store (restore points, the settings file, your other computers) and hands changes back
// to their owners through this Bridge's own requests, so each owner's checks apply. Only while settings sync is open.
const SYNCFILES = makeSyncFiles({ HOME, sync: SYNC, can: () => FEAT.can('sync'), every: Number(process.env.LL_SYNCFILES_EVERY) || 8000,
  call: (method, p, body) => fetch('http://127.0.0.1:' + PORT + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) }).then(r => r.ok ? r.json() : null, () => null) })
// Team-only features: decided by the account this computer is linked to, as LiveLobbi's server reports it (the founder
// entitlement, or early access to that feature). Not linked, signed out, revoked or unknown: no. The answer is the same
// cached one the rest of the Bridge uses (refreshed in the background, kept for a short while offline).
let teamSeen = null; const TEAM_GRACE = Math.min(Number(process.env.LL_TEAM_GRACE) || 15 * 60000, 15 * 60000)   // a setting may shorten it, never lengthen it
const teamHas = (v, f) => v.founder === true || (Array.isArray(v.early) ? v.early : []).some(e => e === 'dev' || (!!f && e === f))
const teamFor = (f, has = teamHas) => {
  try {
    const a = ACCESS.v, fresh = !!(a && a.ok && !a.cached)
    if (!a || !a.ok || Date.now() - ACCESS.at > ACC_TTL) access().catch(() => {})
    // The experimental TikTok playback recording is stricter than everything else: it runs only on an answer the server
    // itself gave within the normal re-check time. A remembered answer never counts for it, not even for a minute, so if
    // LiveLobbi cannot be asked it is off at once (the re-check below asks early, so a healthy link never lapses).
    if (f === 'capture') return fresh && Date.now() - ACCESS.at <= ACC_TTL && has(a, f)
    // A fresh answer from the server decides, and a fresh "no" always wins. Only if LiveLobbi cannot be asked for a
    // moment (a network blip, or the server saying "slow down") does the last answer it gave during this run still count
    // for a short while, so a recording or listening session does not drop mid-LIVE. An answer kept on disk from an
    // earlier run never counts.
    const use = fresh ? a : (a && a.ok === false && !a.offline ? null : (teamSeen && Date.now() - teamSeen.at < TEAM_GRACE ? teamSeen.v : null))
    return !!use && has(use, f)
  } catch { return false }
}
// Paid features: the capabilities in the same shared answer (caps.mjs). Like Premium on pages, a remembered answer counts while
// LiveLobbi cannot be reached (up to the access grace); a fresh "no" from the server, an unlink or a revoke applies at once.
const capFor = c => {
  try {
    const a = ACCESS.v
    if (!a || !a.ok || Date.now() - ACCESS.at > ACC_TTL) access().catch(() => {})
    return !!a && a.ok === true && capsOf(a).includes(c)
  } catch { return false }
}
// Stages set from Headquarters (stages.mjs): asked at start and every minute; the built-in table when LiveLobbi has not answered.
// Settings may only make these shorter.
// The last answer is saved in this Bridge's own data folder (stages.json) so a feature LiveLobbi turned off stays off offline.
const STAGES = makeStages({ ask: () => TRACK ? TRACK.stages() : Promise.reject(new Error('off')), file: path.join(HOME, 'stages.json'),
  every: Math.min(Number(process.env.LL_STAGE_EVERY) || 60000, 60000), keep: Math.min(Number(process.env.LL_STAGE_KEEP) || 600000, 600000) })
const FEAT = makeFeatures({ isDev: teamFor, hasCap: capFor, stageOf: f => STAGES.of(f),
  isCore: f => teamFor(f, v => v.founder === true || (Array.isArray(v.early) && v.early.includes('dev'))),
  isFounder: f => teamFor(f, v => v.founder === true), isBeta: f => teamFor(f, v => v.beta === true) })
const ACT = makeActions({ send: ev => send(ev), can: f => FEAT.can(f) })
registerMain(ACT, ev => send(ev), { onAir: () => ONAIR })   // each tool's main press as a shared action (tool.trivia, tool.wheel, ...)
// LobbiFlow (dev only, behind the Essentials feature): when X happens on LIVE, run these actions. Rules live in flow.json.
const FLOW_FILE = path.join(HOME, 'flow.json')
const MOMENT = makeMoment({ onAir: () => ONAIR })   // is a battle on, is Game Night on stream: when a flow is allowed
const FLOW = makeFlow({ actions: ACT, can: () => FEAT.can('essentials'), context: () => MOMENT.now(),
  load: () => JSON.parse(fs.readFileSync(FLOW_FILE, 'utf8')), save: d => { try { writeAtomic(FLOW_FILE, JSON.stringify(d)) } catch {} } })
try { FLOW.restore() } catch {}
// the LobbiFlow catalog (dev only, its own feature 'flow'): ready-made flows set up by answering a few questions
const FLOWCAT = makeCatalog({ actions: ACT, flow: FLOW, can: () => FEAT.can('flow') })
// Live capture: the last two minutes of TikTok messages as shapes (no names, text, links or pictures), saved on request into the
// dev logs folder, to see why a real LIVE missed something. Team only (feature 'capture', never sold, never opened by an
// early-access grant): for every other account it records nothing, answers nothing and is left out of every action list.
const CAP = makeCapture({ dir: path.join(os.homedir(), '.livelobbi-dev', 'logs', 'live-capture') })
const capOn = () => { try { return !!FEAT.can('capture') } catch { return false } }
ACT.register('capture.save', { name: 'Save the last minute for Claude', group: 'Testing', cooldown: 3000, feature: 'capture' }, () => CAP.save('pressed a key'))
let VOICE = null   // LobbiVoice, set up below once the desktop app hooks are known
const CFG_FILE = path.join(HOME, 'bridge.json')
let cfg = {}
try { cfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) } catch {}
const saveCfg = () => { try { writeAtomic(CFG_FILE, JSON.stringify(cfg)) } catch {} }
const clean = s => String(s || '').trim().replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '').toLowerCase().slice(0, 24)

let username = clean(cfg.username)
let hostPic = cfg.avatar && cfg.avatarFor === username ? cfg.avatar : ''
let state = username ? 'connecting' : 'setup'   // setup | connecting | live | offline
let lastError = ''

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
  const isPage = /\.(html|js|json|css|txt)$/.test(p)
  // the version file is how stream sources notice a new LiveLobbi: never keep an old copy
  if (p === '/assets/build.txt') cache.delete(p)
  const hit = cache.get(p)
  if (hit && (!isPage || Date.now() - hit.t < 60000)) { res.writeHead(200, { 'Content-Type': hit.type, 'Cache-Control': 'no-cache' }); return res.end(hit.buf) }
  try {
    const r = await fetch(SITE + p)
    if (!r.ok) throw new Error(r.status)
    let buf = Buffer.from(await r.arrayBuffer()); const type = r.headers.get('content-type') || TYPES[path.extname(p)] || 'application/octet-stream'
    // a staging Bridge: links inside text files (the game list's tool links, for one) lead to the staging site, never to production
    if (isPage && SITE !== 'https://livelobbi.com') buf = Buffer.from(here(buf.toString('utf8')))
    cache.set(p, { buf, type, t: Date.now() })
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(buf)
  } catch (e) {
    if (hit) { res.writeHead(200, { 'Content-Type': hit.type }); return res.end(hit.buf) }
    res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Could not load this game from livelobbi.com. Check your internet and refresh.')
  }
}

// A Bridge pointed at another site (staging) serves its own pages with that site's address in place of the real one,
// so no link, picture or request on them leads to production. With the normal site this changes nothing.
const here = html => SITE === 'https://livelobbi.com' ? html : String(html).split('https://livelobbi.com').join(SITE)
async function sitePage(p, fallback, res) {
  const hit = cache.get(p)
  let html = hit && Date.now() - hit.t < 60000 ? hit.buf.toString() : ''
  if (!html) {
    try { const r = await fetch(SITE + p, { signal: AbortSignal.timeout(4000) }); if (!r.ok) throw new Error(r.status); html = await r.text(); if (!/<\/html>\s*$/i.test(html.trim()) && !html.includes('</script>')) throw new Error('partial'); cache.set(p, { buf: Buffer.from(html), type: 'text/html; charset=utf-8', t: Date.now() }) }
    catch { html = hit ? hit.buf.toString() : fallback }
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(here(html))
}

// ---------- tiny local web page ----------
function page() { return PAGE_HTML }

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  // the LiveLobbi website may ask this computer if the bridge is running
  // Only LiveLobbi's own pages (and this computer's own Bridge pages) may talk to the Bridge from a browser. Any other website
  // that happens to be open cannot read its answers, and cannot change anything (QA-023). Requests that do not come from a
  // web page (no Origin: Stream Deck, the app's own windows) are not affected.
  // From another device on the network (only possible when "other computers" is turned on): every request needs the network key.
  const local = isLocal(req.socket)
  if (!local) {
    const q = url.searchParams.get('lan') || '', ck = /(?:^|;\s*)ll_lan=([A-Za-z0-9_-]{20,})/.exec(String(req.headers.cookie || ''))
    if (q && lanOk(q)) { url.searchParams.delete('lan'); res.writeHead(302, { 'Set-Cookie': `ll_lan=${q}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`, Location: url.pathname + (url.searchParams.toString() ? '?' + url.searchParams : ''), 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); return res.end() }
    if (!ck || !lanOk(ck[1])) { res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('Open the link from the LiveLobbi Bridge on the streaming computer (Other computers on my network).') }
  }
  const origin = String(req.headers.origin || ''), trusted = !origin || ACC_ORIGIN.test(origin) || (!local && origin === 'http://' + req.headers.host)
  const cors = { 'Access-Control-Allow-Origin': origin && trusted ? origin : 'https://livelobbi.com', 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-cache' }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
  if (req.method !== 'GET' && req.method !== 'HEAD' && !trusted) { res.writeHead(403, cors); return res.end() }
  // settings backup: every game's saved settings and layouts, kept on this computer so a cleared LIVE Studio or browser gets them back
  if (url.pathname === '/api/backup') {
    const u = clean(url.searchParams.get('u') || ''), f = u && path.join(HOME, 'backup', u + '.json')
    if (!u) { res.writeHead(400, cors); return res.end('{}') }
    let all = {}; try { all = JSON.parse(fs.readFileSync(f, 'utf8')) } catch {}
    // With settings sync open, the old backup hands out the sync store's copy of anything the store holds (never its own
    // older one), and whatever the old backup alone knows is taken into the store first, so nothing is left behind in it.
    // It is then a read-only fallback: pages are told so ('llbk:ro'), they write nothing to it, and what they send is not
    // taken. The file stays on disk untouched. For an account without settings sync nothing changes: it is still their backup.
    const RO = FEAT.can('sync')
    if (req.method === 'GET') { if (RO) try { SYNC.adoptBackup(u, all); all = SYNC.overlayBackup(u, all); all['llbk:ro'] = { v: '1', at: 0 } } catch {} res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(all)) }
    if (req.method === 'POST' && RO) { req.resume(); res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); return res.end('{"ok":true,"ro":true}') }
    if (req.method === 'POST') {
      let body = ''
      req.on('data', d => { body += d; if (body.length > 3e6) req.destroy() })
      req.on('end', () => {
        try {
          const items = JSON.parse(body).items || {}
          for (const k in items) { const it = items[k]; if (!k.startsWith('ll') || typeof it?.v !== 'string' || it.v.length > 500000) continue; if (!all[k] || (+it.at || 0) > (+all[k].at || 0)) all[k] = { v: it.v, at: +it.at || Date.now() } }
          writeAtomic(f, JSON.stringify(all))
        } catch {}
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end('{"ok":true}')
      })
      return
    }
  }
  // TikTok's full gift list for this room (name, coins, picture), so pickers can offer every gift
  if (url.pathname === '/api/gifts') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ gifts: GIFTS }))
  }
  if (url.pathname === '/api/state') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ app: 'livelobbi-bridge', version: VERSION, build: BUILD, update: DESK ? '' : latest, desk: DESK ? DESK.info() : null, fxDev: FX.isDev(), features: FEAT.map(), stages: STAGES.status(), active: { moments: (() => { try { return MOMENTS.working() } catch { return false } })(), voice: (() => { try { return !!(VOICE && VOICE._engine()) } catch { return false } })() }, username, avatar: hostPic, state, test: testOn, testLevel, cloud: roomOk, error: lastError, games: wss.clients.size, live: LIVE ? LIVE.info() : null, account: TRACK ? TRACK.status() : null }))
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
  if (DESK && req.method === 'POST' && ['/api/install', '/api/login', '/api/open', '/api/check', '/api/float', '/api/privacy'].includes(url.pathname)) {
    let body = ''
    req.on('data', d => { body += d; if (body.length > 2000) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      // only the Bridge's own window may use these
      if (!String(req.headers['user-agent'] || '').includes('LiveLobbiBridge')) { res.writeHead(403, cors); return res.end() }
      if (url.pathname === '/api/install') DESK.install()
      if (url.pathname === '/api/login') DESK.setLogin(!!j.on)
      if (url.pathname === '/api/check') DESK.check()
      // privacy for streaming: two yes/no settings, from the Bridge's own window only
      if (url.pathname === '/api/privacy' && DESK.privacy) DESK.privacy({ hide: j.hide, protect: j.protect })
      // Float: on or off, which size, and whether it stays above other windows
      if (url.pathname === '/api/float' && DESK.float) { if (typeof j.on === 'boolean') DESK.float(j.on); if (typeof j.mode === 'string' && DESK.floatMode) DESK.floatMode(j.mode); if (typeof j.top === 'boolean' && DESK.floatTop) DESK.floatTop(j.top) }
      if (url.pathname === '/api/open' && j.url === 'studio') DESK.openControl('fx')
      else if (url.pathname === '/api/open' && /^control(#[a-z]+)?$/.test(j.url || '')) DESK.openControl((j.url.split('#')[1]) || '')
      else if (url.pathname === '/api/open' && j.url === 'lobbiview' && DESK.openLobbiView) DESK.openLobbiView(username)
      else if (url.pathname === '/api/open' && (j.url === 'update' || /^https:\/\/livelobbi\.com\//.test(j.url || ''))) DESK.open(j.url)
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end('{"ok":true}')
    })
    return
  }
  if (capOn() && (url.pathname === '/capture' || url.pathname.startsWith('/api/capture'))) {
    const local = r => !!(LIVE && LIVE.okOrigin(r)) || !r.headers.origin
    if (url.pathname === '/capture') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(CAPTURE_PAGE) }
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.method === 'GET' && url.pathname === '/api/capture') return json(CAP.status())
    if (req.method === 'POST' && url.pathname === '/api/capture/save') {
      if (!local(req)) return json({ ok: false, why: 'not from this computer' }, 403)
      let b = ''; req.on('data', d => { b += d; if (b.length > 4000) req.destroy() }); req.on('end', () => { let j = {}; try { j = JSON.parse(b || '{}') } catch {} try { json(CAP.save(j.why || '')) } catch (e) { json({ ok: false, why: 'could not write the file' }, 500) } })
      return
    }
    return json({ ok: false }, 404)
  }
  if (TM.route(url, req, res, cors, { okOrigin: r => !!(LIVE && LIVE.okOrigin(r)), page: TEST_HTML })) return   // Test mode's page and its controls (testmode.mjs)
  // the Control Center and Overlay FX screens load from livelobbi.com so they update without a new Bridge;
  // if the site can't be reached, the copy built into this Bridge opens instead
  if (url.pathname === '/control' || url.pathname === '/control/') return sitePage('/bridge-ui/control.html', CONTROL_HTML, res)
  if (url.pathname === '/studio' || url.pathname === '/studio/') return sitePage('/bridge-ui/fx.html', FX.STUDIO, res)
  if (FLOAT.route(url, req, res, cors, { okOrigin: r => !!(LIVE && LIVE.okOrigin(r)) })) return
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
    return res.end(here(page()))
  }
  const file = staticFile(url.pathname)
  if (file) { res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); return fs.createReadStream(file).pipe(res) }
  if (file === false) { res.writeHead(301, { Location: url.pathname + '/' }); return res.end() }
  if (SONGS && SONGS.route(url, req, res, cors)) return
  // features that are not available to this account answer as if they did not exist
  const off = () => { res.writeHead(404, cors); res.end() }
  { const p = url.pathname
    if ((p.startsWith('/api/moments') || p.startsWith('/mo/')) && !FEAT.can('moments')) return off()
    if ((p.startsWith('/api/voice') || p === '/voice-ear') && !FEAT.can('voice')) return off()
    if (p === '/api/flow/catalog' && !FEAT.can('flow')) return off()
    // settings sync and lesson progress are asked for by every page: while locked they answer "nothing here" quietly
    // (nothing is read or stored), so pages behave exactly as they do with an older Bridge and log no errors
    if ((p.startsWith('/api/sync') || p.startsWith('/api/school')) && !FEAT.can(p.startsWith('/api/sync') ? 'sync' : 'school')) { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); return res.end(req.method === 'GET' ? 'null' : '{"ok":false,"off":true}') }
    if (p.startsWith('/api/act') && !FEAT.can('essentials') && !FEAT.can('voice') && !FEAT.can('moments')) return off()
    if ((p.startsWith('/api/media') || p.startsWith('/m/')) && !FEAT.can('essentials')) return off()   // the media library belongs to Essentials
    if ((p.startsWith('/api/fx/') || p.startsWith('/ov/') || p === '/studio' || p === '/studio/') && !FEAT.can('fx')) return off()   // Overlay FX: playing, stopping and its files, not only editing
    if (p === '/api/live/census' && !FEAT.can('census')) return off()
    if (p.startsWith('/api/likes/') && !FEAT.can('diag')) return off()
    // Layouts off: an empty answer, like sync and school above, so a page never logs a failed request (nothing is read or stored)
    if (p === '/api/layout' && !FEAT.can('layouts')) { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); return res.end(req.method === 'GET' ? 'null' : '{"ok":false,"why":"off"}') } }
  // the like check (team only): what TikTok sent, what could be named, what the room total says, and the relay's bundles
  if (url.pathname === '/api/likes/diag' && req.method === 'GET') { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ...LIKES.report(), relayWaiting: LIKE_BUNDLE.pending(), room: likeRoom ? likeRoom.slice(-4) : '' })) }
  if (url.pathname === '/api/likes/reset' && req.method === 'POST') { LIKES.reset(); res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); return res.end('{"ok":true}') }
  if (url.pathname === '/api/live/census' && req.method === 'GET') { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ since: STARTED, counts: CENSUS })) }
  if (LIVE && LIVE.route(url, req, res, cors)) return
  if (LAYOUT.route(url, req, res, cors, { okOrigin: r => !!(LIVE && LIVE.okOrigin(r)) })) return   // Layouts (dev only, gated just above)
  // what pages on this computer may show: answered for the account this computer is linked to (never for a typed @)
  if (url.pathname === '/api/access' && req.method === 'GET') {
    access().then(a => { res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(a.ok ? { ok: true, handle: a.handle, premium: !!a.premium, theme: !!a.theme, themes: a.themes || [], voices: !!a.voices, early: a.early || [], verified: !!a.verified, capabilities: capsOf(a), plan: typeof a.plan === 'string' ? a.plan : (a.premium ? 'premium' : 'free'), cached: !!a.cached } : { ok: false, offline: !!a.offline })) })
    return
  }
  if (url.pathname === '/api/lan') return lanApi(req, res, cors, local, trusted)
  if (url.pathname.startsWith('/api/account')) return account(url, req, res, cors)
  if (FX.route(url, req, res, cors, r => String(r.headers['user-agent'] || '').includes('LiveLobbiBridge'), DESK)) return
  if (MEDIA.route(url, req, res, cors)) return
  if (SCHOOL.route(url, req, res, cors)) return
  if (MOMENTS.route(url, req, res, cors)) return
  if (CLOUD && CLOUD.route(url, req, res, cors)) return
  if (SYNC.route(url, req, res, cors)) return
  if (FLOWCAT.route(url, req, res, cors)) return
  if (SETUP && SETUP.route(url, req, res, cors, { okOrigin: r => !!(LIVE && LIVE.okOrigin(r)) })) return   // Guided Setup (dev only, gated inside)
  if (FLOW.route(url, req, res, cors, { okOrigin: r => !!(LIVE && LIVE.okOrigin(r)) || (!r.headers.origin && String(r.headers['user-agent'] || '').includes('LiveLobbiBridge')), token: () => LIVE ? LIVE.token() : '', ops: FLOWCAT.ops })) return
  if (ACT.route(url, req, res, cors, { okOrigin: r => !!(LIVE && LIVE.okOrigin(r)) || (!r.headers.origin && String(r.headers['user-agent'] || '').includes('LiveLobbiBridge')), token: () => LIVE ? LIVE.token() : '' })) return
  // LobbiVoice: only LiveLobbi pages and the Bridge's own windows may talk to it; the microphone page is served to this computer only
  if (VOICE && VOICE.route(url, req, res, cors, { okOrigin: r => !!(LIVE && LIVE.okOrigin(r)) || (!r.headers.origin && String(r.headers['user-agent'] || '').includes('LiveLobbiBridge')) })) return
  if (url.pathname === '/voice-ear') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' }); return res.end(EAR_HTML) }
  // the Bridge's own pictures, shipped inside the app
  if (url.pathname.startsWith('/ui/') && /^\/ui\/[a-z0-9_]+\.webp$/.test(url.pathname)) {
    const f = path.join(UI_DIR, path.basename(url.pathname))
    try { const buf = fs.readFileSync(f); res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'max-age=86400' }); return res.end(buf) } catch {}
  }
  // LiveLobbi games load through the Bridge (http://localhost:8787/play/...) so the browser never blocks the chat connection
  if (DEVART(url.pathname, res, cors, local)) return   // unreleased theme art: the team, on this computer only
  if (/^\/(play|assets|lobbiview)\//.test(url.pathname) || url.pathname === '/dev-only.html') return proxy(url, res)   // the "not open yet" notice a team-only page sends to
  res.writeHead(404, cors); res.end('Not found')
})

// ---------- who can reach the Bridge ----------
// By default only this computer. "Other computers on my network" (for a second streaming or control computer) is off until
// the streamer turns it on; then every request from another device must carry the network key shown once at that moment.
// Only its SHA-256 is saved. Turning it on or off, or making a new key, can only be done from this computer.
const isLocal = sock => /^(127\.|::1$|::ffff:127\.)/.test(String(sock?.remoteAddress || ''))
const lanOk = k => { const h = cfg.lan && cfg.lan.on && cfg.lan.hash; if (!h || typeof k !== 'string' || k.length < 20) return false
  const a = Buffer.from(crypto.createHash('sha256').update(k).digest('hex')), b = Buffer.from(h); return a.length === b.length && crypto.timingSafeEqual(a, b) }
const lanAddrs = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address)
let lanSrv = [], v6Srv = null
function listenAll() {
  const on = !!(cfg.lan && cfg.lan.on && cfg.lan.hash)
  for (const x of [...lanSrv, v6Srv]) { try { x && x.close() } catch {} } lanSrv = []; v6Srv = null
  // extra doors into the same server: this computer over IPv6, and (only when turned on) the network
  // closing a door also cuts the connections that came through it (so turning the network off, or making a new key, takes effect at once)
  // closing a door: end() first, so the answer being sent through it still arrives (macOS loopback dropped it); the connection is gone within 100 ms
  const door = (host) => { const socks = new Set(), d = net.createServer(sock => { socks.add(sock); sock.on('close', () => socks.delete(sock)); server.emit('connection', sock) }); d.on('error', () => {}); d.listen(PORT, host); const end = d.close.bind(d); d.close = () => { for (const k of socks) { try { k.end(); setTimeout(() => { try { k.destroy() } catch {} }, 100).unref() } catch {} } end() }; return d }
  v6Srv = door('::1')
  if (on) lanSrv = lanAddrs().map(a => door(a))
}
function lanApi(req, res, cors, local, trusted) {
  const ok = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
  if (!local || !trusted) return ok({ ok: false }, 403)
  if (req.method === 'GET') return ok({ ok: true, on: !!(cfg.lan && cfg.lan.on), addresses: lanAddrs() })
  let body = ''; req.on('data', d => { body += d; if (body.length > 500) req.destroy() })
  req.on('end', () => {
    let j = {}; try { j = JSON.parse(body || '{}') } catch {}
    // answer first, then rebuild the listeners: rebuilding closes the IPv6 door this very request may have come through (QA-052)
    const after = () => res.once('finish', () => setImmediate(listenAll))
    if (!j.on) { cfg.lan = { on: false }; saveCfg(); after(); return ok({ ok: true, on: false }) }
    const key = crypto.randomBytes(24).toString('base64url')
    cfg.lan = { on: true, hash: crypto.createHash('sha256').update(key).digest('hex') }; saveCfg(); after()
    ok({ ok: true, on: true, key, links: lanAddrs().map(a => `http://${a}:${PORT}/control?lan=${key}`) })
  })
}

// ---------- linked account: the dashboard (or this page) sends a one-time code ----------
const ACC_ORIGIN = new RegExp('^(https://([a-z0-9-]+\\.)?livelobbi\\.com|http://(localhost|127\\.0\\.0\\.1):8787' + (process.env.LL_DEV_ORIGIN ? '|' + process.env.LL_DEV_ORIGIN : '') + ')$')
function account(url, req, res, cors) {
  const origin = String(req.headers.origin || '')
  if (origin && !ACC_ORIGIN.test(origin)) { res.writeHead(403, cors); return res.end() }
  const ok = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
  if (!TRACK) return ok({ ok: false, error: 'off' })
  if (req.method === 'GET') return ok(TRACK.status())
  if (req.method !== 'POST') { res.writeHead(405, cors); return res.end() }
  let body = ''
  req.on('data', d => { body += d; if (body.length > 2000) req.destroy() })
  req.on('end', async () => {
    let j = {}; try { j = JSON.parse(body || '{}') } catch {}
    try {
      if (url.pathname === '/api/account/link') return ok(await TRACK.link(j.code))
      if (url.pathname === '/api/account/unlink') return ok(await TRACK.unlink())
      ok({ ok: false }, 404)
    } catch (e) { ok({ ok: false, message: 'Could not reach LiveLobbi. Check your internet and try again.' }) }
  })
}

// ---------- websocket for the games ----------
const wss = new WebSocketServer({ server })
let lastSpoken = ''
const safe = (k, v) => typeof v === 'bigint' ? v.toString() : v
// gift combos, kept across reconnections so a replayed message is not counted twice (gifts.mjs)
const COMBOS = makeGiftCombos({ send: ev => send(ev) })
// also kept across reconnections: who the battle's hosts are, and which messages were already taken (giftTarget.mjs, DROP-1, DROP-2)
const HOSTS = makeHosts(), once = makeOnce(), ORDER = makeBattleOrder()   // ORDER: which battle is on (battleOrder.mjs)
// another LIVE than before (or another account): the battle and the opponents of the old one are over (QA-08)
const otherLive = () => { COMBOS.flush(); ORDER({ type: 'battleOff' }); OPP.stop(); send({ type: 'battleOff' }) }
let likeTotal = 0, LIKES = makeLikeLedger(), likeRoom = ''   // the room's like count, and the team-only like diagnostic
let testOn = false, ONAIR = null   // ONAIR: the game and layers on stream in the one source, as it last reported
const CENSUS = {}, STARTED = Date.now()
// fan: to every page on this computer and to the Bridge's own tools. send: that, plus the cloud.
const CATCH = makeCatchup()   // LobbiView catch-up (lvsync.mjs): recent events, ids, heartbeat
const fan = ev => { ev.time = Date.now(); try { CATCH.note(ev) } catch {} const msg = JSON.stringify(ev, safe); for (const c of wss.clients) if (c.readyState === 1 && !c.isEar) c.send(msg); if (SONGS) try { SONGS.onEvent(ev) } catch {} if (LIVE) try { LIVE.onEvent(ev) } catch {} if (TRACK) try { TRACK.event(ev) } catch {} if (FEAT.can('moments')) try { MOMENTS.onEvent(ev) } catch {} }
const send = ev => { fan(ev); cloudSend(ev); try { MOMENT.see(ev) } catch {} try { FLOW.tap(ev) } catch {} try { if (capOn()) CAP.out(ev) } catch {} try { LAYOUT.seen(ev) } catch {} }
// Access can change while the app runs (an entitlement is revoked, the computer is unlinked, LiveLobbi cannot be reached).
// Every few seconds the running parts are brought in line with it: recording, OBS and folder watching, listening and the
// Overlay FX hotkeys and sound stop when their feature is taken away, and start again when it returns. Tools that are
// open to everyone are never touched.
let featWas = {}
const followAccess = () => { let now; try { now = FEAT.map() } catch { return }
  if (['essentials', 'voice', 'moments'].some(f => now[f] !== featWas[f])) try { LIVE && LIVE.syncKeys() } catch {}
  for (const f of ['moments', 'voice', 'fx', 'capture']) { if (now[f] === featWas[f]) continue
    try { if (f === 'capture') { if (now[f]) MOMENTS.capOn(); else MOMENTS.capOff(captureRefused()) }   // the playback recording ends the moment its own permission does
      else if (f === 'moments') { if (now[f]) MOMENTS.resume(); else MOMENTS.suspend() } else if (f === 'voice' && VOICE) VOICE.follow(); else if (f === 'fx') FX.follow() } catch {} }
  if (!now.capture) try { if (MOMENTS.cfg().src === 'tiktok' && captureRefused()) MOMENTS.capOff() } catch {}
  featWas = now }
// LiveLobbi itself answered and the answer is no (an offline or remembered answer is not a refusal)
const captureRefused = () => { const a = ACCESS.v; return !!a && !a.cached && !a.offline && !(a.ok && teamHas(a, 'capture')) }
setInterval(followAccess, Math.min(Number(process.env.LL_FEATURE_TICK) || 3000, 3000)).unref?.()
const FX = makeFx({ HOME, send: ev => send(ev), getUser: () => username, allowed: () => FEAT.can('fx'), act: ACT })
SONGS = makeSongs({ HOME, send: ev => send(ev), live: () => LIVE })
LIVE = makeLive({ HOME, send: ev => send(ev), isTest: () => testOn, songs: () => SONGS, act: ACT, actsOk: () => FEAT.can('essentials') || FEAT.can('voice') || FEAT.can('moments') })   // the same rule as /api/act
// actions for Essentials and Moments (the overlay pages do the showing; these only tell them what to do)
{
  const es = (cmd, extra) => send(Object.assign({ type: 'es', cmd, src: 'action' }, extra))
  const sid = v => String(v || '').replace(/[<>"'\\]/g, '').trim().slice(0, 40)   // an element or preset id, or its name
  ACT.register('es.show', { name: 'Show an Essential', group: 'Essentials', visual: true, args: { id: 'element' } }, a => es('elShow', { id: sid(a.id) }))
  ACT.register('es.hide', { name: 'Hide an Essential', group: 'Essentials', visual: true, args: { id: 'element' } }, a => es('elHide', { id: sid(a.id) }))
  ACT.register('es.toggle', { name: 'Show or hide an Essential', group: 'Essentials', visual: true, args: { id: 'element' } }, a => es('elToggle', { id: sid(a.id) }))
  ACT.register('es.hideall', { name: 'Hide all Essentials (again brings them back)', group: 'Essentials', visual: true, args: { on: 'boolean' } }, a => a && typeof a.on === 'boolean' ? es('hideAll', { on: a.on }) : es('hideAllToggle'))
  ACT.register('es.preset', { name: 'Show an Essentials preset', group: 'Essentials', visual: true, args: { id: 'preset' } }, a => es('preset', { id: sid(a.id) }))
  // a short themed message on stream (for example x2 when you call doubles): visual only, it never changes TikTok scores
  ACT.register('es.flash', { name: 'Flash themed words', group: 'Essentials', visual: true, cooldown: 1500, args: { text: 'string', sec: 'number', style: 'letters|celebrate|power|panel', size: 'number', sound: 'string' } },
    a => es('flash', { text: String(a.text || '').slice(0, 40), sec: Math.max(1, Math.min(30, +a.sec || 4)), style: ['letters', 'celebrate', 'power', 'panel'].includes(a.style) ? a.style : 'power', size: Math.max(.4, Math.min(2, +a.size || 1)), sound: String(a.sound || '').replace(/[^a-z0-9]/g, '').slice(0, 20) }))
  // a saved Essentials effect (its own words, look, spot, size, length and sound), by id or by its name
  ACT.register('es.fx', { name: 'Fire an Essentials effect', group: 'Essentials', visual: true, cooldown: 1200, args: { id: 'effect' } }, a => es('fxPlay', { id: sid(a.id) }))
  // the newer Essential tools: clocks, intermission, announcements, slideshow and sound. id is the element's name (or
  // left out: the timers on stream, the first intermission, every slideshow or announcement that is showing).
  ACT.register('es.timer.start', { name: 'Start a timer', group: 'Essentials', visual: true, cooldown: 500, args: { id: 'element' } }, a => es('tStart', { id: sid(a.id) }))
  ACT.register('es.timer.pause', { name: 'Pause a timer', group: 'Essentials', visual: true, cooldown: 500, args: { id: 'element' } }, a => es('tPause', { id: sid(a.id) }))
  ACT.register('es.timer.reset', { name: 'Reset a timer', group: 'Essentials', visual: true, cooldown: 500, args: { id: 'element' } }, a => es('tReset', { id: sid(a.id) }))
  ACT.register('es.intermission', { name: 'Intermission on or off (again switches it back)', group: 'Essentials', visual: true, cooldown: 1000, args: { on: 'boolean', id: 'element' } }, a => es('inter', Object.assign({ id: sid(a.id) }, typeof a.on === 'boolean' ? { on: a.on } : {})))
  ACT.register('es.announce.next', { name: 'Next announcement', group: 'Essentials', visual: true, cooldown: 400, args: { id: 'element' } }, a => es('aNext', { id: sid(a.id) }))
  ACT.register('es.slides.next', { name: 'Next slide', group: 'Essentials', visual: true, cooldown: 400, args: { id: 'element' } }, a => es('sNext', { id: sid(a.id) }))
  ACT.register('es.slides.prev', { name: 'Previous slide', group: 'Essentials', visual: true, cooldown: 400, args: { id: 'element' } }, a => es('sPrev', { id: sid(a.id) }))
  ACT.register('es.sound.play', { name: 'Play a sound or video element', group: 'Essentials', visual: true, cooldown: 500, args: { id: 'element' } }, a => sid(a.id) ? es('vPlay', { id: sid(a.id) }) : false)
  ACT.register('es.sound.stop', { name: 'Stop a sound or video element', group: 'Essentials', visual: true, cooldown: 300, args: { id: 'element' } }, a => sid(a.id) ? es('vStop', { id: sid(a.id) }) : false)
  ACT.register('moment.save', { name: 'Save a moment', group: 'Moments', cooldown: 3000 }, () => MOMENTS.press('Moment'))   // remembered for later when the source cuts after the LIVE
  // replay a saved clip on stream through the Essentials Video element (it shows itself while the clip plays and takes
  // itself off when it ends, as that element is set up); needs Essentials as well as Moments
  ACT.register('moment.play', { name: 'Play a moment on stream', group: 'Moments', visual: true, cooldown: 1500, args: { id: 'clip' } }, a => { const it = FEAT.can('essentials') && MOMENTS.list().find(i => i.id === String(a.id || '')); if (!it) return false; es('replay', { src: it.url, name: String(it.label || 'Moment').slice(0, 60), dur: it.dur || it.sec || 0 }) })
  ACT.register('moment.stop', { name: 'Stop the moment playing on stream', group: 'Moments', visual: true, cooldown: 300 }, () => es('replayStop'))
}
try { VOICE = makeVoice({ allowed: () => FEAT.can('voice'), onAir: () => ONAIR, HOME, act: ACT, send: ev => send(ev), sync: SYNC, desk: DESK, modelsDir: process.env.LL_VOICE_MODELS || '' }) } catch (e) { VOICE = null }
try { TRACK = makeTrack({ HOME, VERSION, isTest: () => testOn, desk: DESK }) } catch (e) { TRACK = null }
STAGES.start()
// Account-wide settings travel between the computers linked to this account, through that same link. Only while the
// account may use settings sync; device-only things never leave (see cloudsync.mjs).
if (TRACK) try { CLOUD = makeCloudSync({ HOME, sync: SYNC, track: TRACK, can: () => FEAT.can('sync'), every: Number(process.env.LL_CLOUD_EVERY) || 5 * 60000, quiet: Number(process.env.LL_CLOUD_QUIET) || 4000, gap: Number(process.env.LL_CLOUD_GAP) || 6000 }) } catch { CLOUD = null }

// ---------- LiveLobbi cloud room: games anywhere (LIVE Studio, OBS, phones) get chat from here ----------
const SB_URL = 'https://towipxebbouslkhygfvb.supabase.co', SB_KEY = process.env.LL_SB_KEY || 'sb_publishable_4h1QuVszyMvqKJGjlAsWqg_itsdlEPG'
const SB_URL_ = process.env.LL_SB_URL || SB_URL
const sbc = createClient(SB_URL_, SB_KEY, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { transport: WS } })
// the private relay (linked computers only) has its own connection, so its token never touches the old public room
const sbp = privateClient(createClient, SB_URL_, SB_KEY, { transport: WS })
const NEED = makeNeed({ keep: Number(process.env.LL_NEED_MS) || undefined })   // who listens through the cloud: nothing is sent where nobody does
NEED.start('pub'); NEED.start('priv')
let legacyRoom = true   // the old public room is served until LiveLobbi says it is closed
const RELAY = makeRelay({ client: sbp, getToken: () => TRACK ? TRACK.relayToken() : null, onLegacy: on => { if (on !== legacyRoom) { legacyRoom = on; roomName = ''; joinRoom() } },
  onMessage: (m, ch) => {
    // from a private link (a phone, another computer): commands and page state, already checked and marked as not-real-activity
    // What each channel may do here is fixed: a question can only be answered, a command needs the control channel, and
    // winners and tool state for the recap and the stats are taken only from pages allowed to report (never from a view link).
    const back = NEED.heard('priv', m.type)
    if (m.type === 'here?') { if (back) cloudHello(); return }
    if (m.type === 'bridgeHello?') return cloudHello()
    if (m.type === 'lvsync?') return cloudReplay()
    if (m.type === 'reconnect') { if (ch === 'cmd') startLive(); return }
    if (ch === 'ask' && m.type !== 'liveTop?' && !/hello$/.test(m.type)) return
    fan(m)
  } })
// What this computer's account may show. Asked from LiveLobbi at most every 5 minutes. A definite answer (yes, no, removed)
// replaces whatever was known. If LiveLobbi cannot be reached, the last confirmed yes is used for up to 12 hours (also across
// a restart of the Bridge), marked as remembered, then dropped. Changing the link forgets everything at once.
const ACC_FILE = path.join(HOME, 'access.json'), ACC_GRACE = Math.min(+process.env.LL_ACCESS_GRACE || 12 * 3600000, 12 * 3600000), ACC_TTL = Math.min(+process.env.LL_ACCESS_TTL || 300000, 300000)   // settings may only shorten these
let ACCESS = { at: 0, v: null }
let accKept = (() => { try { const k = JSON.parse(fs.readFileSync(ACC_FILE, 'utf8')); return k && k.v && k.v.ok && k.owner ? k : null } catch { return null } })()
const forgetAccess = () => { teamSeen = null; ACCESS = { at: 0, v: null }; accKept = null; try { fs.unlinkSync(ACC_FILE) } catch {} }
// Every part of the Bridge and every page on this computer shares this one answer. While a question to LiveLobbi is on
// its way, everybody who asks waits for that same question: before this, each feature check and each page asked on its
// own whenever the answer had expired (hundreds of requests a minute with a few pages open), the server's per-computer
// limit answered "slow down", and a revocation or a new grant was noticed late.
let accAsking = null, accWait = 0, accGen = 0
const access = () => {
  if (Date.now() - ACCESS.at < ACC_TTL && ACCESS.v) return Promise.resolve(ACCESS.v)
  return askAccess()
}
const askAccess = () => {
  if (accAsking) return accAsking
  if (Date.now() < accWait && ACCESS.v) return Promise.resolve(ACCESS.v)   // asked to slow down: keep what is known until then
  accAsking = askServer().finally(() => { accAsking = null })
  return accAsking
}
const askServer = async () => {
  const owner = TRACK ? (TRACK.status().linked ? TRACK.status().handle + '|' + TRACK.status().install : '') : ''
  let v = null, reached = true; const g = accGen
  try { v = TRACK ? await TRACK.access() : null } catch { reached = false }
  // the link changed while this was on its way: the answer is about the old link, so ask for the new one instead
  if (g !== accGen) return askServer()
  if (v && v.error === 'slow') { reached = false; accWait = Date.now() + Math.max(5000, ACC_TTL * 0.2) }
  if (reached) {
    if (v && v.ok) { accKept = { t: Date.now(), owner, v }; try { writeAtomic(ACC_FILE, JSON.stringify(accKept), { mode: 0o600 }) } catch {} } else if (owner || !TRACK || !TRACK.status().linked) forgetAccess()
    ACCESS = { at: Date.now(), v: v && v.ok ? v : { ok: false } }
    teamSeen = v && v.ok ? { at: Date.now(), v } : null   // what the server itself last said, this run only
  } else if (accKept && accKept.owner === owner && Date.now() - accKept.t < ACC_GRACE) ACCESS = { at: Date.now() - ACC_TTL * 0.8, v: { ...accKept.v, cached: true } }   // try LiveLobbi again in a minute
  else ACCESS = { at: Date.now() - ACC_TTL * 0.8, v: { ok: false, offline: true } }
  // whatever was learned applies now: a removed entitlement stops its running parts this instant, not at the next tick
  try { followAccess() } catch {}
  return ACCESS.v
}
// Ask again a little before the answer runs out, so a linked computer always holds a recent answer (the playback
// recording depends on that) and a change made on the website arrives without anyone opening a page.
setInterval(() => { try { if (TRACK && TRACK.status().linked && Date.now() - ACCESS.at > ACC_TTL * 0.6) askAccess().catch(() => {}) } catch {} }, Math.max(250, Math.min(30000, ACC_TTL / 5))).unref?.()
if (TRACK) TRACK.onLink(() => { accGen++; forgetAccess(); accWait = 0; try { followAccess() } catch {} if (CLOUD) try { CLOUD.relinked() } catch {} NEED.start('priv'); RELAY.restart() })
RELAY.start()
let room = null, roomName = '', roomOk = false
function joinRoom() {
  if (roomName === username) return
  if (room) { try { sbc.removeChannel(room) } catch {} room = null; roomOk = false }
  roomName = username
  if (!username || !legacyRoom) return
  const ch = sbc.channel('room:' + username, { config: { broadcast: { self: false, ack: false } } })
  ch.on('broadcast', { event: 'm' }, ({ payload: m }) => {
    if (!m) return
    const back = NEED.heard('pub', m.type)
    if (m.type === 'here?') { if (back) cloudHello(); return }
    if (m.type === 'bridgeHello?') cloudHello()
    if (m.type === 'lvsync?') cloudReplay()
    if (m.type === 'reconnect') startLive()
    // games anywhere (LIVE Studio, OBS, phones) report winners and ask for the top gifters this LIVE
    if ((m.type === 'llwin' || m.type === 'liveTop?') && LIVE) try { LIVE.onEvent(m) } catch {}
    if (m.type === 'livesrcstate') ONAIR = { game: String(m.game || ''), extra: (m.extra || []).map(String).slice(0, 20), always: m.always && typeof m.always === 'object' ? m.always : {}, cleared: m.cleared === true, at: Date.now() }   // what is on stream: the voice page shows which game commands apply now
    if (m.type === 'livesrcstate' && TRACK) try { TRACK.onSource(m) } catch {}
  })
  ch.subscribe(st => { roomOk = st === 'SUBSCRIBED'; if (roomOk) { NEED.start('pub'); cloudHello() } })
  room = ch
}
function cloudHello() { cloudSend({ type: 'hello', near: 1, mode: testOn ? 'test' : 'live', app: 'livelobbi-bridge', version: VERSION, update: latest, username, state: state === 'live' ? 'live' : 'connecting', likeTotal, boot: CATCH.boot, seq: CATCH.seq, time: Date.now() }) }
const pubOn = () => !!(room && roomOk && NEED.wants('pub')), privOn = () => RELAY.ready() && NEED.wants('priv')
const emit = payload => { if (pubOn()) { try { room.send({ type: 'broadcast', event: 'm', payload: { ...payload, _b: 1 } })   // _b: passed on by this Bridge, so a page that already has it from here does not take it twice
   } catch {} } if (privOn()) RELAY.send(payload) }
const LIKE_BUNDLE = makeLikeBundler({ emit: b => emit(JSON.parse(JSON.stringify(b, safe))), ready: () => pubOn() || privOn() })
function cloudSend(ev) {
  if (!NEED.wants('pub') && !NEED.wants('priv')) return   // nobody is listening through the cloud
  if (ev.type === 'like') { LIKE_BUNDLE.add(ev); return }   // likes wait through a short relay outage (likes.mjs)
  if (!pubOn() && !privOn()) return
  if (ev.type === 'giftTap') return                      // only the final gift goes up, taps stay local
  if (ev.type === 'mod') return                          // moderation activity is private: it never leaves this computer
  if (ev.type === 'like') { LIKE_BUNDLE.add(ev); return }   // bundled every 2 seconds, every viewer kept (likes.mjs)
  emit(JSON.parse(JSON.stringify(ev, safe)))
}
setInterval(() => { joinRoom(); if (roomOk) cloudHello() }, 10000)
// Pages on the cloud ask what they missed with the same question; the answer goes to every listener once (a page that
// already has an event ignores it by its id), at most one answer every 8 seconds, spread out so the relay is not flooded.
const cloudReplay = makeAnswers({ replay: () => CATCH.replay(state === 'live' ? 'live' : 'connecting', LIVE ? LIVE.totals() : null, LIVE ? LIVE.sid() : ''), emit: ev => emit(ev), ready: () => pubOn() || privOn() })
// A beat every 15 seconds: this computer's pages and the cloud learn that the Bridge is alive, its state, and the number of
// the last event, so a connection that died quietly, or a gap, is noticed without waiting for the next viewer.
setInterval(() => {
  const b = CATCH.beat(state === 'live' ? 'live' : 'connecting', { mode: testOn ? 'test' : 'live', username }), msg = JSON.stringify(b)
  for (const c of wss.clients) if (c.readyState === 1 && !c.isEar) try { c.send(msg) } catch {}
  if (pubOn() || privOn()) try { emit(b) } catch {}
}, Number(process.env.LL_BEAT_MS) || 15000).unref?.()
const PAGE_TYPES = new Set(['livesrc', 'livesrcstate', 'arcadestate'])
wss.on('connection', (ws, req) => {
  // the LobbiVoice microphone page: audio in, nothing else. Only the Bridge's own page on this computer may connect.
  if (req && String(req.url || '').split('?')[0] === '/voice-ear') {
    const o = String(req.headers.origin || ''), ok = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(o) && o.endsWith(':' + PORT)
    ws.isEar = true
    if (!ok || !VOICE) return ws.close()
    return VOICE.onEar(ws)
  }
  // another device on the network: only with the network key (a cookie set by the link, or ?lan= on the connection)
  if (!isLocal(req.socket)) { const ck = /(?:^|;\s*)ll_lan=([A-Za-z0-9_-]{20,})/.exec(String(req.headers.cookie || '')), q = new URL(req.url, 'http://x').searchParams.get('lan') || ''; if (!lanOk(q) && !(ck && lanOk(ck[1]))) { try { ws.close(1008, 'key') } catch {} return } }
  // a page from any other website may not send test events or commands into the stream (QA-023)
  const o = String(req?.headers?.origin || ''); if (o && !ACC_ORIGIN.test(o)) { try { ws.close(1008, 'origin') } catch {} return }
  ws.send(JSON.stringify({ type: 'hello', near: 1, mode: 'live', app: 'livelobbi-bridge', version: VERSION, update: latest, username, state: state === 'live' ? 'live' : 'connecting', likeTotal, boot: CATCH.boot, seq: CATCH.seq, time: Date.now() }))
  try { const tr = SETUP && FEAT.can('setup') && SETUP.themeReplay(); if (tr) ws.send(JSON.stringify(tr)) } catch {}   // Guided Setup's theme, for a source opened after it was chosen (never over a newer pick: the page compares setupAt)
  ws.on('message', raw => {
    try {
      const m = JSON.parse(raw)
      // LobbiView (or any page) asks what it missed: it alone gets the answer, and nothing is passed on to other pages
      if (m.type === 'lvsync?' || (m.type === 'sim' && m.event?.type === 'lvsync?')) { for (const j of CATCH.replay(state === 'live' ? 'live' : 'connecting', LIVE ? LIVE.totals() : null, LIVE ? LIVE.sid() : '')) { try { ws.send(j) } catch {} } return }
      // a page's own messages go to the other pages; Essentials' ones only while the account has Essentials (the page
      // script is not the lock)
      if (m.type === 'sim' && m.event?.type && !(/^es(state|hello)?$/.test(m.event.type) && !FEAT.can('essentials'))) send({ ...m.event, sim: true })
      if (m.type === 'sim' && testOn) TM.heard(m.event)   // a game saying what it is doing: Test mode's contestants answer it
      // LiveLobbi is speaking (Chat Voices reads a message out): LobbiVoice ignores commands for as long as that takes, so
      // the computer's own voice coming back through the microphone can never press anything
      if (m.type === 'sim' && m.event?.type === 'ttsstate' && m.event.state?.now && VOICE) { const k = m.event.state.now.key; if (k !== lastSpoken) { lastSpoken = k; VOICE.hold(Math.min(15000, 1500 + 75 * String(m.event.state.now.text || '').length)) } }
      if (m.type === 'reconnect') startLive()
      // LobbiView asks for the opponents' chats during battles (it repeats this every 30 s while it is open and wants them)
      if (m.type === 'oppWant') OPP.want(!!m.on)
      if (m.type === 'livesrcstate') ONAIR = { game: String(m.game || ''), extra: (m.extra || []).map(String).slice(0, 20), always: m.always && typeof m.always === 'object' ? m.always : {}, cleared: m.cleared === true, at: Date.now() }
      if (m.type === 'livesrcstate' && TRACK) TRACK.onSource(m)
      // page-to-page messages between this computer's own pages (Control Center, the stream overlay, the arcade). Before the
      // lockdown they went through the public cloud room; after it, pages without a private link talk to this Bridge, so it
      // passes these few types on to its other pages (QA-050). Same pages only: they already passed the origin and network checks.
      if (PAGE_TYPES.has(m.type) && raw.length <= 8192) for (const c of wss.clients) if (c !== ws && c.readyState === 1) try { c.send(String(raw)) } catch {}
      // LobbiArcade's hub tells its stream page what to do (pick a game, pause, volume, gift map) with 'arcade' messages. They
      // used to travel through the old public room; after the lockdown they come here, and were not passed on, so the hub
      // could not reach the stream page at all. Passed on to this computer's other pages only while the account has the arcade.
      if (m.type === 'arcade' && FEAT.can('arcade') && raw.length <= 8192) for (const c of wss.clients) if (c !== ws && c.readyState === 1 && !c.isEar) try { c.send(String(raw)) } catch {}
    } catch {}
  })
})

// diagnostics for the founder dashboard: what broke and where, without personal details
const diagSeen = {}
function diag(where, e) {
  try {
    if (!TRACK) return
    let m = String(e?.stack || e?.message || e).split('\n').slice(0, 3).join(' | ')
    // nothing personal leaves the computer: emails, links (with their tokens), @names, file paths with user names, long numbers (room ids), IPs, keys
    m = m.replace(/llk_[\w-]+/g, 'key').replace(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi, 'email').replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"<>]+/gi, 'url')
      .replace(/\/(Users|home|root|var\/folders)\/[^/\s]+/g, '/~').replace(/[A-Z]:[\\/]+Users[\\/]+[^\\/\s]+/gi, '~').replace(/@[\w.]{2,}/g, '@user')
      .replace(/\b(sb_[a-z]+_|eyJ)[\w.-]+/g, 'key').replace(/\b[a-f0-9]{16,}\b/gi, '#').replace(/\b\d{6,}\b/g, '#').replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, 'ip')
    const k = where + m.slice(0, 80); if (diagSeen[k] && Date.now() - diagSeen[k] < 3600000) return; if (Object.keys(diagSeen).length > 300) for (const x in diagSeen) delete diagSeen[x]; diagSeen[k] = Date.now()
    TRACK.push('diag', { d: (where + ': ' + m).slice(0, 300) })
  } catch {}
}
process.on('unhandledRejection', e => { lastError = String(e?.message ?? e); diag('promise', e) })
process.on('uncaughtException', e => {
  if (e?.code === 'EADDRINUSE') { busy(); return }
  lastError = String(e?.message ?? e); diag('crash', e)
})


// ---------- updates: tell the streamer the moment a new Bridge is out ----------
let latest = ''
// a test build (3.4.3-test.1) is newer than 3.4.2 and older than 3.4.3: the old reading turned '3-test' into 0, so a test build
// was told to "update" to the older release (the site showed its update bar and popup over every page)
const newer = (a, b) => { const p = v => String(v || 0).replace(/^v/, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0), x = p(a), y = p(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) } return !/-/.test(String(a)) && /-/.test(String(b)) }
async function checkUpdate() {
  if (STAGING) return   // a staging Bridge asks production nothing, not even for the newest version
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
// opponent chat rooms for LobbiView (see opp.mjs)
const OPP = makeOpp({ send: ev => send(ev), who, Conn: TikTokLiveConnection, Ev: { ...WebcastEvent, DISCONNECTED: ControlEvent.DISCONNECTED },   /* the connector's 'disconnected' is a ControlEvent */ can: () => FEAT.can('lobbiview'), off: process.env.LL_TIKTOK_OFF === '1' })
setInterval(() => OPP.tick(), 15000).unref?.()
// profile picture: a size browsers can show (TikTok sometimes lists a .heic first, which most browsers can't)
function pic(u) {
  const lists = [u.profilePictureMedium?.url, u.profilePicture?.url, u.profilePictureLarge?.url, u.avatarThumb?.urlList, u.avatarThumb?.url_list].filter(Array.isArray)
  for (const L of lists) { const ok = L.find(x => x && !/\.heic(\?|$)/i.test(x)); if (ok) return ok }
  return u.profilePictureUrl || (typeof u.avatar === 'string' ? u.avatar : '') || ''
}
// gifter level, fan club level, moderator, subscriber, follows you, TikTok's other labelled badges: read in recog.mjs
let conn = null, gen = 0, retryT = null, last = Date.now(), retry = 0
function setState(st, err = '') {
  state = st; lastError = err
  if (TRACK) try { TRACK.state(st, err) } catch {}
  send({ type: st === 'live' ? 'connected' : 'disconnected', username, state: st === 'live' ? 'live' : 'connecting' })
}
// ---------- gift catalog: fetched once per connection, kept on disk so it is there offline too ----------
const GIFT_FILE = path.join(HOME, 'gifts.json')
let GIFTS = []; try { GIFTS = JSON.parse(fs.readFileSync(GIFT_FILE, 'utf8')) || [] } catch {}
async function loadGifts(c) {
  try {
    const raw = await c.fetchAvailableGifts(); if (!Array.isArray(raw) || !raw.length) return
    const seen = new Set(), out = []
    for (const g of raw) { const name = String(g?.name || '').trim(), coins = Number(g?.diamond_count ?? g?.diamondCount ?? 0), img = (g?.image?.url_list || g?.image?.urlList || [])[0] || (g?.icon?.url_list || [])[0] || ''
      if (!name || seen.has(name.toLowerCase())) continue; seen.add(name.toLowerCase()); out.push({ name, coins, img }) }
    out.sort((a, b) => a.coins - b.coins || a.name.localeCompare(b.name)); GIFTS = out
    try { writeAtomic(GIFT_FILE, JSON.stringify(out)) } catch {}
  } catch {}
}
function startLive() {
  clearTimeout(retryT)
  const my = ++gen
  try { conn?.removeAllListeners?.() } catch {}
  try { Promise.resolve(conn?.disconnect?.()).catch(() => {}) } catch {}
  conn = null
  try { MOMENTS.ended() } catch {}   // whatever was being recorded belonged to the old connection
  if (process.env.LL_TIKTOK_OFF === '1') return   // test runs: never reach TikTok or its sign service
  joinRoom()
  if (!username) return setState('setup')
  setState('connecting', retry ? lastError : '')
  const c = new TikTokLiveConnection(username, { processInitialData: false })
  conn = c
  // (gifts and likes have ledgers of their own, which know what a repeated step of a combo or a total means)
  const on = (ev, fn) => c.on(ev, d => { if (my !== gen) return; last = Date.now(); if (ev !== WebcastEvent.GIFT && ev !== WebcastEvent.LIKE && !once(ev, d)) return; try { fn(d) } catch {} })
  // one retry per connection: TikTok's "stream ended" is followed by its own "disconnected", and the second must not start a
  // second timer (the first one was left running and tore down the next connection a few seconds after it came up)
  let retrying = false
  const retryIn = ms => { if (my !== gen || retrying) return; retrying = true; clearTimeout(retryT); retryT = setTimeout(startLive, ms) }
  // TikTok's own number of a message; it sends 0 when it has none, and two such messages are not the same message (MID-0)
  const msgNo = d => { const m = String(d.common?.msgId ?? d.msgId ?? ''); return m === '0' ? '' : m }
  on(WebcastEvent.CHAT, d => send({ type: 'chat', user: who(d.user ?? d), text: d.comment || d.content || '', mid: msgNo(d) }))
  // Level-ups: TikTok announces these itself (a "barrage" notice). 8 = gifter level went up, 10 = fan club level went up.
  // Only the new level is in the notice; nothing is guessed here.
  on(WebcastEvent.BARRAGE, d => {
    const t = Number(d.msgType ?? -1), g = t === 8 ? d.userGradeParam : t === 10 ? d.fansLevelParam : null
    if (t !== 8 && t !== 10) return recogSend(barrageBannerOf(d, who))
    if (!g || !(Number(g.currentGrade) > 0) || !g.user) return
    if (FEAT.can('lobbiview')) send({ type: 'levelup', kind: t === 8 ? 'gifter' : 'fan', user: who(g.user), level: Number(g.currentGrade), badge: d.badge?.combine?.icon?.url?.[0] || d.icon?.url?.[0] || '' })
  })
  // Moderation, only what the viewer connection really carries. Deleted messages arrive without saying who deleted them
  // (by: null means unknown, never a guess). A pin says who pinned. Blocks, mutes and moderator changes have no message
  // of their own in this connection's schema, so none is reported until a real payload is seen (see the census below).
  on(WebcastEvent.IM_DELETE, d => { const m = (d.deleteMsgIdsList || []).map(String).slice(0, 50), u = (d.deleteUserIdsList || []).map(String).slice(0, 50); if ((m.length || u.length) && FEAT.can('moderation')) send({ type: 'mod', kind: 'delete', msgIds: m, userIds: u, by: null }) })
  on(WebcastEvent.ROOM_PIN, d => { if (!FEAT.can('moderation')) return; const cm = d.chatMessage; send({ type: 'mod', kind: cm ? 'pin' : 'pinchange', by: d.operator ? who(d.operator) : null, target: cm?.user ? who(cm.user) : null, text: String(cm?.comment || cm?.content || '').slice(0, 200), action: Number(d.action ?? 0) }) })
  on(WebcastEvent.CONTROL_MESSAGE, d => { const pi = d.punishInfo; if (pi && (pi.punishType || pi.punishReason) && FEAT.can('moderation')) send({ type: 'mod', kind: 'tiktok', by: null, target: null,   /* a platform notice: the payload names no one, so the actor stays Unknown */ reason: String(pi.showReason || pi.punishReason || pi.punishType || '').slice(0, 160), duration: Number(pi.duration || 0) || 0 }) })
  // Census: how many of each kind of message TikTok sent this session, with the action number and whether an operator
  // was attached. Counts only, never names or text. It is how a real LIVE shows what moderation data exists.
  try { c.on(ControlEvent.DECODED_DATA, (ev, data) => { if (my === gen && capOn()) CAP.tiktok(ev, data) }) } catch {}
  try { c.on(ControlEvent.DECODED_DATA, (ev, data) => { const k = String(ev) + (data && data.action != null ? ':a' + Number(data.action) : '') + (data && data.operator ? ':op' : '') + (data && data.isSetToAdmin ? ':admin' : '') + (data && Number(data.kickSource) ? ':kick' + Number(data.kickSource) : ''); if (FEAT.can('census')) CENSUS[k] = (CENSUS[k] || 0) + 1 }) } catch {}
  // which battle host is this LIVE: the room owner's id, or failing that the host whose top supporters gifted here
  if (HOSTS.start(username)) otherLive()
  const mine = id => !!HOSTS.me && id === HOSTS.me
  const tagMe = (id, a) => mine(id) ? { name: a.name || username, handle: username, me: true } : a
  on(WebcastEvent.GIFT, d => {
    const g = d.giftDetails ?? d.gift ?? {}, each = Number(g.diamondCount ?? d.diamondCount ?? 0)
    const opp = HOSTS.opponent(d, String(d.user?.userId ?? d.userId ?? ''))
    // the gift's picture: TikTok puts it in different places on different gifts and versions; the room's gift list is the backup
    const gname = g.giftName ?? g.name ?? 'gift', pic = l => (Array.isArray(l?.url) ? l.url[0] : '') || (l?.urlList || l?.url_list || [])[0] || ''
    const image = pic(g.giftImage) || pic(g.icon) || pic(g.image) || pic(g.previewImage) || (GIFTS.find(x => x.name.toLowerCase() === String(gname).toLowerCase()) || {}).img || ''
    const base = { user: who(d.user ?? d), giftId: Number(d.giftId ?? g.id ?? 0), gift: gname, coinsEach: each, image }
    // a gift given to the opponent in a battle is not ours: no animation, no coins, no goal progress
    // a combo (30 Corn) is one 'gift' of 30 at its end, with live 'giftTap' steps before it (gifts.mjs)
    if (opp) return COMBOS.take(d, base, { type: 'oppGift', taps: false })
    COMBOS.take(d, base)
  })
  // likes go through the ledger (likes.mjs): repeats dropped, the room total never steps back, every message counted
  on(WebcastEvent.LIKE, d => { const ev = LIKES.take(d, who); if (!ev) return; likeTotal = ev.total; send(ev) })
  // battle extras: power-up cards, battle tasks (like 2x and 3x windows) and boosts, for Overlay FX triggers
  const brief = d => { try { return JSON.stringify(d, (k, v) => typeof v === 'bigint' ? v.toString() : v).slice(0, 2500) } catch { return '' } }
  // a power-up card (glove, critical strike, wave...) names the host it was used for. mine: true for this LIVE's side,
  // false for the opponent's (so their glove never fires this streamer's animations), null when TikTok did not say
  const cardAnchor = d => { try { for (const k of Object.keys(d || {})) if (/^use/.test(k) && d[k] && d[k].anchorId != null && String(d[k].anchorId) !== '0') return String(d[k].anchorId) } catch {} return '' }
  on(WebcastEvent.LINK_MIC_BATTLE_ITEM_CARD, d => { const anchor = cardAnchor(d); send({ type: 'battleItem', text: brief(d), anchor, mine: anchor && HOSTS.me ? mine(anchor) : null }) })
  // battle missions: the offer (start), progress (update) and the result (settle). A bonus only happens when the settle message has a reward start time
  on(WebcastEvent.LINK_MIC_BATTLE_TASK, d => {
    const ev = { type: 'battleTask', text: brief(d), battleId: String(d.battleId ?? '') }
    try {
      // start: the offer (with when the bonus would begin), update: progress, settle: result 0 won / 1 lost, reward: the bonus ended
      ev.kind = ['start', 'update', 'settle', 'reward'][Number(d.taskMessageType)] || ''
      const rc = d.start?.config?.rewardConfig; if (rc) { ev.multi = Number(rc.rewardMultiple ?? 0); ev.rewardFor = Number(rc.duration ?? 0); ev.taskAt = Number(rc.rewardStartTimestamp ?? 0) * 1000 }
      // the x2 / x3 TikTok shows on the mission comes from its gifter prompt
      const gp = (d.start?.config?.previewConfig ?? []).find(p => p?.prompt?.promptKey === 'pm_mt_live_match_instructions_gifter_1'); const gv = Number(gp?.prompt?.elems?.find(e => e.promptField === 'multi')?.value ?? 0); if (gv) ev.shown = gv
      if (d.taskSettle) ev.result = Number(d.taskSettle.result ?? -1)
    } catch {}
    send(ev)
  })
  on(WebcastEvent.BOOST_CARD, d => send({ type: 'boost', text: brief(d) }))
  c.on(ControlEvent.DECODED_DATA, (method, dd) => { if (my === gen) FX.onDecoded(method, dd) })
  // TikTok messages the decoder skips or reads as empty (banners, new battle buffs): read their raw text so
  // battle learning records them, and catch a 2x / 3x speed TikTok announces outside the mission messages
  const rawText = b => { const out = []; let cur = ''; for (const ch of Buffer.from(b).toString('latin1')) { const k = ch.charCodeAt(0); if (k >= 32 && k < 127) cur += ch; else { if (cur.length >= 4) out.push(cur); cur = '' } } if (cur.length >= 4) out.push(cur); return out }
  let buffSeen = {}
  const onRaw = (method, payload) => {
    if (my !== gen || !payload) return
    let strs = []; try { strs = rawText(payload) } catch { return }
    const json = []; for (const t of strs) { const i = t.indexOf('{'); if (i >= 0) { try { json.push(JSON.parse(t.slice(i))) } catch {} } }
    FX.onDecoded(method, { raw: strs.slice(0, 80), json })
    if (!/battle|linkmic|banner|buff|boost|match/i.test(method)) return
    const all = strs.join(' ') + ' ' + JSON.stringify(json)
    if (!/buff|speed|reward|multi|boost|bonus/i.test(all) || /mission/i.test(method)) return
    const mm = all.match(/"multi"[^0-9]{0,40}"value"\s*:\s*"?([23])/) || all.match(/\b[xX]\s?([23])\b/) || all.match(/\b([23])\s?[xX]\b/)
    if (!mm) return
    const multi = Number(mm[1]), key = method + ':' + multi + ':' + Math.floor(Date.now() / 20000)
    if (buffSeen[key]) return; if (Object.keys(buffSeen).length > 200) buffSeen = {}; buffSeen[key] = 1   // a key per 20 seconds: kept small in a long LIVE
    send({ type: 'battleTask', kind: 'buff', multi, shown: multi, result: 0, text: method + ' ' + all.slice(0, 400) })
  }
  if (typeof c.processProtoMessageFetchResult === 'function') {
    const orig = c.processProtoMessageFetchResult.bind(c)
    c.processProtoMessageFetchResult = async r => {
      try { for (const m of (r && r.messages) || []) { const d = m.decodedData && m.decodedData.data; if (!d || !Object.keys(d).length || m.method === 'WebcastInRoomBannerMessage') onRaw(m.method, m.payload) } } catch {}
      return orig(r)
    }
  }
  on(WebcastEvent.FOLLOW, d => send({ type: 'follow', user: who(d.user ?? d) }))
  on(WebcastEvent.SHARE, d => send({ type: 'share', user: who(d.user ?? d) }))
  on(WebcastEvent.MEMBER, d => { const ev = memberOf(d, who); if (CATCH.fresh(ev)) send(ev) })
  // Entrance and subscriber banners TikTok shows on the LIVE, new subscribers, and TikTok's own rank notices. Only what the
  // message carries is passed on (recog.mjs); a repeat within 30 seconds is dropped.
  const recogSend = ev => { if (!ev || !CATCH.fresh(ev)) return; if (FEAT.can('lobbiview')) send(ev); else try { FLOW.tap(ev) } catch {} }   // without LobbiView the notice still reaches LobbiFlow (a new subscriber)
  on(WebcastEvent.SUB_NOTIFY, d => recogSend(subNotifyOf(d, who)))
  on(WebcastEvent.RANK_TEXT, d => recogSend(rankTextOf(d)))
  on(WebcastEvent.ROOM_USER, d => { const V = viewersOf(d, who), n = V.now, came = V.came; if (n) send({ type: 'viewers', count: n, came, top: V.top, seats: V.seats, anon: V.anon }) })
  const RES = { 0: 'win', 1: 'lose', 2: 'draw' }
  on(WebcastEvent.LINK_MIC_BATTLE, d => {
    const anchors = {}
    for (const a of d.anchorsInfo ?? []) { const u = a?.value?.user; if (u) anchors[String(u.userId ?? a.key)] = { name: u.nickName || u.displayId || 'Host', handle: u.displayId || '' } }
    const results = Object.entries(d.battleResult ?? {}).map(([k, r]) => { const id = String(r?.userId || k), a = tagMe(id, anchors[id] ?? HOSTS.seen[id] ?? {}); return { userId: id, name: a.name ?? '', handle: a.handle ?? '', me: !!a.me, result: RES[r?.result] ?? 'unknown', score: Number(r?.score ?? 0) } })
    const id = String(d.battleId ?? '')
    if (!results.length && !Object.keys(anchors).length) return
    const o = ORDER({ type: results.length ? 'battleEnd' : 'battleStart', battleId: id }); if (o === 'drop') return
    if (o === 'go') HOSTS.named(anchors)   // not from a message about a battle that is over: its hosts are not opponents any more (QA-16)
    // the result of an earlier battle, late: marked, and the battle that is on keeps its opponent's chat (QA-09)
    if (results.length) { send({ type: 'battleEnd', battleId: id, results: fixResults(results), ...(o === 'late' ? { late: true } : {}) }); if (o !== 'late') OPP.ended() }
    else {   // the hosts of a battle that is over, sent late or again: no new battle (BAT-1)
      const list = Object.entries(anchors).map(([userId, a]) => ({ userId, ...a })); send({ type: 'battleStart', battleId: id, anchors: list })
      // the other hosts' chats, for LobbiView (read-only, never as 'chat'); the creator's own room is left out
      OPP.battle(list.map(a => ({ ...a, me: mine(a.userId) || (!!a.handle && a.handle.toLowerCase() === String(username || '').toLowerCase()) })))
    }
  })
  // live battle points: each host's score and their top supporters
  on(WebcastEvent.LINK_MIC_ARMIES, d => {
    const raw = Object.entries(d.armies ?? {}), bid = String(d.battleId ?? d.battleSettings?.battleId ?? '')
    if (raw.length && ORDER({ type: 'battleScore', battleId: bid }) === 'drop') return
    const back = ORDER.back   // a late score of a battle that is over or was replaced (QA-10)
    HOSTS.scores(raw.map(([k, v]) => ({ id: String(v?.anchorIdStr || k), top: (v?.userArmies ?? []).map(u => String(u.userIdStr || u.userId || '')) })))
    const hosts = raw.map(([k, v]) => {
      const id = String(v?.anchorIdStr || k), a = tagMe(id, HOSTS.seen[id] ?? {})
      const top = (v?.userArmies ?? []).map(u => ({ id: String(u.userIdStr || u.userId || ''), name: u.nickname || 'Viewer', avatar: u.avatarThumb?.url?.[0] ?? '', score: Number(u.score ?? 0) })).sort((x, y) => y.score - x.score).slice(0, 10)
      return { userId: id, name: a.name ?? '', handle: a.handle ?? '', me: !!a.me, score: Number(v?.hostscore ?? 0), top }
    })
    const st = d.battleSettings ?? {}, start = Number(st.startTimeMs ?? 0), dur = Number(st.duration ?? 0) + Number(st.extraDurationSecond ?? 0)
    if (back && hosts.length) OPP.battle(hosts)   // the battle that is on again: its opponent's chat, not the other one's (QA-27)
    if (hosts.length) send({ type: 'battleScore', battleId: bid, ...(back ? { back: true } : {}), hosts, start, end: Number(st.endTimeMs ?? 0) || (start && dur ? start + dur * 1000 : 0), now: Number(d.common?.createTime ?? 0) || Date.now() })
  })
  on(WebcastEvent.STREAM_END, () => { HOSTS.forget(); ORDER({ type: 'streamEnd' }); MOMENTS.ended(); OPP.stop(); send({ type: 'streamEnd' }); setState('offline', 'not-live'); retryIn(20000) })
  // The connector names this event in ControlEvent. WebcastEvent has no DISCONNECTED, so listening there heard nothing: a dropped
  // connection was only noticed by the 45-second watchdog below, and pages said "Reading chat" while nothing came in.
  c.on(ControlEvent.DISCONNECTED, () => { if (my !== gen || retrying) return; setState('offline', state === 'live' ? 'reconnecting' : lastError); retryIn(4000) })
  c.connect()
    .then(st => { if (my === gen) { loadGifts(c); try { if (FEAT.can('moments')) MOMENTS.live(st?.roomInfo) } catch {} } return st })
    .then(st => { if (my !== gen) return; { const rid = st?.roomId || c.roomId || st?.roomInfo?.id_str; if (HOSTS.room(rid)) otherLive(); if (LIVE) try { LIVE.room(rid) } catch {} } try { const o = st?.roomInfo?.owner || st?.roomInfo?.data?.owner; HOSTS.owner(o?.id_str || o?.idStr || o?.id || st?.roomInfo?.owner_user_id) } catch {} try { const o = st?.roomInfo?.owner || st?.roomInfo?.data?.owner, p = o?.avatar_thumb?.url_list || o?.avatar_medium?.url_list; const url = Array.isArray(p) && p.find(x => !/\.heic/i.test(x)); if (url) setPic(url) } catch {} retry = 0; last = Date.now(); { const rid = String(st?.roomId || c.roomId || st?.roomInfo?.id_str || ''); if (rid && rid !== likeRoom) { likeRoom = rid; LIKES = makeLikeLedger(); likeTotal = 0 } } setState('live'); if (TRACK) try { TRACK.live(st?.roomId || c.roomId || st?.roomInfo?.id_str || '', username) } catch {}; say(`   Connected to @${username}'s LIVE. Chat is flowing to your games.`) })
    .catch(err => {
      if (my !== gen) return
      retry++
      const wait = Math.min(30, 5 * retry)
      if (retrying) return
      setState('offline', whyNot(err))
      retryIn(wait * 1000)
    })
}
// Why there is no LIVE connection, in one word the app can explain honestly:
//   not-live: TikTok says this account is not LIVE right now (the usual case: nothing is wrong)
//   network:  this computer could not reach TikTok at all
//   limited:  TikTok's connection service asked us to slow down
//   anything else: TikTok refused or answered oddly, and the reason is not known
function whyNot(err) {
  const name = String(err?.name || '') + ' ' + String(err?.constructor?.name || ''), msg = String(err?.message || err || '')
  if (/UserOffline/i.test(name) || /isn.?t online|not online|offline|not live|room ?id|user_not_found|live has ended/i.test(msg)) return 'not-live'
  if (/SignatureRateLimit|rate ?limit|too many/i.test(name + ' ' + msg)) return 'limited'
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|fetch failed|socket hang up|network/i.test(msg)) return 'network'
  return msg.slice(0, 200) || 'unknown'
}
// TikTok can go quiet without saying so: reconnect if nothing arrives for a while
setInterval(() => { if (state === 'live' && Date.now() - last > 45000) startLive() }, 5000)

// ---------- test mode: pretend viewers, contestants, recognition and battles (testmode.mjs) ----------
const TM = makeTestMode({ HOME, send: ev => send(ev), username: () => username, likeTotal: () => likeTotal, say, onChange: (on, level) => { testOn = on; testLevel = level } })
// Guided Setup (setup.mjs): changes each system through its own owner, and keeps restore points for Undo
const BT = makeBattleTools({ HOME, sync: SYNC, who: () => username })
SETUP = makeSetup({ HOME, can: () => FEAT.can('setup'), deps: {
  // each owner answers at the moment it is used, from its own feature check (a getter, so a feature turned off later is seen)
  get flow() { return FEAT.can('flow') ? { fromTemplate: (id, answers) => { const r = FLOWCAT.ops.fromTemplate({ id, answers }); return { id: r.rule.id } }, remove: id => FLOW.remove(id), list: () => FLOW.list().map(r => ({ id: r.id, name: r.name, on: r.on, gift: r.trigger.type === 'gift' ? r.trigger.gift : '' })), settle: () => FLOW.settle(), fp: id => { const r = FLOW.get(id); return r ? JSON.stringify(r) : undefined } } : null },
  get voice() { return VOICE && FEAT.can('voice') ? { add: c => VOICE.command({ op: 'add', cmd: c }), del: id => VOICE.command({ op: 'del', id }), fp: id => { const c = ((VOICE.state() || {}).commands || []).find(x => x.id === id); return c ? JSON.stringify({ name: c.name, phrases: c.phrases, action: c.action }) : undefined } } : null },
  get layout() { return FEAT.can('layouts') ? { get: () => LAYOUT.get(), set: p => LAYOUT.set(p) } : null },
  get moments() { return FEAT.can('moments') ? { get: () => MOMENTS.clipCfg(), set: p => MOMENTS.clipSet(p) } : null },
  get sets() { return { save: j => LIVE.sets.save(j, { keep: true }), del: id => LIVE.sets.del(id), fp: id => { const s = LIVE.sets.get(id); return s ? JSON.stringify(s) : undefined } } },
  get battle() { return FEAT.can('setup') ? BT : null },
  test: { config: () => TM.config(), configure: j => TM.configure(j), on: () => TM.on(), set: (on, level) => TM.set(on, level), live: () => state === 'live' },
  // what is on stream in the one source, as it last reported (null: no source has reported): Practice LIVE puts it back
  stream: { get: () => ONAIR && JSON.parse(JSON.stringify(ONAIR)) },
  send: ev => send(ev) } })
let testLevel = TM.level()
const setTest = (on, level) => TM.set(on, level)

let tries = 0
async function busy() {
  let mine = null
  try { const r = await fetch(`http://127.0.0.1:${PORT}/api/state`); const j = await r.json(); if (j.app === 'livelobbi-bridge') mine = j } catch {}
  if (mine && DESK && !STAGING && tries++ < 6) {   // a staging Bridge never quits another Bridge
    // an older Bridge is still running: turn it off and take its place, so only one is ever running
    say(`   Replacing the older Bridge (${mine.version || 'old version'}) that was still running...`)
    try { await fetch(`http://127.0.0.1:${PORT}/api/quit`, { method: 'POST' }) } catch {}
    setTimeout(() => server.listen(PORT, '127.0.0.1'), 1500); return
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
  listenAll()
  startLive()
})
server.listen(PORT, '127.0.0.1')

// ---------- the setup page (shown in the browser) ----------
const PAGE_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LiveLobbi Bridge</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700;800&family=Fredoka:wght@600;700&display=swap">
<style>
*{box-sizing:border-box}[hidden]{display:none!important}
/* the desktop window can be dragged by any empty spot; buttons and fields stay clickable */
html{-webkit-app-region:drag}
button,a,input,select,label,.lnk,.tg,#upd,#u,.in{-webkit-app-region:no-drag}
html,body{margin:0;height:100%;overflow:hidden}
body{font:600 15px/1.45 Inter,system-ui,sans-serif;color:#fff;background:radial-gradient(90% 60% at 20% 0%,rgba(155,123,255,.35),transparent 70%),radial-gradient(80% 60% at 100% 100%,rgba(255,122,217,.22),transparent 70%),#0d0820;display:flex;justify-content:center;padding:22px 18px 28px;-webkit-user-select:none;user-select:none}
.app{width:100%;max-width:440px;height:100%;min-height:0;display:flex;flex-direction:column;gap:14px}
.top,.foot{flex:none}
/* only the middle scrolls: the logo bar and the bottom row stay put (the whole page used to scroll, and the window felt janky) */
.mid{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.25) transparent;display:flex;flex-direction:column;gap:14px;padding:2px 2px 6px;margin:0 -2px;-webkit-app-region:no-drag}
.mid>*{flex:none}
.top{display:flex;align-items:center;justify-content:space-between}
.top img{height:30px}
.ver{font-size:12px;color:#cfc6f2;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.08)}
.card{border-radius:22px;padding:20px;background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(255,255,255,.03));box-shadow:inset 0 0 0 1px rgba(255,255,255,.12),0 20px 50px rgba(0,0,0,.35)}
.status{text-align:center;padding:26px 20px 22px}
.status .ic{width:96px;height:96px;object-fit:contain;filter:drop-shadow(0 10px 24px rgba(0,0,0,.45));animation:bob 3s ease-in-out infinite;will-change:transform}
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
.acc{display:flex;flex-direction:column;gap:8px;padding:0 2px 14px}.acc>span{font-size:12px;color:#cfc6f2}.acc .in input{letter-spacing:.18em;text-transform:uppercase}.acc .err{color:#ffb3c2;font-weight:700}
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
body.priv [data-priv]{filter:blur(7px);user-select:none;-webkit-user-select:none}
</style></head><body class="priv"><div class="app">
<div class="top"><img src="/ui/logo.webp" alt="LiveLobbi"><span class="ver" id="ver"></span></div>
<div class="mid" id="mid">
<div id="upd" hidden><img src="/ui/e_download.webp" alt=""><div><b id="updT">New Bridge is out</b><span id="updS">Download it, then open the new one.</span></div><button id="updB">Update now</button><button id="updH" title="How to update" aria-label="How to update" style="background:none;border:0;color:inherit;font:800 12px Inter;text-decoration:underline;cursor:pointer;padding:4px">How</button><button class="col" id="updC" title="Make smaller" aria-label="Make smaller">&#8722;</button></div>
<div class="card" id="s1" hidden>
  <form id="f"><h1 style="margin-top:0">Connect your LIVE</h1><p style="margin:0 0 6px;color:#ddd6f5">Type your TikTok @. Your games and LobbiView get your chat, gifts and likes from here.</p>
  <label class="f" for="u">Your TikTok @</label><div class="in"><span>@</span><input id="u" autocomplete="off" spellcheck="false" placeholder="yourname" required></div>
  <button class="btn gold" type="submit">Save and connect</button></form>
</div>
<div id="s2" hidden>
  <div class="card status"><img class="ic" id="sIc" src="/ui/e_laptop.webp" alt=""><div><span class="pill yellow" id="pill"><i></i><span id="stxt">Starting</span></span></div><h1 id="title">Almost there</h1><p id="desc">Go LIVE on TikTok. This turns green by itself when your chat connects.</p></div>
  <div class="card who" style="margin-top:14px"><div class="av" id="avl">@</div><div><b id="who" data-priv></b><span>Connected TikTok account</span></div><button class="lnk" id="change">Change</button></div>
  <button class="btn gold" id="ccb" style="margin-top:14px" hidden><img src="/ui/i_pad.webp" alt=""><span>Control Center</span></button><button class="btn" id="lvb" style="margin-top:10px" hidden><img src="/ui/eye.webp" alt=""><span>LobbiView</span></button><button class="btn" id="fltb" style="margin-top:10px" hidden><img src="/ui/logo.webp" alt=""><span>Float mode</span></button>
  <div class="row" style="margin-top:14px"><button class="btn" id="test"><img src="/ui/e_sparkle.webp" alt=""><span>Try a test</span></button><select id="tlv" aria-label="How busy the test is" title="How busy the pretend LIVE is" style="border-radius:12px;padding:0 8px;font:700 14px inherit;min-height:44px"><option value="quiet">Quiet</option><option value="normal" selected>Normal</option><option value="busy">Busy</option><option value="viral">Viral</option><option value="stress">Stress test</option></select><a class="btn" href="/test" target="_blank" rel="noopener" style="min-height:44px;display:inline-flex;align-items:center;text-decoration:none"><span>Test settings</span></a><button class="btn" id="games"><img src="/ui/i_pad.webp" alt=""><span>Your games</span></button></div>
  <div class="card" id="sets" style="margin-top:14px;padding:8px 18px" hidden>
    <div class="set"><div><b>Open when my computer starts</b><span>Always ready before you go LIVE</span></div><button class="tg" id="login" aria-label="Open at login"></button></div>
    <div class="set"><div><b>Hide private details</b><span>Blurs your account name, links and keys in this window, so a screen capture does not show them</span></div><button class="lnk" id="privPeek" hidden>Show for 10 s</button><button class="tg on" id="privH" aria-label="Hide private details"></button></div>
    <div class="set"><div><b>Hide this window from screen capture</b><span id="privCI">Asks your computer to keep the Bridge out of screenshots and screen sharing. Some capture programs may ignore this.</span></div><button class="tg" id="privC" aria-label="Hide this window from screen capture"></button></div>
    <div class="set"><div><b>Updates</b><span id="updInfo">Checks by itself</span></div><button class="lnk" id="check">Check now</button></div>
    <div class="set" id="accRow"><div style="min-width:0"><b>LiveLobbi account</b><span id="accInfo" data-priv>Not linked yet</span></div><button class="lnk" id="accB">Link</button></div>
    <div class="set" id="lanRow"><div style="min-width:0"><b>Other computers on my network</b><span id="lanInfo" data-priv>Off. Only this computer can use the Bridge.</span></div><button class="lnk" id="lanB">Turn on</button></div>
    <div class="acc" id="lanOut" data-priv hidden></div>
    <form class="acc" id="accF" hidden><span>Get a code from your dashboard on livelobbi.com, then type it here.</span><div class="in"><input id="accC" maxlength="12" autocomplete="off" spellcheck="false" placeholder="ABCD-2345"></div><button class="btn gold" type="submit" id="accGo">Link this computer</button><span id="accErr" class="err"></span></form>
  </div>
</div>
</div>
<div class="foot"><span id="cloud"></span><button id="quit">Turn off the Bridge</button></div>
</div>
<script>
if(/Mac/.test(navigator.platform)&&/LiveLobbiBridge/.test(navigator.userAgent))document.body.style.paddingTop='44px'
const $=s=>document.querySelector(s)
const IC={live:'/ui/i_link.webp',wait:'/ui/e_laptop.webp',test:'/ui/e_sparkle.webp',off:'/ui/e_desktop.webp'}
let editing=false,S={}
let S0={}
const post=(u,b)=>fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})}).catch(()=>{})
function set(cls,ic,pill,title,desc){$('#pill').className='pill '+cls;$('#sIc').src=IC[ic];$('#stxt').textContent=pill;$('#title').textContent=title;$('#desc').textContent=desc}
async function poll(){
  try{
    const s=S=await (await fetch('/api/state',{cache:'no-store'})).json()
    $('#ver').textContent='Version '+s.version+(s.build?' · '+s.build:'');try{paintAcc()}catch{}
    const d=s.desk
    $('#sets').hidden=!d
    if(d){
      $('#login').classList.toggle('on',!!d.login)
      const pv=d.privacy||{hide:true,protect:false};PRIV=pv;$('#privH').classList.toggle('on',!!pv.hide);$('#privC').classList.toggle('on',!!pv.protect);$('#privPeek').hidden=!pv.hide;paintPriv()
      const u=d.update||{}
      $('#upd').hidden=!(u.state==='ready'||u.state==='downloading'||u.state==='manual')
      if(u.state==='manual'){$('#updT').textContent='Bridge '+u.version+' is out';$('#updS').textContent='Tap Download, open the file and drag it into Applications. Choose Replace.';$('#updB').hidden=false;$('#updB').textContent='Download'}
      if(u.state==='downloading'){$('#updT').textContent='Downloading Bridge '+u.version;$('#updS').textContent=(u.progress||0)+'% done, keep this open';$('#updB').hidden=true}
      if(u.state==='ready'){$('#updT').textContent='Bridge '+u.version+' is ready';$('#updS').textContent='Restart to finish the update. Takes a few seconds.';$('#updB').hidden=false;$('#updB').textContent='Restart now'}
      $('#updInfo').textContent=u.state==='checking'?'Checking...':u.state==='none'?'You have the latest version':u.state==='error'?('Could not check right now'+(u.error?': '+u.error:'')):'Checks by itself'
    }else if(s.update){$('#upd').hidden=false;$('#updT').textContent='New Bridge '+s.update+' is out';$('#updS').textContent='Download it, then quit this one and open the new one.';$('#updB').textContent='Download'}
    else $('#upd').hidden=true
    $('#ccb').hidden=!s.desk;$('#fltb').hidden=!s.desk;$('#lvb').hidden=!(s.desk&&s.features&&s.features.lobbiview&&s.username)
    $('#cloud').textContent=s.cloud?'Cloud room on':'Cloud room connecting'
    if(editing)return
    if(!s.username){$('#s1').hidden=false;$('#s2').hidden=true;return}
    $('#s1').hidden=true;$('#s2').hidden=false;$('#who').textContent='@'+s.username;if(s.avatar){if($('#avl').dataset.src!==s.avatar){$('#avl').dataset.src=s.avatar;$('#avl').innerHTML='<img src="'+s.avatar.replace(/"/g,'')+'" alt="" referrerpolicy="no-referrer" onerror="this.remove()">'}}else if(!$('#avl').querySelector('img'))$('#avl').textContent=s.username.charAt(0).toUpperCase()
    const live=s.state==='live'
    S0=s;$('#test span').textContent=s.test?'Stop the test':'Try a test';$('#test').classList.toggle('stop',!!s.test);if(s.testLevel&&document.activeElement!==$('#tlv'))$('#tlv').value=s.testLevel
    if(live)set('green','live','Live','You’re connected','Chat from @'+s.username+' is flowing to your games. You can close this window, the Bridge keeps running.')
    else if(s.test)set('purple','test','Test mode','Test mode is on: '+({quiet:'quiet',normal:'normal',busy:'busy',viral:'viral',stress:'stress test'}[s.testLevel]||'normal'),'Pretend viewers are chatting'+(['busy','viral','stress'].includes(s.testLevel)?', gifting and battling':'')+'. Nothing counts toward your real LIVE. Press Stop the test to end it.')
    else if(s.error==='reconnecting')set('yellow','wait','Reconnecting','Getting your chat back','Your LIVE connection dropped for a moment. It reconnects by itself, nothing to do.')
    else if(s.state==='connecting'&&!s.error)set('yellow','wait','Connecting','Connecting to your LIVE','Finding your LIVE on TikTok. This takes a few seconds.')
    else if(!s.error||s.error==='not-live')set('yellow','wait','Waiting for your LIVE','Almost there','Go LIVE on TikTok. This turns green by itself when your chat connects.')
    else if(s.error==='network')set('red','off','No internet','Can’t reach TikTok','This computer could not reach TikTok. Check its internet. It keeps trying every few seconds.')
    else if(s.error==='limited')set('yellow','wait','Not connected yet','TikTok asked us to wait','Too many tries in a short time. It tries again by itself in a moment.')
    else set('yellow','wait','Not connected yet','Can’t tell why yet','If you are LIVE, TikTok has not let the Bridge in yet and it keeps trying. If you are not LIVE, this is normal.')
  }catch(e){}
}
$('#f').onsubmit=async e=>{e.preventDefault();editing=false;await post('/api/user',{username:$('#u').value});poll()}
$('#test').onclick=async()=>{await post('/api/test',S0.test?{on:false}:{level:$('#tlv').value});poll()}
$('#tlv').onchange=async()=>{if(S0.test){await post('/api/test',{level:$('#tlv').value});poll()}}
$('#games').onclick=()=>S.desk?post('/api/open',{url:'https://livelobbi.com/app/'}):window.open('https://livelobbi.com/app/','_blank')
var PRIV=PRIV||{hide:true,protect:false},peekT=peekT||0;function paintPriv(){document.body.classList.toggle('priv',!!PRIV.hide&&!peekT)}
$('#privH').onclick=async()=>{await post('/api/privacy',{hide:!$('#privH').classList.contains('on')});poll()}
$('#privC').onclick=async()=>{await post('/api/privacy',{protect:!$('#privC').classList.contains('on')});poll()}
$('#privPeek').onclick=()=>{clearTimeout(peekT);peekT=setTimeout(()=>{peekT=0;paintPriv()},10000);paintPriv()}
$('#login').onclick=async()=>{await post('/api/login',{on:!$('#login').classList.contains('on')});poll()}
$('#updC').onclick=e=>{e.stopPropagation();$('#upd').classList.add('min')}
$('#upd').onclick=()=>{if($('#upd').classList.contains('min'))$('#upd').classList.remove('min')}
$('#ccb').onclick=()=>post('/api/open',{url:'control'})
$('#fltb').onclick=()=>post('/api/float',{on:true})
$('#lvb').onclick=()=>post('/api/open',{url:'lobbiview'})
$('#updH').onclick=e=>{e.stopPropagation();S.desk?post('/api/open',{url:'https://livelobbi.com/bridge/#update'}):window.open('https://livelobbi.com/bridge/#update','_blank')}
$('#check').onclick=async()=>{$('#updInfo').textContent='Checking...';await post('/api/check');setTimeout(poll,1500);setTimeout(poll,4000)}
// linking this computer to a LiveLobbi account (a one-time code from the dashboard)
let accOpen=false
$('#accB').onclick=async()=>{const a=S.account||{};if(a.linked){if($('#accB').dataset.arm){delete $('#accB').dataset.arm;await post('/api/account/unlink');poll();return}$('#accB').dataset.arm=1;$('#accB').textContent='Tap again to unlink';setTimeout(()=>{delete $('#accB').dataset.arm;paintAcc()},2500);return}accOpen=!accOpen;$('#accF').hidden=!accOpen;if(accOpen)$('#accC').focus()}
async function paintLan(){try{const r=await (await fetch('/api/lan')).json();if(!r.ok){$('#lanRow').hidden=true;return}$('#lanInfo').textContent=r.on?'On. Other computers need the private link you were shown.':'Off. Only this computer can use the Bridge.';$('#lanB').textContent=r.on?'Turn off':'Turn on';$('#lanB').dataset.on=r.on?1:''}catch{}}
$('#lanB').onclick=async()=>{const on=!$('#lanB').dataset.on;const r=await (await fetch('/api/lan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({on})})).json();const o=$('#lanOut');o.hidden=!(r.on&&r.links&&r.links.length);o.textContent='';if(r.on){const t=document.createElement('span');t.textContent=r.links.length?'Open this link on the other computer. It is shown only this once; turn this off and on again to get a new one (the old one stops working).':'No network found on this computer.';o.appendChild(t);for(const l of r.links||[]){const b=document.createElement('b');b.style.cssText='user-select:all;word-break:break-all;display:block;margin-top:6px';b.textContent=l;o.appendChild(b)}}paintLan()}
paintLan()
$('#accF').onsubmit=async e=>{e.preventDefault();$('#accErr').textContent='';$('#accGo').disabled=true;$('#accGo').textContent='Linking...'
  try{const r=await (await fetch('/api/account/link',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:$('#accC').value})})).json();if(r.ok){accOpen=false;$('#accF').hidden=true;$('#accC').value=''}else $('#accErr').textContent=r.message||'That code did not work'}catch{$('#accErr').textContent='Could not reach LiveLobbi. Check your internet.'}
  $('#accGo').disabled=false;$('#accGo').textContent='Link this computer';poll()}
function paintAcc(){const a=S.account;if(!a){$('#accRow').hidden=true;return}$('#accRow').hidden=false
  $('#accInfo').textContent=a.linked?('Linked to @'+(a.handle||'your account')+(a.name?' as '+a.name:'')):(a.error||'Not linked yet');$('#accB').textContent=a.linked?'Unlink':(accOpen?'Close':'Link')}
$('#updB').onclick=()=>S.desk?(S.desk.update.state==='manual'?post('/api/open',{url:'update'}):post('/api/install')):window.open('https://livelobbi.com/bridge/','_blank')
$('#change').onclick=()=>{editing=true;$('#s2').hidden=true;$('#s1').hidden=false;$('#u').value=S.username||'';$('#u').focus()}
let qArm=false
$('#quit').onclick=async()=>{if(!qArm){qArm=true;$('#quit').textContent='Tap again to turn it off';setTimeout(()=>{qArm=false;$('#quit').textContent='Turn off the Bridge'},2500);return}await post('/api/quit');document.querySelector('.app').innerHTML='<div class="card status"><img class="ic" src="/ui/e_desktop.webp" alt=""><h1>Bridge is off</h1><p>Open LiveLobbi Bridge again next time you go LIVE.</p></div>'}
poll();setInterval(poll,2000)
</script></body></html>
`

const BUSY_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>LiveLobbi Bridge</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0820;color:#fff;font:600 16px/1.5 Inter,system-ui,sans-serif}.b{max-width:460px;padding:28px;border-radius:22px;background:rgba(255,255,255,.06)}h1{font-size:24px;margin:0 0 10px}p,li{color:#ddd6f5}</style></head><body><div class="b"><h1>Another chat bridge is already running</h1><p>Something else is using the chat connection on this computer, like an older bridge in a Terminal window.</p><ol><li>Find that window (it usually says <b>Bridge on ws://localhost:8787</b>).</li><li>Click it and press <b>Ctrl + C</b> (or just close it).</li><li>Open <b>LiveLobbi Bridge</b> again.</li></ol></div></body></html>`

// ---------- Control Center: every game's controls in one window ----------
const CONTROL_HTML = String.raw`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LiveLobbi Control Center</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700;800&display=swap">
<style>
*{box-sizing:border-box}[hidden]{display:none!important}
html,body{margin:0;height:100%;overflow:hidden}
body{display:flex;font:600 14px/1.4 Inter,system-ui,sans-serif;color:#fff;background:#0d0820;-webkit-user-select:none;user-select:none}
.rail{width:250px;flex:none;display:flex;flex-direction:column;background:linear-gradient(180deg,#160d33,#0d0820);box-shadow:inset -1px 0 0 rgba(255,255,255,.08)}
.drag{height:12px;-webkit-app-region:drag;flex:none}body.mac .drag{height:40px}
.brand{display:flex;align-items:center;gap:10px;padding:0 16px 12px;-webkit-app-region:drag}
.brand img{height:26px}.brand span{margin-left:auto;font-size:11px;font-weight:800;padding:4px 8px;border-radius:999px;background:rgba(255,255,255,.08);color:#cfc6f2;display:flex;align-items:center;gap:6px}
.brand span i{width:8px;height:8px;border-radius:50%;background:#6b6488}.brand span.live i{background:#27e36b;box-shadow:0 0 8px #27e36b}.brand span.wait i{background:#f5d33b}
.search{margin:0 12px 10px;padding:10px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#fff;font:600 14px Inter;outline:none}
.search:focus{border-color:#ffd36e}
.list{flex:1;overflow:auto;padding:0 8px 16px}
.sec{margin:14px 8px 6px;font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:#a99fd0}
.it{display:flex;align-items:center;gap:10px;width:100%;padding:7px 8px;border:0;border-radius:12px;background:none;color:#fff;font:700 14px Inter;text-align:left;cursor:pointer}
.it:hover{background:rgba(255,255,255,.06)}.it.on{background:rgba(255,211,110,.16);box-shadow:inset 0 0 0 1px rgba(255,211,110,.5)}
.it img{width:44px;height:28px;border-radius:7px;object-fit:cover;flex:none;background:#221a40}
.it em{margin-left:auto;font-style:normal;font-size:11px;color:#a99fd0;font-weight:700}
.it .k{margin-left:auto;font-size:11px;color:#a99fd0;font-variant-numeric:tabular-nums}
.main{flex:1;min-width:0;display:flex;flex-direction:column}
.bar{display:flex;align-items:center;gap:10px;padding:10px 14px;box-shadow:inset 0 -1px 0 rgba(255,255,255,.08);-webkit-app-region:drag;min-height:58px}
body.mac .bar{padding-top:10px}
.bar h1{margin:0;font-size:18px}.bar small{color:#cfc6f2;font-size:12px}
.bar .sp{flex:1}
.b{-webkit-app-region:no-drag;border:0;cursor:pointer;padding:9px 13px;border-radius:11px;font:800 13px Inter;color:#fff;background:rgba(255,255,255,.1);box-shadow:inset 0 0 0 1px rgba(255,255,255,.16);white-space:nowrap}
.b:hover{background:rgba(255,255,255,.16)}.b.gold{background:linear-gradient(180deg,#ffe39a,#e7a93a);color:#2a1a00;box-shadow:none}.b.pin.on{background:rgba(255,211,110,.18);box-shadow:inset 0 0 0 1px rgba(255,211,110,.6);color:#ffe7a8}
.stage{flex:1;position:relative;background:#0d0820}
.stage iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:#0d0820}
.home{position:absolute;inset:0;overflow:auto;padding:22px}
.home h2{margin:0 0 4px;font-size:24px}.home p{margin:0 0 18px;color:#cfc6f2}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px}
.tile{border:0;padding:0;border-radius:16px;overflow:hidden;background:rgba(255,255,255,.06);box-shadow:inset 0 0 0 1px rgba(255,255,255,.12);color:#fff;text-align:left;cursor:pointer;font:700 14px Inter}
.tile:hover{box-shadow:inset 0 0 0 1px #ffd36e}
.tile img{display:block;width:100%;aspect-ratio:16/10;object-fit:cover;background:#221a40}.tile b{display:block;padding:9px 12px 2px}.tile span{display:block;padding:0 12px 11px;color:#a99fd0;font-size:12px;font-weight:600}
.toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);padding:10px 16px;border-radius:12px;background:#27e36b;color:#04210f;font:800 13px Inter;opacity:0;transition:opacity .2s;pointer-events:none}.toast.on{opacity:1}
@media (max-width:760px){.rail{width:76px}.brand span,.search,.sec,.it span,.it em,.it .k{display:none}.it{justify-content:center;padding:6px}.brand{padding:0 8px 12px;justify-content:center}.brand img{height:22px}}
</style></head><body>
<nav class="rail"><div class="drag"></div><div class="brand"><img src="/ui/logo.webp" alt="LiveLobbi"><span id="conn"><i></i><b id="connT">...</b></span></div>
<input class="search" id="q" placeholder="Find a game (Cmd K)" autocomplete="off" spellcheck="false">
<div class="list" id="list"></div></nav>
<section class="main"><div class="bar"><div><h1 id="ttl">Home</h1><small id="sub"></small></div><span class="sp"></span>
<button class="b pin" id="pin" hidden>Pin</button><button class="b" id="copy" hidden>Copy overlay link</button><button class="b" id="web" hidden>Open in browser</button></div>
<div class="stage" id="stage"><div class="home" id="home"></div></div></section>
<div class="toast" id="toast"></div>
<script>
if(/Mac/.test(navigator.platform))document.body.classList.add('mac')
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
const SITE='https://livelobbi.com'
// the game list comes from livelobbi.com (through the Bridge), so new games show up without updating the Bridge
let CATS=[['chat','Chat games'],['team','Team games and giveaways'],['battle','Battle tools'],['ov','Stream overlays']]
let GAMES=[['hangon','Hang On!','chat','Word game'],['trivia','Trivia Rush','chat','Quiz game'],['wordrace','Word Race','chat','Word game'],['scramble','Word Scramble','chat','Word game'],['higher','Higher or Lower','chat','Number game'],['draw','Draw It!','chat','Drawing game'],['nameit','Name It','chat','Speed list game'],['puzzle','Picture Puzzle','chat','Guessing game'],['zoom','Zoomed In','chat','Guessing game'],['wordchain','Word Chain','chat','Group word game'],['hottakes','Hot Takes','chat','Vote game'],['describe','Describe It','chat','Guessing game'],
 ['tug','Tug of War','team','Team battle'],['wheel','Spin the Wheel','team','Giveaway'],['dice','Coin and Dice','team','Pick a winner'],['feud','Chat Feud','team','Team survey game'],
 ['battle','Battle Tools','battle','Battle overlay'],['scoreboard','Battle Scoreboard','battle','Scoreboard'],
 ['overlays','Stream Overlays','ov','Overlay pack'],['sounds','Gift Sounds','ov','Sound alerts']].map(([id,name,cat,type])=>({id,name,cat,type}))
let TOOLS=[{id:'fx',name:'Overlay FX',type:'Your animations',ctl:'/studio',src:SITE+'/play/fx/?u={u}',thumb:'/ui/e_sparkle.webp',dev:true},{id:'arcade',name:'LobbiArcade',type:'Gift games',ctl:SITE+'/arcade/?u={u}',src:SITE+'/arcade/live/?u={u}',thumb:SITE+'/arcade/uphill/cover.webp?v=2',dev:true,feat:'arcade'}]
async function loadList(){try{const j=await (await fetch('/assets/games.json',{cache:'no-store'})).json();if(Array.isArray(j.games)&&j.games.length){GAMES=j.games;if(Array.isArray(j.cats))CATS=j.cats;if(Array.isArray(j.tools))TOOLS=j.tools;list();if(!cur)home()}}catch{}}
let S={username:'',fxDev:false},cur='',pins=[],recent=[]
try{pins=JSON.parse(localStorage.getItem('llcc.pins'))||[];recent=JSON.parse(localStorage.getItem('llcc.recent'))||[]}catch{}
const keep=()=>{try{localStorage.setItem('llcc.pins',JSON.stringify(pins));localStorage.setItem('llcc.recent',JSON.stringify(recent))}catch{}}
const u=()=>encodeURIComponent(S.username||'')
const thumb=g=>g.thumb||SITE+'/assets/thumbs/'+g.id+'/onyx.webp?v=7'
// everything you can open here: every game's controls, plus your dev tools
function all(){
  const fill=s=>String(s||'').split('{u}').join(u())
  const L=GAMES.map(g=>Object.assign({},g,{ctl:g.ctl?fill(g.ctl):SITE+'/play/'+g.id+'/control.html?u='+u(),src:g.src?fill(g.src):SITE+'/play/'+g.id+'/?u='+u()}))
  for(const t of TOOLS)if(!t.dev||(S.features&&S.features[t.feat||'fx']))L.push(Object.assign({},t,{cat:'dev',ctl:fill(t.ctl),src:fill(t.src)}))
  return L
}
const byId=id=>all().find(g=>g.id===id)
function row(g,i){return '<button class="it'+(g.id===cur?' on':'')+'" data-id="'+g.id+'" title="'+esc(g.name)+'"><img src="'+thumb(g)+'" alt="" loading="lazy"><span>'+esc(g.name)+'</span>'+(i<9&&i>=0?'<b class="k">'+(navigator.platform.includes('Mac')?'⌘':'Ctrl ')+(i+1)+'</b>':'')+'</button>'}
function list(){
  const q=$('#q').value.trim().toLowerCase(),A=all()
  if(q){const f=A.filter(g=>(g.name+' '+g.type).toLowerCase().includes(q));$('#list').innerHTML=f.length?f.map(g=>row(g,-1)).join(''):'<div class="sec">Nothing found</div>';return}
  let h='<button class="it'+(cur===''?' on':'')+'" data-id=""><img src="/ui/i_pad.webp" alt="" style="object-fit:contain;padding:3px"><span>Home</span></button>'
  const P=pins.map(byId).filter(Boolean)
  if(P.length)h+='<div class="sec">Pinned</div>'+P.map((g,i)=>row(g,i)).join('')
  if(A.some(g=>g.cat==='dev'))h+='<div class="sec">Your tools</div>'+A.filter(g=>g.cat==='dev').map(g=>row(g,-1)).join('')
  for(const [c,n] of CATS)h+='<div class="sec">'+n+'</div>'+A.filter(g=>g.cat===c&&!pins.includes(g.id)).map(g=>row(g,-1)).join('')
  $('#list').innerHTML=h
}
function home(){
  const R=recent.map(byId).filter(Boolean).slice(0,4)
  $('#home').innerHTML='<h2>'+(S.username?'Hi @'+esc(S.username):'Control Center')+'</h2><p>Every game’s controls in one place. Pick one on the left. Pin the ones you use most and switch with ⌘1 to ⌘9.</p>'
   +(R.length?'<div class="sec" style="margin-left:0">Jump back in</div><div class="tiles" style="margin-bottom:18px">'+R.map(tile).join('')+'</div>':'')
   +'<div class="sec" style="margin-left:0">All games</div><div class="tiles">'+all().map(tile).join('')+'</div>'
}
const tile=g=>'<button class="tile" data-id="'+g.id+'"><img src="'+thumb(g)+'" alt="" loading="lazy"><b>'+esc(g.name)+'</b><span>'+esc(g.type)+'</span></button>'
// the last few control pages stay loaded in the background, so switching back is instant and nothing resets
const frames={}
function open(id){
  cur=id||'';try{localStorage.setItem('llcc.cur',cur)}catch{}
  for(const k in frames)frames[k].hidden=k!==cur
  $('#home').hidden=!!cur
  const g=cur&&byId(cur)
  $('#ttl').textContent=g?g.name:'Home';$('#sub').textContent=g?(g.cat==='dev'?g.type:g.type+' controls'):''
  $('#pin').hidden=$('#copy').hidden=$('#web').hidden=!g
  if(g){
    $('#pin').classList.toggle('on',pins.includes(g.id));$('#pin').textContent=pins.includes(g.id)?'Pinned':'Pin'
    if(!frames[g.id]){const f=document.createElement('iframe');f.src=g.ctl;f.allow='clipboard-write; autoplay; microphone';$('#stage').appendChild(f);frames[g.id]=f}
    recent=[g.id].concat(recent.filter(x=>x!==g.id)).slice(0,8);keep()
    const live=Object.keys(frames);if(live.length>5){const old=live.find(k=>k!==g.id&&!recent.slice(0,4).includes(k));if(old){frames[old].remove();delete frames[old]}}
  }else home()
  list()
}
function toast(t){$('#toast').textContent=t;$('#toast').classList.add('on');clearTimeout(toast.t);toast.t=setTimeout(()=>$('#toast').classList.remove('on'),1600)}
document.addEventListener('click',e=>{const b=e.target.closest('[data-id]');if(b&&(b.closest('#list')||b.closest('#home'))){open(b.dataset.id);$('#q').value&&($('#q').value='',list())}})
$('#q').addEventListener('input',list)
$('#q').addEventListener('keydown',e=>{if(e.key==='Enter'){const f=$('#list .it');f&&open(f.dataset.id);$('#q').value='';list();$('#q').blur()}if(e.key==='Escape'){$('#q').value='';list();$('#q').blur()}})
$('#pin').onclick=()=>{if(!cur)return;pins=pins.includes(cur)?pins.filter(x=>x!==cur):pins.concat(cur).slice(0,9);keep();open(cur)}
$('#copy').onclick=async()=>{const g=byId(cur);if(!g)return;try{await navigator.clipboard.writeText(g.src);toast('Overlay link copied. Paste it into OBS or LIVE Studio.')}catch{toast(g.src)}}
$('#web').onclick=()=>{const g=byId(cur);if(g)window.open(g.ctl.startsWith('http')?g.ctl:SITE+'/app/','_blank')}
addEventListener('keydown',e=>{const m=e.metaKey||e.ctrlKey;if(!m)return
  if(e.key==='k'){e.preventDefault();$('#q').focus();$('#q').select()}
  if(/^[1-9]$/.test(e.key)){const id=pins[+e.key-1];if(id){e.preventDefault();open(id)}}})
async function poll(){try{const s=await (await fetch('/api/state',{cache:'no-store'})).json();const first=!S.username&&s.username,devCh=JSON.stringify(s.features||{})!==JSON.stringify(S.features||{});S=s
  const c=$('#conn');c.className=s.state==='live'?'live':s.test?'wait':'';$('#connT').textContent=s.state==='live'?'Live':s.test?'Test':s.username?'Waiting':'Not set up'
  if(first||devCh){let last='';try{last=localStorage.getItem('llcc.cur')||''}catch{};const want=(location.hash.slice(1)||last);open(byId(want)?want:'')}}catch{}}
addEventListener('hashchange',()=>{const id=location.hash.slice(1);if(byId(id))open(id)})
list();home();poll();loadList();setInterval(poll,3000);setInterval(loadList,60000)
</script></body></html>
`
