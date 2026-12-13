// Network interruptions for the Bridge's private relay (relay.mjs: privateClient + makeRelay) with the REAL supabase-js client,
// against the local Realtime wire stand-in (wire-realtime.mjs) behind a local TCP proxy that breaks the connection on purpose:
//   1. the server kicks the connection (a WebSocket close frame)          2. the socket is destroyed in the middle of a frame
//   3. the server is unreachable (connections refused) for a while        4. connections accepted and dropped (a flapping server)
//   5. the relay token expires while the server is unreachable
// After each: the Bridge is back on its four private channels, every join and token push carried the relay token (never the
// publishable key, QA-045), nothing is delivered twice, and nothing retries in a tight loop.
// LOCAL ONLY: no hosted service is involved. The relay's own timers run 50 times faster than real time (the delays it ASKS
// for are recorded unscaled and checked); the library's reconnect timing is its own, in real time.
import net from 'net'
import { createClient } from '@supabase/supabase-js'; import WS from 'ws'
import { makeHosted } from './wire-realtime.mjs'
import { makeRelay, privateClient } from '../relay.mjs'
import { tally } from './pg.mjs'
const T = tally('reconnect'), ok = process.env.LL_VERBOSE ? (c, m) => { console.log((c ? '  ok   ' : '  FAIL ') + m); T.ok(c, m) } : T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const room = 'a'.repeat(32), DEV = '22222222-2222-4222-8222-222222222222'
const H = await makeHosted({ secret: 'reconnect-test-secret-'.repeat(2), keys: { llk_ctl: { sub: 'k-ctl', room, send: ['ask', 'cmd'] } }, devices: { [DEV]: { secret: 'devsecret', room } } })
const UP = new URL(H.url)

// ---------- a TCP proxy between the Bridge and the server, to break things ----------
function makeProxy() {
  const P = { mode: 'up', conns: new Set(), attempts: [], cutNext: false, port: 0 }
  const srv = net.createServer(c => {
    const kind = { ws: false }; P.attempts.push({ t: Date.now(), mode: P.mode, kind })
    c.once('data', d => { kind.ws = /upgrade: websocket/i.test(String(d)) }); c.pause(); c.on('error', () => {})
    if (P.mode === 'flap') { c.once('data', () => c.destroy()); c.resume(); return }
    const u = net.connect(+UP.port, UP.hostname); u.on('error', () => c.destroy())
    const pair = { c, u, ws: false }; P.conns.add(pair)
    const end = () => { P.conns.delete(pair); c.destroy(); u.destroy() }
    c.on('close', end); u.on('close', end)
    c.on('data', d => { if (/upgrade: websocket/i.test(String(d).slice(0, 400))) pair.ws = true; u.write(d) })
    u.on('data', d => {
      if (pair.ws && P.cutNext && d.length > 8 && pair.upgraded) { P.cutNext = false; P.cut = (P.cut || 0) + 1; c.write(d.subarray(0, Math.ceil(d.length / 2))); return end() }
      if (pair.ws && /^HTTP\/1\.1 101/.test(String(d.subarray(0, 12)))) pair.upgraded = true
      c.write(d) })
    c.resume()
  })
  P.kick = () => { for (const p of P.conns) if (p.ws) { try { p.c.write(Buffer.from([0x88, 0x02, 0x03, 0xe9])) } catch {} p.c.end(); p.u.destroy() } }   // close frame 1001 "going away"
  P.destroy = () => { for (const p of P.conns) { p.c.destroy(); p.u.destroy() } }
  P.down = () => new Promise(r => { P.mode = 'down'; srv.close(() => r()); P.destroy() })
  P.up = () => new Promise(r => { P.mode = 'up'; srv.listen(P.port, '127.0.0.1', r) })
  P.close = () => { P.destroy(); try { srv.close() } catch {} }
  return new Promise(r => srv.listen(0, '127.0.0.1', () => { P.port = srv.address().port; P.url = 'http://127.0.0.1:' + P.port; r(P) }))
}
const P = await makeProxy()

// ---------- the Bridge's relay, as core.mjs builds it, with recorded and sped-up timers ----------
const SCALE = 0.02, asked = [], tokenCalls = []
const timers = { set: (f, ms) => { asked.push({ ms, t: Date.now() }); return setTimeout(f, ms * SCALE) }, clear: id => clearTimeout(id) }
const client = privateClient(createClient, P.url, H.publishable, { transport: WS, heartbeatIntervalMs: 1000 })
const raw = [], removed = new WeakSet(), chOrig = client.channel.bind(client), rmOrig = client.removeChannel.bind(client)
client.channel = (name, o) => { const ch = chOrig(name, o), on = ch.on.bind(ch); ch.on = (t, f, cb) => on(t, f, p => { if (!removed.has(ch)) raw.push({ ch: name.split(':')[0], s: p.payload?._s, n: p.payload?._n }); cb(p) }); return ch }
client.removeChannel = ch => { removed.add(ch); return rmOrig(ch) }
const got = []
const relay = makeRelay({ client, timers, onMessage: (m, ch) => got.push({ ch, ...m }), getToken: async () => { tokenCalls.push(Date.now()); return (await fetch(P.url + '/rest/v1/rpc/relay_token_device', { method: 'POST', body: JSON.stringify({ p_device: DEV, p_secret: 'devsecret' }), signal: AbortSignal.timeout(2000) })).json() } })

