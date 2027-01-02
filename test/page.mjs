// Loads the site's real config.js and relay.js the way a page does, without a browser: a small window with a controllable
// clock, the mock Realtime as supabase-js, and a fetch that reaches the test database.
import vm from 'vm'; import fs from 'fs'; import crypto from 'crypto'
import { SITE, RELAY_SECRET } from './pg.mjs'
const SRC = ['assets/config.js', 'assets/relay.js'].map(f => fs.readFileSync(SITE + f, 'utf8'))
// (relay.js's settings-backup block needs a real browser's storage classes; it is covered by compat-pages.mjs, not here)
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
export function openPage({ url, broker, clock, rpc, bridge, config = {}, net, storage, local = null, ua = 'Mozilla/5.0 (Macintosh)' }) {
  const u = new URL(url), sockets = [], fetched = []
  const ctx = { console, JSON, Math, Promise, Set, Map, Object, Array, Number, String, Error, RegExp, URLSearchParams, AbortController,
    Date: class extends Date { static now() { return clock.t } },
    setTimeout: (f, ms) => clock.set(f, ms), clearTimeout: id => clock.clear(id), setInterval: (f, ms) => { let id; const again = () => { const t = clock.timers; clock.set(again, ms); clock.timers[clock.timers.length - 1].id = id; f() }; id = clock.set(again, ms); return id },
    location: { search: u.search, hash: u.hash, hostname: u.hostname, host: u.host, pathname: u.pathname },
    document: {}, addEventListener() {}, removeEventListener() {},   // (relay.js loads LobbiSync, which listens for the page closing)
    // a browser's storage for this site (shared between page loads when the test passes the same object)
    localStorage: storage ? { getItem: k => k in storage ? storage[k] : null, setItem: (k, v) => { storage[k] = String(v) }, removeItem: k => { delete storage[k] } } : undefined,
    Storage: { prototype: { setItem() {} } }, XMLHttpRequest: class { open() {} send() { throw new Error('no Bridge') } },
    // this computer: refuses the connection at once, as a browser does where no Bridge runs, unless the test gives one (local: { name, hear(ws) })
    WebSocket: class { constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this)
      setTimeout(() => { const L = typeof local === 'function' ? local() : local; if (!L) { this.readyState = 3; this.onerror && this.onerror({}); return this.onclose && this.onclose({}) }
        this.readyState = 1; L.hear && L.hear(this); this.say({ type: 'hello', username: L.name, app: 'livelobbi-bridge' }) }, 1) }
      say(m) { this.onmessage && this.onmessage({ data: JSON.stringify(m) }) } send(t) { this.sent.push(JSON.parse(t)) }
      close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose && this.onclose({}) } },
    clearInterval: id => clock.clear(id), navigator: { userAgent: ua },
    fetch: async (target, opts = {}) => {
      fetched.push({ url: String(target), body: opts.body || '' })
      if (net && net.down) throw new Error('offline')
      if (String(target).includes('/rest/v1/rpc/')) { const fn = String(target).split('/rpc/')[1]
        try { let v = await rpc(fn, JSON.parse(opts.body || '{}')); if (fn.startsWith('relay_token')) v = onClock(clock, v); return { ok: true, json: async () => v } } catch (e) { return { ok: false, status: e.code === '42501' ? 401 : 400, json: async () => ({}) } } }
      if (String(target).includes('localhost:8787/api/access')) { const b = typeof bridge === 'function' ? bridge() : bridge; if (!b) throw new Error('refused'); return { ok: true, json: async () => b } }
      if (String(target).includes('/assets/themes/signature.json')) return { ok: true, json: async () => ({}) }
      if (String(target).includes('localhost:8787/api/backup')) throw new Error('no Bridge')
      throw new Error('unexpected fetch ' + target)
    } }
  ctx.window = ctx; ctx.globalThis = ctx
  ctx.supabase = { createClient: () => broker.client() }
  vm.createContext(ctx)
  vm.runInContext(SRC[0], ctx); Object.assign(ctx.LL_CONFIG, { legacyRelay: true, legacyAccess: true }, config)   // the state before the lockdown unless a test says otherwise, whatever the site ships
  vm.runInContext(SRC[1], ctx)
  const got = [], state = { open: false, closes: 0 }
  const connect = () => { const ws = ctx.LLSocket(ctx.LL_RELAY); ws.onopen = () => { state.open = true }; ws.onclose = () => { state.open = false; state.closes++ }; ws.onmessage = e => got.push(JSON.parse(e.data)); return ws }
  return { ctx, relay: ctx.LL_RELAY, connect, got, state, sockets, fetched, core: ctx.LL_RELAYCORE, access: () => ctx.LL_ACCESS() }
}
