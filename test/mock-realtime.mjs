// A stand-in for Supabase Realtime, as far as the relay depends on it. It behaves the way the hosted service is documented to:
//   a private channel can be joined only with a valid, unexpired token whose rules allow listening on that topic
//   a message sent on a private channel is delivered only if the sender's token allows sending there (otherwise dropped)
//   when a token runs out and was not replaced, the connection's private channels are closed
//   public channels can be switched off for the whole project
// The allow/deny rule is the same expression the database policies use (topic listed in the token's ll_listen / ll_send).
// This is NOT the real service: supabase/tests/relay-check.mjs runs the same matrix against a hosted project.
import crypto from 'crypto'
export function makeBroker({ secret, now = () => Date.now() }) {
  const rooms = new Map()   // "priv|topic" -> Set of subscriptions
  const B = { publicAllowed: true, log: [], refused: [], clients: 0 }
  const claimsOf = token => {
    try { const [h, b, s] = String(token || '').split('.'); if (crypto.createHmac('sha256', secret).update(h + '.' + b).digest('base64url') !== s) return null
      const c = JSON.parse(Buffer.from(b, 'base64url')); return c.exp * 1000 > now() ? c : null } catch { return null }
  }
  const all = () => [...rooms.values()].flatMap(s => [...s])
  B.client = () => {
    let token = null; B.clients++
    const c = {
      realtime: { setAuth: async t => { token = t; for (const s of all()) if (s.owner === c) s.recheck() } },
      channel(topic, opts) {
        const priv = !!opts?.config?.private, self = !!opts?.config?.broadcast?.self, hs = []; let cb = null
        const key = (priv ? 'p|' : 'o|') + topic
        const sub = { owner: c, joined: false, topic, priv,
          deliver(payload, from) { if (sub.joined && (self || from !== sub)) for (const h of hs) h({ payload: JSON.parse(JSON.stringify(payload)) }) },
          recheck() { if (sub.joined && priv) { const cl = claimsOf(token); if (!cl || !(cl.ll_listen || []).includes(topic)) sub.drop('CLOSED') } },
          drop(st) { if (!sub.joined) return; sub.joined = false; rooms.get(key)?.delete(sub); if (st && cb) cb(st) } }
        const ch = { _sub: sub,
          on(_t, _f, h) { hs.push(h); return ch },
          subscribe(f) { cb = f; setTimeout(() => {
            if (priv) { const cl = claimsOf(token); if (!cl || !(cl.ll_listen || []).includes(topic)) return f && f('CHANNEL_ERROR') }
            else if (!B.publicAllowed) return f && f('CHANNEL_ERROR')
            sub.joined = true; if (!rooms.has(key)) rooms.set(key, new Set()); rooms.get(key).add(sub); f && f('SUBSCRIBED') }, 3); return ch },
          send(msg) {
            if (!sub.joined) return Promise.resolve('error')
            if (priv) { const cl = claimsOf(token); if (!cl || !(cl.ll_send || []).includes(topic)) { B.refused.push({ topic, type: msg.payload?.type }); return Promise.resolve('ok') } }
            B.log.push({ topic, priv, payload: JSON.parse(JSON.stringify(msg.payload)) })
            for (const s of rooms.get(key) || []) s.deliver(msg.payload, sub)
            return Promise.resolve('ok') } }
        return ch
      },
      removeChannel(ch) { ch._sub.drop() }
    }
    return c
  }
  // time passed: connections whose token ran out are closed
  B.tick = () => { for (const s of all()) s.recheck() }
  // the same bytes arriving again (a network duplicate, or someone replaying a captured message)
  B.inject = (topic, payload, priv = true) => { for (const s of rooms.get((priv ? 'p|' : 'o|') + topic) || []) s.deliver(payload, null) }
  B.listeners = (topic, priv = true) => (rooms.get((priv ? 'p|' : 'o|') + topic) || new Set()).size
  return B
}
