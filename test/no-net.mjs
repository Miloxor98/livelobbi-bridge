// Loaded by every test (through tally.mjs, pg.mjs and browser-kit.mjs) and preloaded into every Node process a test starts
// (node --import ./test/no-net.mjs core.mjs): every connection to anything other than this
// computer is refused before it is made (no DNS lookup, no packet), so a test Bridge can never reach livelobbi.com, Supabase,
// TikTok or any other real service. Each refused host is appended to LL_NONET_LOG (one per line) so the test can report it.
import net from 'net'; import fs from 'fs'; import os from 'os'
// this computer's own network addresses count as local (tests check the Bridge's opt-in network access over them)
const OWN = new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map(i => i.address))
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+|)$/i
const log = h => { try { if (process.env.LL_NONET_LOG) fs.appendFileSync(process.env.LL_NONET_LOG, String(h).slice(0, 100) + '\n') } catch {} }
// QA-160: the computer's own proxy is on this computer (127.0.0.1), so "local" is not enough: a connection to it carries a
// request to any host. Its address is read from every proxy setting before they are removed below, and a connection to it
// is refused like any outside host. (Node started with NODE_USE_ENV_PROXY=1 or --use-env-proxy has already set up fetch()
// to go through that proxy before any test code runs, so removing the settings alone was too late.)
const PROXY_KEYS = k => /^(https?_proxy|all_proxy|ftp_proxy|socks_server|auto_proxy|.*_https?_proxy|.*_proxy_(address|port))$/i.test(k)
const PROXIES = new Set()
{ const e = process.env
  for (const [k, v] of Object.entries(e)) if (PROXY_KEYS(k) && v && !/_PORT$/i.test(k)) {
    try { const u = new URL(/:\/\//.test(v) ? v : 'http://' + v); const port = u.port || (u.protocol === 'https:' ? '443' : '80'); PROXIES.add(u.hostname.replace(/^\[|\]$/g, '').toLowerCase() + ':' + port) } catch {} }
  if (e.CLOUDSDK_PROXY_ADDRESS && e.CLOUDSDK_PROXY_PORT) PROXIES.add(e.CLOUDSDK_PROXY_ADDRESS.toLowerCase() + ':' + e.CLOUDSDK_PROXY_PORT)
  // (Bridge) a process a test starts no longer sees the proxy settings, so the addresses are handed down to it here
  for (const p of String(e.LL_NONET_PROXIES || '').split(',')) if (/^[^,\s]+:\d+$/.test(p)) PROXIES.add(p.toLowerCase())
  if (PROXIES.size) e.LL_NONET_PROXIES = [...PROXIES].join(',') }
const isProxy = (host, port) => PROXIES.has(host.toLowerCase() + ':' + port) || ((host === 'localhost' || host === '127.0.0.1' || host === '::1') && [...PROXIES].some(p => p.endsWith(':' + port) && /^(localhost|127\.0\.0\.1|::1)?:/.test(p)))
const orig = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  let o = args[0]
  if (Array.isArray(o)) o = o[0]
  const opts = o && typeof o === 'object' ? o : { port: o, host: typeof args[1] === 'string' ? args[1] : 'localhost' }
  if (opts.path) return orig.apply(this, args)                     // a local socket file
  const host = String(opts.host ?? 'localhost').replace(/^\[|\]$/g, '')
  const proxy = isProxy(host, String(opts.port ?? ''))
  if (!proxy && (LOCAL.test(host) || OWN.has(host) || host === '0.0.0.0')) return orig.apply(this, args)
  const what = proxy ? 'the computer\'s proxy at ' + host + ':' + opts.port : host
  log(proxy ? 'proxy ' + host + ':' + opts.port : host)
  const err = Object.assign(new Error('connect ECONNREFUSED (blocked by test/no-net.mjs: ' + what + ')'), { code: 'ECONNREFUSED' })
  process.nextTick(() => { this.destroy(err) })
  return this
}
// every Node process a test starts (a Bridge, a helper) gets this same guard: default deny, nothing to remember per test
{ const me = '--import ' + import.meta.url, cur = process.env.NODE_OPTIONS || ''
  if (!cur.includes(import.meta.url)) process.env.NODE_OPTIONS = (cur + ' ' + me).trim() }

// no way around it through a proxy either. Under `ll check` (LL_NONET_TRAP set) every proxy setting points at the runner's
// trap on this computer, which writes down the host and refuses it (scripts/ll/nettrap.mjs, KI-NEW-3): a program that ignores
// this guard (a browser, Python, curl, Deno) and follows a proxy setting is caught and reported instead of reaching the
// computer's real proxy. Run on its own (no trap), the proxy settings are removed from this process and every process it starts.
export const PROXY_VARS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'npm_config_proxy', 'npm_config_https_proxy',
  'YARN_HTTP_PROXY', 'YARN_HTTPS_PROXY', 'DOCKER_HTTP_PROXY', 'DOCKER_HTTPS_PROXY', 'GLOBAL_AGENT_HTTP_PROXY', 'GLOBAL_AGENT_HTTPS_PROXY', 'ELECTRON_GET_USE_PROXY']
{ const trap = /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.LL_NONET_TRAP || '') ? process.env.LL_NONET_TRAP : ''
  for (const k of PROXY_VARS) { if (trap && k !== 'ELECTRON_GET_USE_PROXY') process.env[k] = trap; else delete process.env[k] }
  for (const k of ['NO_PROXY', 'no_proxy']) process.env[k] = 'localhost,127.0.0.1,::1'
  for (const k of ['NODE_USE_ENV_PROXY', 'CLOUDSDK_PROXY_ADDRESS', 'CLOUDSDK_PROXY_PORT', 'CLOUDSDK_PROXY_TYPE']) delete process.env[k] }
// (QA-160, this branch) also every other proxy-looking setting, unless the runner's trap holds it
for (const k of Object.keys(process.env)) if ((PROXY_KEYS(k) || /^(NODE_USE_ENV_PROXY|CLOUDSDK_PROXY_TYPE|ELECTRON_GET_USE_PROXY)$/.test(k)) && !(PROXY_VARS.includes(k) && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.LL_NONET_TRAP || '') && k !== 'ELECTRON_GET_USE_PROXY')) delete process.env[k]
if (/--use-env-proxy/.test(process.env.NODE_OPTIONS || '')) process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/\s*--use-env-proxy\b/g, '').trim()
// and in this process: if Node already put fetch() behind the proxy, put it back on a direct connection (which the guard
// above then judges like any other). The proxy's address stays refused either way.
{ const GD = Symbol.for('undici.globalDispatcher.1'), d = globalThis[GD]
  if (d && d.constructor && /proxy/i.test(d.constructor.name)) {
    const direct = Object.getOwnPropertySymbols(d).map(s => d[s]).find(v => v && v.constructor && v.constructor.name === 'Agent')
    if (direct) globalThis[GD] = new direct.constructor() } }
export const PROXY_ADDRESSES = [...PROXIES]
