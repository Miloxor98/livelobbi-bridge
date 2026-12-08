// A small obs-websocket v5 client for `ll obs status` and the test runner's resource guard. Uses only the `ws` package.
// READ-ONLY BY DEFAULT. A stream that is on air must never be closed, restarted or changed by anything here:
//   - only the requests in READ (plain reads) are sent unless a call passes { allowWrite: true } AND the connection was
//     opened with allowWrite: true;
//   - even then, right before every write the client asks OBS itself whether the stream or the recording is running (or
//     reconnecting) and refuses if it is, or if it cannot tell;
//   - requests that start or stop a stream or a recording are refused always (NEVER), whatever the flags;
//   - request batches are not supported at all (a batch could hide a write).
// The password stays inside the connection's closure: it is never put on a returned object, in an error, or in a log line.
// Protocol: https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md (rpcVersion 1).
import crypto from 'crypto'
import WebSocket from 'ws'

export const OP = { Hello: 0, Identify: 1, Identified: 2, Reidentify: 3, Event: 5, Request: 6, RequestResponse: 7, RequestBatch: 8, RequestBatchResponse: 9 }
export const SUB = { General: 1, Config: 2, Scenes: 4, Inputs: 8, Transitions: 16, Filters: 32, Outputs: 64, SceneItems: 128, MediaInputs: 256, Vendors: 512, Ui: 1024, All: 2047 }
export const CLOSE = { 4000: 'unknown reason', 4002: 'message decode error', 4003: 'missing data field', 4004: 'invalid data field type', 4005: 'invalid data field value', 4006: 'unknown op code', 4007: 'not identified', 4008: 'already identified', 4009: 'authentication failed', 4010: 'unsupported rpc version', 4011: 'session invalidated', 4012: 'unsupported feature' }
// plain reads: nothing in OBS changes when these are answered
export const READ = new Set(['GetVersion', 'GetStats', 'GetStreamStatus', 'GetRecordStatus', 'GetSceneList', 'GetInputList', 'GetInputSettings', 'GetCurrentProgramScene', 'GetVirtualCamStatus', 'GetReplayBufferStatus', 'GetOutputList', 'GetProfileList', 'GetSceneCollectionList', 'GetStudioModeEnabled'])
// never sent, whatever the flags: these put a stream or a recording on or off the air
export const NEVER = new Set(['StartStream', 'StopStream', 'ToggleStream', 'StartRecord', 'StopRecord', 'ToggleRecord', 'PauseRecord', 'ResumeRecord', 'ToggleRecordPause', 'StartOutput', 'StopOutput', 'ToggleOutput', 'SendStreamCaption', 'SetStreamServiceSettings', 'StartReplayBuffer', 'StopReplayBuffer', 'ToggleReplayBuffer', 'SetCurrentProfile', 'SetCurrentSceneCollection', 'CreateProfile', 'RemoveProfile', 'CreateSceneCollection'])

export class ObsError extends Error {
  constructor(code, message, extra) { super(message); this.name = 'ObsError'; this.code = code; if (extra) Object.assign(this, extra) }
}
// what an error or summary may say about the address: scheme, host and port, never a user, password, path or query
export const safeUrl = u => { try { const x = new URL(String(u)); return x.protocol + '//' + x.hostname + (x.port ? ':' + x.port : '') } catch { return 'ws://(invalid address)' } }
export const authString = (password, salt, challenge) => {
  const secret = crypto.createHash('sha256').update(String(password) + salt).digest('base64')
  return crypto.createHash('sha256').update(secret + challenge).digest('base64')
}