// ---------- a control link on a phone, connected directly (its connection is not the one being broken) ----------
const link = privateClient(createClient, H.url, H.publishable, { transport: WS })
await link.realtime.setAuth((await (await fetch(H.url + '/rest/v1/rpc/relay_token', { method: 'POST', body: JSON.stringify({ p_key: 'llk_ctl' }) })).json()).token)
const lgot = [], sub = n => new Promise(r => { const ch = link.channel(n + ':' + room, { config: { private: true, broadcast: { self: false } } }); ch.on('broadcast', { event: 'm' }, ({ payload }) => lgot.push(payload)); ch.subscribe(st => st === 'SUBSCRIBED' && r(ch)) })
const lEv = await sub('ev'), lCmd = await sub('cmd')
let ln = 0; const replayed = new Set()
const cmd = async (n = ++ln) => { await lCmd.send({ type: 'broadcast', event: 'm', payload: { type: 'skip', sim: true, seq: n, _s: 'phone', _n: n, _t: Date.now() } }); return n }
const gotCmd = n => got.filter(m => m.ch === 'cmd' && m.seq === n).length
const until = async (f, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(50) } return !!(await f()) }
const sinceJoins = i => H.joins.slice(i).filter(j => j.private)
const relayOnly = i => !H.joins.slice(i).some(j => j.private && j.token !== 'relay') && !H.refreshes.some(r => r.token !== 'relay')
const rejoined = i => relay.ready() && ['ev', 'cmd', 'res', 'ask'].every(c => sinceJoins(i).some(j => j.ok && j.topic === c + ':' + room))
let bseq = 0
const bridgeSays = () => { const s = ++bseq; return { s, sent: relay.send({ type: 'gift', user: 'fan', bseq: s }) } }
const linkGotEv = s => lgot.filter(m => m.bseq === s).length
async function delivers(label) {
  const n = await cmd(); const b = bridgeSays()
  await until(() => gotCmd(n) >= 1 && linkGotEv(b.s) >= 1, 3000); await sleep(250)
  ok(gotCmd(n) === 1 && b.sent && linkGotEv(b.s) === 1, `${label}: a phone command reaches the Bridge once, and a Bridge event reaches the phone once`)
}

// ---------- start ----------
let j0 = H.joins.length; relay.start()
ok(await until(() => relay.ready()), 'the Bridge joins the relay through the proxy')
ok(sinceJoins(j0).filter(j => j.ok && j.token === 'relay').length === 4 && relayOnly(j0), 'all four private channels joined with the relay token')
await delivers('before any interruption')

// ---------- 1. the server kicks the connection ----------
j0 = H.joins.length; let a0 = P.attempts.length
P.kick()
ok(await until(() => rejoined(j0), 10000), 'server kick (close frame): back on all four channels')
ok(relayOnly(j0), 'after the kick every join and token push used the relay token, never the publishable key')
await delivers('after the kick')
{ const n = ln; replayed.add('cmd:phone:' + n); await cmd(n); await sleep(400) ; ok(gotCmd(n) === 1, 'a replayed command (same sender and number) after the reconnect is not delivered again') }
ok(P.attempts.length - a0 <= 4, `the kick caused ${P.attempts.length - a0} new connection(s), not a burst`)

// ---------- 2. the socket is destroyed in the middle of a frame ----------
j0 = H.joins.length; P.cutNext = true
const lost = await cmd()
await until(() => P.cut >= 1 && !relay.ready() || rejoined(j0), 3000)
ok(P.cut === 1, 'a frame to the Bridge was cut in half and the socket destroyed')
ok(await until(() => rejoined(j0), 12000), 'after the half frame: back on all four channels')
ok(relayOnly(j0), 'and again only with the relay token')
ok(gotCmd(lost) <= 1, `the message caught in the cut frame was delivered ${gotCmd(lost)} time(s), never twice`)
await delivers('after the cut frame')

