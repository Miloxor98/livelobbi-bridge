// Security gates (QA-008, QA-011, QA-012, QA-013): private links, relay tokens and the server rules Realtime applies to them.
// What this proves: the database's own decisions (who gets which token, what each token may listen to and send, what a token
// cannot touch). What it cannot prove: that the hosted Realtime service applies those rules; that is supabase/tests/relay-check.mjs.
import crypto from 'crypto'; import fs from 'fs'
import { makeDb, tally, throws, SITE, RELAY_SECRET } from './pg.mjs'
const T = tally('security'), ok = T.ok
const x = await makeDb({ security: true })
const uid = () => crypto.randomUUID()
const acct = async (h, plan = 'free') => { const id = uid(); await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, $3)`, [id, h, plan]); return id }
const A = await acct('alpha', 'premium'), B = await acct('bravo')
const asUser = who => x.as(x.user, 'authenticated', who), asAnon = () => x.as(x.user, 'anon')
const mk = async (who, caps, label) => { await asUser(who); return x.rpc(x.user, 'create_access_key', { p_caps: `{${caps.join(',')}}`, p_label: label || null }) }
const anon = async (fn, args) => { await asAnon(); return x.rpc(x.user, fn, args) }
const dec = t => JSON.parse(Buffer.from(t.split('.')[1], 'base64url'))
const sigOk = t => { const [h, b, s] = t.split('.'); return crypto.createHmac('sha256', RELAY_SECRET).update(h + '.' + b).digest('base64url') === s }
const device = async who => { await asUser(who); const code = (await x.rpc(x.user, 'create_pair_code', {})).code; await asAnon(); return x.rpc(x.user, 'bridge_pair', { p_code: code, p_install: uid(), p_name: 'pc', p_platform: 'darwin', p_version: '3.4.0' }) }

// ---------- private links ----------
const Av = await mk(A, ['view'], 'OBS <b>main</b>'), Ac = await mk(A, ['control'], 'Phone'), Avv = await mk(A, ['view', 'voice']), Ao = await mk(A, ['voice']), Ar = await mk(A, ['view', 'report'], 'Second PC'), Bc = await mk(B, ['control', 'view'])
ok(/^llk_[A-Za-z0-9_-]{43}$/.test(Av.key) && Av.key !== Ac.key, 'a private key is 32 random bytes with a recognisable prefix')
await asUser(A); let rows = await x.q(`select id, label, caps, hint from public.access_keys order by created_at`, [], x.user)
ok(rows.length === 5 && rows[0].label === 'OBS bmainb' && rows[0].hint === Av.key.slice(-4), 'the owner sees their links (label cleaned, last 4 characters only)')
ok((await throws(x.q(`select key_hash from public.access_keys`, [], x.user)))?.code === '42501', 'nobody can read stored key hashes')
ok(!JSON.stringify(await x.q(`select * from public.access_keys`)).includes(Av.key), 'the key itself is not stored anywhere')
await asUser(B); ok((await x.q(`select count(*)::int n from public.access_keys`, [], x.user))[0].n === 1, 'accounts see only their own links')
ok((await x.rpc(x.user, 'revoke_access_key', { p_id: Av.id })) === false, 'an account cannot remove another account\'s link')
await asAnon(); ok((await throws(x.q(`select 1 from public.access_keys`, [], x.user)))?.code === '42501', 'signed-out callers cannot list links')
ok(!!(await throws(x.rpc(x.user, 'create_access_key', { p_caps: '{view}', p_label: 'x' }))), 'signed-out callers cannot create links')
ok(/nothing to allow/.test((await throws(mk(A, ['admin', 'owner'])))?.message || ''), 'unknown permissions are refused')

// ---------- what a link can see (QA-012) ----------
let r = await anon('key_access', { p_key: Av.key })
ok(r.ok && r.handle === 'alpha' && r.premium === true && r.caps.join() === 'view' && r.verified === false, 'a view link answers for its own account: ' + JSON.stringify(r))
r = await anon('key_access', { p_key: Bc.key }); ok(r.ok && r.handle === 'bravo' && r.premium === false, 'account B\'s link answers for B only (no Premium there)')
for (const bad of ['', 'llk_' + 'A'.repeat(43), Av.key.slice(0, -1), "llk_' or 1=1 --", null]) ok((await anon('key_access', { p_key: bad })).ok === false, 'unknown key refused: ' + String(bad).slice(0, 14))
ok((await x.q(`select last_used from public.access_keys where id = $1`, [Av.id]))[0].last_used !== null, 'use of a link is noted (so unused ones can be spotted)')

// ---------- relay tokens ----------
const tv = await anon('relay_token', { p_key: Av.key }), tc = await anon('relay_token', { p_key: Ac.key }), tb = await anon('relay_token', { p_key: Bc.key }), tr = await anon('relay_token', { p_key: Ar.key })
const RELAY_ROLE = (await x.q(`select v from public.ll_settings where k = 'relay_role'`))[0].v, MODES = RELAY_ROLE === 'll_relay' ? ['ll_relay', 'authenticated'] : ['authenticated']
ok(RELAY_ROLE === (x.realtime === 'open' ? 'll_relay' : 'authenticated'), `relay tokens use the ${RELAY_ROLE} role (Realtime is ${x.realtime === 'open' ? 'open: the relay role could be given rights' : 'hosted: it could not, so the authenticated role is used and verified'})`)
const DA = await device(A), DB = await device(B)
const td = await anon('relay_token_device', { p_device: DA.device_id, p_secret: DA.secret })
ok(tv.ok && sigOk(tv.token) && sigOk(tc.token) && sigOk(td.token), 'tokens are signed with the relay secret')
const cv = dec(tv.token), cc = dec(tc.token), cd = dec(td.token), cr = dec(tr.token)
ok(cv.exp - cv.iat === 300 && cv.role === (await x.q(`select v from public.ll_settings where k = 'relay_role'`))[0].v && cv.sub === Av.id && cv.sub !== A, 'a token lasts 5 minutes, names the link (never the account) and carries the relay-only database role')
const room = tv.room
ok(room === tc.room && room === td.room && room !== tb.room && !room.includes('alpha') && /^[a-f0-9]{32}$/.test(room), 'one opaque room per account, shared by its links and computers')
ok(cv.ll_send.join() === `ask:${room}` && cv.ll_listen.length === 4, 'view link: listens to everything, may only ask questions (no state, no winners, no commands)')
ok(cr.ll_send.join() === `ask:${room},res:${room}`, 'game host link (view + report): may also publish game state and winners, still no commands')
ok(cc.ll_send.join() === `ask:${room},cmd:${room}` && !cc.ll_send.includes(`ev:${room}`) && !cc.ll_send.includes(`res:${room}`), 'control link: may send commands, never TikTok events or game results')
ok(cd.ll_send.join() === `ev:${room},cmd:${room},res:${room},ask:${room}` && cd.ll_listen.length === 4, 'linked computer: the only sender of TikTok events')
ok((await anon('relay_token', { p_key: Ao.key })).error === 'caps', 'a voice-only key gets no relay token')
ok((await anon('relay_token', { p_key: 'llk_' + 'x'.repeat(43) })).error === 'key' && (await anon('relay_token_device', { p_device: DA.device_id, p_secret: 'no' })).error === 'auth', 'wrong key or device secret: no token')

// ---------- the rules Realtime applies (channel by channel, read and send) ----------
await x.q(`insert into realtime.messages (topic, extension) values ('probe', 'broadcast')`)
const rt = await x.api()
const can = async (claims, topic, what) => {
  await rt.query('reset role'); await rt.query(`select set_config('request.jwt.claims', $1, false), set_config('realtime.topic', $2, false)`, [JSON.stringify(claims || { role: 'anon' }), topic])
  await rt.query(`set role ${claims ? claims.role : 'anon'}`)
  // a role with no rights on the table at all (the relay role on hosted Supabase) can do nothing: that counts as refused
  if (what === 'listen') { try { return (await rt.query(`select count(*)::int n from realtime.messages`)).rows[0].n > 0 } catch (e) { if (e.code === '42501') return false; throw e } }
  try { await rt.query(`insert into realtime.messages (topic, extension, payload) values ($1, 'broadcast', '{}')`, [topic]); return true } catch (e) { return e.code === '42501' ? false : (() => { throw e })() }
}
const cb = dec(tb.token), cdb = dec((await anon('relay_token_device', { p_device: DB.device_id, p_secret: DB.secret })).token)
const ALL = ['ev', 'cmd', 'res', 'ask'], want = { view: { listen: ALL, send: ['ask'] }, host: { listen: ALL, send: ['ask', 'res'] }, control: { listen: ALL, send: ['ask', 'cmd'] }, device: { listen: ALL, send: ALL } }
let wrong = []
for (const mode of MODES) for (const [name, claims] of [['view', cv], ['host', cr], ['control', cc], ['device', cd]]) for (const ch of ALL) for (const what of ['listen', 'send'])
  if (await can({ ...claims, role: mode }, `${ch}:${room}`, what) !== want[name][what].includes(ch)) wrong.push(`${mode} ${name} ${what} ${ch}`)
ok(wrong.length === 0, 'every link kind can listen and send exactly where it should (4 kinds x 4 channels x 2 directions, under both possible token roles: 64 combinations)' + (wrong.length ? ': ' + wrong.join(', ') : ''))
wrong = []
for (const [name, claims] of [['B control', cb], ['B computer', cdb], ['signed out', null], ['signed in, no relay token', { role: 'authenticated', sub: B }], ['relay role, no claims', { role: 'll_relay', sub: B }]]) for (const ch of ALL) for (const what of ['listen', 'send'])
  if (await can(claims, `${ch}:${room}`, what)) wrong.push(`${name} ${what} ${ch}`)
ok(wrong.length === 0, 'cross-account: another account\'s link or computer, a signed-out caller and a plain signed-in user can do nothing in A\'s room (40 combinations)' + (wrong.length ? ': ' + wrong.join(', ') : ''))
ok(!(await can(cc, 'room:alpha', 'listen')) && !(await can(cc, 'room:alpha', 'send')) && !(await can(cc, `ev:${room}x`, 'listen')), 'a token is good for its listed channels only (not the old room name, not a look-alike)')
ok(!(await can({ ...cc, ll_send: undefined, ll_listen: undefined }, `cmd:${room}`, 'send')), 'a token without relay claims cannot send')

// ---------- a relay token is not an account: it reaches nothing but the relay (checked against everything that exists) ----------
const tables = (await x.q(`select schemaname || '.' || tablename t from pg_tables where schemaname in ('public', 'storage', 'auth', 'vault')`)).map(r => r.t)
const funcs = (await x.q(`select p.oid::regprocedure::text f, p.proname n, p.pronargs a from pg_proc p where p.pronamespace = 'public'::regnamespace`))
const tok = await x.api()
for (const mode of MODES) {
  await tok.query('reset role'); await tok.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ ...cc, role: mode })]); await tok.query(`set role ${mode}`)
  const tq = async (q, p) => { try { return (await tok.query(q, p)).rows } catch (e) { return { err: e.code } } }
  const readable = []; for (const t of tables) { const r = await tq(`select count(*)::int n from ${t}`); if (!r.err && r[0].n > 0) readable.push(t) }
  ok(readable.length === 0, `${mode} token: not one row can be read from any of the ${tables.length} tables` + (readable.length ? ': ' + readable.join(', ') : ''))
  const wrote = []
  for (const [q, p] of [[`insert into public.profiles (id, tiktok) values ($1, 'ghost')`, [cc.sub]], [`update public.profiles set tiktok = 'x'`], [`delete from public.access_keys`], [`insert into public.entitlements (profile_id, kind) values ($1, 'premium_lifetime')`, [A]],
    [`insert into storage.objects (bucket_id, name) values ('sfx', $1)`, [cc.sub + '/a.mp3']], [`insert into storage.objects (bucket_id, name) values ('sfx', $1)`, [A + '/a.mp3']], [`insert into public.voice_usage (profile_id, month, chars) values ($1, '2026-12', 1)`, [A]], [`insert into public.signature_themes values ($1, 'c_x_abc')`, [A]]]) {
    const r = await tq(q + ' returning 1', p); if (!r.err && r.length) wrote.push(q.slice(0, 40)) }
  ok(wrote.length === 0, `${mode} token: nothing can be created, changed or removed, in the database or in file storage` + (wrote.length ? ': ' + wrote.join(' | ') : ''))
  // every function: either not callable at all, or it answers nothing useful for a token that is not an account
  const mustFail = ['create_pair_code', 'create_access_key', 'admin_verify_handle', 'voice_begin', 'voice_refund', 'll_claim_themes', 'll_relay_secret', 'll_relay_token', 'll_retention']
  let bad = []
  for (const n of mustFail) { const f = funcs.find(z => z.n === n); const args = Array.from({ length: f.a }, () => 'null').join(','); const r = await tq(`select public.${n}(${args})`); if (!r.err) bad.push(n) }
  const callable = (await x.q(`select p.proname n from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege($1, p.oid, 'execute')`, [mode])).map(r => r.n)
  ok(bad.length === 0 && (mode !== 'll_relay' || callable.every(n => ['norm_handle'].includes(n))), `${mode} token: no dashboard, admin, voice or internal function works` + (mode === 'll_relay' ? ' (the relay role can call nothing in the app at all)' : '') + (bad.length ? ': ' + bad.join(',') : '') + (mode === 'll_relay' && !callable.every(n => ['norm_handle'].includes(n)) ? ' callable: ' + callable.join(',') : ''))
  if (mode === 'authenticated') ok((await tq(`select public.my_access() v`))[0].v === null && (await tq(`select public.revoke_access_key($1) v`, [Av.id]))[0].v === false && (await tq(`select public.revoke_device($1) v`, [DA.device_id]))[0].v === false, 'authenticated-role token: the functions it can call answer nothing and change nothing')
}

// ---------- removing a link or a computer ----------
await asUser(A); ok(await x.rpc(x.user, 'revoke_access_key', { p_id: Ac.id }) === true, 'the owner removes one link')
ok((await anon('relay_token', { p_key: Ac.key })).error === 'key' && (await anon('key_access', { p_key: Ac.key })).ok === false, 'a removed link gets no new token and no answers (an open connection ends when its 5 minute token runs out)')
ok((await anon('relay_token', { p_key: Av.key })).ok === true, 'the account\'s other links are untouched')
await asUser(A); await x.rpc(x.user, 'revoke_device', { p_id: DA.device_id })
ok((await anon('relay_token_device', { p_device: DA.device_id, p_secret: DA.secret })).error === 'revoked' && (await anon('bridge_access', { p_device: DA.device_id, p_secret: DA.secret })).ok === false, 'a removed computer gets no new token and no answers')

// ---------- pages on the streaming computer ask the Bridge (no key in the link) ----------
r = await anon('bridge_access', { p_device: DB.device_id, p_secret: DB.secret }); ok(r.ok && r.handle === 'bravo' && r.premium === false, 'a linked computer answers for its own account')
ok((await anon('bridge_access', { p_device: DB.device_id, p_secret: DA.secret })).ok === false, 'with the wrong secret it answers nothing')

// ---------- AI voices permission (QA-013) ----------
r = await anon('key_access', { p_key: Avv.key }); ok(r.caps.includes('voice') && !(await anon('key_access', { p_key: Av.key })).caps.includes('voice'), 'only a link made for Chat Voices carries the voice permission')

// ---------- TikTok @ ownership (QA-008) ----------
const ADM = await acct('boss'); await x.q(`update public.profiles set is_admin = true where id = $1`, [ADM])
await asUser(B); await x.q(`update public.profiles set tiktok_verified_at = now(), tiktok_verified_by = id where id = $1`, [B], x.user).catch(e => { if (e.code !== '42501') throw e })
ok((await x.q(`select tiktok_verified_at v from public.profiles where id = $1`, [B]))[0].v === null, 'nobody can mark their own @ as verified')
ok((await throws(x.rpc(x.user, 'admin_verify_handle', { p_profile: B, p_on: true })))?.code === '42501', 'only an admin can verify an @')
await asUser(ADM); ok(await x.rpc(x.user, 'admin_verify_handle', { p_profile: B, p_on: true }) === true && (await anon('key_access', { p_key: Bc.key })).verified === true, 'an admin verifies an @')
ok((await x.q(`select count(*)::int n from public.admin_audit where action = 'handle_verify' and target = $1 and admin_id = $2`, [B, ADM]))[0].n === 1, 'and it is in the audit log')
await asUser(ADM); ok((await x.q(`select is_admin from public.profiles where id = $1`, [ADM], x.user))[0].is_admin === true && (await x.q(`select public.my_access() v`, [], x.user))[0].v.admin === true, 'the admin is still themselves afterwards')
await asUser(B); await x.q(`update public.profiles set relay = 'local' where id = $1`, [B], x.user)
ok((await x.q(`select tiktok_verified_at v from public.profiles where id = $1`, [B]))[0].v !== null, 'saving the profile without changing the @ keeps it verified')
await x.q(`update public.profiles set tiktok = 'Bravo' where id = $1`, [B], x.user)
ok((await x.q(`select tiktok_verified_at v from public.profiles where id = $1`, [B]))[0].v !== null, 'changing only capital letters is the same @')
await x.q(`update public.profiles set tiktok = 'bravo2' where id = $1`, [B], x.user)
ok((await x.q(`select tiktok_verified_at v, tiktok_verified_by b from public.profiles where id = $1`, [B]))[0].v === null, 'changing the @ clears the verification')
await x.q(`update public.profiles set tiktok_verified_at = now() where id = $1`, [ADM]); await x.q(`update public.profiles set tiktok = 'boss2' where id = $1`, [ADM])
ok((await x.q(`select tiktok_verified_at v from public.profiles where id = $1`, [ADM]))[0].v === null, 'also when the server or an admin changes it')

// ---------- nothing private in diagnostics ----------
const DC = await device(B); await x.q(`update public.devices set created_at = now() - interval '1 hour'`)
await anon('bridge_sync', { p_device: DC.device_id, p_secret: DC.secret, p_events: [{ id: uid(), t: Date.now(), k: 'diag', d: `relay failed for ${Av.key} with ${tv.token} at https://livelobbi.com/play/x/?u=a#k=${Av.key}` }], p_now: Date.now() })
const kept = (await x.q(`select detail from public.app_events where kind = 'diag' order by server_at desc limit 1`))[0].detail
ok(!kept.includes('llk_') && !kept.includes('eyJ') && !kept.includes(Av.key.slice(8, 20)), 'private keys and tokens are removed from diagnostics: ' + kept)

