// Likes: the whole path from TikTok's LIKE message to the pages, in one place, with a ledger the team can read.
//
// What TikTok sends (tiktok-live-connector 2.x, v3 WebcastLikeMessage):
//   count  the taps in THIS message, from one viewer (TikTok groups a viewer's taps, usually 1 to 15 per message)
//   total  the room's running like count for this LIVE (every tap by everyone, no names)
//   user   who tapped
// TikTok does not send a message for every group of taps. In a busy room its servers fold or skip like messages
// (the connector's own documentation says the event "is not always triggered" for streams with many viewers), so the
// taps credited to named viewers add up to less than the room total. The room total is complete; the named part is not.
// Nothing here ever gives the unnamed part to a viewer or a team: the gap is only counted and shown.
//
// makeLikeLedger(): counts every message (for the team-only diagnostic at /api/likes/diag)
// makeLikeBundler(): the cloud relay's two-second bundles for overlays on other devices, without losing viewers
import { likeOf } from './tkmap.mjs'

export function makeLikeLedger({ now = () => Date.now(), keepSeen = 4000, keepViewers = 20000 } = {}) {
  let L = null, last = 0
  const seen = new Set(), seenQ = []
  const fresh = () => ({ since: now(), messages: 0, taps: 0, named: 0, unnamed: 0, unnamedMsgs: 0, dup: 0, back: 0, noTotal: 0, totalFirst: 0, totalLast: 0,
    viewers: new Map(), heat: {}, shape: { userId: 0, uniqueId: 0, noUser: 0, count: 0, likeCount: 0, total: 0, totalLikeCount: 0 }, biggest: 0 })
  L = fresh()
  // one raw message from the connector. Returns the event to send on, or null for a repeat (same message id seen before).
  function take(d, who) {
    const id = String(d?.common?.msgId ?? d?.msgId ?? '')
    if (id && id !== '0') { if (seen.has(id)) { L.dup++; return null } seen.add(id); seenQ.push(id); if (seenQ.length > keepSeen) seen.delete(seenQ.shift()) }
    const raw = Number(d?.total ?? d?.totalLikeCount) || 0
    const m = likeOf(d, last), n = m.count
    // what the message carried (field names only, never values), so a change in TikTok's format shows up at once
    const u = d?.user, s = L.shape
    if (!u) s.noUser++; else { if (u.userId != null && String(u.userId) !== '0' && String(u.userId) !== '') s.userId++; if (u.uniqueId) s.uniqueId++ }
    if (d?.count != null) s.count++; if (d?.likeCount != null) s.likeCount++; if (d?.total != null) s.total++; if (d?.totalLikeCount != null) s.totalLikeCount++
    const heat = String(d?.roomMessageHeatLevel ?? ''); if (heat) L.heat[heat] = (L.heat[heat] || 0) + 1
    // the room total only goes up: an older message arriving late does not move it back
    if (!raw) L.noTotal++
    else { if (!L.totalFirst) L.totalFirst = Math.max(0, raw - n); if (raw < last) L.back++ }
    const total = Math.max(last, m.total)
    last = total; L.totalLast = total
    const p = who ? who(u ?? d) : { id: String(u?.userId ?? '') }
    L.messages++; L.taps += n; L.biggest = Math.max(L.biggest, n)
    if (p && p.id) { L.named += n; let v = L.viewers.get(p.id)
      // the per-viewer table is for the top tappers on the diagnostic: in a very long, very busy LIVE it stops taking NEW
      // viewers at keepViewers (their taps still count in the totals above), so it cannot grow without end
      if (!v && L.viewers.size < keepViewers) L.viewers.set(p.id, v = { taps: 0, msgs: 0 }); else if (!v) L.viewersOver = (L.viewersOver || 0) + 1
      if (v) { v.taps += n; v.msgs++ } }
    else { L.unnamed += n; L.unnamedMsgs++ }
    return { type: 'like', user: p, count: n, total }
  }
  function report() {
    const roomGain = L.totalFirst ? Math.max(0, L.totalLast - L.totalFirst) : 0
    const tops = [...L.viewers.entries()].sort((a, b) => b[1].taps - a[1].taps).slice(0, 10).map(([id, v]) => ({ id: id.slice(-4), taps: v.taps, msgs: v.msgs }))
    return { since: L.since, messages: L.messages, tapsInMessages: L.taps, namedTaps: L.named, unnamedTaps: L.unnamed, unnamedMessages: L.unnamedMsgs,
      repeatsDropped: L.dup, lateTotals: L.back, messagesWithoutTotal: L.noTotal, roomTotal: L.totalLast, roomGain,
      // how much of what the room gained TikTok told us about, by name: 1 means every tap, 0.3 means three in ten
      namedShare: roomGain ? +(L.named / roomGain).toFixed(3) : null,
      viewers: L.viewers.size, biggestMessage: L.biggest, heatLevels: L.heat, fields: L.shape, topViewers: tops }
  }
  return { take, report, total: () => last, reset: () => { L = fresh() }, setTotal: t => { last = Math.max(last, Number(t) || 0) } }
}

