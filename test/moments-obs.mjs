// Lobbi Moments from OBS: the Bridge asks a (pretend) OBS to save its replay buffer and cuts the moment out of that file.
// Checks the password handshake, the states a creator sees, that only the allowed requests can be sent, that the
// password never reaches a page, and that a button moment and a gift-window moment come out at about the right length.
import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto'; import http from 'http'; import { execFileSync } from 'child_process'
import { WebSocketServer } from 'ws'
import { makeMoments } from '../moments.mjs'
import { makeObsReplay, ALLOW, okHost } from '../obs-replay.mjs'
import { tally } from './tally.mjs'
import { createRequire } from 'module'
const FF = createRequire(import.meta.url)('ffmpeg-static')
const T = tally('moments-obs'), ok = T.ok, wait = ms => new Promise(r => setTimeout(r, ms))
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mobs-')), PASS = 'correct horse'
// a 40 second "replay" the pretend OBS hands back
const REPLAY = path.join(TMP, 'Replay 2026-12-09.mkv')
execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '40', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-c:a', 'aac', REPLAY])
const M = { buffer: false, requests: [], saved: 0, eventOnSave: true }
const wss = new WebSocketServer({ port: 0 }); const PORT = wss.address().port
wss.on('connection', ws => {
  const salt = 'salt' + Math.random(), challenge = 'ch' + Math.random(); let idd = false
  const tx = (op, d) => ws.send(JSON.stringify({ op, d }))
  tx(0, { obsWebSocketVersion: '5.5.4', rpcVersion: 1, authentication: { salt, challenge } })
  ws.on('message', raw => {
    const m = JSON.parse(raw), d = m.d || {}
    if (m.op === 1) { const want = crypto.createHash('sha256').update(crypto.createHash('sha256').update(PASS + salt).digest('base64') + challenge).digest('base64'); if (d.authentication !== want) return ws.close(4009, 'Authentication failed'); idd = true; return tx(2, { negotiatedRpcVersion: 1 }) }
    if (m.op !== 6 || !idd) return
    M.requests.push(d.requestType)
    const res = (okk, data, comment) => tx(7, { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: okk, code: okk ? 100 : 501, ...(comment ? { comment } : {}) }, ...(data ? { responseData: data } : {}) })
    if (d.requestType === 'GetReplayBufferStatus') return res(true, { outputActive: M.buffer })
    if (d.requestType === 'StartReplayBuffer') { M.buffer = true; res(true); return tx(5, { eventType: 'ReplayBufferStateChanged', eventIntent: 64, eventData: { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' } }) }
    if (d.requestType === 'SaveReplayBuffer') { if (!M.buffer) return res(false, null, 'Replay buffer is not active'); M.saved++; res(true); if (M.eventOnSave) setTimeout(() => tx(5, { eventType: 'ReplayBufferSaved', eventIntent: 64, eventData: { savedReplayPath: REPLAY } }), 150); return }
    if (d.requestType === 'GetLastReplayBufferReplay') return res(true, { savedReplayPath: REPLAY })
    res(false, null, 'unexpected')
  })
})
const dur = f => { try { execFileSync(FF, ['-i', f], { stdio: 'pipe' }) } catch (e) { const m = String(e.stderr).match(/Duration: (\d+):(\d+):([\d.]+)/); if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3] } return 0 }

// --- the client on its own ---
ok(ALLOW.size === 4 && !ALLOW.has('StartStream') && !ALLOW.has('StopStream') && !ALLOW.has('StartRecord') && !ALLOW.has('StopRecord') && !ALLOW.has('SetCurrentProgramScene'), 'only four requests can ever be sent; none touches the stream, the recording or scenes')
ok(okHost('127.0.0.1') && okHost('stream-pc.local') && !okHost('a b') && !okHost('x/y') && !okHost('h@evil') && !okHost(''), 'the address is checked')
const states = []
const O = makeObsReplay({ onState: s => states.push(s.state), retryMs: 400, timeoutMs: 1500 })
O.configure({ host: '127.0.0.1', port: PORT }); O.start(); await wait(600)
ok(O.state().state === 'auth' && !O.ready(), 'no password: the creator is told OBS asks for one')
O.configure({ password: 'wrong' }); await wait(700)
ok(O.state().state === 'auth', 'a wrong password is reported as a wrong password')
O.configure({ password: PASS }); await wait(700)
ok(O.state().state === 'nobuffer' && !O.ready(), 'connected, replay buffer off: says so and is not ready')
let threw = ''; try { await O.save() } catch (e) { threw = e.message }
ok(threw && M.saved === 0, 'nothing is saved while the replay buffer is off')
await O.startBuffer(); await wait(300)
ok(O.state().state === 'ready' && O.ready(), "the creator's own button turns the buffer on, and it becomes ready")
const sv = await O.save(); ok(sv.path === REPLAY && Math.abs(sv.at - Date.now()) < 2000, 'a save reports where OBS put the file')
M.eventOnSave = false; const sv2 = await Promise.race([O.save(), wait(10000).then(() => null)]); M.eventOnSave = true
ok(sv2 && sv2.path === REPLAY, 'if OBS sends no saved event, the last replay is asked for instead')
ok(!JSON.stringify(O.info()).includes(PASS) && !JSON.stringify(O.state()).includes(PASS) && O.info().hasPass === true, 'the password is never in what the client reports')
O.stop(); ok(O.state().state === 'off', 'stops cleanly')
ok(M.requests.every(r => ALLOW.has(r)), 'the pretend OBS only ever received allowed requests (' + [...new Set(M.requests)].join(', ') + ')')

// --- through Moments ---
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mo2-')), got = []
const MO = makeMoments({ HOME, send: e => got.push(e), segSec: 1 })
ok(!MO.recording() && MO.obs.state().state === 'off', 'off by default: OBS is not contacted')
const srv = http.createServer((req, res) => { if (!MO.route(new URL(req.url, 'http://x'), req, res, {})) { res.writeHead(404); res.end() } }); await new Promise(r => srv.listen(0, '127.0.0.1', r))
const B = 'http://127.0.0.1:' + srv.address().port
const post = (p, j) => fetch(B + p, { method: 'POST', body: JSON.stringify(j) }).then(r => r.json()), get = () => fetch(B + '/api/moments').then(r => r.json())
M.buffer = false
const c1 = await post('/api/moments/config', { on: true, src: 'obs', obs: { host: '127.0.0.1', port: PORT, password: PASS } }); await wait(900)
let g = await get()
ok(g.obs.state === 'nobuffer' && g.recording === false && g.obs.hasPass === true, 'Moments on with OBS: connected, waiting for the replay buffer')
ok(!JSON.stringify(g).includes(PASS) && !JSON.stringify(c1).includes(PASS) && !JSON.stringify(got).includes(PASS), 'the password is not in any answer or event')
const of = path.join(HOME, 'moments', 'obs.json'); ok(JSON.parse(fs.readFileSync(of, 'utf8')).password === PASS && (process.platform === 'win32' || (fs.statSync(of).mode & 0o077) === 0), 'it is kept in its own file on this computer, readable only by the creator')
ok(!fs.readFileSync(path.join(HOME, 'moments', 'moments.json'), 'utf8').includes(PASS), 'and not in the Moments settings file')
const no = await post('/api/moments/clip', { label: 'Too early' }); ok(no.ok === false && /replay buffer/i.test(no.why), 'a moment asked for too early explains why: ' + no.why)
ok((await post('/api/moments/obs', { do: 'startBuffer' })).ok === true, 'turn the replay buffer on from the app'); await wait(900)
g = await get(); ok(g.obs.state === 'ready' && g.recording === true, 'ready')
const before = fs.statSync(REPLAY).size
const a = await post('/api/moments/clip', { label: 'Button moment', sec: 10 })
const af = a.item && path.join(HOME, 'moments', Buffer.from(a.item.id, 'base64url').toString())
const ad = af ? dur(af) : 0
ok(a.ok && fs.existsSync(af) && ad >= 8 && ad <= 13, 'a button moment is the last 10 seconds of the replay (' + ad.toFixed(1) + 's)')
ok(fs.existsSync(REPLAY) && fs.statSync(REPLAY).size === before, "OBS's own replay file is left untouched")
// a gift window: opens 3s before the first big gift, stays open until 3s after the last
MO.cfg().pre = 3; MO.cfg().post = 3; MO.cfg().big = 1000
MO.onEvent({ type: 'gift', user: { id: 'a', name: 'Nando' }, gift: 'Galaxy', coins: 1000 }); await wait(2000)
MO.onEvent({ type: 'gift', user: { id: 'b', name: 'Linda' }, gift: 'Lion', coins: 29999 })
const n0 = MO.list().length; await wait(6500)
const w = MO.list()[0], wf = path.join(HOME, 'moments', Buffer.from(w.id, 'base64url').toString()), wd = dur(wf)
ok(MO.list().length === n0 + 1 && w.who.length === 2 && w.why === 'big gift', 'a gift moment is saved by itself with both supporters')
ok(wd >= 6 && wd <= 11, 'it covers the window, not the whole replay (' + wd.toFixed(1) + 's for about 8s of a 40s replay)')
// replay on another computer
const R2 = REPLAY; M.eventOnSave = true
const wssPath = '/somewhere/else/Replay.mkv'; const orig = wss.listeners('connection')[0]
// pretend the file is not on this computer by pointing the next answer somewhere else
fs.renameSync(REPLAY, REPLAY + '.away'); MO.cfg(); await wait(3100)
const far = await post('/api/moments/clip', { label: 'Far', sec: 5 }); fs.renameSync(REPLAY + '.away', REPLAY)
ok(far.ok === false && /same computer/.test(far.why), 'a replay saved on another computer is explained, not a silent failure')
await post('/api/moments/config', { on: false }); await wait(300)
ok((await get()).obs.state === 'off', 'turning Moments off drops the OBS connection')
ok(M.requests.every(r => ALLOW.has(r)), 'still only allowed requests')
MO.close(); srv.close(); wss.close(); for (const c of wss.clients) c.terminate()
T.done(); process.exit(T.fail ? 1 : 0)
