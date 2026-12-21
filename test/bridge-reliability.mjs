// Bridge reliability (A2-2): reconnects, duplicate connections and long sessions. LOCAL ONLY: fake servers on this computer
// and a stand-in for TikTok (fake-tiktok.mjs); nothing here reaches TikTok, LiveLobbi or any hosted service.
//   1. Usage queue (track.mjs): `await flush(true)` really waits for a send, and an event queued while a send is on its way
//      goes out with it. This was the intermittent CI failure "queue empties when the server is back" (e2e.mjs): a heartbeat
//      queued during the send stayed behind, and a forced send asked for during another one was dropped without a word.
//   2. Private relay (relay.mjs): the link changing while a token is being fetched joins the new account's room at once
//      (it used to stay off for a minute), and repeated drops never leave more than its four channels.
//   3. TikTok connection (core.mjs): a dropped connection is noticed at once (the Bridge listened for an event name the
//      library does not have), reconnects several times with each event delivered exactly once, listener counts stay flat,
//      and "LIVE ended" followed by the library's own "disconnected" starts one retry, not two.
//   4. Long sessions: a burst of a busy LIVE (well over 30 minutes of messages, fast-forwarded) keeps the per-viewer tables
//      capped and the Bridge's memory flat.
import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url'
import WebSocket from 'ws'
import { tally } from './tally.mjs'
const T = tally('bridge-reliability'), ok = process.env.LL_VERBOSE ? (c, m) => { console.log((c ? '  ok   ' : '  FAIL ') + m); T.ok(c, m) } : T.ok
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (fn, ms = 5000, step = 50) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return v; await sleep(step) } }
const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), p)), dirs = []
const done = code => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } const { fail } = T.done(); process.exit(code || (fail ? 1 : 0)) }

// ---------- 1. the usage queue ----------
{
  let down = false, delay = 0
  const got = []   // every event id the server stored
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', async () => {
    const fn = req.url.split('/rpc/')[1], j = JSON.parse(b || '{}'); await sleep(delay)
    if (down) { res.writeHead(503); return res.end() }
    const out = o => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (fn === 'bridge_pair') return out({ ok: true, device_id: 'd1', secret: 's1', handle: 'miloxor' })
    if (fn === 'bridge_sync') { const ids = j.p_events.map(e => e.id); got.push(...ids); return out({ ok: true, acked: ids, handle: 'miloxor', name: 'Milo' }) }
    out({ ok: true })
  }) }).listen(0, '127.0.0.1')
  await new Promise(r => srv.once('listening', r))
  process.env.LL_SB_URL = 'http://127.0.0.1:' + srv.address().port; process.env.LL_TRACK_BEAT = '100'; process.env.LL_TRACK_GRACE = '600000'
  const { makeTrack } = await import(new URL('../track.mjs', import.meta.url).href)
  const H = tmp('llrel-'); dirs.push(H)
  const Tr = makeTrack({ HOME: H, VERSION: '3.4.3', isTest: () => false, desk: { secretSave: () => true, secretLoad: () => '' } })
  await Tr.link('123456'); Tr.state('live'); Tr.live('7400000000000000001', 'miloxor')
  // a slow answer (60 ms, heartbeats every 100 ms): most sends have a heartbeat queued while they are on their way
  delay = 60; let left = []
  for (let i = 0; i < 20; i++) { await sleep(30 + (i % 5) * 15); await Tr.flush(true); left.push(Tr.status().queued) }
  ok(left.every(n => n === 0), 'after `await flush(true)` nothing is left behind, even with heartbeats queued during a slow answer (left: ' + left.join(',') + ')')
  // a forced send asked for while another is on its way waits for a send of its own (it used to return at once, untried)
  delay = 150; down = true; await until(() => Tr.status().queued > 0, 2000)   // a heartbeat is waiting
  const first = Tr.flush(true); await sleep(10); await Tr.flush(true)
  ok(/server 503/.test(Tr.status().error) && Tr.status().queued > 0, 'a forced send during another one returns only after it was tried (error: ' + (Tr.status().error || 'none yet') + ')')
  await first
  // several outages: every event reaches the server exactly once, nothing lost
  delay = 20
  for (let k = 0; k < 6; k++) { down = true; await sleep(120); await Tr.flush(true); down = false; await Tr.flush(true) }
  const ids = new Set(got)
  ok(Tr.status().queued === 0 && Tr.status().lost === 0, 'after 6 outages the queue is empty and nothing was given up (' + Tr.status().queued + ' waiting, ' + Tr.status().lost + ' lost)')
  ok(ids.size === got.length && got.length > 20, `every event reached the server exactly once (${got.length} sent, ${got.length - ids.size} twice)`)
  Tr.stop(); srv.close()
}

