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

// no proxy either: the proxy settings are removed from this process and from every process it starts (browsers, Python,
// Node, curl, npm, yarn, docker, gcloud), and Node's own proxy support is switched off for the processes it starts
for (const k of Object.keys(process.env)) if (PROXY_KEYS(k) || /^(NODE_USE_ENV_PROXY|CLOUDSDK_PROXY_TYPE|ELECTRON_GET_USE_PROXY)$/.test(k)) delete process.env[k]
for (const k of ['NO_PROXY', 'no_proxy']) process.env[k] = 'localhost,127.0.0.1,::1'
if (/--use-env-proxy/.test(process.env.NODE_OPTIONS || '')) process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/\s*--use-env-proxy\b/g, '').trim()
// and in this process: if Node already put fetch() behind the proxy, put it back on a direct connection (which the guard
// above then judges like any other). The proxy's address stays refused either way.
{ const GD = Symbol.for('undici.globalDispatcher.1'), d = globalThis[GD]
  if (d && d.constructor && /proxy/i.test(d.constructor.name)) {
    const direct = Object.getOwnPropertySymbols(d).map(s => d[s]).find(v => v && v.constructor && v.constructor.name === 'Agent')
    if (direct) globalThis[GD] = new direct.constructor() } }
export const PROXY_ADDRESSES = [...PROXIES]
