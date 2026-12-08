// Preload for a Bridge started by a test (node --import ./test/no-net.mjs core.mjs): every connection to anything other than this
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