// ---------- 2. the private relay ----------
{
  const { makeRelay } = await import(new URL('../relay.mjs', import.meta.url).href)
  const chans = [], got = []
  const client = {
    realtime: { setAuth: async () => {} },
    channel(name) { const ch = { name, handlers: 0, removed: false, cbs: [], on(ev, f, fn) { this.handlers++; this.cbs.push(fn); return this }, subscribe(cb) { this.st = cb; setTimeout(() => !this.removed && cb('SUBSCRIBED'), 5); return this }, send() {} }; chans.push(ch); return ch },
    removeChannel(ch) { ch.removed = true }
  }
  let room = 'a'.repeat(32), wait = 10, calls = 0
  const getToken = async () => { calls++; const r = room; await sleep(wait); return { ok: true, token: 't-' + r, room: r, exp: 300, now: 0 } }
  const R = makeRelay({ client, getToken, onMessage: m => got.push(m) })
  const live = () => chans.filter(c => !c.removed)
  R.start()
  ok(await until(() => R.ready(), 2000), 'the relay joins its four channels')
  // the link changes while a token is on its way (the old link's answer must not be used, and the new one must not wait)
  wait = 300; R.restart(); await sleep(60); room = 'b'.repeat(32); const t0 = Date.now(); R.restart()
  const okB = await until(() => R.ready() && live().every(c => c.name.endsWith(room)), 3000)
  ok(okB && Date.now() - t0 < 1500, `a new link during a token fetch joins the new account's room in ${Date.now() - t0} ms (it used to stay off for a minute)`)
  ok(live().length === 4 && live().every(c => c.name.endsWith(room)), 'only the new room\'s four channels are open (' + live().map(c => c.name.split(':')[0] + ':' + c.name.slice(-2)).join(' ') + ')')
  // the server drops the channels five times
  wait = 10
  // (after a drop the relay waits 15 s by itself; here the drop is followed by a restart, the way a relink or reconnect ends)
  for (let k = 0; k < 5; k++) { const one = live().find(c => c.name.startsWith('cmd')); one.st('CLOSED'); await sleep(20); R.restart(); await until(() => R.ready(), 2000) }
  for (let k = 0; k < 5; k++) { R.restart(); await until(() => R.ready(), 2000) }
  ok(live().length === 4 && live().every(c => c.handlers <= 1), `after 10 drops and rejoins: ${live().length} channels open, each with one listener (${chans.length} made in all, ${chans.length - live().length} closed)`)
  // the same message arriving twice (a reconnect replays it) reaches the pages once
  const cmd = live().find(c => c.name.startsWith('cmd')), msg = { type: 'reconnect?', _s: 'sender1', _n: 1, _t: Date.now() }
  for (const f of cmd.cbs) { f({ payload: msg }); f({ payload: msg }) }
  ok(got.length === 1, 'a message delivered twice by the relay reaches the pages once (' + got.length + ')')
  R.stop(); const before = calls; await sleep(400)
  ok(live().length === 0 && calls === before, 'stopped: no channel left open and no token asked for afterwards')
}

// ---------- version check: a test build is never told to "update" to an older release ----------
{
  const SITE = (process.env.LL_SITE_REPO || fileURLToPath(new URL('../../ll-repo/', import.meta.url))).replace(/\/?$/, '/')
  const srcs = [['core.mjs', new URL('../core.mjs', import.meta.url)], ['main.cjs', new URL('../main.cjs', import.meta.url)], ['site bridgecheck.js', SITE + 'assets/bridgecheck.js']]
  const cases = [['3.4.2', '3.4.3-test.1', false], ['3.4.3', '3.4.3-test.1', true], ['3.4.3', '3.4.2', true], ['3.4.2', '3.4.2', false], ['3.4.2', '3.4.10', false], ['3.10.0', '3.9.9', true], ['3.4.2', '0', true], ['v3.5.0', '3.4.3-test.1', true]]
  for (const [name, f] of srcs) {
    let src = ''; try { src = fs.readFileSync(f, 'utf8') } catch {}
    const line = (src.match(/const newer = \(a, b\) => .*/) || [''])[0]
    let bad = ['not found']; try { const newer = new Function(line + '; return newer')(); bad = cases.filter(([a, b, want]) => newer(a, b) !== want).map(([a, b]) => a + ' vs ' + b) } catch {}
    ok(!bad.length, `${name}: version check reads test builds (3.4.3-test.1 is newer than 3.4.2, older than 3.4.3)` + (bad.length ? ': wrong for ' + bad.join(', ') : ''))
  }
}