// ---------- limits ----------
await x.q(`delete from public.access_keys where profile_id = $1`, [B]); let last
for (let i = 0; i < 51; i++) { await x.q(`delete from public.ll_rate`); last = await throws(mk(B, ['view'])) }
ok(/50 private links/.test(last?.message || '') && (await x.q(`select count(*)::int n from public.access_keys where profile_id = $1`, [B]))[0].n === 50, 'at most 50 live links per account')

// ---------- abuse protection (QA-030) ----------
{
  await x.q(`delete from public.ll_rate`)
  const from = async ip => { await asAnon(); await x.user.query(`select set_config('request.headers', $1, false)`, [JSON.stringify({ 'cf-connecting-ip': ip, 'x-forwarded-for': '9.9.9.9, ' + ip })]) }
  const call = (fn, args) => x.rpc(x.user, fn, args)
  await from('203.0.113.7'); let out = []
  for (let i = 0; i < 25; i++) out.push((await call('key_access', { p_key: 'llk_' + crypto.randomBytes(32).toString('base64url') })).error)
  ok(out.slice(0, 20).every(e => e === 'key') && out.slice(20).every(e => e === 'slow'), 'a caller sending keys that do not exist is turned away after 20 a minute')
  ok((await call('key_access', { p_key: Av.key })).error === 'slow' && (await call('relay_token', { p_key: Av.key })).error === 'slow', 'while turned away, that caller gets nothing, even with a real key')
  const writes = (await x.q(`select coalesce(sum(n), 0)::int n from public.ll_rate where bucket = 'bad:203.0.113.7'`))[0].n
  ok(writes === 20, `and costs the database nothing more than a lookup (counter stopped at ${writes})`)
  await from('198.51.100.4'); ok((await call('key_access', { p_key: Av.key })).ok === true, 'other callers are not affected')
  await x.user.query(`select set_config('request.headers', $1, false)`, [JSON.stringify({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1', 'cf-connecting-ip': '198.51.100.9' })])
  ok((await call('key_access', { p_key: Av.key })).ok === true, 'the caller\'s address comes from the gateway\'s own header, so a forged forwarding header changes nothing')
  out = []; for (let i = 0; i < 33; i++) out.push((await call('relay_token', { p_key: Av.key })).error || 'ok')
  ok(out.filter(e => e === 'ok').length === 30 && out.slice(30).every(e => e === 'slow'), 'one link can ask for at most 30 relay tokens a minute (a page needs one every 3 minutes)')
  ok((await call('relay_token', { p_key: Ar.key })).ok === true, 'the account\'s other links are not slowed by it')
  out = []; for (let i = 0; i < 33; i++) out.push((await call('relay_token_device', { p_device: DB.device_id, p_secret: DB.secret })).error || 'ok')
  ok(out.filter(e => e === 'ok').length <= 30 && out[32] === 'slow', 'one computer likewise')
  await from('192.0.2.50'); out = []; for (let i = 0; i < 23; i++) out.push((await call('relay_token_device', { p_device: DB.device_id, p_secret: 'wrong' + i })).error)
  ok(out[0] === 'auth' && out[22] === 'slow', 'guessing a computer\'s secret is limited per caller')
  await x.q(`delete from public.ll_rate`); let made = 0, err = null
  for (let i = 0; i < 14; i++) { try { await mk(A, ['view']); made++ } catch (e) { err = e.message } }
  ok(made === 12 && /Too many new links/.test(err || ''), 'an account can create at most 12 private links in 10 minutes')
  await x.q(`delete from public.ll_rate`); await x.user.query(`select set_config('request.headers', '', false)`)
}

// ---------- another rule on Realtime's table would undo ours: the migration refuses to run next to one ----------
{
  await x.q(`create policy "anyone in" on realtime.messages for select to authenticated using (true)`)
  const e = await throws(x.run(SITE + 'supabase/migrations/2026-12-security.sql'))
  ok(/already has other rules \(anyone in\)/.test(e?.message || ''), 'the migration stops if Realtime already has a broader rule: ' + (e?.message || 'it ran').slice(0, 70))
  const pre = await x.admin.query(fs.readFileSync(SITE + 'supabase/preflight-security.sql', 'utf8'))
  ok(JSON.stringify(pre.map(r => r.rows)).includes('anyone in'), 'and the security preflight lists that rule')
  await x.q(`drop policy "anyone in" on realtime.messages`)
}

// ---------- AI voices: counted per account, reserved atomically (QA-026, QA-027) ----------
{
  const V = await acct('voicy', 'premium'), F = await acct('freebie'), mo = new Date().toISOString().slice(0, 7)
  const vk = await mk(V, ['view', 'voice']), plain = await mk(V, ['view']), fk = await mk(F, ['view', 'voice'])
  const svc = async (fn, args) => { await x.as(x.user, 'service_role'); return x.rpc(x.user, fn, args) }
  const begin = (o = {}) => svc('voice_begin', { p_key: vk.key, p_handle: 'voicy', p_legacy: false, p_free: '{}', p_chars: 100, p_req: uid(), p_cap: 1000, ...o })
  await asAnon(); ok((await throws(x.rpc(x.user, 'voice_begin', { p_key: vk.key, p_handle: 'voicy', p_legacy: true, p_free: '{}', p_chars: 1, p_req: uid(), p_cap: 1000 })))?.code === '42501', 'only the server can call the voice functions')
  // usage recorded under the @ before this change moves to the account
  await x.q(`insert into public.tts_usage (handle, month, chars) values ('voicy', $1, 250), ('nobody.here', $1, 999)`, [mo]); await x.run(SITE + 'supabase/migrations/2026-12-security.sql')
  let r = await begin({ p_chars: 0 }); ok(r.ok && r.used === 250, 'usage recorded under the @ so far is carried over to the account (250)')
  await x.run(SITE + 'supabase/migrations/2026-12-security.sql'); r = await begin({ p_chars: 0 }); ok(r.used === 250, 'running the migration again does not double it')
  r = await begin(); ok(r.ok && r.used === 350, 'characters are taken when the request starts')
  await x.as(x.user, 'authenticated', V); await x.q(`update public.profiles set tiktok = 'voicy.new' where id = $1`, [V], x.user)
  r = await begin({ p_handle: 'voicy.new', p_chars: 0 }); ok(r.ok && r.used === 350 && r.handle === 'voicy.new', 'changing the @ keeps the month\'s usage (it belongs to the account)')
  ok((await begin({ p_handle: 'voicy' })).error === 'handle', 'the old @ no longer works with this key')
  // one reservation, one voice (QA-031)
  const rid = uid(); const first = await begin({ p_handle: null, p_req: rid }); r = await begin({ p_handle: null, p_req: rid })
  ok(first.ok && !r.ok && r.error === 'repeat' && r.status === 409 && (await begin({ p_handle: null, p_chars: 0 })).used === 450, 'a second request with the same id is refused, not charged, and gets no voice')
  r = await begin({ p_handle: null, p_req: rid, p_chars: 5 }); ok(r.error === 'repeat' && (await begin({ p_handle: null, p_chars: 0 })).used === 450, 'the same id with a different message is refused too (nothing is charged or changed)')
  ok((await begin({ p_handle: null, p_req: rid, p_key: fk.key, p_free: '{freebie}' })).error === 'bad', 'a request id cannot be reused by another account')
  const cs0 = await Promise.all(Array.from({ length: 8 }, () => x.api())); for (const c of cs0) await x.as(c, 'service_role')
  const same = uid(), race = await Promise.all(Array.from({ length: 24 }, (_, i) => x.rpc(cs0[i % 8], 'voice_begin', { p_key: vk.key, p_handle: null, p_legacy: false, p_free: '{}', p_chars: 10, p_req: same, p_cap: 1000 })))
  ok(race.filter(z => z.ok).length === 1 && race.filter(z => z.error === 'repeat').length === 23 && (await begin({ p_handle: null, p_chars: 0 })).used === 460, `24 requests with the same id at the same moment: exactly one is let through and charged once (${race.filter(z => z.ok).length} accepted)`)
  // failure handling
  ok(await svc('voice_refund', { p_req: rid }) === true && (await begin({ p_handle: null, p_chars: 0 })).used === 360, 'when the voice cannot be made the characters are given back')
  const twice = await Promise.all(cs0.map(c => x.rpc(c, 'voice_refund', { p_req: same })))
  ok(twice.filter(Boolean).length === 1 && await svc('voice_refund', { p_req: rid }) === false && (await begin({ p_handle: null, p_chars: 0 })).used === 350, 'giving back happens once, however many times and from however many servers it is asked')
  const retry = await Promise.all(cs0.map(c => x.rpc(c, 'voice_begin', { p_key: vk.key, p_handle: null, p_legacy: false, p_free: '{}', p_chars: 100, p_req: rid, p_cap: 1000 })))
  ok(retry.filter(z => z.ok).length === 1 && (await begin({ p_handle: null, p_chars: 0 })).used === 450, 'a request that was given back may be tried again with its id: once')
  await svc('voice_refund', { p_req: rid }); for (const c of cs0) await c.end()
  // 30 requests of 100 at the same moment with 650 left: exactly 6 may pass
  const cs = await Promise.all(Array.from({ length: 10 }, () => x.api())); for (const c of cs) await x.as(c, 'service_role')
  const res = await Promise.all(Array.from({ length: 30 }, (_, i) => x.rpc(cs[i % 10], 'voice_begin', { p_key: vk.key, p_handle: null, p_legacy: false, p_free: '{}', p_chars: 100, p_req: uid(), p_cap: 1000 })))
  const used = (await x.q(`select chars from public.voice_usage where profile_id = $1`, [V]))[0].chars
  ok(res.filter(z => z.ok).length === 6 && res.filter(z => z.error === 'limit').length === 24 && used === 950, `QA-027 thirty requests at once never pass the monthly limit (${res.filter(z => z.ok).length} accepted, used ${used} of 1000)`)
  ok((await begin({ p_handle: null })).error === 'limit' && (await begin({ p_handle: null, p_chars: 50 })).ok === true, 'at the limit: refused; something that still fits: accepted')
  // rate, across servers
  await x.q(`delete from public.voice_requests`); await x.q(`update public.voice_usage set chars = 0`); await x.q(`delete from public.ll_rate`)
  const many = await Promise.all(Array.from({ length: 50 }, (_, i) => x.rpc(cs[i % 10], 'voice_begin', { p_key: vk.key, p_handle: null, p_legacy: false, p_free: '{}', p_chars: 1, p_req: uid(), p_cap: 100000 })))
  ok(many.filter(z => z.ok).length <= 49 && many.filter(z => z.error === 'slow').length >= 1 && (await begin({ p_handle: null, p_chars: 1, p_cap: 100000 })).error === 'slow', `requests per minute are limited in the database, so the limit holds across every server (${many.filter(z => z.ok).length} of 50 at once accepted, then refused)`)
  await x.q(`delete from public.voice_requests`); await x.q(`delete from public.ll_rate`)
  // who may
  ok((await begin({ p_key: plain.key, p_handle: null })).error === 'caps', 'a plain overlay link cannot use voices')
  ok((await begin({ p_key: fk.key, p_handle: null })).error === 'premium' && (await begin({ p_key: fk.key, p_handle: null, p_free: '{freebie}' })).ok === true, 'an account without Premium is refused, unless it is on the server\'s free list')
  ok((await begin({ p_key: null, p_handle: 'voicy.new' })).error === 'key' && (await begin({ p_key: null, p_handle: 'voicy.new', p_legacy: true })).ok === true, 'an @ with no key: refused after the lockdown, accepted before it (and still counted per account)')
  ok((await begin({ p_key: null, p_handle: 'nobody.here', p_legacy: true })).error === 'premium', 'an @ that belongs to no account gets nothing')
  for (const c of cs) await c.end()
}

// ---------- Signature Themes belong to the account ----------
{
  const S1 = await acct('themed', 'premium'); await x.q(`update public.profiles set theme_addon = true where id = $1`, [S1])
  const h = crypto.createHash('sha256').update('livelobbi:themed').digest('hex'), sk = await mk(S1, ['view'])
  ok(await x.rpc(x.admin, 'll_claim_themes', { p_hash: h, p_ids: '{c_halo_ks9o,c_bad id}' }) === 1, 'the old list (by fingerprint of the @) is moved to the account that holds the @')
  let a = await anon('key_access', { p_key: sk.key }); ok(a.themes.join() === 'c_halo_ks9o' && a.theme === true, 'the account\'s link reports its themes')
  await x.as(x.user, 'authenticated', S1); await x.q(`update public.profiles set tiktok = 'themed2' where id = $1`, [S1], x.user)
  a = await anon('key_access', { p_key: sk.key }); ok(a.themes.join() === 'c_halo_ks9o' && a.handle === 'themed2', 'changing the @ keeps the themes')
  const S2 = await acct('themed'), s2k = await mk(S2, ['view']); ok((await anon('key_access', { p_key: s2k.key })).themes.length === 0, 'someone who takes the old @ afterwards gets none of them')
  await x.q(`update public.profiles set theme_addon = false where id = $1`, [S1]); ok((await anon('key_access', { p_key: sk.key })).themes.length === 0, 'without the add-on the themes are not reported')
  await x.as(x.user, 'authenticated', S2); ok((await x.q(`select count(*)::int n from public.signature_themes`, [], x.user))[0].n === 0 && !!(await throws(x.q(`insert into public.signature_themes values ($1, 'c_halo_ks9o')`, [S2], x.user))), 'nobody can read or claim another account\'s themes')
}

// ---------- no signing secret: the relay is simply off ----------
await x.q(`delete from vault.secrets`)
ok((await anon('relay_token', { p_key: Av.key })).error === 'off' && (await anon('key_access', { p_key: Av.key })).ok === true, 'without the signing secret relay tokens answer "off" and everything else works')
await x.q(`insert into vault.secrets values ('ll_relay_jwt_secret', $1)`, [RELAY_SECRET])

// ---------- every new function ----------
const fns = await x.q(`select p.proname n, p.prosecdef def, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
  exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') sp from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('create_access_key','revoke_access_key','rename_access_key','ll_key','ll_access','key_access','bridge_access','admin_verify_handle','ll_room','ll_relay_secret','ll_relay_token','relay_token','relay_token_device','ll_b64url','ll_device','ll_ip','ll_hit','ll_over','ll_claim_themes','voice_begin','voice_refund')`)
const openTo = { key_access: 'anon', bridge_access: 'anon', relay_token: 'anon', relay_token_device: 'anon', create_access_key: 'auth', revoke_access_key: 'auth', rename_access_key: 'auth', admin_verify_handle: 'auth' }
ok(fns.length === 21 && fns.every(f => f.sp && (openTo[f.n] === 'anon' ? f.anon && f.auth : openTo[f.n] === 'auth' ? !f.anon && f.auth : !f.anon && !f.auth)), 'all 21 new functions pin their search path and are reachable only as intended: ' + fns.filter(f => !(f.sp && (openTo[f.n] === 'anon' ? f.anon && f.auth : openTo[f.n] === 'auth' ? !f.anon && f.auth : !f.anon && !f.auth))).map(f => f.n).join(','))
await asAnon(); ok((await throws(x.q(`select public.ll_relay_secret()`, [], x.user)))?.code === '42501' && (await throws(x.q(`select * from public.ll_settings`, [], x.user)))?.code === '42501' && !!(await throws(x.q(`select * from vault.decrypted_secrets`, [], x.user))), 'the signing secret cannot be read through the API')

// ---------- lockdown: the old ways in are closed, the new ones stay ----------
await asAnon(); ok(await x.rpc(x.user, 'has_premium', { handle: 'alpha' }) === true && tv.legacy === true, 'before lockdown: old lookups by @ still answer, old relay rooms still served')
await x.run(SITE + 'supabase/migrations/2026-12-security-lockdown.sql')
await asAnon(); let closed = 0
for (const f of ['has_premium', 'has_theme_addon', 'has_voices', 'early_access']) if ((await throws(x.rpc(x.user, f, { handle: 'alpha' })))?.code === '42501') closed++
ok(closed === 4, 'after lockdown: nobody can ask about a typed @ any more (QA-012)')
r = await anon('relay_token', { p_key: Av.key }); ok(r.ok && r.legacy === false && (await anon('key_access', { p_key: Av.key })).premium === true, 'after lockdown: private links work, and clients are told to leave the old rooms')
await x.run(SITE + 'supabase/migrations/2026-12-security-lockdown-undo.sql')
await asAnon(); ok(await x.rpc(x.user, 'has_premium', { handle: 'alpha' }) === true, 'the lockdown can be undone')
await x.run(SITE + 'supabase/migrations/2026-12-security.sql'); await x.run(SITE + 'supabase/migrations/2026-12-phase1.sql'); await x.run(SITE + 'supabase/migrations/2026-12-security.sql')
ok((await anon('key_access', { p_key: Av.key })).ok === true && (await x.q(`select count(*)::int n from pg_policies where schemaname = 'realtime'`))[0].n === 2, 'both migrations can be run again in either order without losing links or doubling rules')
await asUser(B); await x.q(`update public.profiles set tiktok = 'bravo3' where id = $1`, [B], x.user).catch(() => {})
// ---------- taking it all out again (a failed rollout) ----------
{
  const keysBefore = (await x.q(`select count(*)::int n from public.access_keys`))[0].n, usage = (await x.q(`select coalesce(sum(chars), 0)::int n from public.voice_usage`))[0].n
  ok(/security layer is built on Phase 1/.test((await throws((async () => { await x.admin.query(`set ll.confirm = 'remove phase 1'`); try { await x.run(SITE + 'supabase/migrations/2026-12-phase1-rollback.sql') } finally { await x.admin.query('reset ll.confirm') } })()))?.message || ''), 'Phase 1 cannot be removed from under the security layer')
  await x.run(SITE + 'supabase/migrations/2026-12-phase1-disable.sql')
  ok((await throws(anon('key_access', { p_key: Av.key })))?.code === '42501' && (await x.q(`select count(*)::int n from public.access_keys`))[0].n === keysBefore, 'turning Phase 1 off also closes the private-link doors, and keeps every row')
  await x.run(SITE + 'supabase/migrations/2026-12-phase1.sql'); await x.run(SITE + 'supabase/migrations/2026-12-security.sql')
  ok((await anon('key_access', { p_key: Av.key })).ok === true, 'turning both back on restores them')
  await x.run(SITE + 'supabase/migrations/2026-12-security-lockdown.sql')
  const rb = SITE + 'supabase/migrations/2026-12-security-rollback.sql'
  ok(/Not removed/.test((await throws(x.run(rb)))?.message || ''), 'removing the security layer needs its confirmation line')
  await x.admin.query(`set ll.confirm = 'remove security'`); await x.run(rb); await x.admin.query('reset ll.confirm')
  const arch = (await x.q(`select table_name t from information_schema.tables where table_schema = 'security_archive'`)).map(r => r.t)
  const cnt = async p => (await x.q(`select count(*)::int n from security_archive.${arch.find(a => a.startsWith(p))}`))[0].n
  ok(await cnt('access_keys_') === keysBefore && (await x.q(`select count(*)::int n from public.access_keys`))[0].n === keysBefore && (await x.q(`select not has_table_privilege('authenticated', 'public.access_keys', 'select') and not has_table_privilege('anon', 'public.access_keys', 'select') v`))[0].v, 'removal archives every private link first and keeps them, closed (QA-117)')
  await asAnon(); ok(await x.rpc(x.user, 'has_premium', { handle: 'alpha' }) === true && (await x.q(`select count(*)::int n from pg_policies where schemaname = 'realtime'`))[0].n === 0, 'after removal the old lookups answer again (even if the lockdown had been run) and the relay rules are gone')
  ok(usage === 0 || (await x.q(`select coalesce(sum(chars), 0)::int n from public.tts_usage t join public.profiles p on public.norm_handle(p.tiktok) = t.handle`))[0].n >= usage, 'voice usage counted per account is written back under the current @, so the month\'s count survives')
  await asUser(B); await x.q(`update public.profiles set relay = 'local' where id = $1`, [B], x.user); await x.q(`update public.profiles set is_admin = true where id = $1`, [B], x.user).catch(e => { if (e.code !== '42501') throw e })
  ok((await x.q(`select is_admin from public.profiles where id = $1`, [B]))[0].is_admin === false, 'the profile guard still works after removal')
  await x.run(SITE + 'supabase/migrations/2026-12-security.sql')
  ok((await x.q(`select count(*)::int n from public.access_keys`))[0].n === keysBefore && (await x.q(`select count(*)::int n from pg_policies where schemaname = 'realtime'`))[0].n === 2, 'and the security migration can be run again afterwards, with the same private links (QA-117)')
}
const { fail } = T.done(); await x.close(); process.exit(fail ? 1 : 0)