// ---------- 3. the server is unreachable (refused) for 3 seconds ----------
j0 = H.joins.length; let ask0 = asked.length, tok0 = tokenCalls.length
await P.down()
await sleep(300); const sentDown = bridgeSays()
ok(sentDown.sent === false && !relay.ready(), 'while the server is unreachable the relay reports itself down and does not queue a flood (send returns false)')
await sleep(2700); await P.up()
ok(await until(() => rejoined(j0), 15000), 'server back after 3 s: the Bridge is on all four channels again')
ok(relayOnly(j0), 'with the relay token')
{ const d = asked.slice(ask0).map(a => a.ms).filter(ms => ms > 0)
  ok(d.length > 0 && Math.min(...d) >= 15000, `during the outage the relay never asked to retry sooner than 15 s (asked: ${[...new Set(d)].join(', ')} ms)`) }
await delivers('after the outage')
ok(linkGotEv(sentDown.s) === 0, 'an event the Bridge could not send during the outage does not arrive late or twice')

// ---------- 4. a flapping server: connections accepted then dropped ----------
j0 = H.joins.length; a0 = P.attempts.length; ask0 = asked.length
P.mode = 'flap'; P.destroy(); const fs0 = Date.now()
await sleep(4000); const flapWs = P.attempts.slice(a0).filter(x => x.mode === 'flap' && x.kind.ws).length, flapAll = P.attempts.slice(a0).filter(x => x.mode === 'flap').length, secs = (Date.now() - fs0) / 1000
P.mode = 'up'
ok(flapWs >= 1 && flapWs <= 6, `flapping server: ${flapWs} WebSocket reconnect attempts in ${secs.toFixed(1)} s (backoff, no tight loop)`)
ok(asked.slice(ask0).every(a => a.ms === 0 || a.ms >= 15000) && flapAll <= flapWs + Math.ceil(secs * 1000 / (20000 * SCALE)) + 2, `the relay's token requests are paced by its own timer (${flapAll - flapWs} HTTP attempts, each after a wait of 20 s or more in real time)`)
ok(await until(() => rejoined(j0), 15000), 'server steady again: back on all four channels')
ok(relayOnly(j0), 'with the relay token')
await delivers('after the flapping server')

// ---------- 5. the token expires while the server is unreachable ----------
H.tokenLife = 3; const ref0 = H.refreshes.length
await until(() => H.refreshes.length >= ref0 + 4, 8000)   // the Bridge renews and now holds a 3 s token
j0 = H.joins.length; const expAt = Date.now() + 3000
await P.down(); await sleep(Math.max(0, expAt - Date.now()) + 1500); H.tokenLife = 300
const expiredWhileDown = Date.now() > expAt
await P.up()
ok(expiredWhileDown && await until(() => rejoined(j0), 20000), 'the token ran out during the outage: the Bridge gets a new one and is back on all four channels')
const after = H.joins.slice(j0).filter(j => j.private)
ok(relayOnly(j0) && after.filter(j => !j.ok).every(j => /expired|Unauthorized|signature/.test(j.reason)), 'joins after the outage used relay tokens only (' + after.map(j => j.topic.split(':')[0] + (j.ok ? '' : ':' + j.reason.split(':')[0])).join(' ') + ')')
ok(relay.status().on === true && relay.status().error === '', 'the relay reports itself connected with no error')
await delivers('after the token expired in the outage')

// ---------- over the whole run ----------
{ const byKey = new Map(); for (const m of got) { const k = m.ch + ':' + m.seq; byKey.set(k, (byKey.get(k) || 0) + 1) }
  ok([...byKey.values()].every(v => v === 1), `no command reached the Bridge's pages twice (${got.length} delivered)`)
  const rk = new Map(); for (const r of raw) { const k = r.ch + ':' + r.s + ':' + r.n; rk.set(k, (rk.get(k) || 0) + 1) }
  ok([...rk].every(([k, v]) => v === (replayed.has(k) ? 2 : 1)), 'below the duplicate guard too: no live channel of the Bridge received the same message twice (no doubled channels after reconnects; the one deliberate replay arrived twice and was dropped by the guard)')
  const bs = new Map(); for (const m of lgot.filter(m => m.bseq)) bs.set(m.bseq, (bs.get(m.bseq) || 0) + 1)
  ok([...bs.values()].every(v => v === 1), 'no Bridge event reached the phone twice')
  ok(!H.joins.some(j => j.token === 'publishable') && !H.refreshes.some(r => r.token === 'publishable'), `in ${H.joins.length} joins and ${H.refreshes.length} token pushes the publishable key was never offered for a private channel`)
  const realMinutes = (Date.now() - tokenCalls[0]) / SCALE / 60000
  ok(tokenCalls.length / realMinutes < 6, `token requests stayed paced: ${tokenCalls.length} in the equivalent of ${realMinutes.toFixed(1)} real minutes`) }
relay.stop(); client.realtime.disconnect(); link.realtime.disconnect(); P.close(); H.close()
const { fail } = T.done(); process.exit(fail ? 1 : 0)
