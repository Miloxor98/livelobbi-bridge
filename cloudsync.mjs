// LobbiSync between a creator's computers.
// Every computer linked to the same LiveLobbi account ends up with the same account-wide settings, by itself:
//   - after a change here, the keys that changed are sent to LiveLobbi (a few seconds later, several changes together)
//   - on start and every few minutes, whatever the account's other computers changed is fetched and merged in
//   - for each KEY the newest change wins; the one that loses is kept as a version of that key (sync.mjs, applyRemote)
//   - a restore point is made before another computer's settings change anything here (at most one an hour)
//   - offline is fine: nothing is lost or queued in memory. What still has to be sent is simply "everything whose
//     account-wide part differs from what LiveLobbi last confirmed", worked out again each time, also after a restart
//   - a key removed on purpose travels as a marker, so the other computers remove it instead of sending it back
// What never leaves this computer: window and monitor positions, workspace layouts, the OBS address and password, the
// recording folder, the microphone choice, interface state (sync.mjs, DEVICE_ONLY). Voice enrolment and media files are
// not in the settings store at all. The values are taken out here before anything is sent, and never replaced by what
// arrives.
// It uses the link this computer already has (track.mjs: the computer's own key, checked by the server on every call,
// limited per computer) and nothing else. It only runs while the account may use settings sync.
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { stripDevice, isDeviceKey, canon, rich } from './sync.mjs'

