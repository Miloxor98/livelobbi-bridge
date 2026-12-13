// Loaded by every test (through tally.mjs, pg.mjs and browser-kit.mjs) and preloaded into every Node process a test starts
// (node --import ./test/no-net.mjs core.mjs): every connection to anything other than this
// computer is refused before it is made (no DNS lookup, no packet), so a test Bridge can never reach livelobbi.com, Supabase,
// TikTok or any other real service. Each refused host is appended to LL_NONET_LOG (one per line) so the test can report it.
import net from 'net'; import fs from 'fs'; import os from 'os'
// this computer's own network addresses count as local (tests check the Bridge's opt-in network access over them)
const OWN = new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map(i => i.address))
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+|)$/i
const log = h => { try { if (process.env.LL_NONET_LOG) fs.appendFileSync(process.env.LL_NONET_LOG, String(h).slice(0, 100) + '\n') } catch {} }
const orig = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  let o = args[0]
  if (Array.isArray(o)) o = o[0]
  const opts = o && typeof o === 'object' ? o : { port: o, host: typeof args[1] === 'string' ? args[1] : 'localhost' }
  if (opts.path) return orig.apply(this, args)                     // a local socket file
  const host = String(opts.host ?? 'localhost').replace(/^\[|\]$/g, '')
  if (LOCAL.test(host) || OWN.has(host) || host === '0.0.0.0') return orig.apply(this, args)
  log(host)
  const err = Object.assign(new Error('connect ECONNREFUSED (blocked by test/no-net.mjs: ' + host + ')'), { code: 'ECONNREFUSED' })
  process.nextTick(() => { this.destroy(err) })
  return this
}
// every Node process a test starts (a Bridge, a helper) gets this same guard: default deny, nothing to remember per test
{ const me = '--import ' + import.meta.url, cur = process.env.NODE_OPTIONS || ''
  if (!cur.includes(import.meta.url)) process.env.NODE_OPTIONS = (cur + ' ' + me).trim() }

// no proxy either: a proxy on this computer (127.0.0.1) would carry a request to any host, so the proxy settings are removed
// from this process and from every process it starts (browsers, Python, Node, curl)
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'GLOBAL_AGENT_HTTP_PROXY', 'GLOBAL_AGENT_HTTPS_PROXY', 'NODE_USE_ENV_PROXY']) delete process.env[k]