// connect({ url, password, allowWrite, timeoutMs, connectTimeoutMs, events, reconnect })
//   events: bit mask of SUB (default General | Scenes | Outputs, none of the high-volume ones)
//   reconnect: false (default) or { retries = 5, minMs = 500, maxMs = 10000 }: after an unexpected drop the client opens a
//   new connection with growing waits (doubling, capped), never in a tight loop.
export async function connect(opts = {}) {
  const url = opts.url || 'ws://127.0.0.1:4455', where = safeUrl(url)
  let password = typeof opts.password === 'string' ? opts.password : ''
  const allowWriteConn = opts.allowWrite === true
  const timeoutMs = opts.timeoutMs || 5000, connectTimeoutMs = opts.connectTimeoutMs || 5000
  const events = Number.isInteger(opts.events) ? opts.events : (SUB.General | SUB.Scenes | SUB.Outputs)
  const rc = opts.reconnect ? { retries: 5, minMs: 500, maxMs: 10000, ...(typeof opts.reconnect === 'object' ? opts.reconnect : {}) } : null
  const listeners = new Map(), pending = new Map()
  let ws = null, identified = false, closedByUs = false, n = 0, info = { rpcVersion: 0, authRequired: false }, reconnecting = null, attempts = 0
  const emit = (type, data) => { for (const f of [...(listeners.get(type) || []), ...(listeners.get('*') || [])]) { try { f(data, type) } catch {} } }
  const failAll = err => { for (const [, p] of pending) { clearTimeout(p.t); p.reject(err) } pending.clear() }

  function open() {
    return new Promise((resolve, reject) => {
      let settled = false
      const done = (err) => { if (settled) return; settled = true; clearTimeout(t); if (err) { try { sock.terminate() } catch {} reject(err) } else resolve() }
      const t = setTimeout(() => done(new ObsError('timeout', `OBS at ${where} did not finish the handshake within ${connectTimeoutMs} ms`)), connectTimeoutMs)
      let sock
      try { sock = new WebSocket(url, 'obswebsocket.json', { handshakeTimeout: connectTimeoutMs }) } catch (e) { return done(new ObsError('connect', `Could not open ${where}: ${e && e.code ? e.code : 'bad address'}`)) }
      ws = sock
      sock.on('error', e => done(new ObsError('connect', `Could not reach OBS at ${where}${e && e.code ? ' (' + e.code + ')' : ''}`)))
      sock.on('message', raw => {
        let m; try { m = JSON.parse(raw) } catch { return }
        if (!m || typeof m !== 'object') return
        const d = m.d || {}
        if (m.op === OP.Hello) {
          info = { rpcVersion: d.rpcVersion, obsWebSocketVersion: d.obsWebSocketVersion, authRequired: !!d.authentication }
          const id = { rpcVersion: 1, eventSubscriptions: events }
          if (d.authentication) {
            if (!password) return done(new ObsError('auth', `OBS at ${where} needs a password and none was given`))
            id.authentication = authString(password, d.authentication.salt, d.authentication.challenge)
          }
          try { sock.send(JSON.stringify({ op: OP.Identify, d: id })) } catch {}
        } else if (m.op === OP.Identified) { identified = true; attempts = 0; done() }
        else if (m.op === OP.RequestResponse) {
          const p = pending.get(d.requestId); if (!p) return
          pending.delete(d.requestId); clearTimeout(p.t)
          const st = d.requestStatus || {}
          if (st.result) p.resolve(d.responseData || {})
          else p.reject(new ObsError('request', `${d.requestType} refused by OBS (code ${st.code}${st.comment ? ': ' + String(st.comment).slice(0, 120) : ''})`, { status: st.code }))
        } else if (m.op === OP.Event) emit(d.eventType, d.eventData || {})
      })
      sock.on('close', (code) => {
        const was = identified; identified = false
        if (!settled) return done(new ObsError(code === 4009 ? 'auth' : 'closed', code === 4009 ? `OBS at ${where} refused the password` : `OBS at ${where} closed the connection during the handshake (${code}${CLOSE[code] ? ' ' + CLOSE[code] : ''})`, { closeCode: code }))
        if (ws !== sock) return
        failAll(new ObsError('closed', `Connection to OBS at ${where} was lost (${code})`, { closeCode: code }))
        emit('ConnectionClosed', { code, byUs: closedByUs })
        if (was && !closedByUs && rc) startReconnect()
      })
    })
  }
  function startReconnect() {
    if (reconnecting) return reconnecting
    reconnecting = (async () => {
      while (!closedByUs && attempts < rc.retries) {
        const wait = Math.min(rc.maxMs, rc.minMs * 2 ** attempts); attempts++
        emit('Reconnecting', { attempt: attempts, waitMs: wait })
        await new Promise(r => setTimeout(r, wait))
        if (closedByUs) break
        try { await open(); emit('Reconnected', { attempt: attempts }); reconnecting = null; return true } catch (e) { if (e.code === 'auth') break }
      }
      reconnecting = null; if (!closedByUs) emit('ReconnectFailed', { attempts })
      return false
    })()
    return reconnecting
  }
  function raw(type, data) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== 1 || !identified) return reject(new ObsError('closed', `Not connected to OBS at ${where}`))
      const requestId = 'll-' + (++n) + '-' + crypto.randomBytes(3).toString('hex')
      const t = setTimeout(() => { pending.delete(requestId); reject(new ObsError('timeout', `${type}: no answer from OBS within ${timeoutMs} ms`)) }, timeoutMs)
      pending.set(requestId, { resolve, reject, t })
      try { ws.send(JSON.stringify({ op: OP.Request, d: { requestType: type, requestId, ...(data ? { requestData: data } : {}) } })) } catch { clearTimeout(t); pending.delete(requestId); reject(new ObsError('closed', `Could not send to OBS at ${where}`)) }
    })
  }
  // Is OBS on air right now? Asked fresh each time; anything unclear counts as live.
  async function liveState() {
    const [s, r] = await Promise.all([raw('GetStreamStatus').catch(() => null), raw('GetRecordStatus').catch(() => null)])
    if (!s || !r) return { live: true, why: 'could not confirm that the stream and the recording are off' }
    if (s.outputActive || s.outputReconnecting) return { live: true, why: 'the stream is on air' + (s.outputReconnecting ? ' (reconnecting)' : '') }
    if (r.outputActive) return { live: true, why: 'a recording is running' }
    return { live: false, why: '' }
  }
  async function request(type, data, o = {}) {
    if (typeof type !== 'string' || !/^[A-Za-z]{2,64}$/.test(type)) throw new ObsError('refused', 'Not a request name')
    if (READ.has(type)) return raw(type, data)
    if (NEVER.has(type)) throw new ObsError('refused', `${type} is never sent by this tool (it would start or stop a stream or a recording)`)
    if (!(o.allowWrite === true && allowWriteConn)) throw new ObsError('refused', `${type} changes OBS; this connection is read-only`)
    const l = await liveState()
    if (l.live) throw new ObsError('live', `${type} refused: ${l.why}`)
    return raw(type, data)
  }
  await open()
  password = rc ? password : ''   // kept (in this closure only) when a reconnect may need it
  const api = {
    get url() { return where },
    get connected() { return !!ws && ws.readyState === 1 && identified },
    get readOnly() { return !allowWriteConn },
    get server() { return { rpcVersion: info.rpcVersion, obsWebSocketVersion: info.obsWebSocketVersion, authRequired: info.authRequired } },
    request,
    liveState,
    on(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); return () => listeners.get(type).delete(fn) },
    batch() { return Promise.reject(new ObsError('refused', 'Request batches are not supported (read-only client)')) },
    status: o => status(api, o),
    resourceGuard: o => resourceGuard(api, o),
    reconnect: () => rc ? startReconnect() : Promise.resolve(false),
    close() { closedByUs = true; password = ''; failAll(new ObsError('closed', 'Connection closed')); return new Promise(r => { if (!ws || ws.readyState === 3) return r(); ws.once('close', () => r()); try { ws.close(1000) } catch { r() } const k = setTimeout(() => { try { ws.terminate() } catch {} r() }, 1000); if (k.unref) k.unref() }) },
    toJSON() { return { url: where, connected: api.connected, readOnly: api.readOnly } },
  }
  return api
}

