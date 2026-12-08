// Loads the site's real config.js and relay.js the way a page does, without a browser: a small window with a controllable
// clock, the mock Realtime as supabase-js, and a fetch that reaches the test database.
import vm from 'vm'; import fs from 'fs'; import crypto from 'crypto'
import { SITE, RELAY_SECRET } from './pg.mjs'
const SRC = ['assets/config.js', 'assets/relay.js'].map(f => fs.readFileSync(SITE + f, 'utf8'))
export function makeClock() { const c = { t: Date.now(), timers: [], id: 0 }
  c.set = (fn, ms) => { c.timers.push({ id: ++c.id, at: c.t + (ms || 0), fn }); return c.id }
  c.clear = id => { c.timers = c.timers.filter(x => x.id !== id) }
  c.advance = async ms => { const end = c.t + ms
    for (;;) { const due = c.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; c.timers = c.timers.filter(x => x !== due); c.t = Math.max(c.t, due.at); try { due.fn() } catch {} await new Promise(r => setTimeout(r, 25)) }
    c.t = end; await new Promise(r => setTimeout(r, 25)) }
  return c }
// tokens come from the real database; only their times are moved onto the test clock (and re-signed), so "5 minutes later" can be tested in a second
export const onClock = (clock, j) => { if (!j || !j.token) return j
  const [h, b] = j.token.split('.'), c = JSON.parse(Buffer.from(b, 'base64url')), shift = Math.floor(clock.t / 1000) - c.iat
  c.iat += shift; c.exp += shift; const nb = Buffer.from(JSON.stringify(c)).toString('base64url')
  return { ...j, token: h + '.' + nb + '.' + crypto.createHmac('sha256', RELAY_SECRET).update(h + '.' + nb).digest('base64url'), exp: c.exp, now: c.iat } }
export function openPage({ url, broker, clock, rpc, bridge, config = {}, net }) {
  const u = new URL(url), sockets = [], fetched = []
  const ctx = { console, JSON, Math, Promise, Set, Map, Object, Array, Number, String, Error, RegExp, URLSearchParams, AbortController,
    Date: class extends Date { static now() { return clock.t } },
    setTimeout: (f, ms) => clock.set(f, ms), clearTimeout: id => clock.clear(id), setInterval: () => 0,
    location: { search: u.search, hash: u.hash, hostname: u.hostname, host: u.host, pathname: u.pathname },
    document: {},
    WebSocket: class { constructor(url) { this.url = url; this.readyState = 0; sockets.push(this) } send() {} close() {} },
    fetch: async (target, opts = {}) => {
      fetched.push({ url: String(target), body: opts.body || '' })
      if (net && net.down) throw new Error('offline')
      if (String(target).includes('/rest/v1/rpc/')) { const fn = String(target).split('/rpc/')[1]
        try { let v = await rpc(fn, JSON.parse(opts.body || '{}')); if (fn.startsWith('relay_token')) v = onClock(clock, v); return { ok: true, json: async () => v } } catch (e) { return { ok: false, status: e.code === '42501' ? 401 : 400, json: async () => ({}) } } }
      if (String(target).includes('localhost:8787/api/access')) { if (!bridge) throw new Error('refused'); return { ok: true, json: async () => bridge } }
      throw new Error('unexpected fetch ' + target)
    } }
  ctx.window = ctx; ctx.globalThis = ctx
  ctx.supabase = { createClient: () => broker.client() }
  vm.createContext(ctx)
  vm.runInContext(SRC[0], ctx); Object.assign(ctx.LL_CONFIG, config); vm.runInContext(SRC[1], ctx)
  const got = [], state = { open: false, closes: 0 }
  const connect = () => { const ws = ctx.LLSocket(ctx.LL_RELAY); ws.onopen = () => { state.open = true }; ws.onclose = () => { state.open = false; state.closes++ }; ws.onmessage = e => got.push(JSON.parse(e.data)); return ws }
  return { ctx, relay: ctx.LL_RELAY, connect, got, state, sockets, fetched, core: ctx.LL_RELAYCORE, access: () => ctx.LL_ACCESS() }
}
