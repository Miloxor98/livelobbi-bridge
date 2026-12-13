// Lobbi Moments from OBS: asks OBS (obs-websocket v5, built into OBS 28 and later) to save its replay buffer, and reports
// where the file went. OBS does the recording, so the clip is the creator's own program output at their own quality.
// This client can send exactly the requests in ALLOW and nothing else: it cannot start or stop a stream or a recording,
// switch scenes or change any setting. StartReplayBuffer is only ever sent from the creator's own button press.
// The password is kept inside this module: it is never returned, logged or put in an error.
import crypto from 'crypto'
import WebSocket from 'ws'

export const ALLOW = new Set(['GetReplayBufferStatus', 'SaveReplayBuffer', 'GetLastReplayBufferReplay', 'StartReplayBuffer'])
export const okHost = h => typeof h === 'string' && /^[A-Za-z0-9.\-]{1,253}$/.test(h)
const auth = (password, salt, challenge) => crypto.createHash('sha256').update(crypto.createHash('sha256').update(password + salt).digest('base64') + challenge).digest('base64')

// state: off | connecting | ready (buffer running) | nobuffer (connected, replay buffer not running) | auth | unreachable
export function makeObsReplay({ onState = () => {}, retryMs = 10000, timeoutMs = 5000 } = {}) {
  let cfg = { host: '127.0.0.1', port: 4455 }, password = '', want = false, ws = null, identified = false, n = 0, retryT = null
  let st = { state: 'off', msg: '' }
  const pending = new Map(), savedWaiters = []
  const set = (state, msg = '') => { if (st.state === state && st.msg === msg) return; st = { state, msg }; try { onState({ ...st }) } catch {} }
  const failAll = why => { for (const [, p] of pending) { clearTimeout(p.t); p.reject(new Error(why)) } pending.clear() }
  function request(type, data) {
    return new Promise((resolve, reject) => {
      if (!ALLOW.has(type)) return reject(new Error('not allowed'))
      if (!ws || !identified || ws.readyState !== 1) return reject(new Error('OBS is not connected'))
      const id = 'll' + (++n), t = setTimeout(() => { pending.delete(id); reject(new Error('OBS did not answer')) }, timeoutMs)
      pending.set(id, { resolve, reject, t })
      ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId: id, ...(data ? { requestData: data } : {}) } }))
    })
  }
  async function refresh() { try { const r = await request('GetReplayBufferStatus'); set(r.outputActive ? 'ready' : 'nobuffer', r.outputActive ? '' : 'The replay buffer is not running in OBS.') } catch {} }
  function open() {
    clearTimeout(retryT); if (!want) return
    if (ws) { try { ws.removeAllListeners(); ws.terminate() } catch {} ws = null }
    identified = false; if (st.state === 'off') set('connecting')
    let sock
    try { sock = new WebSocket(`ws://${cfg.host}:${cfg.port}`, 'obswebsocket.json', { handshakeTimeout: timeoutMs }) } catch { set('unreachable', 'That address does not look right.'); return }
    ws = sock
    const again = () => { if (ws !== sock) return; identified = false; failAll('OBS went away'); if (want) { clearTimeout(retryT); retryT = setTimeout(open, retryMs) } }
    sock.on('error', () => { if (ws === sock && st.state !== 'auth') set('unreachable', 'OBS was not found. Open OBS and turn on its WebSocket server (Tools, WebSocket Server Settings).') })
    sock.on('close', code => { if (ws !== sock) return; if (code === 4009) { set('auth', 'OBS did not accept the password.'); identified = false; failAll('auth'); return } if (st.state === 'auth') { identified = false; return } if (st.state !== 'unreachable' && want) set('unreachable', 'OBS closed the connection. Trying again.'); again() })
    sock.on('message', raw => {
      let m; try { m = JSON.parse(raw) } catch { return }
      const d = (m && m.d) || {}
      if (m.op === 0) {   // Hello
        const id = { rpcVersion: 1, eventSubscriptions: 64 }   // Outputs only
        if (d.authentication) { if (!password) { set('auth', 'OBS asks for a password. Copy it from Tools, WebSocket Server Settings, Show Connect Info.'); try { sock.close() } catch {} return } id.authentication = auth(password, d.authentication.salt, d.authentication.challenge) }
        sock.send(JSON.stringify({ op: 1, d: id }))
      } else if (m.op === 2) { identified = true; refresh() }
      else if (m.op === 7) { const p = pending.get(d.requestId); if (!p) return; pending.delete(d.requestId); clearTimeout(p.t); const s = d.requestStatus || {}; if (s.result) p.resolve(d.responseData || {}); else p.reject(Object.assign(new Error(s.comment || 'OBS said no'), { code: s.code })) }
      else if (m.op === 5) {
        if (d.eventType === 'ReplayBufferStateChanged') { const e = d.eventData || {}; if (e.outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED' || e.outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED') set(e.outputActive ? 'ready' : 'nobuffer', e.outputActive ? '' : 'The replay buffer is not running in OBS.') }
        else if (d.eventType === 'ReplayBufferSaved') { const p = (d.eventData || {}).savedReplayPath; for (const w of savedWaiters.splice(0)) w(p) }
      }
    })
  }
  // save the replay buffer; resolves { path, at } where `at` is when OBS was asked (the replay ends about then)
  async function save() {
    if (st.state !== 'ready') throw new Error(st.msg || 'OBS is not ready')
    const at = Date.now()
    const saved = new Promise(res => { const w = p => { clearTimeout(t); res(p) }; const t = setTimeout(() => { const i = savedWaiters.indexOf(w); if (i >= 0) savedWaiters.splice(i, 1); res('') }, 8000); savedWaiters.push(w) })
    await request('SaveReplayBuffer')
    let p = await saved
    if (!p) { try { p = (await request('GetLastReplayBufferReplay')).savedReplayPath || '' } catch {} }
    if (!p) throw new Error('OBS did not say where it saved the replay')
    return { path: p, at }
  }
  return {
    // password: undefined keeps the one already set; '' clears it
    configure(o = {}) { let ch = false; if (okHost(o.host) && o.host !== cfg.host) { cfg.host = o.host; ch = true } const pt = +o.port; if (Number.isInteger(pt) && pt > 0 && pt < 65536 && pt !== cfg.port) { cfg.port = pt; ch = true } if (typeof o.password === 'string' && o.password.length <= 200 && o.password !== password) { password = o.password; ch = true } if (ch && want) { set('connecting'); open() } },
    start() { if (want) return; want = true; set('connecting'); open() },
    stop() { want = false; clearTimeout(retryT); failAll('stopped'); if (ws) { try { ws.removeAllListeners(); ws.close() } catch {} ws = null } identified = false; set('off') },
    retry() { if (want) { set('connecting'); open() } },
    async startBuffer() { await request('StartReplayBuffer'); setTimeout(refresh, 600) },   // the creator's own button only
    save, state: () => ({ ...st }), info: () => ({ host: cfg.host, port: cfg.port, hasPass: !!password }), ready: () => st.state === 'ready'
  }
}
