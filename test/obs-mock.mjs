// A local stand-in for OBS Studio's obs-websocket v5 server (rpcVersion 1), for testing scripts/ll/obs.mjs. LOCAL MOCK ONLY:
// nothing here is, or verifies, a real OBS. It follows the documented protocol closely enough to catch client mistakes:
//   - subprotocol obswebsocket.json; Hello (op 0) with or without the authentication challenge and salt
//   - Identify (op 1) checked: rpcVersion 1, the SHA256 authentication string; wrong or missing password closes with 4009
//   - a Request (op 6) before Identify closes with 4007; a second Identify closes with 4008; an unknown op closes with 4006
//   - RequestResponse (op 7) echoes requestType and requestId with requestStatus { result, code, comment }
//   - Events (op 5) only for the categories the client subscribed to
// Switches: password (null = auth off), streaming, recording, reconnecting, cpu, fps, skipped frame counters, hang (request
// types never answered, for timeouts), drop() (kills every connection), down/up (stop listening and start again on the same port).
// Every request that reaches it is recorded, so a test can prove that a refused write never left the client.
import http from 'http'; import crypto from 'crypto'
import { WebSocketServer } from 'ws'
export const CODE = { Success: 100, MissingRequestType: 203, UnknownRequestType: 204, NotReady: 207, MissingRequestField: 300, OutputRunning: 500, OutputNotRunning: 501, ResourceNotFound: 600 }
export async function makeObs(o = {}) {
  const M = {
    password: o.password === undefined ? 'mock-obs-password' : o.password,
    streaming: !!o.streaming, recording: !!o.recording, reconnecting: false,
    cpu: o.cpu ?? 4.2, fps: o.fps ?? 60, renderSkipped: 0, renderTotal: 10000, outputSkipped: 0, outputTotal: 10000, streamSkipped: 0, streamTotal: 0, congestion: 0,
    scenes: o.scenes || ['Main', 'BRB', 'Game'], current: (o.scenes || ['Main'])[0],
    inputs: o.inputs || [
      { inputName: 'Hang On overlay', inputKind: 'browser_source', settings: { url: 'http://localhost:8787/play/hangon/?u=tester' } },
      { inputName: 'Trivia (private link)', inputKind: 'browser_source', settings: { url: 'https://livelobbi.com/play/trivia/?u=tester#k=llk_' + 'Q'.repeat(43) } },
      { inputName: 'Other site', inputKind: 'browser_source', settings: { url: 'https://example.com/widget' } },
      { inputName: 'Mic', inputKind: 'coreaudio_input_capture', settings: {} },
    ],
    hang: new Set(), requests: [], identifies: [], connections: 0, closes: [], sessions: new Set(), port: 0,
  }
  const send = (ws, op, d) => { try { ws.send(JSON.stringify({ op, d })) } catch {} }
  const event = (mask, type, data) => { for (const s of M.sessions) if (s.identified && (s.subs & mask)) send(s.ws, 5, { eventType: type, eventIntent: mask, eventData: data }) }
  M.event = event
  function answer(s, d) {
    const type = d.requestType, id = d.requestId, data = d.requestData || {}
    const res = (code, responseData, comment) => send(s.ws, 7, { requestType: type, requestId: id, requestStatus: { result: code === CODE.Success, code, ...(comment ? { comment } : {}) }, ...(responseData ? { responseData } : {}) })
    if (typeof type !== 'string' || !type) return res(CODE.MissingRequestType, null, 'Your request is missing a requestType')
    if (M.hang.has(type)) return
    switch (type) {
      case 'GetVersion': return res(CODE.Success, { obsVersion: '31.0.0', obsWebSocketVersion: '5.5.4', rpcVersion: 1, availableRequests: ['GetVersion', 'GetStats'], supportedImageFormats: ['png'], platform: 'macos', platformDescription: 'mock' })
      case 'GetStats': return res(CODE.Success, { cpuUsage: M.cpu, memoryUsage: 512.5, availableDiskSpace: 100000, activeFps: M.fps, averageFrameRenderTime: 1.2, renderSkippedFrames: M.renderSkipped, renderTotalFrames: M.renderTotal, outputSkippedFrames: M.outputSkipped, outputTotalFrames: M.outputTotal, webSocketSessionIncomingMessages: 1, webSocketSessionOutgoingMessages: 1 })
      case 'GetStreamStatus': return res(CODE.Success, { outputActive: M.streaming, outputReconnecting: M.reconnecting, outputTimecode: '00:00:00.000', outputDuration: 0, outputCongestion: M.congestion, outputBytes: 0, outputSkippedFrames: M.streamSkipped, outputTotalFrames: M.streamTotal })
      case 'GetRecordStatus': return res(CODE.Success, { outputActive: M.recording, outputPaused: false, outputTimecode: '00:00:00.000', outputDuration: 0, outputBytes: 0 })
      case 'GetSceneList': return res(CODE.Success, { currentProgramSceneName: M.current, currentPreviewSceneName: null, scenes: M.scenes.map((n, i) => ({ sceneIndex: M.scenes.length - 1 - i, sceneName: n, sceneUuid: 'uuid-' + i })) })
      case 'GetCurrentProgramScene': return res(CODE.Success, { currentProgramSceneName: M.current, sceneName: M.current })
      case 'GetInputList': return res(CODE.Success, { inputs: M.inputs.map((x, i) => ({ inputName: x.inputName, inputKind: x.inputKind, unversionedInputKind: x.inputKind, inputUuid: 'in-' + i })) })
      case 'GetInputSettings': { const x = M.inputs.find(i => i.inputName === data.inputName); if (!data.inputName) return res(CODE.MissingRequestField, null, 'Your request is missing the inputName field'); if (!x) return res(CODE.ResourceNotFound, null, 'No source was found by the name of `' + data.inputName + '`.'); return res(CODE.Success, { inputSettings: x.settings, inputKind: x.inputKind }) }
      case 'SetCurrentProgramScene': { if (!M.scenes.includes(data.sceneName)) return res(CODE.ResourceNotFound, null, 'No scene was found'); M.current = data.sceneName; res(CODE.Success); return event(4, 'CurrentProgramSceneChanged', { sceneName: M.current }) }
      case 'StartStream': if (M.streaming) return res(CODE.OutputRunning); M.streaming = true; res(CODE.Success); return event(64, 'StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' })
      case 'StopStream': if (!M.streaming) return res(CODE.OutputNotRunning); M.streaming = false; res(CODE.Success); return event(64, 'StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' })
      case 'StartRecord': M.recording = true; return res(CODE.Success)
      case 'StopRecord': M.recording = false; return res(CODE.Success)
      default: return res(CODE.UnknownRequestType, null, 'Your request type is not valid.')
    }
  }
  const srv = http.createServer((q, r) => { r.writeHead(404); r.end() })
  const wss = new WebSocketServer({ server: srv, handleProtocols: p => p.has('obswebsocket.json') ? 'obswebsocket.json' : (p.has('obswebsocket.msgpack') ? false : false) })
  wss.on('connection', ws => {
    M.connections++
    const s = { ws, identified: false, subs: 0 }; M.sessions.add(s)
    const auth = M.password ? { challenge: crypto.randomBytes(32).toString('base64'), salt: crypto.randomBytes(32).toString('base64') } : null
    ws.on('close', code => { M.sessions.delete(s); M.closes.push(code) })
    send(ws, 0, { obsWebSocketVersion: '5.5.4', rpcVersion: 1, ...(auth ? { authentication: auth } : {}) })
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw) } catch { return ws.close(4002, 'decode') }
      if (!m || typeof m.op !== 'number') return ws.close(4003, 'op')
      const d = m.d || {}
      if (m.op === 1) {
        if (s.identified) return ws.close(4008, 'already identified')
        M.identifies.push({ rpcVersion: d.rpcVersion, hasAuth: typeof d.authentication === 'string', subs: d.eventSubscriptions })
        if (d.rpcVersion !== 1) return ws.close(4010, 'rpc')
        if (auth) {
          const secret = crypto.createHash('sha256').update(M.password + auth.salt).digest('base64')
          const want = crypto.createHash('sha256').update(secret + auth.challenge).digest('base64')
          if (d.authentication !== want) return ws.close(4009, 'Authentication failed.')
        }
        s.identified = true; s.subs = Number.isInteger(d.eventSubscriptions) ? d.eventSubscriptions : 2047
        return send(ws, 2, { negotiatedRpcVersion: 1 })
      }
      if (!s.identified) return ws.close(4007, 'not identified')
      if (m.op === 3) { if (Number.isInteger(d.eventSubscriptions)) s.subs = d.eventSubscriptions; return send(ws, 2, { negotiatedRpcVersion: 1 }) }
      if (m.op === 6) { M.requests.push(d.requestType); return answer(s, d) }
      if (m.op === 8) { M.requests.push('batch:' + (d.requests || []).map(r => r.requestType).join(',')); return send(ws, 9, { requestId: d.requestId, results: [] }) }
      return ws.close(4006, 'unknown op')
    })
  })
  const listen = port => new Promise((res, rej) => { srv.once('error', rej); srv.listen(port, '127.0.0.1', () => { srv.off('error', rej); res() }) })
  await listen(o.port || 0); M.port = srv.address().port
  M.url = 'ws://127.0.0.1:' + M.port
  M.drop = () => { for (const c of wss.clients) c.terminate() }
  M.down = () => new Promise(r => { for (const c of wss.clients) c.terminate(); srv.close(() => r()) })
  M.up = () => listen(M.port)
  M.close = () => new Promise(r => { for (const c of wss.clients) c.terminate(); wss.close(); srv.close(() => r()); setTimeout(r, 300) })
  return M
}
