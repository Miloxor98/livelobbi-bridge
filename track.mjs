// Linked account and usage tracking for the Bridge.
// What it sends: when the Bridge starts, whether TikTok connected, and for each LIVE its length, totals
// (gifts, coins, likes, chat count, how many different people chatted, peak viewers, battles) and which tools were on stream.
// Never chat text, viewer names or viewer ids. Everything waits in a local queue and goes up when the internet is back.
// Nothing here can stop a game, overlay or alert: every call is wrapped and failures are only remembered.
import fs from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'

const SB_URL = process.env.LL_SB_URL || 'https://towipxebbouslkhygfvb.supabase.co'
const SB_KEY = process.env.LL_SB_KEY || 'sb_publishable_4h1QuVszyMvqKJGjlAsWqg_itsdlEPG'
const QMAX = 3000, BATCH = 200, BEAT = +process.env.LL_TRACK_BEAT || 60000, GRACE = +process.env.LL_TRACK_GRACE || 3 * 60000

export function makeTrack({ HOME, VERSION, isTest, desk }) {
  const F = n => path.join(HOME, n)
  const read = (n, d) => { try { return JSON.parse(fs.readFileSync(F(n), 'utf8')) } catch { return d } }
  const write = (n, o, mode) => { try { const t = F(n) + '.tmp'; fs.writeFileSync(t, JSON.stringify(o), mode ? { mode } : undefined); fs.renameSync(t, F(n)) } catch {} }
  const uuid = () => crypto.randomUUID()
  const safe = fn => (...a) => { try { return fn(...a) } catch (e) { lastErr = String(e?.message || e) } }

  // this computer's install id (anonymous until linked)
  let inst = read('install.json', null); if (!inst?.id) { inst = { id: uuid(), at: Date.now() }; write('install.json', inst) }
  // the device key: in the operating system's protected storage when the app can use it, otherwise a private file
  const D = () => globalThis.LLD || desk || null
  function loadCreds() {
    try { const L = D(); if (L && L.secretLoad) { const s = L.secretLoad(); if (s) return JSON.parse(s) } } catch {}
    return read('device.json', null)
  }
  function saveCreds(c) {
    let secure = false
    try { const L = D(); if (L && L.secretSave) secure = !!L.secretSave(c ? JSON.stringify(c) : '') } catch {}
    if (secure || !c) { try { fs.unlinkSync(F('device.json')) } catch {} }
    if (!secure && c) write('device.json', c, 0o600)
    return secure
  }
  let creds = loadCreds(), lastErr = '', lastSync = 0, back = 0, nextTry = 0, lost = 0, lastReject = '', info = creds ? { handle: creds.handle, name: creds.name } : null
  // Everything that is waiting to be sent, and the LIVE being counted, belongs to ONE link (this computer's key for one account).
  // owner() names it. gen goes up every time the link changes, so an answer to a request made under an older link is ignored.
  const owner = () => (creds && creds.device_id) || ''
  let gen = 0
  const timers = []

  // ---------- the queue ----------
  let Q = read('track-queue.json', []); if (!Array.isArray(Q)) Q = []
  // a queue written by Bridge 3.3.0 has no owner on its events: they were made under the link this computer has now.
  // (If that link changed while 3.3.0 was running, the server refuses whatever is older than the new link.) Unlinked: nothing to keep.
  Q = creds ? Q.filter(e => e && e.id && (!e.a || e.a === owner())).map(e => e.a ? e : { ...e, a: owner() }) : []
  let saveT = 0
  // written at most 1.5 seconds after a change (a steady stream of changes can never put the save off)
  const saveQ = () => { if (saveT) return; saveT = setTimeout(() => { saveT = 0; write('track-queue.json', Q) }, 1500) }
  const push = safe((k, x = {}) => {
    // with no account linked there is nobody these could ever be sent for, so nothing is kept
    if (!creds) return
    Q.push({ id: uuid(), t: Date.now(), k, test: !!isTest(), ...x, a: owner() })
    // full queue (a long time offline): drop the oldest heartbeats first, keep starts, ends and connections
    if (Q.length > QMAX) { const i = Q.findIndex(e => e.k === 'sess_beat'); Q.splice(i >= 0 ? i : 0, 1) }
    saveQ()
  })

  async function rpc(fn, body) {
    const r = await fetch(SB_URL + '/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: SB_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) })
    if (!r.ok) throw new Error('server ' + r.status)
    return r.json()
  }
  // The one place the link changes (link, unlink, removed from the dashboard). Whatever belonged to the old link goes with it:
  // its unsent events are dropped (only its key could have sent them) and a LIVE in progress starts counting again from zero.
  function setCreds(next) {
    gen++
    creds = next; info = next ? { handle: next.handle, name: next.name } : null
    const secure = saveCreds(next)
    const n = Q.length; Q = Q.filter(e => next && e.a === next.device_id); if (Q.length !== n) saveQ()
    back = 0; nextTry = 0; lastErr = ''; lastReject = ''
    restartRun()
    for (const f of linkWatch) { try { f() } catch {} }
    return secure
  }
  // other parts of the Bridge that act for the linked account (the private relay, what pages may show) ask through here:
  // the key never leaves this module, and an answer that arrives after the link changed is thrown away
  const linkWatch = []
  const asDevice = async (fn, extra) => { const c = creds, g = gen; if (!c) return null; const j = await rpc(fn, { p_device: c.device_id, p_secret: c.secret, ...(extra || {}) }); return g === gen ? j : null }
  // One send at a time. A forced send asked for while another is on its way used to be dropped without a word, so
  // `await flush(true)` could return before anything was tried (and its error was not set yet), and an event queued during
  // the send waited for the next timer. Now that caller waits for the send on its way AND one more that starts after it.
  let running = null, follow = null
  function flush(force) {
    if (running) {
      if (!force) return running
      if (!follow) follow = running.then(() => { follow = null; return flush(true) })
      return follow
    }
    if (!force && Date.now() < nextTry) return Promise.resolve()
    running = flushNow().finally(() => { running = null })
    return running
  }
  async function flushNow() {
    const g = gen, c = creds          // this request belongs to this link, whatever happens while it is on its way
    try {
      if (!c) {
        // not linked yet: just say this install exists, once in a while
        if (!inst.hello || Date.now() - inst.hello > 6 * 3600000) { await rpc('bridge_hello', { p_install: inst.id, p_platform: process.platform, p_version: VERSION }); inst.hello = Date.now(); write('install.json', inst) }
        if (g === gen) back = 0
        return
      }
      const mine = e => e.a === c.device_id
      // events queued while a batch is on its way go out in the same send (a heartbeat can arrive during a slow answer);
      // every round removes what it sent or stops with an error, and a steady stream cannot keep one send going forever
      for (let round = 0; round < 50 && Q.some(mine); round++) {
        const batch = Q.filter(mine).slice(0, BATCH)
        // only what the server needs: internal fields stay here
        const j = await rpc('bridge_sync', { p_device: c.device_id, p_secret: c.secret, p_events: batch.map(({ a, tries, ...e }) => e), p_now: Date.now() })
        if (g !== gen) return         // the link changed while this was on its way: the answer is about the old one, ignore all of it
        if (!j || !j.ok) {
          if (j && (j.error === 'revoked' || j.error === 'auth')) { setCreds(null); lastErr = 'This computer was removed from your account. Link it again.'; return }
          throw new Error((j && j.error) || 'refused')
        }
        let again = 0
        if (Array.isArray(j.acked)) {
          // every event has its own answer: forget acked and rejected ones, keep the ones to retry (up to 8 tries)
          const done = new Set([...j.acked, ...(j.rejected || []).map(r => r.id)])
          for (const e of batch) if (!done.has(e.id)) { e.tries = (e.tries || 0) + 1; if (e.tries >= 8) { done.add(e.id); lost++ } else again++ }   // retry, or no answer at all: keep it
          Q = Q.filter(e => !done.has(e.id))
          if (j.rejected && j.rejected.length) lastReject = j.rejected.slice(-3).map(r => r.code).join(', ')
        } else {
          const ids = new Set(batch.map(e => e.id)); Q = Q.filter(e => !ids.has(e.id))   // an older server answers for the whole batch
        }
        saveQ()
        info = { handle: j.handle, name: j.name, premium: j.premium }
        if (c.handle !== j.handle || c.name !== j.name) { c.handle = j.handle; c.name = j.name; saveCreds(c) }
        if (again) throw new Error('server busy, retrying ' + again)
      }
      lastSync = Date.now(); lastErr = ''; back = 0
    } catch (e) {
      // offline or the server is down: try again later, waiting longer each time (up to 10 minutes). Not if this was for an old link.
      if (g === gen) { back = Math.min(600000, back ? back * 2 : 20000); nextTry = Date.now() + back; lastErr = String(e?.message || e) }
    } finally {
      if (g !== gen) setTimeout(() => flush(true), 0)   // the link changed meanwhile: send for the new one now
    }
  }
  timers.push(setInterval(() => { if (Q.length || !creds) flush() }, 20000))
  setTimeout(() => flush(true), 3000)

  // ---------- LIVE sessions ----------
  const H = s => crypto.createHash('sha256').update('ll:' + s).digest('hex').slice(0, 32)
  let S = null, chatters = new Set(), endT = 0, tools = [], handle = ''
  const counts = () => S ? { gifts: S.gifts, coins: S.coins, likes: S.likes, chats: S.chats, chatters: Math.max(S.chatters || 0, chatters.size), peak: S.peak, battles: S.battles } : {}
  const keepS = () => { if (S) write('track-session.json', { ...S, chatters: Math.max(S.chatters || 0, chatters.size), tools }); else { try { fs.unlinkSync(F('track-session.json')) } catch {} } }
  // test: whether Test mode is on right now (the server never counts Test mode heartbeats toward a LIVE)
  const base = () => ({ room: S.room, h: handle, s: S.start, test: !!isTest() })
  function end(reason, at) {
    if (!S) return
    clearTimeout(endT); endT = 0
    push('sess_end', { ...base(), t: at || Date.now(), n: counts(), tools, d: reason })
    S = null; endT = 0; chatters = new Set(); keepS(); flush(true)
  }
  // the link changed during a LIVE: the new link counts this LIVE from zero, from now (nothing seen under the old link carries over)
  function restartRun() {
    if (!S) return
    chatters = new Set()
    S = { room: S.room, start: Date.now(), last: Date.now(), test: !!isTest(), a: owner(), paused: S.paused, gifts: 0, coins: 0, likes: 0, chats: 0, chatters: 0, peak: 0, battles: 0 }
    if (!S.paused) push('sess_start', { ...base(), t: S.start })
    keepS()
  }
  // a LIVE left open by a crash: finish it with the last time it was seen, unless the same LIVE comes back
  const crashed = read('track-session.json', null)
  // (only if it was being counted for the link this computer has now; a file from Bridge 3.3.0 has no owner and is this link's)
  const crashedMine = crashed && crashed.room && (crashed.a === undefined ? !!creds : crashed.a === owner())
  if (crashed && !crashedMine) { try { fs.unlinkSync(F('track-session.json')) } catch {} }
  if (crashedMine) {
    crashed.a = owner()
    if (Date.now() - crashed.last > 6 * 3600000) { S = crashed; end('recovered', crashed.last) }
    else { S = { ...crashed, paused: true }; endT = setTimeout(() => { endT = 0; end('recovered', S && S.last) }, GRACE) }
  }
  const live = safe((roomId, user) => {
    if (!roomId) return
    handle = user || handle
    const room = H(String(roomId)), test = !!isTest()
    if (S && S.room === room) { clearTimeout(endT); endT = 0; S.paused = false; return }       // same LIVE after a reconnect (or after a crash)
    if (S) end('new-live')
    S = { room, start: Date.now(), last: Date.now(), test, a: owner(), gifts: 0, coins: 0, likes: 0, chats: 0, chatters: 0, peak: 0, battles: 0 }
    chatters = new Set(); push('sess_start', { ...base(), t: S.start }); keepS()
  })
  timers.push(setInterval(safe(() => { if (!S || S.paused) return; S.last = Date.now(); push('sess_beat', { ...base(), n: counts(), tools }); keepS(); flush() }), BEAT))
  const event = safe(ev => {
    if (!S || !ev || ev.sim || ev.test) return   // practice and Bridge Test mode never count in the account's numbers
    const t = ev.type
    if (t === 'gift') { S.gifts += Number(ev.count) || 1; S.coins += Number(ev.coins) || 0 }
    else if (t === 'like') {   // the room total counts every tap; counted from the first tap this session saw, so a session started mid-LIVE never takes earlier taps
      const n = Number(ev.count) || 0, tot = Number(ev.total) || 0; S.likeSum = (S.likeSum ?? S.likes ?? 0) + n; if (tot > 0) { if (S.likeBase === undefined) S.likeBase = Math.max(0, tot - n); S.likeGain = Math.max(S.likeGain || 0, tot - S.likeBase) } S.likes = Math.max(S.likeSum, S.likeGain || 0)
    }
    else if (t === 'chat') { S.chats++; const u = ev.user || {}; const k = String(u.id || u.handle || ''); if (k && chatters.size < 50000) chatters.add(crypto.createHash('sha1').update(k).digest('hex').slice(0, 12)) }
    else if (t === 'viewers') S.peak = Math.max(S.peak, Number(ev.count) || 0)
    else if (t === 'battleEnd') S.battles++
    else if (t === 'streamEnd') end('stream-end')
  })
  // TikTok connection: one success per connection, failures at most once per 10 minutes per kind
  let lastState = '', failAt = {}
  const state = safe((st, err) => {
    if (st === lastState) return
    lastState = st
    if (st === 'live') push('conn_ok')
    else if (st === 'offline') {
      const kind = /not-live/.test(err || '') ? 'not-live' : /block|captcha|sign/i.test(err || '') ? 'blocked' : /fetch|network|ENOTFOUND|ECONN|timeout/i.test(err || '') ? 'network' : 'other'
      if (!failAt[kind] || Date.now() - failAt[kind] > 600000) { failAt[kind] = Date.now(); push('conn_fail', { d: kind }) }
      // the LIVE might come right back: only end it if it stays gone
      if (S && !endT) { S.paused = true; endT = setTimeout(() => { endT = 0; end('disconnected', S && S.last) }, GRACE) }
    }
  })
  const onSource = safe(m => { const t = [m.game].concat(m.extra || []).concat(Object.keys(m.always || {}).filter(k => m.always[k])).filter(x => /^[a-z0-9]{2,20}$/.test(x || '')); if (t.join() !== tools.join()) tools = [...new Set(t)] })

  push('start', { d: process.platform + ' ' + VERSION })

  // ---------- linking ----------
  // link and unlink run one at a time, in the order they were asked for
  let chain = Promise.resolve()
  const oneAtATime = fn => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p }
  const link = code => oneAtATime(async () => {
    const name = (os.hostname() || 'My computer').replace(/\.local$/, '').slice(0, 40)
    const j = await rpc('bridge_pair', { p_code: String(code || ''), p_install: inst.id, p_name: name, p_platform: process.platform, p_version: VERSION })
    if (!j || !j.ok) return { ok: false, message: (j && j.message) || 'That code did not work' }
    const old = creds
    const secure = setCreds({ device_id: j.device_id, secret: j.secret, handle: j.handle, name })
    // the key this computer had before is given back (the server never removes another account's computer on our word)
    if (old && old.device_id !== j.device_id) rpc('bridge_unlink', { p_device: old.device_id, p_secret: old.secret }).catch(() => {})
    flush(true)
    return { ok: true, handle: j.handle, name, secure }
  })
  const unlink = () => oneAtATime(async () => {
    const c = creds
    setCreds(null)
    if (c) { try { await rpc('bridge_unlink', { p_device: c.device_id, p_secret: c.secret }) } catch {} }
    return { ok: true }
  })
  const stop = () => { for (const t of timers) clearInterval(t); clearTimeout(endT); clearTimeout(saveT); write('track-queue.json', Q) }
  const status = () => ({ linked: !!creds, handle: info?.handle || '', name: info?.name || '', install: inst.id, queued: Q.length, lastSync, error: lastErr, live: !!S, lost, rejected: lastReject })

  return { push, live, event, state, onSource, link, unlink, status, flush, stop, access: () => asDevice('bridge_access'),
    // feature stages set from Headquarters (stages.mjs): the same for every computer, so no key is sent
    stages: () => rpc('feature_stages_public', {}), relayToken: () => asDevice('relay_token_device'),
    // settings between this account's computers (cloudsync.mjs): the same key, and an answer for an older link is dropped
    settingsPull: since => asDevice('bridge_settings_pull', { p_since: Number(since) || 0 }), settingsPush: rows => asDevice('bridge_settings_push', { p_rows: rows }), onLink: f => linkWatch.push(f), _q: () => Q, _end: end }
}
