// Checks the private relay against a REAL Supabase project (staging). This is the part the local tests cannot prove:
// that hosted Realtime accepts our tokens and applies the database rules. It only uses private links you give it.
//
//   1. In the staging project: run supabase.sql, 2026-12-phase1.sql, 2026-12-security.sql, and set the relay secret
//      (QA/SECURITY_DESIGN.md, "Setting up the relay secret").
//   2. Sign in to the staging dashboard with two test accounts; in each, create private links and copy an overlay link and a
//      control link (the key is the part after #k=).
//   3. Run:  LL_URL=https://<ref>.supabase.co LL_KEY=<publishable key> LL_VIEW=<overlay key A> LL_CONTROL=<control key A> \
//            LL_OTHER=<control key B> node test/hosted-relay-check.mjs
//      Add LL_DEVICE=<device id> LL_DEVICE_SECRET=<secret> (from a linked test Bridge's device.json) to check the publisher too.
//      Add LL_HOST=<game host key A> to check the report permission.
//      Add LL_EXPIRY=1 to also wait 6 minutes and confirm a connection is closed when its token runs out without renewal.
import { createClient } from '@supabase/supabase-js'
import WS from 'ws'
const E = process.env, need = ['LL_URL', 'LL_KEY', 'LL_VIEW', 'LL_CONTROL', 'LL_OTHER'].filter(k => !E[k])
if (need.length) { console.log('Missing: ' + need.join(', ') + '. See the top of this file.'); process.exit(2) }
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS  ' : 'FAIL  ') + m) }, sleep = ms => new Promise(r => setTimeout(r, ms))
const rpc = async (fn, body) => (await fetch(E.LL_URL + '/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: E.LL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()
const client = async tok => { const c = createClient(E.LL_URL, E.LL_KEY, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { transport: WS } }); if (tok) await c.realtime.setAuth(tok); return c }
const join = (c, topic, priv = true) => new Promise(res => { const got = []; const ch = c.channel(topic, { config: { private: priv, broadcast: { self: false } } }); ch.on('broadcast', { event: 'm' }, ({ payload }) => got.push(payload)); let done = false
  ch.subscribe(st => { if (!done && st !== 'CLOSED') { done = true; res({ ch, got, st }) } else if (st === 'CLOSED') got.closed = true }); setTimeout(() => { if (!done) { done = true; res({ ch, got, st: 'TIMED_OUT' }) } }, 8000) })
const say = (j, type) => j.ch.send({ type: 'broadcast', event: 'm', payload: { type, _s: 'check', _n: Date.now(), _t: Date.now() } })
const tv = await rpc('relay_token', { p_key: E.LL_VIEW }), tc = await rpc('relay_token', { p_key: E.LL_CONTROL }), to = await rpc('relay_token', { p_key: E.LL_OTHER })
ok(tv.ok && tc.ok && to.ok && tv.room === tc.room && tv.room !== to.room, 'tokens are issued, one room per account' + (tv.ok ? '' : ' (' + (tv.error || 'no answer') + ': is the relay secret set?)'))
if (!tv.ok || !tc.ok) process.exit(1)
const room = tv.room, V = await client(tv.token), C = await client(tc.token), O = await client(to.token), N = await client(null)
console.log('token role: ' + JSON.parse(Buffer.from(tv.token.split('.')[1], 'base64url')).role)
const vEv = await join(V, 'ev:' + room), vCmd = await join(V, 'cmd:' + room), vRes = await join(V, 'res:' + room), vAsk = await join(V, 'ask:' + room), cEv = await join(C, 'ev:' + room), cCmd = await join(C, 'cmd:' + room), cRes = await join(C, 'res:' + room), cAsk = await join(C, 'ask:' + room)
ok([vEv, vCmd, vRes, vAsk, cEv, cCmd, cRes, cAsk].every(j => j.st === 'SUBSCRIBED'), 'hosted Realtime accepts the tokens: an overlay link and a control link join their four private channels (if this fails with role ll_relay, set relay_role to authenticated: see QA/STAGING_RUNBOOK.md)')
await say(cCmd, 'check-command'); await say(vCmd, 'view-command'); await say(cEv, 'forged-event'); await say(vEv, 'forged-event-2'); await say(vRes, 'forgedstate'); await say(cRes, 'forgedstate2'); await say(vAsk, 'check?'); await sleep(2500)
ok(vCmd.got.some(m => m.type === 'check-command'), 'a control link\'s command is delivered')
ok(!cCmd.got.some(m => m.type === 'view-command'), 'an overlay link\'s command is NOT delivered')
ok(!vEv.got.some(m => /forged/.test(m.type)) && !cEv.got.some(m => /forged/.test(m.type)), 'neither link can put anything on the event channel')
ok(!cRes.got.some(m => /forgedstate/.test(m.type)) && !vRes.got.some(m => /forgedstate/.test(m.type)), 'neither a view link nor a control link can publish game results')
ok(cAsk.got.some(m => m.type === 'check?'), 'a view link\'s question is delivered')
const oJoin = await join(O, 'cmd:' + room), nJoin = await join(N, 'cmd:' + room)
ok(oJoin.st !== 'SUBSCRIBED' && nJoin.st !== 'SUBSCRIBED', `another account's link and a caller with no token cannot join the private room (${oJoin.st}, ${nJoin.st})`)
const pub = await join(N, 'cmd:' + room, false); if (pub.st === 'SUBSCRIBED') { await say(pub, 'public-inject'); await say(cCmd, 'check-2'); await sleep(2000) }
ok(pub.st !== 'SUBSCRIBED' || (!vCmd.got.some(m => m.type === 'public-inject') && !pub.got.some(m => m.type === 'check-2')), pub.st === 'SUBSCRIBED' ? 'a public channel with the same name is a separate room: nothing crosses (turn "Allow public access" off after the lockdown)' : 'public channels are switched off')
// a relay token must open nothing else on this project
{ const H = { apikey: E.LL_KEY, Authorization: 'Bearer ' + tc.token, 'Content-Type': 'application/json' }, tryIt = async (u, o) => { try { const r = await fetch(E.LL_URL + u, { headers: H, ...o }); return { s: r.status, t: (await r.text()).slice(0, 200) } } catch (e) { return { s: 0, t: String(e) } } }
  const prof = await tryIt('/rest/v1/profiles?select=id'), keysT = await tryIt('/rest/v1/access_keys?select=id'), pair = await tryIt('/rest/v1/rpc/create_pair_code', { method: 'POST', body: '{}' }), up = await tryIt('/storage/v1/object/sfx/' + JSON.parse(Buffer.from(tc.token.split('.')[1], 'base64url')).sub + '/x.mp3', { method: 'POST', body: 'x' })
  ok((prof.s >= 400 || prof.t === '[]') && (keysT.s >= 400 || keysT.t === '[]') && pair.s >= 400 && up.s >= 400, `a relay token used against the database API and file storage gets nothing (profiles ${prof.s}, links ${keysT.s}, pairing ${pair.s}, upload ${up.s})`) }
// abuse protection as the hosted gateway presents callers
{ const out = []; for (let i = 0; i < 25; i++) out.push((await rpc('key_access', { p_key: 'llk_' + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url') })).error)
  ok(out[0] === 'key' && out[24] === 'slow', 'made-up keys are turned away after 20 a minute (wait a minute before running this script again)') }
if (E.LL_HOST) { const th = await rpc('relay_token', { p_key: E.LL_HOST }), Hc = await client(th.token), hRes = await join(Hc, 'res:' + room); await say(hRes, 'hoststate'); await sleep(2000); ok(th.ok && cRes.got.some(m => m.type === 'hoststate'), 'a game host link can publish game results') }
if (E.LL_DEVICE) { const td = await rpc('relay_token_device', { p_device: E.LL_DEVICE, p_secret: E.LL_DEVICE_SECRET }), D = await client(td.token), dEv = await join(D, 'ev:' + td.room)
  await say(dEv, 'device-event'); await sleep(2000); ok(td.ok && td.room === room && vEv.got.some(m => m.type === 'device-event'), 'the linked computer can publish events and the pages receive them') }
if (E.LL_EXPIRY) { console.log('waiting 6 minutes without renewing the control token...'); await sleep(360000); await say(cCmd, 'after-expiry'); await sleep(2500)
  ok(cCmd.got.closed === true || !vCmd.got.some(m => m.type === 'after-expiry'), 'a connection whose token ran out can no longer send (this is what cuts off a removed link)') }
console.log(`hosted relay check: passed ${pass}, failed ${fail}`); process.exit(fail ? 1 : 0)
