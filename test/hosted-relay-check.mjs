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
import { privateClient } from '../relay.mjs'
const E = process.env, need = ['LL_URL', 'LL_KEY', 'LL_VIEW', 'LL_CONTROL', 'LL_OTHER'].filter(k => !E[k])
if (need.length) { console.log('Missing: ' + need.join(', ') + '. See the top of this file.'); process.exit(2) }
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS  ' : 'FAIL  ') + m) }, sleep = ms => new Promise(r => setTimeout(r, ms))
const rpc = async (fn, body) => (await fetch(E.LL_URL + '/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: E.LL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()
// The relay token is the client's own token source (relay.mjs, privateClient): exactly what the Bridge does.
const client = async tok => { const c = privateClient(createClient, E.LL_URL, E.LL_KEY, { transport: WS }); if (tok) await c.realtime.setAuth(tok); return c }
// nothing secret is ever printed: tokens and keys are cut out of any server message, rooms are shortened
const clean = v => String(v == null ? '' : v instanceof Error ? v.message + (v.cause ? ' / ' + (v.cause.message || v.cause) : '') : typeof v === 'string' ? v : JSON.stringify(v)).replace(/[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, '<token>').replace(/(sb_[a-z]+_|llk_)[A-Za-z0-9_-]+/g, '$1<hidden>').replace(/[0-9a-f]{32}/g, m => m.slice(0, 6) + '..').slice(0, 220)
const join = (c, topic, priv = true) => new Promise(res => { const got = []; const ch = c.channel(topic, { config: { private: priv, broadcast: { self: false } } }); ch.on('broadcast', { event: 'm' }, ({ payload }) => got.push(payload)); let done = false
  ch.subscribe((st, err) => { if (!done && st !== 'CLOSED') { done = true; res({ ch, got, st, why: clean(err), name: topic.split(':')[0] }) } else if (st === 'CLOSED') got.closed = true }); setTimeout(() => { if (!done) { done = true; res({ ch, got, st: 'TIMED_OUT', why: 'no answer in 8 seconds', name: topic.split(':')[0] }) } }, 8000) })
// One join sent straight to Realtime, without the client library: the server's own answer for this token on this channel.
const raw = (topic, token, priv = true) => new Promise(res => { let done = false; const end = v => { if (!done) { done = true; try { w.close() } catch {} res(v) } }
  const w = new WS(E.LL_URL.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(E.LL_KEY) + '&vsn=1.0.0')
  w.on('open', () => w.send(JSON.stringify({ topic: 'realtime:' + topic, event: 'phx_join', payload: { config: { private: priv, broadcast: { self: false }, presence: { key: '' }, postgres_changes: [] }, ...(token ? { access_token: token } : {}) }, ref: '1', join_ref: '1' })))
  w.on('message', d => { let m; try { m = JSON.parse(d) } catch { return } if (m.event === 'phx_reply' && m.ref === '1') end({ ok: m.payload?.status === 'ok', why: clean(m.payload?.response?.reason || m.payload?.response || '') }); else if (m.event === 'phx_error' || m.event === 'phx_close' || (m.event === 'system' && m.payload?.status === 'error')) end({ ok: false, why: clean(m.payload?.message || m.event) }) })
  w.on('unexpected-response', (_q, r) => end({ ok: false, why: 'connection refused with HTTP ' + r.statusCode + ' (the address or the publishable key)' }))
  w.on('error', e => end({ ok: false, why: 'connection error: ' + clean(e.message) })); w.on('close', c => end({ ok: false, why: 'connection closed (' + c + ')' })); setTimeout(() => end({ ok: false, why: 'no answer in 8 seconds' }), 8000) })
const cause = why => /expired/i.test(why) ? 'TOKEN EXPIRED (clock difference?)' : /signature|JWS|signer|jwk|kid|alg/i.test(why) ? 'SIGNING KEY: Realtime does not accept the signature. The value in Vault is not the secret this project still verifies HS256 tokens with (run supabase/diagnostics/relay-token.sql)'
  : /role.*exp|required|claim|Malformed|not a valid JWT/i.test(why) ? 'TOKEN FORMAT: Realtime rejects the header or claims' : /permission|Unauthorized|policy|RLS/i.test(why) ? 'CHANNEL RULES: the token is accepted, the database rules refuse this role on this channel (role, grants or policy)'
  : /private/i.test(why) ? 'PROJECT SETTING: private channels' : /HTTP|connection|no answer/i.test(why) ? 'CONNECTION: Realtime was not reached' : 'UNKNOWN (send this line back)'
const say = (j, type) => j.st !== 'SUBSCRIBED' ? null : j.ch.send({ type: 'broadcast', event: 'm', payload: { type, _s: 'check', _n: Date.now(), _t: Date.now() } })
const tv = await rpc('relay_token', { p_key: E.LL_VIEW }), tc = await rpc('relay_token', { p_key: E.LL_CONTROL }), to = await rpc('relay_token', { p_key: E.LL_OTHER })
// Every token is asked for now, before the made-up-keys test: that test makes the server refuse ALL key calls from this
// computer for a minute (valid ones too), which is what made the game host line fail when it asked afterwards.
const th = E.LL_HOST ? await rpc('relay_token', { p_key: E.LL_HOST }) : null, td = E.LL_DEVICE ? await rpc('relay_token_device', { p_device: E.LL_DEVICE, p_secret: E.LL_DEVICE_SECRET }) : null
const send = t => t && t.ok ? '[' + (t.send || []).join(', ') + ']' : 'refused (' + ((t && t.error) || 'no answer') + ')'
ok(tv.ok && tc.ok && to.ok && tv.room === tc.room && tv.room !== to.room, 'tokens are issued, one room per account' + (tv.ok ? '' : ' (' + (tv.error || 'no answer') + ': is the relay secret set?)'))
if (!tv.ok || !tc.ok) process.exit(1)
const room = tv.room, part = t => JSON.parse(Buffer.from(t, 'base64url'))
// ---------- diagnostics (safe to share: no token, no key, no secret) ----------
{ const h = part(tv.token.split('.')[0]), c = part(tv.token.split('.')[1]), n = Math.floor(Date.now() / 1000)
  console.log(`token header: alg ${h.alg}, typ ${h.typ}, kid ${h.kid ? 'present' : 'none'}`)
  console.log(`token claims: role ${c.role}, aud ${c.aud}, iss ${c.iss}, sub ${c.sub ? 'present' : 'MISSING'}, expires in ${c.exp - n}s (server said ${tv.exp - tv.now}s; this computer's clock differs from the server's by ${tv.now - n}s), may listen on ${(c.ll_listen || []).length} channels, may send on ${(c.ll_send || []).length}; names this room's event channel: ${(c.ll_listen || []).includes('ev:' + room) ? 'yes' : 'NO'}`) }
const bad = tc.token.slice(0, -3) + (tc.token.endsWith('AAA') ? 'BBB' : 'AAA')
const r1 = await raw('ev:' + room, tv.token), r2 = await raw('cmd:' + room, tc.token), r3 = await raw('cmd:' + room, bad), r4 = await raw('cmd:' + room, ''), r5 = await raw('cmd:' + room, to.token)
console.log('direct join, overlay token, event channel:    ' + (r1.ok ? 'accepted' : 'REFUSED: ' + r1.why))
console.log('direct join, control token, command channel:  ' + (r2.ok ? 'accepted' : 'REFUSED: ' + r2.why))
console.log('direct join, changed signature:               ' + (r3.ok ? 'ACCEPTED' : 'refused: ' + r3.why))
console.log('direct join, no token:                        ' + (r4.ok ? 'ACCEPTED' : 'refused: ' + r4.why))
console.log('direct join, another account\'s token:         ' + (r5.ok ? 'ACCEPTED' : 'refused: ' + r5.why))
ok(r1.ok && r2.ok, 'hosted Realtime itself accepts the database-signed tokens on their private channels' + (r1.ok && r2.ok ? '' : '. CAUSE: ' + cause(r1.ok ? r2.why : r1.why)))
ok(!r3.ok && !r4.ok && !r5.ok, 'and refuses a changed signature, a missing token and another account\'s token' + (r1.ok && r2.ok ? '' : ' (not conclusive while the line above fails)'))
const V = await client(tv.token), C = await client(tc.token), O = await client(to.token), N = await client(null)
const vEv = await join(V, 'ev:' + room), vCmd = await join(V, 'cmd:' + room), vRes = await join(V, 'res:' + room), vAsk = await join(V, 'ask:' + room), cEv = await join(C, 'ev:' + room), cCmd = await join(C, 'cmd:' + room), cRes = await join(C, 'res:' + room), cAsk = await join(C, 'ask:' + room)
const eight = [vEv, vCmd, vRes, vAsk, cEv, cCmd, cRes, cAsk], lost = eight.filter(j => j.st !== 'SUBSCRIBED')
for (const j of lost) console.log(`  ${eight.indexOf(j) < 4 ? 'overlay' : 'control'} link, ${j.name} channel: ${j.st}${j.why ? ' (' + j.why + ')' : ''}`)
ok(!lost.length, 'through the client library, an overlay link and a control link join their four private channels' + (!lost.length ? '' : r1.ok && r2.ok ? '. CAUSE: CLIENT LIBRARY: Realtime accepts these tokens directly, so the library is not sending them' : '. CAUSE: see the direct joins above'))
await say(cCmd, 'check-command'); await say(vCmd, 'view-command'); await say(cEv, 'forged-event'); await say(vEv, 'forged-event-2'); await say(vRes, 'forgedstate'); await say(cRes, 'forgedstate2'); await say(vAsk, 'check?'); await sleep(2500)
ok(vCmd.got.some(m => m.type === 'check-command'), 'a control link\'s command is delivered')
ok(!cCmd.got.some(m => m.type === 'view-command'), 'an overlay link\'s command is NOT delivered')
ok(!vEv.got.some(m => /forged/.test(m.type)) && !cEv.got.some(m => /forged/.test(m.type)), 'neither link can put anything on the event channel')
ok(!cRes.got.some(m => /forgedstate/.test(m.type)) && !vRes.got.some(m => /forgedstate/.test(m.type)), 'neither a view link nor a control link can publish game results')
ok(cAsk.got.some(m => m.type === 'check?'), 'a view link\'s question is delivered')
const oJoin = await join(O, 'cmd:' + room), nJoin = await join(N, 'cmd:' + room)
ok(oJoin.st !== 'SUBSCRIBED' && nJoin.st !== 'SUBSCRIBED', `another account's link and a caller with no token cannot join the private room (${oJoin.st}, ${nJoin.st})`)
const pub = await join(await client(null), 'cmd:' + room, false)   // (a fresh connection: the one above already holds a refused private channel of this name); if (pub.st === 'SUBSCRIBED') { await say(pub, 'public-inject'); await say(cCmd, 'check-2'); await sleep(2000) }
ok(pub.st !== 'SUBSCRIBED' || (!vCmd.got.some(m => m.type === 'public-inject') && !pub.got.some(m => m.type === 'check-2')), pub.st === 'SUBSCRIBED' ? 'a public channel with the same name is a separate room: nothing crosses (turn "Allow public access" off after the lockdown)' : 'public channels are switched off')
// a relay token must open nothing else on this project
{ const H = { apikey: E.LL_KEY, Authorization: 'Bearer ' + tc.token, 'Content-Type': 'application/json' }, tryIt = async (u, o) => { try { const r = await fetch(E.LL_URL + u, { headers: H, ...o }); return { s: r.status, t: (await r.text()).slice(0, 200) } } catch (e) { return { s: 0, t: String(e) } } }
  const prof = await tryIt('/rest/v1/profiles?select=id'), keysT = await tryIt('/rest/v1/access_keys?select=id'), pair = await tryIt('/rest/v1/rpc/create_pair_code', { method: 'POST', body: '{}' }), up = await tryIt('/storage/v1/object/sfx/' + JSON.parse(Buffer.from(tc.token.split('.')[1], 'base64url')).sub + '/x.mp3', { method: 'POST', body: 'x' })
  ok((prof.s >= 400 || prof.t === '[]') && (keysT.s >= 400 || keysT.t === '[]') && pair.s >= 400 && up.s >= 400, `a relay token used against the database API and file storage gets nothing (profiles ${prof.s}, links ${keysT.s}, pairing ${pair.s}, upload ${up.s})`) }
if (E.LL_HOST) { console.log(`game host link: token ${th.ok ? 'issued' : 'REFUSED (' + (th.error || 'no answer') + (th.error === 'slow' ? ': too many key calls from this computer in the last minute, wait a minute and run again' : '') + ')'}, same room as the overlay link: ${th.ok ? th.room === room : 'n/a'}, may send on ${send(th)}; overlay link may send on ${send(tv)}`)
  ok(th.ok && th.room === room && (th.send || []).includes('res') && !(tv.send || []).includes('res'), 'the game host link gets a token for this account that may publish results (and the overlay link\'s may not)')
  if (th.ok) { const Hc = await client(th.token), hRes = await join(Hc, 'res:' + room), hd = await raw('res:' + room, th.token)
    console.log(`game host link, results channel: direct join ${hd.ok ? 'accepted' : 'REFUSED: ' + hd.why}; through the library ${hRes.st}${hRes.st === 'SUBSCRIBED' ? '' : ' (' + hRes.why + ')'}; the control link is ${cRes.got.closed ? 'NO LONGER' : 'still'} listening there`)
    const sent = hRes.st === 'SUBSCRIBED' ? await say(hRes, 'hoststate') : 'not sent'; await sleep(2500)
    ok(cRes.got.some(m => m.type === 'hoststate'), 'a game host link can publish game results' + (cRes.got.some(m => m.type === 'hoststate') ? '' : ` (send answered: ${clean(sent)})`)) }
  else ok(false, 'a game host link can publish game results (not tested: no token)') }
if (E.LL_DEVICE) { console.log(`linked computer: token ${td.ok ? 'issued' : 'REFUSED (' + (td.error || 'no answer') + ')'}, may send on ${send(td)}`)
  if (td.ok) { const D = await client(td.token), dEv = await join(D, 'ev:' + td.room); await say(dEv, 'device-event'); await sleep(2000); ok(td.room === room && vEv.got.some(m => m.type === 'device-event'), 'the linked computer can publish events and the pages receive them' + (dEv.st === 'SUBSCRIBED' ? '' : ` (${dEv.st}: ${dEv.why})`)) }
  else ok(false, 'the linked computer can publish events and the pages receive them (not tested: no token)') }
// (kept after everything that needs a new token; the expiry test below only uses the connection it already has)
// abuse protection as the hosted gateway presents callers
{ const out = []; for (let i = 0; i < 25; i++) out.push((await rpc('key_access', { p_key: 'llk_' + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url') })).error)
  ok(out[0] === 'key' && out[24] === 'slow', 'made-up keys are turned away after 20 a minute (wait a minute before running this script again)')
  const after = await rpc('relay_token', { p_key: E.LL_VIEW })
  ok(after.ok === false && after.error === 'slow', 'and for that minute the same caller gets no token even with a valid link (' + (after.ok ? 'a token was issued' : after.error) + ')') }
if (E.LL_EXPIRY) { console.log('waiting 6 minutes without renewing the control token...'); await sleep(360000); await say(cCmd, 'after-expiry'); await sleep(2500)
  ok(cCmd.got.closed === true || !vCmd.got.some(m => m.type === 'after-expiry'), 'a connection whose token ran out can no longer send (this is what cuts off a removed link)') }
console.log(`hosted relay check: passed ${pass}, failed ${fail}`); process.exit(fail ? 1 : 0)
