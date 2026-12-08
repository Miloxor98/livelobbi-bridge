// Automated diagnostics for `ll diag`: a short structured summary that is safe to print (no tokens, keys, private links,
// passwords, e-mail addresses, IPs or home folder names). Reads only; changes nothing anywhere.
//   diagnose({ port, host, obs: { url, password }, relayUrl, logFiles, logDir, secrets, timeoutMs }) -> summary
//   format(summary) -> a few lines of text
// Each part answers on its own and never throws: a part that cannot be checked says so.
import fs from 'fs'; import path from 'path'; import os from 'os'
import { obsStatus, safeUrl } from './obs.mjs'
const PROD = /towipxebbouslkhygfvb/i   // the production Supabase project (same value as guard.mjs PROD_REF)

// remove anything secret or personal from one line of text
export function scrub(line, secrets = []) {
  let m = String(line)
  for (const s of secrets) if (s && String(s).length >= 6) m = m.split(String(s)).join('[secret]')
  return m
    .replace(/llk_[\w-]+/g, '[key]')
    .replace(/\b(sb_(?:publishable|secret)_|sbp_|eyJ)[\w.-]+/g, '[key]')
    .replace(/\b(?:password|passwd|pwd|secret|token|apikey|api_key|authorization)\b\s*[=:]\s*("[^"]*"|'[^']*'|\S+)/gi, (x) => x.split(/[=:]/)[0] + '=[hidden]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [hidden]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+:[^\s/@'"]+@/gi, '$1[user]@')
    .replace(/(https?:\/\/[^\s'"<>?#]+)[?#][^\s'"<>]*/gi, '$1')
    .replace(/[\w.%+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}/gi, '[email]')
    .replace(/\/(Users|home)\/[^/\s]+/g, '/~').replace(/[A-Z]:[\\/]+Users[\\/]+[^\\/\s]+/gi, '~')
    .replace(/\b(?!127\.)\d{1,3}(\.\d{1,3}){3}\b/g, '[ip]')
    .replace(/\b[a-f0-9]{32,}\b/gi, '[hex]')
    .slice(0, 240)
}

const ERR = /\b(error|failed|fail|refused|exception|crash|uncaught|unhandled|ECONN\w+|ETIMEDOUT|EADDRINUSE|timeout|denied|cannot|could not)\b/i
export function logErrors(text, { max = 8, secrets = [] } = {}) {
  const lines = String(text).split(/\r?\n/).filter(l => ERR.test(l) && !/\b(passed \d+, failed 0|0 failed)\b/i.test(l))
  return { count: lines.length, recent: lines.slice(-max).map(l => scrub(l.trim(), secrets)) }
}

async function getJson(u, ms) {
  const r = await fetch(u, { signal: AbortSignal.timeout(ms) }); let j = null; try { j = await r.json() } catch {}
  return { status: r.status, j }
}
export async function bridge({ host = '127.0.0.1', port = 8787, timeoutMs = 1500 } = {}) {
  const out = { port, listening: false, kind: 'none' }
  try {
    const { status, j } = await getJson(`http://${host}:${port}/api/state`, timeoutMs)
    out.listening = true
    if (!j || j.app !== 'livelobbi-bridge') { out.kind = 'other'; out.note = `port ${port} answers but it is not a LiveLobbi Bridge (HTTP ${status})`; return out }
    const staging = /staging/.test(String(j.version || ''))
    out.kind = staging ? 'staging' : 'real'
    out.version = String(j.version || '').slice(0, 30)
    out.state = String(j.state || '').slice(0, 20)
    out.testMode = !!j.test; out.pages = +j.games || 0; out.legacyRoom = !!j.cloud
    out.live = !!(j.live && (j.live.on || j.live.live || j.live.active))
    out.linked = !!(j.account && j.account.linked)
    out.tiktok = j.username ? 'set' : 'not set'           // never the @ itself
    if (j.error) out.lastError = scrub(j.error)
    if (j.update) out.update = String(j.update).slice(0, 20)
  } catch (e) {
    out.listening = false
    out.note = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? `port ${port} did not answer within ${timeoutMs} ms` : `nothing answering on port ${port}`
  }
  return out
}
// Can this computer reach a relay address? Only whether it answers, how fast, and the HTTP status; never the reply body.
export async function relay(url, { timeoutMs = 3000 } = {}) {
  if (!url) return { checked: false, note: 'no relay address given' }
  let u; try { u = new URL(url) } catch { return { checked: false, note: 'not a valid address' } }
  if (PROD.test(u.hostname) || /(^|\.)livelobbi\.com$/i.test(u.hostname)) return { checked: false, url: safeUrl(u.href), note: 'production address: not probed (diagnostics never contact production)' }
  const target = safeUrl(u.href), t0 = Date.now()
  const probe = new URL('/realtime/v1/', u.origin)
  try { const r = await fetch(probe, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) }); try { await r.arrayBuffer() } catch {}
    return { checked: true, url: target, reachable: true, status: r.status, ms: Date.now() - t0 } }
  catch (e) { return { checked: true, url: target, reachable: false, ms: Date.now() - t0, error: e && (e.name === 'TimeoutError' ? 'timeout' : (e.cause && e.cause.code) || 'unreachable') } }
}
export function logs({ logFiles = [], logDir, maxFiles = 3, secrets = [] } = {}) {
  let list = [...logFiles]
  if (logDir) { try { list.push(...fs.readdirSync(logDir).filter(f => /\.(log|txt)$/.test(f)).map(f => path.join(logDir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(0, maxFiles)) } catch {} }
  const out = { files: 0, count: 0, recent: [] }
  for (const f of list) {
    let text = ''; try { const st = fs.statSync(f), fd = fs.openSync(f, 'r'), n = Math.min(st.size, 200000), buf = Buffer.alloc(n); fs.readSync(fd, buf, 0, n, st.size - n); fs.closeSync(fd); text = buf.toString('utf8') } catch { continue }
    out.files++; const e = logErrors(text, { secrets, max: 4 }); out.count += e.count
    for (const l of e.recent) out.recent.push(path.basename(f).slice(0, 40) + ': ' + l)
  }
  out.recent = out.recent.slice(-8)
  return out
}

export async function diagnose(o = {}) {
  const secrets = [...(o.secrets || []), o.obs && o.obs.password].filter(Boolean)
  const [b, ob, rl] = await Promise.all([
    bridge({ host: o.host, port: o.port || 8787, timeoutMs: o.timeoutMs || 1500 }),
    o.obs && o.obs.url ? obsStatus({ url: o.obs.url, password: o.obs.password, timeoutMs: o.timeoutMs || 3000, guard: !!o.obsGuard }) : Promise.resolve({ configured: false }),
    relay(o.relayUrl, { timeoutMs: o.timeoutMs || 3000 }),
  ])
  const lg = logs({ logFiles: o.logFiles, logDir: o.logDir, secrets })
  const summary = { at: new Date().toISOString(), host: os.platform(), bridge: b, obs: ob, relay: rl, logs: lg }
  // last line of defence: nothing given as a secret may appear anywhere in the summary
  let txt = JSON.stringify(summary); for (const s of secrets) if (String(s).length >= 4) txt = txt.split(String(s)).join('[secret]')
  return JSON.parse(txt)
}

export function format(s) {
  const L = []
  const b = s.bridge
  L.push('Bridge   ' + (b.kind === 'none' ? 'not running (' + b.note + ')' : b.kind === 'other' ? b.note : `${b.kind === 'real' ? 'REAL' : 'staging'} ${b.version}, ${b.state}${b.live ? ', ON A LIVE' : ''}${b.testMode ? ', test mode' : ''}, ${b.pages} page(s)${b.lastError ? ', last error: ' + b.lastError : ''}`))
  const o = s.obs
  L.push('OBS      ' + (!o.configured ? 'not configured' : !o.ok ? 'error: ' + o.error : `${o.version ? 'OBS ' + o.version.obs : ''}, ${o.streaming ? 'STREAMING' : 'not streaming'}, ${o.recording ? 'RECORDING' : 'not recording'}, CPU ${o.cpu}%, ${o.fps} fps, overlay ${o.overlay && o.overlay.present ? 'found (' + o.overlay.sources.length + ')' : 'not found'}${o.guard ? ', heavy tests ' + (o.guard.safe ? 'OK' : 'NOT SAFE: ' + o.guard.reasons.join('; ')) : ''}`))
  const r = s.relay
  L.push('Relay    ' + (!r.checked ? r.note : r.reachable ? `${r.url} answers (HTTP ${r.status}, ${r.ms} ms)` : `${r.url} unreachable (${r.error})`))
  L.push('Logs     ' + (s.logs.files ? `${s.logs.count} error line(s) in ${s.logs.files} file(s)` : 'no log files read'))
  for (const l of s.logs.recent.slice(-5)) L.push('         ' + l)
  return L.join('\n')
}
