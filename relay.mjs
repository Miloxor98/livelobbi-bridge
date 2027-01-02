// The Bridge's side of the private cloud relay. It is the only sender of real TikTok events for its account:
//   ev   everything the Bridge itself says (TikTok events, its status, answers from its own tools)
//   cmd  commands and test events it passes on from pages on this computer
//   res  game state and winners it passes on from pages on this computer
//   ask  questions it passes on from pages on this computer
// It listens to cmd, res and ask from the account's private links (phones, other computers) and hands them to the local pages.
// The token comes from LiveLobbi with this computer's key, lasts 5 minutes and is renewed; if this computer is removed
// from the account the relay stops. Nothing here can block or slow the local connection: every call is wrapped.
export const isQuery = t => typeof t === 'string' && /^[A-Za-z0-9]{2,24}(hello|\?)$/.test(t)
export const isState = t => typeof t === 'string' && (/^[A-Za-z0-9]{2,24}state$/.test(t) || t === 'llwin')
// everything the Bridge itself says is an event; what it passes on from local pages keeps its kind
export const route = ev => !ev.sim ? 'ev' : isQuery(ev.type) ? 'ask' : isState(ev.type) ? 'res' : 'cmd'
export const newSender = () => ({ s: Math.random().toString(36).slice(2, 12) + Date.now().toString(36), n: 0 })
export const stamp = (m, snd, now) => Object.assign({}, m, { _s: snd.s, _n: ++snd.n, _t: now || Date.now() })
const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : ''
const winner = m => ({ type: 'llwin', game: str(m.game, 30), name: str(m.name, 40), avatar: /^https:\/\//.test(m.avatar || '') ? str(m.avatar, 300) : '', what: str(m.what, 80) })
// the same rules as the site's assets/relay.js (a test fails if the two ever disagree)
export function makeGuard(opts) {
  const maxAge = (opts && opts.maxAge) || 120000, seen = new Map()
  return { accept(m, ch, now) {
    if (!m || typeof m !== 'object' || typeof m.type !== 'string' || m.type.length > 40) return null
    if (typeof m._s !== 'string' || !Number.isInteger(m._n) || typeof m._t !== 'number') return null
    if (Math.abs((now || Date.now()) - m._t) > maxAge) return null
    if (ch === 'ask' && !isQuery(m.type)) return null
    if (ch === 'res' && !isState(m.type)) return null
    let size = 0; try { size = JSON.stringify(m).length } catch { return null }
    if (size > 60000) return null
    let w = seen.get(m._s); if (!w) { if (seen.size > 500) seen.delete(seen.keys().next().value); seen.set(m._s, w = { max: 0, got: new Set() }) }
    if (w.got.has(m._n) || m._n <= w.max - 300) return null
    w.got.add(m._n); if (m._n > w.max) w.max = m._n
    if (w.got.size > 600) for (const n of w.got) if (n <= w.max - 300) w.got.delete(n)
    let out
    if (ch === 'ask') out = { type: m.type }
    else if (m.type === 'llwin') { if (ch !== 'res') return null; out = winner(m) }
    else { out = Object.assign({}, m); delete out._s; delete out._n; delete out._t }
    if (typeof m.time === 'number') out.time = m.time
    if (ch === 'ev') delete out.sim; else out.sim = true
    return out
  } }
}
// RELAY-COST: who is listening through the cloud. Every message there is counted (one for the send and one for each listener), and the
// Bridge used to send everything twice, to the old room and to the private one, with nobody there. Now each of the two is sent to only
// while a page on it has been heard: a page says "here?" once a minute, and its place is kept for three. A page from before this only
// says "bridgeHello?" when it opens, so it is kept for twelve hours. After a start each room is served for three minutes, in which every
// page that was already open says it is here.
export function makeNeed({ now = () => Date.now(), keep, old = 12 * 3600000 } = {}) {
  keep = keep || 180000; const until = {}, last = {}
  const to = (k, ms) => { until[k] = Math.max(until[k] || 0, now() + ms) }
  const wants = k => (until[k] || 0) > now()
  return { wants, start: k => to(k, keep),
    // returns true when this room was not being sent to until now
    heard(k, type) { const was = wants(k), t = now(); if (type === 'here?') last[k] = t
      to(k, type === 'bridgeHello?' && !(t - (last[k] ?? -1e15) < 3000) ? old : keep); return !was } }
}
// A Supabase client for the private relay. The relay token has to be the library's own token source: if it is only handed over
// with setAuth(), the library goes back to its default source (the project's public key) as soon as the first channel has
// joined, and every later channel is refused (found on hosted staging, QA-045). Before a token exists the source is empty,
// which opens no private channel.
export function privateClient(createClient, url, key, realtime) {
  let cur = ''
  const c = createClient(url, key, { accessToken: async () => cur, realtime: realtime || {} })
  const set = c.realtime.setAuth.bind(c.realtime)
  c.realtime.setAuth = t => { if (typeof t === 'string' && t) cur = t; return set(t) }
  return c
}
export function makeRelay({ client, getToken, onMessage, onLegacy, now = () => Date.now(), timers = { set: setTimeout, clear: clearTimeout } }) {
  // epoch: goes up on restart and stop, so a token fetch that was on its way for the old link is never used.
  // rerun: a tick asked for while one was running (a relink) runs right after it, instead of being dropped.
  let tok = null, chs = null, ready = 0, timer = 0, busy = false, gen = 0, err = '', epoch = 0, rerun = false, stopped = false
  const guard = makeGuard(), snd = newSender()
  // (the channels are forgotten first: removing one makes the library report it closed, which must not start another leave)
  const leave = () => { const old = chs; chs = null; ready = 0; gen++; if (old) for (const n in old) { try { client.removeChannel(old[n]) } catch {} } }
  const later = ms => { timers.clear(timer); timer = timers.set(() => { tick() }, ms) }
  function join(t) {
    leave(); const mine = ++gen; chs = {}
    for (const name of ['ev', 'cmd', 'res', 'ask']) {
      const ch = client.channel(name + ':' + t.room, { config: { private: true, broadcast: { self: false, ack: false } } })
      if (name !== 'ev') ch.on('broadcast', { event: 'm' }, ({ payload }) => { if (mine !== gen) return; const m = guard.accept(payload, name, now()); if (m) { try { onMessage(m, name) } catch {} } })
      ch.subscribe(st => { if (mine !== gen) return
        if (st === 'SUBSCRIBED') ready++
        else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT' || st === 'CLOSED') { leave(); tok = null; later(15000) } })
      chs[name] = ch
    }
  }
  async function tick() {
    if (stopped) return
    if (busy) { rerun = true; return } busy = true; rerun = false
    const e0 = epoch
    try {
      const t = await getToken()
      if (e0 !== epoch) return                                                                   // the link changed meanwhile: ask again (below)
      if (!t) { leave(); tok = null; err = 'not linked'; later(60000) }                          // no account linked: nothing to do
      else if (!t.ok) { leave(); tok = null; err = t.error || 'refused'; later(t.error === 'off' ? 600000 : 60000) }   // removed, or the relay is not set up
      else {
        err = ''; if (onLegacy) { try { onLegacy(!!t.legacy) } catch {} }
        await client.realtime.setAuth(t.token)
        if (e0 !== epoch) return
        if (!chs || !tok || tok.room !== t.room) join(t)
        tok = t; later(Math.max(20000, (t.exp - t.now) * 600))
      }
    } catch (e) { if (e0 === epoch) { err = String(e?.message || e); later(20000) } }           // offline: keep what we have, try again
    finally { busy = false; if (!stopped && (rerun || e0 !== epoch)) { rerun = false; later(0) } }
  }
  return {
    start: () => { stopped = false; later(0) },
    restart: () => { epoch++; leave(); tok = null; later(0) },                                   // the link changed
    stop: () => { stopped = true; epoch++; timers.clear(timer); leave(); tok = null },
    ready: () => !!chs && ready >= 4,
    status: () => ({ on: !!chs && ready >= 4, error: err }),
    send(ev) { if (!chs || ready < 4) return false; const name = route(ev); try { chs[name].send({ type: 'broadcast', event: 'm', payload: stamp(JSON.parse(JSON.stringify(ev, (k, v) => typeof v === 'bigint' ? v.toString() : v)), snd, now()) }) } catch { return false } return true }
  }
}
