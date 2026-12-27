// LobbiView catch-up: the Bridge keeps a short memory of this LIVE's recent events so a page that opens late, loses its
// connection, or hears the Bridge restart can ask "what did I miss?" and get it, once.
//   - Every real event worth keeping gets an id (boot.seq). A page remembers the ids it has handled, so a replay never
//     counts anything twice.
//   - The memory is small (the last events of this LIVE only) and is cleared when a new LIVE starts. Chat, arrivals and support
//     (gifts, follows, shares, subscriptions, battles) each have their own share of it, so a busy chat never pushes gifts out.
//   - What no longer fits is not lost from the numbers: the last message carries the LIVE's true totals and each gifter's coins,
//     kept by the LIVE recap (live.mjs), as they were at event number seq (LV-LATE-1).
//   - Pretend (test or sim) events are never kept or replayed.
//   - Nothing is invented: a replay is the events as they were sent, with their original time.
//   - A beat every few seconds tells pages the Bridge is alive and which event number it is at, so a page notices a quiet
//     connection that died, or a gap, without waiting for the next viewer.
export const KEEP = new Set(['chat', 'gift', 'join', 'follow', 'share', 'levelup', 'banner', 'battleStart', 'battleEnd', 'battleOff', 'streamEnd'])
// Answers to "what did I miss?" for pages that listen through the cloud. Every listener hears each answer, so there is one at a
// time, spread out so the relay is not flooded. A page that asks while one is on its way would only hear the end of it: it gets
// a whole one of its own as soon as that is finished (QA-N5).
export function makeAnswers({ replay, emit, ready = () => true, gapMs = 350, restMs = 8000, now = Date.now, later = setTimeout } = {}) {
  let until = 0, waiting = false
  return function ask() {
    const t = now()
    if (t < until) { if (!waiting) { waiting = true; later(() => { waiting = false; ask() }, until - t + 20) } return false }
    if (!ready()) return false
    const msgs = replay(); until = t + Math.max(restMs, msgs.length * gapMs)
    msgs.forEach((j, i) => later(() => { try { emit(JSON.parse(j)) } catch {} }, i * gapMs))
    return true
  }
}
export function makeCatchup(opts = {}) {
  const cap = opts.cap || 800, shares = { chat: Math.round(cap * .3), join: Math.round(cap * .15) }, shareOf = t => t === 'chat' ? 'chat' : t === 'join' || t === 'levelup' ? 'join' : 'support', keepMs = opts.keepMs || 45 * 60000, now = opts.now || Date.now, joinGap = opts.joinGap ?? 30000
  const boot = Math.random().toString(36).slice(2, 8)
  shares.support = cap - shares.chat - shares.join
  let seq = 0, ring = [], held = { chat: 0, join: 0, support: 0 }, viewers = null, top = null, conn = null
  const joined = new Map()   // user id + kind -> when it was last let through, and what it said (level, fan club, badges)
  const api = {
    boot,
    get seq() { return seq },
    // false: a repeat of something sent a moment ago (TikTok repeats join messages); the caller drops it
    fresh(ev) {
      if (ev.type !== 'join' && ev.type !== 'banner') return true
      const id = String(ev.user?.id || ev.user?.handle || ev.uid || ''); if (!id) return true
      // a join and a subscription are different news (kind for banners, act for the member message)
      const k = ev.type + ':' + (ev.kind || ev.act || '') + ':' + id, t = now(), last = joined.get(k)
      // what the message says about the viewer: TikTok often sends a short join first and the one with the badges a moment
      // later. A repeat that says more (a higher level, a fan club, sub or moderator badge) still goes through.
      const u = ev.user || {}, says = { lvl: Number(u.lvl) || 0, fan: Number(u.fan) || 0, sub: !!u.sub, mod: !!u.mod, bx: !!(u.bx && u.bx.length) }
      const more = last && (says.lvl > last.lvl || says.fan > last.fan || (says.sub && !last.sub) || (says.mod && !last.mod) || (says.bx && !last.bx))
      if (last && t - last.at < joinGap && !more) return false
      joined.set(k, { at: t, ...says }); if (joined.size > 4000) for (const [x, j] of joined) { if (t - j.at > joinGap) joined.delete(x); if (joined.size < 3000) break }
      return true
    },
    // called for every event on its way out (ev.time is already set)
    note(ev) {
      if (!ev || ev.sim || ev.test) return
      const t = ev.type
      if (t === 'liveReset') { ring = []; held = { chat: 0, join: 0, support: 0 }; viewers = null; top = null; joined.clear(); return }
      if (t === 'viewers') { viewers = JSON.stringify(ev); return }
      if (t === 'liveTop') { top = JSON.stringify(ev); return }
      if (t === 'connected' || t === 'disconnected') { conn = JSON.stringify(ev); return }
      if (!KEEP.has(t)) return
      ev.boot = boot; ev.eid = boot + '.' + (++seq)
      const s = shareOf(t); ring.push({ at: ev.time || now(), seq, s, json: JSON.stringify(ev) })
      if (++held[s] > shares[s]) { ring.splice(ring.findIndex(r => r.s === s), 1); held[s]-- }
    },
    beat(state, extra) { return { type: 'beat', boot, seq, state, time: now(), ...(extra || {}) } },
    // the messages that bring a page up to date: what the room looks like now, then what happened, oldest first.
    // Each message stays small enough for the relay (60 000 characters).
    // totals: { sid, since, coins, gifts, follows, shares, peak, users: [{ id, name, avatar, coins }] } (or nothing: none are sent)
    // sid: which LIVE all this is about, on every message (QA-24)
    replay(state, totals, sid = (totals && totals.sid) || '') {
      const t = now(), live = ring.filter(r => t - r.at <= keepMs).map(r => r.json), msgs = []
      const head = [conn, top, viewers].filter(Boolean)
      let cur = [], size = 0
      const flush = last => { msgs.push('{"type":"lvSync","boot":"' + boot + '","seq":' + seq + ',"state":"' + state + '","sid":' + JSON.stringify(String(sid)) + ',"time":' + t + ',"last":' + (last ? 'true' : 'false') + ',"events":[' + cur.join(',') + ']}'); cur = []; size = 0 }
      for (const j of head.concat(live)) {
        if (size + j.length > 40000 || cur.length >= 30) flush(false)
        cur.push(j); size += j.length + 1
      }
      if (!totals) { flush(true); return msgs }
      if (cur.length) flush(false)
      const users = [], T = { ...totals, users }; let room = 40000
      for (const u of totals.users || []) { room -= JSON.stringify(u).length + 1; if (room < 0) break; users.push(u) }
      msgs.push(JSON.stringify({ type: 'lvSync', boot, seq, state, sid: String(sid), time: t, last: true, events: [], totals: T }))
      return msgs
    },
    reset() { ring = []; held = { chat: 0, join: 0, support: 0 }; viewers = null; top = null; joined.clear() },
    size: () => ring.length
  }
  return api
}