// ---------- 3 and 4. the real Bridge with a stand-in TikTok ----------
const PORT = 8787, B = 'http://127.0.0.1:' + PORT
if (await fetch(B + '/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { ok(false, 'port 8787 is free for this test (another Bridge is running)'); done() }
const HOME = tmp('llrelb-'); dirs.push(HOME); fs.mkdirSync(path.join(HOME, '.livelobbi')); fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username: 'miloxor' }))
const CTL = 18000 + Math.floor(Math.random() * 2000), C = 'http://127.0.0.1:' + CTL
const env = { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: 'http://127.0.0.1:9', LL_SITE: 'http://127.0.0.1:9', LL_FAKE_TT_PORT: String(CTL) }
delete env.LL_TIKTOK_OFF; delete env.LL_TRACK_BEAT; delete env.LL_TRACK_GRACE
const here = path.dirname(fileURLToPath(import.meta.url))
const p = spawn(process.execPath, ['--expose-gc', '--import', path.join(here, 'fake-tiktok.mjs'), path.join(here, '..', 'core.mjs')], { env, stdio: ['ignore', 'ignore', 'pipe'] })
let perr = ''; p.stderr.on('data', d => { perr = (perr + d).slice(-3000) })
process.on('exit', () => { try { p.kill('SIGKILL') } catch {} })
const ctl = async (u, body) => (await fetch(C + u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json()
const up = await until(async () => { try { return (await fetch(B + '/api/state')).ok && (await ctl('/state')).made >= 1 } catch { return false } }, 15000, 200)
ok(up, 'the Bridge starts with the stand-in TikTok' + (up ? '' : ': ' + perr.split('\n').slice(-3).join(' | ')))
if (!up) done(1)
// a page on this computer, listening the way games do
const page = { msgs: [] }
const ws = new WebSocket('ws://127.0.0.1:' + PORT); ws.on('message', d => { try { page.msgs.push(JSON.parse(d)) } catch {} }); await new Promise(r => ws.once('open', r))
const seen = t => page.msgs.filter(m => m.type === t)
const chatsOf = mid => page.msgs.filter(m => m.type === 'chat' && m.mid === mid).length
const bstate = async () => (await (await fetch(B + '/api/state')).json()).state
ok(await until(async () => (await ctl('/state')).open === 1 && await bstate() === 'live', 8000), 'connected to the LIVE')
let st = await ctl('/state'); const L0 = st.listeners[st.made - 1]
let mid = 0
const chat = async () => { const m = 'm' + (++mid); await ctl('/emit', { event: 'chat', data: { user: { userId: '77', uniqueId: 'fan', nickname: 'Fan' }, comment: 'hi', common: { msgId: m } } }); return m }
const mids = [await chat()]
// the network drops five times
const took = []
for (let k = 0; k < 5; k++) {
  const made = (await ctl('/state')).made, nDis = seen('disconnected').length, nCon = seen('connected').length, t0 = Date.now()
  await ctl('/drop')
  const noticed = await until(() => seen('disconnected').length > nDis, 3000)
  const back = await until(async () => { const s = await ctl('/state'); return s.made === made + 1 && s.open === 1 }, 15000, 100)
  took.push(noticed && back ? Date.now() - t0 : -1)
  await until(() => seen('connected').length > nCon, 3000)
  mids.push(await chat())
}
ok(took.every(t => t > 0 && t < 9000), 'a dropped TikTok connection is noticed at once and reconnected in seconds, 5 times (ms: ' + took.join(', ') + '; it used to wait for the 45-second watchdog)')
await sleep(300)
st = await ctl('/state')
ok(st.open === 1 && st.made === 6, `one TikTok connection at a time (${st.made} made, ${st.open} open)`)
ok(st.listeners.slice(0, -1).every(n => n === 0) && st.listeners[st.made - 1] === L0, `old connections keep no listeners and the current one has as many as the first (${st.listeners.join(', ')})`)
ok(mids.every(m => chatsOf(m) === 1), 'every chat message reached the page exactly once (' + mids.map(chatsOf).join(',') + ')')
// "LIVE ended": TikTok sends streamEnd, then the library disconnects by itself. One retry (in 20 s), not a second one in 4 s.
{
  const made = (await ctl('/state')).made, nDis = seen('disconnected').length
  await ctl('/end'); await sleep(8000)
  const s1 = await ctl('/state')
  ok(s1.made === made && seen('disconnected').length === nDis + 1, `after "LIVE ended" no quick retry and one status message (${s1.made - made} new connections in 8 s, ${seen('disconnected').length - nDis} messages)`)
  const back = await until(async () => (await ctl('/state')).made === made + 1, 20000, 250)
  await sleep(5000); const s2 = await ctl('/state')
  ok(back && s2.made === made + 1 && s2.open === 1, `then exactly one new connection, and it stays up (${s2.made - made} made, ${s2.open} open)`)
}
ws.close()

// ---------- 4. long session ----------
// Each burst is 24,000 TikTok messages, every viewer new (chat, likes, gifts, joins, viewer counts): about 10 minutes of a
// very busy LIVE (40 a second). Twelve bursts, about two hours, fast-forwarded. The Bridge's per-viewer tables have limits
// and fill up over the first hour (memory climbs until then, with dips when a table is trimmed), so "flat" is judged on the
// second hour: the highest of the last three bursts against the highest of the three before. Four bursts measured the
// filling-up and failed by 0.3 MB once the newer tables were added (TEST-MEM-1); a real leak of 0.7 MB per 10 minutes fails here.
const N = 24000, heap = [], NB = Math.max(12, +process.env.LL_BURSTS || 12)
for (let k = 0; k < NB; k++) {
  for (let i = 0; i < N; i += 2000) await ctl('/burst', { n: 2000, from: k * N + i })
  await sleep(1200)   // the recap file is saved 0.8 s after the last change
  heap.push((await ctl('/mem')).heap)
}
let recap = {}; try { recap = JSON.parse(fs.readFileSync(path.join(HOME, '.livelobbi', 'live.json'), 'utf8')) } catch {}
const gifters = Object.keys(recap.coins || {}).length, MB = n => (n / 1048576).toFixed(1)
// the like diagnostic's per-viewer table (team only, so read here directly): 100,000 different viewers tapping
{ const { makeLikeLedger } = await import(new URL('../likes.mjs', import.meta.url).href), Lg = makeLikeLedger()
  for (let i = 0; i < 100000; i++) Lg.take({ user: { userId: String(7e9 + i) }, likeCount: 2, totalLikeCount: 2 * (i + 1), common: { msgId: String(8e12 + i) } }, u => ({ id: String(u.userId) }))
  const r = Lg.report()
  // the cloud bundle held while the relay is down: 60,000 different viewers in one held bundle, then the relay is back
  const { makeLikeBundler } = await import(new URL('../likes.mjs', import.meta.url).href), sent = []; let ready = false
  const Bd = makeLikeBundler({ emit: b => sent.push(b), ready: () => ready, timers: { set: () => 1, clear: () => {} } })
  for (let i = 0; i < 60000; i++) Bd.add({ type: 'like', user: { id: 'u' + i, name: 'V' + i }, count: 1, total: i + 1 })
  ready = true; Bd.flush()
  const named = sent.reduce((a, b) => a + b.by.length, 0), taps = sent.reduce((a, b) => a + b.count, 0), oth = sent[sent.length - 1].others || {}
  ok(named === 5000 && taps === 60000 && oth.viewers === 55000, `a like bundle held while the relay is down stays capped and loses no taps (${named} named, ${oth.viewers} others, ${taps} taps)`)
  ok(r.viewers <= 20000 && r.messages === 100000 && r.namedTaps === 200000 && r.roomTotal === 200000, `the like diagnostic keeps at most 20,000 viewers and still counts every tap (${r.viewers} kept, ${r.messages} messages, ${r.namedTaps} taps)`) }
ok(recap.total >= 4 * N / 5 && gifters <= 10000, `the LIVE recap keeps at most 10,000 gifters and every coin (${gifters} kept of ${4 * N / 5}, ${recap.total} coins)`)
{ const hi = a => Math.max(...a); ok(hi(heap.slice(NB - 3)) - hi(heap.slice(NB - 6, NB - 3)) < 2 * 1048576, `memory stays flat over the second hour of messages (heap after each 10 minutes: ${heap.map(MB).join(', ')} MB)`) }
await ctl('/mode', { mode: 'fail' })
p.kill('SIGKILL'); done()