// Where a browser source points, without its address: LiveLobbi on this computer, on the site, or something else.
// A private link carries its key after #; only the fact that it has one is reported.
export function overlayTarget(u) {
  let x; try { x = new URL(String(u)) } catch { return null }
  const host = x.hostname.toLowerCase(), port = x.port || (x.protocol === 'https:' ? '443' : '80')
  const page = x.pathname.replace(/[^A-Za-z0-9/_.-]/g, '').slice(0, 60)
  const hasKey = /(^|[#&])k=llk_/.test(x.hash.slice(1)) || /llk_/.test(x.search)
  if ((host === 'localhost' || host === '127.0.0.1') && port === '8787') return { target: 'bridge', page, hasKey }
  if (host === 'livelobbi.com' || host.endsWith('.livelobbi.com')) return { target: 'site', page, hasKey }
  return null
}

// One summary that is safe to print: no password, no stream key, no source address.
export async function status(c, { inputs = true } = {}) {
  const out = { ok: true, url: c.url, readOnly: c.readOnly }
  const [v, st, s, r, sc, il] = await Promise.all(['GetVersion', 'GetStats', 'GetStreamStatus', 'GetRecordStatus', 'GetSceneList', inputs ? 'GetInputList' : null].map(t => t ? c.request(t).catch(e => ({ _err: e.code || 'error' })) : null))
  const bad = [v, st, s, r, sc].filter(x => x && x._err)
  if (bad.length) out.partial = true
  out.version = v && !v._err ? { obs: v.obsVersion, websocket: v.obsWebSocketVersion, rpc: v.rpcVersion, platform: v.platform } : null
  out.streaming = s && !s._err ? !!s.outputActive : null
  out.reconnecting = s && !s._err ? !!s.outputReconnecting : null
  out.recording = r && !r._err ? !!r.outputActive : null
  if (st && !st._err) {
    out.cpu = Math.round((+st.cpuUsage || 0) * 10) / 10
    out.memoryMB = Math.round(+st.memoryUsage || 0)
    out.fps = Math.round((+st.activeFps || 0) * 10) / 10
    out.renderSkipped = +st.renderSkippedFrames || 0; out.renderTotal = +st.renderTotalFrames || 0
    out.outputSkipped = +st.outputSkippedFrames || 0; out.outputTotal = +st.outputTotalFrames || 0
  }
  if (s && !s._err) { out.streamSkipped = +s.outputSkippedFrames || 0; out.streamTotal = +s.outputTotalFrames || 0; out.congestion = +s.outputCongestion || 0 }
  if (sc && !sc._err) { out.scenes = (sc.scenes || []).map(x => String(x.sceneName).slice(0, 60)); out.currentScene = sc.currentProgramSceneName ? String(sc.currentProgramSceneName).slice(0, 60) : null }
  out.overlay = { checked: false, present: false, sources: [] }
  if (il && !il._err) {
    out.overlay.checked = true
    const browsers = (il.inputs || []).filter(i => /^browser_source/.test(i.inputKind || i.unversionedInputKind || '')).slice(0, 40)
    for (const b of browsers) {
      const set = await c.request('GetInputSettings', { inputName: b.inputName }).catch(() => null)
      const t = set && set.inputSettings && !set.inputSettings.is_local_file ? overlayTarget(set.inputSettings.url) : null
      if (t) out.overlay.sources.push({ name: String(b.inputName).slice(0, 60), ...t })
    }
    out.overlay.present = out.overlay.sources.length > 0
  }
  return out
}

// Is it safe to run heavy tests on this computer right now? Pure decision, so it can be tested on its own.
export const GUARD_LIMITS = { cpu: 60, skippedRise: 0, congestion: 0.2, fpsDropPct: 25 }
export function judge(a, b, limits = {}) {
  const L = { ...GUARD_LIMITS, ...limits }, reasons = []
  if (!a) return { safe: false, reasons: ['OBS did not answer: cannot tell, so not safe'] }
  const last = b || a
  if (last.streaming || a.streaming) reasons.push('OBS is streaming')
  if (last.reconnecting) reasons.push('the OBS stream is reconnecting')
  if (last.recording || a.recording) reasons.push('OBS is recording')
  if (last.streaming === null || last.recording === null) reasons.push('could not read whether OBS is streaming or recording')
  if (typeof last.cpu === 'number' && last.cpu > L.cpu) reasons.push(`OBS CPU at ${last.cpu}% (limit ${L.cpu}%)`)
  if (typeof last.congestion === 'number' && last.congestion > L.congestion) reasons.push('the stream output is congested')
  if (b) {
    for (const [k, label] of [['renderSkipped', 'render'], ['outputSkipped', 'encoder'], ['streamSkipped', 'stream']]) {
      const d = (b[k] || 0) - (a[k] || 0)
      if (d > L.skippedRise) reasons.push(`OBS ${label} dropped frames rising (+${d})`)
    }
    if (a.fps > 0 && b.fps >= 0 && (a.fps - b.fps) / a.fps * 100 > L.fpsDropPct) reasons.push(`OBS frame rate falling (${a.fps} to ${b.fps})`)
  }
  return { safe: reasons.length === 0, reasons }
}
export async function resourceGuard(c, { intervalMs = 1000, limits } = {}) {
  const take = () => status(c, { inputs: false }).catch(() => null)
  const a = await take(); if (!a || a.partial) return { ...judge(null), sample: null }
  await new Promise(r => setTimeout(r, intervalMs))
  const b = await take(); if (!b || b.partial) return { ...judge(null), sample: null }
  const j = judge(a, b, limits)
  return { ...j, sample: { cpu: b.cpu, fps: b.fps, streaming: b.streaming, recording: b.recording, renderSkipped: b.renderSkipped, outputSkipped: b.outputSkipped, streamSkipped: b.streamSkipped } }
}

// For `ll obs status`: connect, summarise, close. Never throws; the answer is always safe to print.
export async function obsStatus({ url = process.env.LL_OBS_URL, password, timeoutMs = 4000, guard = false } = {}) {
  if (!url) return { ok: false, configured: false, error: 'OBS is not configured (set LL_OBS_URL, e.g. ws://127.0.0.1:4455)' }
  let c
  try {
    c = await connect({ url, password, timeoutMs, connectTimeoutMs: timeoutMs })
    const s = await status(c)
    if (guard) s.guard = await resourceGuard(c, { intervalMs: 1000 })
    return { configured: true, ...s }
  } catch (e) { return { ok: false, configured: true, url: safeUrl(url), error: String(e && e.message || e), code: e && e.code || 'error' } }
  finally { if (c) await c.close() }
}
