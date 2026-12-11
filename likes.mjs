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

export function makeLikeLedger({ now = () => Date.now(), keepSeen = 4000 } = {}) {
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
    if (p && p.id) { L.named += n; const v = L.viewers.get(p.id) || { taps: 0, msgs: 0 }; v.taps += n; v.msgs++; L.viewers.set(p.id, v) }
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
// keeps who tapped (games such as Tug of War score by viewer). Up to `maxBy` viewers are listed, the ones with the
// most taps first; any more are summed in `others` (taps that stay unnamed for the game, never handed to a viewer).
// While the relay is down, likes wait (up to `holdMs`) and go out when it is back, instead of being lost.
// what a game needs to know who tapped: the viewer's id, @ and name (pictures come from their chat; a bundle stays small)
const lean = u => ({ id: String((u && u.id) || '').slice(0, 40), handle: String((u && u.handle) || '').slice(0, 40), name: String((u && u.name) || '').slice(0, 40) })
export function makeLikeBundler({ emit, ready = () => true, ms = 2000, maxBy = 500, holdMs = 30000, partChars = 40000, now = () => Date.now(), timers = { set: setTimeout, clear: clearTimeout } } = {}) {
  let buf = null, t = 0
  const flush = () => {
    t = 0; if (!buf) return
    if (!ready()) { if (now() - buf.started > holdMs) { buf.lost = (buf.lost || 0) + buf.count; buf = null } else t = timers.set(flush, ms); return }
    const all = Object.values(buf.by).sort((a, b) => b.count - a.count), by = all.slice(0, maxBy), rest = all.slice(maxBy)
    const others = (rest.length || buf.unnamed) ? { viewers: rest.length, count: rest.reduce((a, b) => a + b.count, 0) + buf.unnamed } : null
    // the relay refuses any message over 60,000 characters, so a bundle goes out in parts well under that
    // (each part's count is its own taps, so adding the parts up gives the bundle's taps exactly; only the last part has the others)
    const parts = []; let cur = [], size = 0
    for (const b of by) { const n = JSON.stringify(b).length + 1; if (cur.length && size + n > partChars) { parts.push(cur); cur = []; size = 0 } cur.push(b); size += n }
    if (cur.length || !parts.length) parts.push(cur)
    const test = buf.test, total = buf.total, time = buf.time, first = buf.user; buf = null
    parts.forEach((p, i) => {
      const last = i === parts.length - 1, out = { type: 'like', user: p[0] || lean(first), count: p.reduce((a, b) => a + b.count, 0) + (last && others ? others.count : 0), total, by: p, time }
      if (parts.length > 1) { out.part = i + 1; out.parts = parts.length }
      if (last && others) out.others = others
      if (test) out.test = true
      emit(out)
    })
  }
  function add(ev) {
    if (!buf) buf = { user: ev.user || {}, count: 0, total: 0, by: {}, unnamed: 0, started: now(), time: ev.time, test: !!ev.test }
    const n = Number(ev.count) || 0; buf.count += n; buf.total = Math.max(buf.total, Number(ev.total) || 0); buf.time = ev.time || buf.time
    const u = ev.user || {}, k = String(u.id || u.handle || '')
    if (k) { const b = buf.by[k] || (buf.by[k] = { ...lean(u), count: 0 }); b.count += n }
    else buf.unnamed += n
    if (!t) t = timers.set(flush, ms)
  }
  return { add, flush, pending: () => (buf ? buf.count : 0) }
}
