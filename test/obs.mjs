// scripts/ll/obs.mjs against the LOCAL MOCK obs-websocket v5 server (test/obs-mock.mjs). Nothing here talks to a real OBS;
// passing it says the client follows the documented protocol and keeps its safety rules, not that a real OBS was checked.
import util from 'util'
import { WebSocketServer } from 'ws'
import { tally } from './pg.mjs'
import { makeObs } from './obs-mock.mjs'
import { connect, status, resourceGuard, judge, obsStatus, overlayTarget, authString, READ, NEVER } from '../scripts/ll/obs.mjs'
const T = tally('obs'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const PW = 'Sup3r-Secret-OBS-pw!', seen = []   // every error and every returned object, checked for the password at the end
const keep = x => { seen.push(x); return x }
const err = async p => { try { keep(await p); return null } catch (e) { keep(e); return e } }
const M = await makeObs({ password: PW })

// ---------- handshake and authentication ----------
ok(authString('pw', 'salt', 'chal') === authString('pw', 'salt', 'chal') && authString('pw', 'salt', 'chal') !== authString('pw2', 'salt', 'chal') && /^[A-Za-z0-9+/]+=*$/.test(authString('pw', 'salt', 'chal')), 'the authentication string is base64 SHA256 and depends on the password')
let c = keep(await connect({ url: M.url, password: PW }))
ok(c.connected && c.server.authRequired === true && c.server.rpcVersion === 1 && M.identifies.at(-1).hasAuth && M.identifies.at(-1).rpcVersion === 1, 'with the right password: Hello, Identify with the SHA256 answer, Identified')
ok(c.readOnly === true, 'a connection is read-only unless asked otherwise')
let e = await err(connect({ url: M.url, password: 'wrong-password' }))
ok(e && e.code === 'auth' && e.closeCode === 4009, 'a wrong password is refused (server closes with 4009, reported as an authentication failure)')
const idsBefore = M.identifies.length
e = await err(connect({ url: M.url }))
ok(e && e.code === 'auth' && M.identifies.length === idsBefore, 'no password when one is required: refused before anything is sent')
const open = await makeObs({ password: null })
const c2 = keep(await connect({ url: open.url, password: 'unused' }))
ok(c2.connected && c2.server.authRequired === false && open.identifies.at(-1).hasAuth === false, 'authentication off: connects, and sends no authentication string')
await c2.close()
for (let i = 0; i < 60 && open.closes.at(-1) !== 1000; i++) await sleep(25)   // the mock server records the close a moment after the client sees it
ok(!c2.connected && open.closes.at(-1) === 1000, 'close() ends the connection cleanly (1000)')
e = await err(connect({ url: 'ws://127.0.0.1:1', connectTimeoutMs: 1500 }))
ok(e && e.code === 'connect', 'nothing listening: a clear connection error')
{ const silent = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await new Promise(r => silent.once('listening', r))
  const t0 = Date.now(); e = await err(connect({ url: 'ws://127.0.0.1:' + silent.address().port, connectTimeoutMs: 400 }))
  ok(e && e.code === 'timeout' && Date.now() - t0 < 1500, 'a server that never says Hello: handshake timeout, not a hang')
  for (const s of silent.clients) s.terminate(); silent.close() }

// ---------- status summary ----------
let s = keep(await c.status())
ok(s.ok && s.version.obs === '31.0.0' && s.version.websocket === '5.5.4' && s.streaming === false && s.recording === false && s.fps === 60 && typeof s.cpu === 'number', 'status: version, stream and recording state, CPU and frame rate')
ok(s.scenes.join() === 'Main,BRB,Game' && s.currentScene === 'Main', 'status: scenes and the current scene')
ok(s.overlay.present && s.overlay.sources.length === 2 && s.overlay.sources.find(x => x.target === 'bridge').page === '/play/hangon/' && s.overlay.sources.find(x => x.target === 'site').hasKey === true, 'status: finds the LiveLobbi browser sources (Bridge on localhost:8787 and livelobbi.com), ignores other sites')
ok(!/llk_|example\.com|u=tester|https?:\/\//.test(JSON.stringify(s.overlay)), 'status never repeats a source address: no private key, no query, no other site')
ok(overlayTarget('http://127.0.0.1:8787/play/x/') && !overlayTarget('http://localhost:8788/play/x/') && overlayTarget('https://www.livelobbi.com/a').target === 'site' && !overlayTarget('https://livelobbi.com.evil.io/') && !overlayTarget('not a url'), 'overlay detection: right port and host only, no look-alike domains')

// ---------- read-only by default ----------
let n0 = M.requests.length
e = await err(c.request('SetCurrentProgramScene', { sceneName: 'BRB' }))
ok(e && e.code === 'refused' && M.requests.length === n0 && M.current === 'Main', 'read-only: a scene change is refused and never reaches OBS')
e = await err(c.request('SetCurrentProgramScene', { sceneName: 'BRB' }, { allowWrite: true }))
ok(e && e.code === 'refused' && M.requests.length === n0, 'allowWrite on the call alone is not enough on a read-only connection')
e = await err(c.batch([{ requestType: 'GetVersion' }]))
ok(e && e.code === 'refused' && !M.requests.some(r => /^batch/.test(r)), 'request batches are refused (nothing sent)')
e = await err(c.request('Get Version; drop'))
ok(e && e.code === 'refused', 'a malformed request name is refused')
ok(['GetVersion', 'GetStats', 'GetStreamStatus', 'GetSceneList', 'GetInputList'].every(t => READ.has(t)) && ![...READ].some(t => !/^Get/.test(t)), 'the read list holds only Get requests')
await c.close()

// ---------- writes: only with both flags, never while live, never stream or record on/off ----------
const w = keep(await connect({ url: M.url, password: PW, allowWrite: true }))
const scene = []; w.on('CurrentProgramSceneChanged', d => scene.push(d.sceneName))
n0 = M.requests.length
e = await err(w.request('SetCurrentProgramScene', { sceneName: 'BRB' }))
ok(e && e.code === 'refused' && M.requests.length === n0, 'a write connection still needs allowWrite on the call itself')
for (const t of ['StartStream', 'StopStream', 'ToggleStream', 'StartRecord', 'StopRecord']) {
  e = await err(w.request(t, null, { allowWrite: true }))
  ok(e && e.code === 'refused' && !M.requests.includes(t), `${t} is never sent, even with both write flags`) }
let r = await err(w.request('SetCurrentProgramScene', { sceneName: 'BRB' }, { allowWrite: true })); await sleep(100)
ok(r === null && M.current === 'BRB' && M.requests.slice(n0).join() === 'GetStreamStatus,GetRecordStatus,SetCurrentProgramScene', 'not live, both flags: the write is sent, right after a fresh stream and recording check')
ok(scene.includes('BRB'), 'events arrive for subscribed categories (scene changed)')
for (const [name, set, unset] of [['streaming', () => { M.streaming = true }, () => { M.streaming = false }], ['recording', () => { M.recording = true }, () => { M.recording = false }], ['reconnecting', () => { M.reconnecting = true }, () => { M.reconnecting = false }]]) {
  set(); n0 = M.requests.length
  e = await err(w.request('SetCurrentProgramScene', { sceneName: 'Main' }, { allowWrite: true }))
  ok(e && e.code === 'live' && !M.requests.slice(n0).includes('SetCurrentProgramScene') && M.current === 'BRB', `while OBS is ${name}: the write is refused and never reaches OBS`)
  unset() }
await w.close()
const wt = keep(await connect({ url: M.url, password: PW, allowWrite: true, timeoutMs: 300 }))
M.hang.add('GetRecordStatus'); n0 = M.requests.length
e = await err(wt.request('SetCurrentProgramScene', { sceneName: 'Main' }, { allowWrite: true }))
ok(e && e.code === 'live' && !M.requests.slice(n0).includes('SetCurrentProgramScene'), 'if OBS does not say whether it is recording, the write is refused (fails closed)')
M.hang.delete('GetRecordStatus')

// ---------- timeouts ----------
M.hang.add('GetStats'); const t0 = Date.now()
e = await err(wt.request('GetStats'))
ok(e && e.code === 'timeout' && Date.now() - t0 >= 250 && Date.now() - t0 < 1500, 'an unanswered request times out')
M.hang.delete('GetStats')
r = keep(await wt.request('GetVersion'))
ok(r.obsVersion === '31.0.0', 'and the connection still works afterwards')
await wt.close()

// ---------- reconnect after the server drops ----------
const rc = keep(await connect({ url: M.url, password: PW, timeoutMs: 1000, reconnect: { retries: 6, minMs: 100, maxMs: 800 } }))
const evs = []; for (const k of ['ConnectionClosed', 'Reconnecting', 'Reconnected', 'ReconnectFailed']) rc.on(k, d => evs.push([k, d]))
M.hang.add('GetSceneList'); const hung = err(rc.request('GetSceneList')); await sleep(50)
M.drop(); e = await hung; M.hang.delete('GetSceneList')
ok(e && e.code === 'closed', 'a request waiting when the connection drops fails at once with "lost", not a timeout')
for (let i = 0; i < 30 && !rc.connected; i++) await sleep(50)
ok(rc.connected && evs.some(x => x[0] === 'Reconnected') && (keep(await rc.request('GetVersion'))).rpcVersion === 1, 'after a drop it reconnects and identifies again')
evs.length = 0; const conns = M.connections
await M.down(); await sleep(1300); await M.up()
for (let i = 0; i < 60 && !rc.connected; i++) await sleep(50)
const waits = evs.filter(x => x[0] === 'Reconnecting').map(x => x[1].waitMs)
ok(rc.connected && waits.length >= 2 && waits.length <= 6 && waits.every((v, i) => i === 0 || v >= waits[i - 1]) && waits[1] > waits[0], 'server down for 1.3 s: retries with growing waits (' + waits.join(', ') + ' ms), then reconnects')
ok(M.connections - conns <= 2, 'no tight reconnect loop')
M.password = 'changed-password'; evs.length = 0; const c3 = M.connections
M.drop(); await sleep(900)
ok(!rc.connected && M.connections - c3 <= 2 && evs.some(x => x[0] === 'ReconnectFailed'), 'if the password stopped working, reconnecting stops instead of retrying forever')
await rc.close(); M.password = PW
{ const nr = keep(await connect({ url: M.url, password: PW })), before = M.connections; M.drop(); await sleep(400)
  ok(!nr.connected && M.connections === before, 'without the reconnect option, a drop stays dropped (no surprise reconnects)'); await nr.close() }

// ---------- resource guard ----------
ok(judge({ streaming: false, recording: false, cpu: 5, fps: 60, renderSkipped: 0 }, { streaming: false, recording: false, cpu: 6, fps: 60, renderSkipped: 0 }).safe, 'judge: idle OBS is safe')
ok(!judge(null).safe, 'judge: no answer is not safe')
ok(!judge({ streaming: false, recording: false, cpu: 5, fps: 60 }, { streaming: false, recording: false, cpu: 85, fps: 60 }).safe, 'judge: high CPU is not safe')
ok(!judge({ streaming: false, recording: false, fps: 60, outputSkipped: 3 }, { streaming: false, recording: false, fps: 60, outputSkipped: 9 }).safe, 'judge: rising encoder drops are not safe')
ok(!judge({ streaming: false, recording: false, fps: 60 }, { streaming: false, recording: false, fps: 30 }).safe, 'judge: a falling frame rate is not safe')
ok(!judge({ streaming: null, recording: false }, { streaming: null, recording: false }).safe, 'judge: unknown stream state is not safe')
const g = keep(await connect({ url: M.url, password: PW, timeoutMs: 400 }))
let G = keep(await g.resourceGuard({ intervalMs: 150 }))
ok(G.safe === true && G.reasons.length === 0 && G.sample.streaming === false, 'guard: OBS idle, low CPU, no drops: safe to run heavy tests')
M.streaming = true; G = keep(await g.resourceGuard({ intervalMs: 100 })); M.streaming = false
ok(!G.safe && G.reasons.some(x => /streaming/.test(x)), 'guard: OBS streaming: not safe')
M.recording = true; G = keep(await g.resourceGuard({ intervalMs: 100 })); M.recording = false
ok(!G.safe && G.reasons.some(x => /recording/.test(x)), 'guard: OBS recording: not safe')
M.cpu = 91; G = keep(await g.resourceGuard({ intervalMs: 100 })); M.cpu = 4.2
ok(!G.safe && G.reasons.some(x => /CPU/.test(x)), 'guard: CPU high: not safe')
setTimeout(() => { M.renderSkipped += 12 }, 50); G = keep(await g.resourceGuard({ intervalMs: 150 }))
ok(!G.safe && G.reasons.some(x => /dropped frames rising/.test(x)), 'guard: dropped frames rising during the sample: not safe')
G = keep(await g.resourceGuard({ intervalMs: 50 }))
ok(G.safe, 'guard: frames no longer rising: safe again')
M.hang.add('GetStats'); G = keep(await g.resourceGuard({ intervalMs: 50 })); M.hang.delete('GetStats')
ok(!G.safe, 'guard: OBS not answering: not safe (fails closed)')
await g.close()

// ---------- one-shot status for the CLI ----------
let o = keep(await obsStatus({ url: '' }))
ok(o.ok === false && o.configured === false, 'obsStatus: not configured is reported, not thrown')
o = keep(await obsStatus({ url: M.url, password: PW, guard: true }))
ok(o.ok && o.configured && o.overlay.present && o.guard && o.guard.safe === true && M.sessions.size === 0, 'obsStatus: summary plus guard, and the connection is closed afterwards')
o = keep(await obsStatus({ url: 'ws://admin:' + PW + '@127.0.0.1:' + M.port + '/x?password=' + PW, password: 'nope' }))
ok(o.ok === false && o.code === 'auth' && o.url === 'ws://127.0.0.1:' + M.port, 'obsStatus: refused password reported; the address is shown without user, password, path or query')

// ---------- the password appears nowhere ----------
const dump = seen.map(x => { try { return util.inspect(x, { depth: 8, showHidden: true, getters: true }) + ' ' + (x instanceof Error ? x.message + ' ' + x.stack : JSON.stringify(x)) } catch { return '' } }).join('\n')
ok(seen.length > 30 && !dump.includes(PW) && !dump.includes('wrong-password') && !dump.includes('changed-password'), `no password in any of ${seen.length} thrown errors or returned objects (inspected deeply)`)
ok(!dump.includes(authString(PW, '', '').slice(0, 12)), 'nor any derived secret')
ok(![...NEVER].some(t => M.requests.includes(t)), 'across the whole run, OBS never received a request that starts or stops a stream or recording')
await M.close(); await open.close()
const { fail } = T.done(); process.exit(fail ? 1 : 0)