const BATCH = 20, BATCH_BYTES = 600 * 1024
export function makeCloudSync({ HOME, sync, track, can = () => false, now = () => Date.now(), every = 5 * 60000, quiet = 4000, gap = 6000, timers = true }) {
  const F = path.join(HOME, 'sync', 'cloud.json')
  // owner  the link this state belongs to (another account or computer link starts from nothing)
  // since  the server's change counter up to which everything has been fetched
  // mine   { key: { h, at } }  the account-wide part of each key here: a short fingerprint, and when it last changed
  // sent   { key: h | 'gone:<at>' }  what LiveLobbi is known to hold for each key
  const fresh = owner => ({ owner, since: 0, mine: {}, sent: {}, lastPoint: 0 })
  let st = fresh(''); try { const j = JSON.parse(fs.readFileSync(F, 'utf8')); if (j && typeof j === 'object' && j.mine && j.sent) st = { ...fresh(''), ...j } } catch {}
  const save = () => { try { fs.mkdirSync(path.dirname(F), { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify(st)); fs.renameSync(F + '.tmp', F) } catch {} }
  const hash = v => crypto.createHash('sha1').update(canon(v)).digest('hex').slice(0, 16)
  const owner = () => { try { const s = track.status(); return s.linked ? s.handle + '|' + s.install : '' } catch { return '' } }
  let busy = false, applying = false, last = 0, wait = 0, fails = 0, info = { ok: 0, error: '', pulled: 0, pushed: 0, refused: [] }
  // look at the store: which keys travel, and has the travelling part of any of them changed since the last look?
  function scan() {
    const seen = new Set()
    for (const e of sync.entries()) {
      if (isDeviceKey(e.k)) continue
      // (settings that hold nothing are not worth sending: a page that came up empty must never empty the account)
      const a = stripDevice(e.k, e.v); if (a === undefined || a === null || (typeof a === 'object' && !rich(a))) continue
      seen.add(e.k); const h = hash(a), m = st.mine[e.k]
      if (!m) st.mine[e.k] = { h, at: e.at, sc: e.sc }; else if (m.h !== h) st.mine[e.k] = { h, at: Math.max(e.at, m.at), sc: e.sc }
    }
    for (const k of Object.keys(st.mine)) if (!seen.has(k)) delete st.mine[k]
  }
  const stripped = k => { const e = sync.get(k); return e ? stripDevice(k, e.v) : undefined }
  function pending() {
    const out = []
    for (const k of Object.keys(st.mine)) if (st.sent[k] !== st.mine[k].h) out.push({ k })
    const gone = sync.gone()
    for (const k of Object.keys(gone)) if (!st.mine[k] && !isDeviceKey(k) && st.sent[k] !== 'gone:' + gone[k] && st.sent[k] !== undefined) out.push({ k, del: true, at: gone[k] })
    return out
  }
  // (until the settings table exists at LiveLobbi the server answers "no such thing": say so plainly and ask rarely)
  const fail = e => { fails++; const m = String((e && e.message) || e || ''); const missing = /server 40[04]/.test(m)
    info.error = missing ? 'sharing settings between computers is not switched on at LiveLobbi yet' : 'LiveLobbi could not be reached'
    wait = now() + (missing ? Math.max(every, 30 * 60000) : Math.min(every, 20000 * 2 ** Math.min(fails - 1, 4))) }
  // one round: fetch and merge first, then send. Returns what happened (tests and the Backups screen read it).
  async function cycle() {
    if (busy) return { busy: true }
    if (!can()) return { off: true }
    const who = owner(); if (!who) return { unlinked: true }
    busy = true; last = now()
    const out = { pulled: 0, took: [], kept: [], removed: [], pushed: [], stale: [], refused: [] }
    try {
      if (st.owner !== who) st = fresh(who)
      // ---- what the other computers changed ----
      for (let i = 0; i < 12; i++) {
        const r = await track.settingsPull(st.since)
        if (!r) return { ...out, unlinked: true }
        if (!r.ok) { if (r.error === 'slow') wait = now() + 60000; info.error = r.error === 'slow' ? 'LiveLobbi asked this computer to slow down' : r.error === 'off' ? 'settings sync is not open for this account' : 'this computer is no longer linked'; return { ...out, error: r.error } }
        const rows = Array.isArray(r.rows) ? r.rows : []
        if (rows.length) {
          scan(); applying = true
          let a; try { a = sync.applyRemote(rows, { localAt: k => (st.mine[k] && st.mine[k].at) || 0, before: () => { if (now() - (st.lastPoint || 0) > 3600000 && sync.point('before settings from your other computer')) st.lastPoint = now() } }) } finally { applying = false }
          out.pulled += rows.length; out.took.push(...a.took); out.kept.push(...a.kept); out.removed.push(...a.removed)
          scan()
          // what is now the same here as on the server needs no sending back, and carries the server's time
          const gone = sync.gone()
          for (const row of rows) { const k = String(row.k || '')
            if (row.del === true) { if (!st.mine[k] && gone[k]) st.sent[k] = 'gone:' + gone[k]; continue }
            const m = st.mine[k]; if (!m) continue
            let rh = ''; try { rh = hash(stripDevice(k, row.v)) } catch {}
            if (rh && rh === m.h) { st.sent[k] = m.h; m.at = Math.min(Number(row.at) || m.at, now()) } }
        }
        st.since = Math.max(st.since, Number(r.rev) || 0); save()
        if (!r.more) break
      }
      // ---- what changed here ----
      scan()
      let list = pending()
      while (list.length) {
        const rows = [], hs = {}; let bytes = 0
        while (list.length && rows.length < BATCH) {
          const p = list[0]
          if (p.del) { rows.push({ k: p.k, del: true, at: p.at }); hs[p.k] = 'gone:' + p.at; list.shift(); continue }
          const v = stripped(p.k), m = st.mine[p.k]; if (v === undefined || !m) { list.shift(); continue }
          const len = Buffer.byteLength(JSON.stringify(v)); if (rows.length && bytes + len > BATCH_BYTES) break
          rows.push({ k: p.k, v, at: m.at, sc: m.sc || 1 }); hs[p.k] = m.h; bytes += len; list.shift()
        }
        if (!rows.length) break
        const r = await track.settingsPush(rows)
        if (!r) return { ...out, unlinked: true }
        if (!r.ok) { if (r.error === 'slow') wait = now() + 60000; info.error = r.error === 'slow' ? 'LiveLobbi asked this computer to slow down' : String(r.error || 'refused'); save(); return { ...out, error: r.error } }
        for (const k of r.taken || []) { if (hs[k]) st.sent[k] = hs[k]; out.pushed.push(k) }
        for (const s of r.stale || []) out.stale.push(s.k)                 // the server already has something as new or newer: the next round fetches it
        for (const x of r.refused || []) { if (hs[x.k]) st.sent[x.k] = hs[x.k]; out.refused.push(x.k + ' (' + x.why + ')') }   // too big or no room: not tried again until it changes
        save()
      }
      // something on the server was newer than what was sent: fetch it now rather than in five minutes
      if (out.stale.length) { const r = await track.settingsPull(st.since); if (r && r.ok && Array.isArray(r.rows) && r.rows.length) { scan(); applying = true; try { const a = sync.applyRemote(r.rows, { localAt: k => (st.mine[k] && st.mine[k].at) || 0 }); out.took.push(...a.took) } finally { applying = false } scan(); for (const row of r.rows) { const m = st.mine[row.k]; let rh = ''; try { rh = hash(stripDevice(row.k, row.v)) } catch {} if (m && rh === m.h) st.sent[row.k] = m.h } st.since = Math.max(st.since, Number(r.rev) || 0) } }
      fails = 0; wait = 0; info = { ok: now(), error: '', pulled: info.pulled + out.pulled, pushed: info.pushed + out.pushed.length, refused: out.refused.slice(0, 10) }; save()
      return out
    } catch (e) { fail(e); return { ...out, error: 'offline' } } finally { busy = false }
  }
  // a setting changed here: send it once things have been quiet for a moment (several changes go together)
  let t = null
  const soon = ms => { if (!timers) return; clearTimeout(t); t = setTimeout(() => { t = null; if (now() < wait) return soon(wait - now() + 50); const since = now() - last; if (since < gap) return soon(gap - since + 50); cycle().catch(() => {}) }, ms); t.unref?.() }
  const poke = () => { if (!applying) soon(quiet) }
  let iv = null
  if (timers) { iv = setInterval(() => { if (now() >= wait && !busy) cycle().catch(() => {}) }, every); iv.unref?.(); soon(3000) }
  // the link changed (another account, unlinked): whatever was known about the server belonged to the old link
  const relinked = () => { st = fresh(owner()); save(); info = { ok: 0, error: '', pulled: 0, pushed: 0, refused: [] }; fails = 0; wait = 0; soon(1500) }
  const status = () => { let n = 0; try { if (can() && owner()) { scan(); n = pending().length } } catch {} return { on: !!can(), linked: !!owner(), lastOk: info.ok, error: info.error, waiting: n, pulled: info.pulled, pushed: info.pushed, refused: info.refused } }
  // GET /api/sync/cloud (how it stands)   POST /api/sync/cloud (do a round now)
  function route(url, req, res, cors) {
    if (url.pathname !== '/api/sync/cloud') return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.method === 'GET') return json(status()), true
    if (req.method !== 'POST') return false
    req.resume()
    if (now() - last < 2000 || now() < wait) return json({ ok: false, wait: true, ...status() }), true
    cycle().then(r => json({ ok: !r.error && !r.off && !r.unlinked, ...status() }), () => json({ ok: false, ...status() }))
    return true
  }
  return { cycle, poke, relinked, status, route, stop: () => { clearTimeout(t); clearInterval(iv) }, _state: () => st }
}