// The cloud relay sends likes in bundles every `ms` (two seconds by default) so a busy room does not flood it. A bundle
// keeps who tapped (games such as Tug of War score by viewer): every named viewer is listed, up to `maxBy` (5,000, far
// above what TikTok names in two seconds); only past that are taps summed in `others`, which stay unnamed and are never
// handed to a viewer. Each viewer carries when their taps came, `m: [[ms after t0, taps], ...]` on the Bridge's clock,
// and the bundle carries `t0` and `sent` (the Bridge's clock when it went out), so a game can tell which round a tap
// belongs to even when the bundle arrives late. While the relay is down, likes wait (up to `holdMs`) and go out when it
// is back, instead of being lost. Bundles go out in parts under the relay's 60,000-character limit.
// what a game needs to know who tapped: the viewer's id, @ and name (pictures come from their chat; a bundle stays small)
const lean = u => ({ id: String((u && u.id) || '').slice(0, 40), handle: String((u && u.handle) || '').slice(0, 40), name: String((u && u.name) || '').slice(0, 40) })
const MSGS = 20   // a viewer's message times kept per bundle; any more fold into the last, as [first ms, taps, last ms]
export function makeLikeBundler({ emit, ready = () => true, ms = 2000, maxBy = 5000, holdMs = 30000, partChars = 40000, now = () => Date.now(), timers = { set: setTimeout, clear: clearTimeout } } = {}) {
  let buf = null, t = 0
  const flush = () => {
    t = 0; if (!buf) return
    if (!ready()) { if (now() - buf.started > holdMs) { buf.lost = (buf.lost || 0) + buf.count; buf = null } else t = timers.set(flush, ms); return }
    const all = Object.values(buf.by).sort((a, b) => b.count - a.count), by = all.slice(0, maxBy), rest = all.slice(maxBy)
    const others = (rest.length || buf.unnamed || buf.over) ? { viewers: rest.length + buf.over, count: rest.reduce((a, b) => a + b.count, 0) + buf.unnamed + buf.overTaps } : null
    // each part's count is its own taps, so adding the parts up gives the bundle's taps exactly; only the last part has the others
    const parts = []; let cur = [], size = 0
    for (const b of by) { const n = JSON.stringify(b).length + 1; if (cur.length && size + n > partChars) { parts.push(cur); cur = []; size = 0 } cur.push(b); size += n }
    if (cur.length || !parts.length) parts.push(cur)
    const test = buf.test, total = buf.total, time = buf.time, t0 = buf.t0, sent = now(); buf = null
    parts.forEach((p, i) => {
      const last = i === parts.length - 1
      // `user` is only who to show; a game scores from `by` alone, and an empty `by` names no one
      const out = { type: 'like', user: p[0] ? { id: p[0].id, handle: p[0].handle, name: p[0].name } : {}, count: p.reduce((a, b) => a + b.count, 0) + (last && others ? others.count : 0), total, by: p, t0, sent, time }
      if (parts.length > 1) { out.part = i + 1; out.parts = parts.length }
      if (last && others) out.others = others
      if (test) out.test = true
      emit(out)
    })
  }
  function add(ev) {
    const at = Number(ev.time) || now()
    if (!buf) buf = { count: 0, total: 0, by: {}, n: 0, unnamed: 0, over: 0, overTaps: 0, started: now(), t0: at, time: ev.time, test: !!ev.test }
    buf.total = Math.max(buf.total, Number(ev.total) || 0); buf.time = ev.time || buf.time
    const n = Math.floor(Number(ev.count) || 0); if (!(n > 0)) return   // a message with no taps adds nothing (its room total still counts)
    buf.count += n
    const u = ev.user || {}, k = String(u.id || u.handle || '')
    // while the relay is down a bundle is held for up to holdMs, and in a very busy room that can be a great many viewers:
    // past twice maxBy (only maxBy are ever named) a NEW viewer's taps go to `others` (its viewer count then counts each such
    // message once, so it is an upper bound), and a held bundle cannot grow without end
    if (k && !buf.by[k] && buf.n >= maxBy * 2) { buf.over++; buf.overTaps += n }
    else if (k) {
      if (!buf.by[k]) buf.n++
      const b = buf.by[k] || (buf.by[k] = { ...lean(u), count: 0, m: [] }), dt = Math.max(0, at - buf.t0)
      b.count += n
      if (b.m.length < MSGS) b.m.push([dt, n])
      else { const l = b.m[b.m.length - 1]; l[1] += n; l[2] = dt }
    } else buf.unnamed += n
    if (!t) t = timers.set(flush, ms)
  }
  return { add, flush, pending: () => (buf ? buf.count : 0) }
}
