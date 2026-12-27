// In a battle TikTok also sends the gifts given to the OPPONENT's LIVE. Those must not set off this streamer's animations,
// coin counts or goals. A gift counts as the opponent's only when we know our own host id, the gift names another host as
// its receiver, and that receiver is a host we have seen in this battle. Anything unclear stays a normal gift.
export function receiverId(d) {
  const r = d?.toUser?.userId ?? d?.toUser?.id ?? d?.toUserId ?? d?.receiverUserId ?? d?.giftExtra?.toUserId ?? ''
  const s = String(r ?? ''); return s === '0' ? '' : s
}
export function isOpponentGift(d, meId, anchors) {
  const rid = receiverId(d)
  return !!(rid && meId && rid !== String(meId) && anchors && anchors[rid])
}

// Who the hosts are, and which one is this LIVE. TikTok names the hosts once, when a battle starts, so this is kept when the
// connection drops and comes back (it used to be forgotten, and until the next battle the opponent's gifts counted as the
// creator's, DROP-1). It is forgotten when the LIVE ends, when a different LIVE begins (another room, QA-08) or the Bridge
// changes TikTok account.
export function makeHosts() {
  let me = '', guessed = false, account = '', room = '', gifters = new Set(), seen = {}
  const id = v => { const s = String(v ?? ''); return s === '0' ? '' : s }
  const api = {
    get me() { return me }, get seen() { return seen },
    // true when this is another account than before
    start(name) { name = String(name || '').toLowerCase(); if (name === account) return false; const was = !!account; api.forget(); account = name; room = ''; return was },
    // the LIVE's own number, known once connected. Another one than before: a different LIVE. True when that is so
    room(v) { v = id(v); if (!v || v === room) return false; const was = !!room; room = v; if (was) api.forget(); return was },
    forget() { me = ''; guessed = false; gifters = new Set(); seen = {} },
    // the room says who owns it: certain. Nothing in it: what is already known stays
    owner(v) { v = id(v); if (v) { me = v; guessed = false } },
    // the hosts of a battle, by name: { id: { name, handle } }. The one with this account's @ is this LIVE
    named(list) { Object.assign(seen, list); if (!me || guessed) for (const k in list) if (account && String(list[k].handle || '').toLowerCase() === account) { me = k; guessed = false } },
    // the scores: they name every host by number only, and can arrive before the names do
    scores(armies) {   // [{ id, top: [viewer ids] }]
      if (!me) { const hit = armies.find(a => a.top.some(u => gifters.has(u))); if (hit) { me = id(hit.id); guessed = !!me } }
      if (armies.length > 1) for (const a of armies) if (id(a.id) && !seen[a.id]) seen[a.id] = {}
    },
    // is this gift for the other side? Also learns who gifts here, from gifts that name nobody else as their receiver
    opponent(d, uid) {
      if (isOpponentGift(d, me, seen)) return true
      const to = receiverId(d); if (uid && gifters.size < 5000 && (!to || to === me)) gifters.add(uid)
      return false
    }
  }
  return api
}
// A message TikTok sends again after a drop has the same number as the first time: true only the first time. No number: always new.
export function makeOnce(cap = 20000) {
  let now = new Set(), old = new Set()
  return (kind, d) => {
    const m = String(d?.common?.msgId ?? d?.msgId ?? ''); if (!m || m === '0') return true
    const k = kind + ':' + m; if (now.has(k) || old.has(k)) return false
    now.add(k); if (now.size >= cap / 2) { old = now; now = new Set() } return true
  }
}
