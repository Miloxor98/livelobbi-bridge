// Opponent chat: during a battle, LobbiView can show the other hosts' chats, read-only.
// - Opened only while a battle is on, only while a LobbiView page asks for it (it says so every 30 s), and at most three
//   rooms at once. Each is the same public viewer connection any viewer's app has: no TikTok login, no cookies.
// - Their messages go out as 'oppChat' (never 'chat'), so nothing that listens to the creator's own LIVE (games, Chat
//   Voices, moderation, gifts, Overlay FX, stats, automations, the recap) can be set off by another room.
// - A room closes two minutes after its battle ends, or when its host is no longer in the battle.
// - Opponent View: the same one connection per room also passes on walk-ins, gifts given to that host and TikTok's
//   viewer numbers, as 'oppEv' (never 'join', 'gift' or 'viewers'). Gift streaks count once, at their end, as for the
//   creator's own room; a gift meant for another host in the battle is not counted as this host's.
import { viewersOf } from './tkmap.mjs'
import { receiverId } from './giftTarget.mjs'
import { makeGiftCombos } from './gifts.mjs'
export const OPP_MAX = 3, OPP_WANT_MS = 90000, OPP_GRACE_MS = 120000
export function makeOpp({ send, who, Conn, Ev, can = () => true, off = false, now = () => Date.now(), setT = setTimeout, clearT = clearTimeout }) {
  const rooms = new Map()   // userId -> { userId, handle, name, state, conn, gen, closeT }
  let wantAt = 0, hosts = [], gen = 0
  const wanted = () => can() && now() - wantAt < OPP_WANT_MS
  const pub = r => ({ userId: r.userId, handle: r.handle, name: r.name, state: r.state })
  const status = () => send({ type: 'oppRoom', rooms: [...rooms.values()].map(pub), wanted: wanted() })
  function close(id, why) {
    const r = rooms.get(id); if (!r) return
    clearT(r.closeT); r.gen = -1; try { r.conn && r.conn.removeAllListeners && r.conn.removeAllListeners() } catch {} try { r.conn && r.conn.disconnect && Promise.resolve(r.conn.disconnect()).catch(() => {}) } catch {}
    rooms.delete(id); if (why !== 'quiet') status()
  }
  function open(h) {
    if (rooms.has(h.userId) || rooms.size >= OPP_MAX || !h.handle) return
    const r = { userId: h.userId, handle: h.handle, name: h.name || h.handle, state: off ? 'off' : 'connecting', conn: null, gen: ++gen, closeT: 0 }
    rooms.set(h.userId, r); status()
    if (off || !Conn) return   // test runs never reach TikTok
    let c; try { c = new Conn(h.handle, { processInitialData: false }) } catch { r.state = 'offline'; return status() }
    r.conn = c
    const mine = () => rooms.get(h.userId) === r && r.gen > 0
    try {
      c.on(Ev.CHAT, d => { if (!mine()) return; send({ type: 'oppChat', room: { userId: r.userId, handle: r.handle, name: r.name }, user: who(d.user ?? d), text: String(d.comment || d.content || '').slice(0, 300), mid: String(d.common?.msgId ?? d.msgId ?? '') }) })
      const room = () => ({ userId: r.userId, handle: r.handle, name: r.name })
      const ev = (kind, o) => send({ type: 'oppEv', kind, room: room(), at: now(), ...o })
      // a combo (30 Corn) counts once, at its end or 3 seconds after its last step, as in the creator's own room (gifts.mjs)
      const combos = makeGiftCombos({ send: ({ type, combo, ...o }) => { if (mine()) ev('gift', o) }, now, later: (fn, ms) => setT(fn, ms), clear: h => clearT(h) })
      if (Ev.MEMBER) c.on(Ev.MEMBER, d => { if (mine()) ev('join', { user: who(d.user ?? d) }) })
      if (Ev.GIFT) c.on(Ev.GIFT, d => {
        if (!mine()) return
        const g = d.giftDetails ?? d.gift ?? {}
        const rid = receiverId(d); if (rid && rid !== String(r.userId)) return   // for another host in the battle
        const each = Number(g.diamondCount ?? d.diamondCount ?? 0) || 0
        combos.take(d, { user: who(d.user ?? d), giftId: Number(d.giftId ?? g.id ?? 0), gift: String(g.giftName ?? g.name ?? 'gift').slice(0, 40), coinsEach: each, image: g.icon?.url?.[0] ?? '' }, { taps: false })
      })
      if (Ev.ROOM_USER) c.on(Ev.ROOM_USER, d => { if (!mine()) return; const V = viewersOf(d, who); if (V.now) ev('viewers', { count: V.now, came: V.came, top: V.top, anon: V.anon }) })
      c.on(Ev.STREAM_END, () => { if (mine()) { r.state = 'ended'; status() } })
      c.on(Ev.DISCONNECTED, () => { if (mine() && r.state !== 'ended') { r.state = 'offline'; status() } })
      c.connect().then(() => { if (mine()) { r.state = 'live'; status() } }).catch(() => { if (mine()) { r.state = 'offline'; status() } })
    } catch { r.state = 'offline'; status() }
  }
  // the hosts in the battle right now (each { userId, handle, name, me }); the creator's own room is never opened here
  function battle(list) {
    hosts = (list || []).filter(h => h && h.userId && !h.me).slice(0, OPP_MAX)
    if (!wanted()) return
    const ids = new Set(hosts.map(h => String(h.userId)))
    for (const id of [...rooms.keys()]) if (!ids.has(id)) close(id)
    for (const h of hosts) { const r = rooms.get(String(h.userId)); if (r) { clearT(r.closeT); r.closeT = 0 } else open({ ...h, userId: String(h.userId) }) }
  }
  function ended() {
    hosts = []
    for (const r of rooms.values()) { clearT(r.closeT); r.closeT = setT(() => close(r.userId), OPP_GRACE_MS) }
    status()
  }
  function want(on) {
    if (on) { const was = wanted(); wantAt = now(); if (!was && hosts.length) battle(hosts) }
    else { wantAt = 0; for (const id of [...rooms.keys()]) close(id, 'quiet'); status() }
  }
  // nobody asked for a while (LobbiView closed): close everything
  const tick = () => { if (!wanted() && rooms.size) for (const id of [...rooms.keys()]) close(id) }
  const stop = () => { hosts = []; for (const id of [...rooms.keys()]) close(id, 'quiet'); status() }
  return { battle, ended, want, tick, stop, rooms: () => [...rooms.values()].map(pub), wanted }
}
