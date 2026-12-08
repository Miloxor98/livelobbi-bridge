// The Bridge's side of the private cloud relay. It is the only sender of real TikTok events for its account:
//   ev   everything the Bridge itself says (TikTok events, its status, answers from its own tools)
//   cmd  commands and test events it passes on from pages on this computer
//   st   page state it passes on from pages on this computer
// It listens to cmd and st from the account's private links (phones, other computers) and hands them to the local pages.
// The token comes from LiveLobbi with this computer's key, lasts 5 minutes and is renewed; if this computer is removed
// from the account the relay stops. Nothing here can block or slow the local connection: every call is wrapped.
const STATE = /(state|hello|\?)$/, STATE_TYPES = { llwin: 1 }
export const isState = t => typeof t === 'string' && (STATE.test(t) || STATE_TYPES[t] === 1)
export const route = ev => !ev.sim ? 'ev' : isState(ev.type) ? 'st' : 'cmd'
export const newSender = () => ({ s: Math.random().toString(36).slice(2, 12) + Date.now().toString(36), n: 0 })
export const stamp = (m, snd, now) => Object.assign({}, m, { _s: snd.s, _n: ++snd.n, _t: now || Date.now() })
export function makeGuard(opts) {
  const maxAge = (opts && opts.maxAge) || 120000, seen = new Map()
  return { accept(m, ch, now) {
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return null
    if (typeof m._s !== 'string' || !Number.isInteger(m._n) || typeof m._t !== 'number') return null
    if (Math.abs((now || Date.now()) - m._t) > maxAge) return null
    let w = seen.get(m._s); if (!w) { if (seen.size > 500) seen.delete(seen.keys().next().value); seen.set(m._s, w = { max: 0, got: new Set() }) }
    if (w.got.has(m._n) || m._n <= w.max - 300) return null
    w.got.add(m._n); if (m._n > w.max) w.max = m._n
    if (w.got.size > 600) for (const n of w.got) if (n <= w.max - 300) w.got.delete(n)
    if (ch === 'st' && !isState(m.type)) return null
    const out = Object.assign({}, m); delete out._s; delete out._n; delete out._t
    if (ch === 'ev') delete out.sim; else out.sim = true
    return out
  } }
}
export function makeRelay({ client, getToken, onMessage, onLegacy, now = () => Date.now(), timers = { set: setTimeout, clear: clearTimeout } }) {
  let tok = null, chs = null, ready = 0, timer = 0, busy = false, gen = 0, err = ''
  const guard = makeGuard(), snd = newSender()
  const leave = () => { if (chs) for (const n in chs) { try { client.removeChannel(chs[n]) } catch {} } chs = null; ready = 0 }
  const later = ms => { timers.clear(timer); timer = timers.set(() => { tick() }, ms) }
  function join(t) {
    leave(); const mine = ++gen; chs = {}
    for (const name of ['ev', 'cmd', 'st']) {
      const ch = client.channel(name + ':' + t.room, { config: { private: true, broadcast: { self: false, ack: false } } })
      if (name !== 'ev') ch.on('broadcast', { event: 'm' }, ({ payload }) => { if (mine !== gen) return; const m = guard.accept(payload, name, now()); if (m) { try { onMessage(m, name) } catch {} } })
      ch.subscribe(st => { if (mine !== gen) return
        if (st === 'SUBSCRIBED') ready++
        else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT' || st === 'CLOSED') { leave(); tok = null; later(15000) } })
      chs[name] = ch
    }
  }
  async function tick() {
    if (busy) return; busy = true
    try {
      const t = await getToken()
      if (!t) { leave(); tok = null; err = 'not linked'; later(60000) }                          // no account linked: nothing to do
      else if (!t.ok) { leave(); tok = null; err = t.error || 'refused'; later(t.error === 'off' ? 600000 : 60000) }   // removed, or the relay is not set up
      else {
        err = ''; if (onLegacy) { try { onLegacy(!!t.legacy) } catch {} }
        await client.realtime.setAuth(t.token)
        if (!chs || !tok || tok.room !== t.room) join(t)
        tok = t; later(Math.max(20000, (t.exp - t.now) * 600))
      }
    } catch (e) { err = String(e?.message || e); later(20000) }                                  // offline: keep what we have, try again
    busy = false
  }
  return {
    start: () => later(0),
    restart: () => { leave(); tok = null; later(0) },                                            // the link changed
    stop: () => { timers.clear(timer); leave(); tok = null },
    ready: () => !!chs && ready >= 3,
    status: () => ({ on: !!chs && ready >= 3, error: err }),
    send(ev) { if (!chs || ready < 3) return false; const name = route(ev); try { chs[name].send({ type: 'broadcast', event: 'm', payload: stamp(JSON.parse(JSON.stringify(ev, (k, v) => typeof v === 'bigint' ? v.toString() : v)), snd, now()) }) } catch { return false } return true }
  }
}
