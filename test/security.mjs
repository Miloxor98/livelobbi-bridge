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
const Av = await mk(A, ['view'], 'OBS <b>main</b>'), Ac = await mk(A, ['control'], 'Phone'), Avv = await mk(A, ['view', 'voice']), Ao = await mk(A, ['voice']), Bc = await mk(B, ['control', 'view'])
ok(/^llk_[A-Za-z0-9_-]{43}$/.test(Av.key) && Av.key !== Ac.key, 'a private key is 32 random bytes with a recognisable prefix')
await asUser(A); let rows = await x.q(`select id, label, caps, hint from public.access_keys order by created_at`, [], x.user)
ok(rows.length === 4 && rows[0].label === 'OBS bmainb' && rows[0].hint === Av.key.slice(-4), 'the owner sees their links (label cleaned, last 4 characters only)')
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
const tv = await anon('relay_token', { p_key: Av.key }), tc = await anon('relay_token', { p_key: Ac.key }), tb = await anon('relay_token', { p_key: Bc.key })
const DA = await device(A), DB = await device(B)
const td = await anon('relay_token_device', { p_device: DA.device_id, p_secret: DA.secret })
ok(tv.ok && sigOk(tv.token) && sigOk(tc.token) && sigOk(td.token), 'tokens are signed with the relay secret')
const cv = dec(tv.token), cc = dec(tc.token), cd = dec(td.token)
ok(cv.exp - cv.iat === 300 && cv.role === 'authenticated' && cv.sub === Av.id && cv.sub !== A, 'a token lasts 5 minutes and names the link, never the account')
const room = tv.room
ok(room === tc.room && room === td.room && room !== tb.room && !room.includes('alpha') && /^[a-f0-9]{32}$/.test(room), 'one opaque room per account, shared by its links and computers')
ok(cv.ll_send.join() === `st:${room}` && cv.ll_listen.join() === `ev:${room},cmd:${room},st:${room}`, 'view link: listens to everything, may only report page state')
ok(cc.ll_send.join() === `cmd:${room},st:${room}` && !cc.ll_send.includes(`ev:${room}`), 'control link: may send commands, never TikTok events')
ok(cd.ll_send.join() === `ev:${room},cmd:${room},st:${room}` && cd.ll_listen.length === 3, 'linked computer: the only sender of TikTok events')
ok((await anon('relay_token', { p_key: Ao.key })).error === 'caps', 'a voice-only key gets no relay token')
ok((await anon('relay_token', { p_key: 'llk_' + 'x'.repeat(43) })).error === 'key' && (await anon('relay_token_device', { p_device: DA.device_id, p_secret: 'no' })).error === 'auth', 'wrong key or device secret: no token')

// ---------- the rules Realtime applies (channel by channel, read and send) ----------
await x.q(`insert into realtime.messages (topic, extension) values ('probe', 'broadcast')`)
const rt = await x.api()
const can = async (claims, topic, what) => {
  await rt.query('reset role'); await rt.query(`select set_config('request.jwt.claims', $1, false), set_config('realtime.topic', $2, false)`, [JSON.stringify(claims || { role: 'anon' }), topic])
  await rt.query(`set role ${claims ? 'authenticated' : 'anon'}`)
  if (what === 'listen') return (await rt.query(`select count(*)::int n from realtime.messages`)).rows[0].n > 0
  try { await rt.query(`insert into realtime.messages (topic, extension, payload) values ($1, 'broadcast', '{}')`, [topic]); return true } catch (e) { return e.code === '42501' ? false : (() => { throw e })() }
}
const cb = dec(tb.token), cdb = dec((await anon('relay_token_device', { p_device: DB.device_id, p_secret: DB.secret })).token)
const want = { view: { listen: ['ev', 'cmd', 'st'], send: ['st'] }, control: { listen: ['ev', 'cmd', 'st'], send: ['cmd', 'st'] }, device: { listen: ['ev', 'cmd', 'st'], send: ['ev', 'cmd', 'st'] } }
let wrong = []
for (const [name, claims] of [['view', cv], ['control', cc], ['device', cd]]) for (const ch of ['ev', 'cmd', 'st']) for (const what of ['listen', 'send'])
  if (await can(claims, `${ch}:${room}`, what) !== want[name][what].includes(ch)) wrong.push(`${name} ${what} ${ch}`)
ok(wrong.length === 0, 'every link kind can listen and send exactly where it should (18 combinations)' + (wrong.length ? ': ' + wrong.join(', ') : ''))
wrong = []
for (const [name, claims] of [['B control', cb], ['B computer', cdb], ['signed out', null], ['signed in, no relay token', { role: 'authenticated', sub: B }]]) for (const ch of ['ev', 'cmd', 'st']) for (const what of ['listen', 'send'])
  if (await can(claims, `${ch}:${room}`, what)) wrong.push(`${name} ${what} ${ch}`)
ok(wrong.length === 0, 'cross-account: another account\'s link or computer, a signed-out caller and a plain signed-in user can do nothing in A\'s room (24 combinations)' + (wrong.length ? ': ' + wrong.join(', ') : ''))
ok(!(await can(cc, 'room:alpha', 'listen')) && !(await can(cc, 'room:alpha', 'send')) && !(await can(cc, `ev:${room}x`, 'listen')), 'a token is good for its listed channels only (not the old room name, not a look-alike)')
ok(!(await can({ ...cc, ll_send: undefined, ll_listen: undefined }, `cmd:${room}`, 'send')), 'a token without relay claims cannot send')

// ---------- a relay token is not an account (a leaked link gives no dashboard access) ----------
const tok = await x.api(); await tok.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(cc)]); await tok.query('set role authenticated')
const tq = async (s, p) => { try { return (await tok.query(s, p)).rows } catch (e) { return { err: e.code } } }
const none = v => v.err === '42501' || v.length === 0
ok(none(await tq(`select * from public.profiles`)) && none(await tq(`select id from public.devices`)) && none(await tq(`select id from public.access_keys`)) && none(await tq(`select * from public.entitlements`)) && none(await tq(`select * from public.live_sessions`)) && none(await tq(`select * from public.app_events`)), 'with a control token: no profile, computer, link or membership can be read')
ok((await tq(`select public.my_access() v`))[0].v === null && (await tq(`select public.create_pair_code()`)).err && (await tq(`select public.create_access_key('{control}', 'x')`)).err, 'with a control token: no dashboard function works')
ok((await tq(`insert into public.profiles (id, tiktok) values ($1, 'ghost')`, [cc.sub])).err && (await tq(`update public.profiles set tiktok = 'x' returning id`)).length === 0 && (await tq(`select public.revoke_access_key($1) v`, [Av.id]))[0].v === false, 'with a control token: nothing can be created, changed or removed')
ok((await tq(`select public.admin_verify_handle($1, true)`, [A])).err === '42501', 'with a control token: no admin function works')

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
await asUser(B); await x.q(`update public.profiles set tiktok_verified_at = now(), tiktok_verified_by = id where id = $1`, [B], x.user)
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
for (let i = 0; i < 51; i++) last = await throws(mk(B, ['view']))
ok(/50 private links/.test(last?.message || '') && (await x.q(`select count(*)::int n from public.access_keys where profile_id = $1`, [B]))[0].n === 50, 'at most 50 live links per account')

// ---------- no signing secret: the relay is simply off ----------
await x.q(`delete from vault.secrets`)
ok((await anon('relay_token', { p_key: Av.key })).error === 'off' && (await anon('key_access', { p_key: Av.key })).ok === true, 'without the signing secret relay tokens answer "off" and everything else works')
await x.q(`insert into vault.secrets values ('ll_relay_jwt_secret', $1)`, [RELAY_SECRET])

// ---------- every new function ----------
const fns = await x.q(`select p.proname n, p.prosecdef def, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
  exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') sp from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('create_access_key','revoke_access_key','rename_access_key','ll_key','ll_access','key_access','bridge_access','admin_verify_handle','ll_room','ll_relay_secret','ll_relay_token','relay_token','relay_token_device','ll_b64url')`)
const openTo = { key_access: 'anon', bridge_access: 'anon', relay_token: 'anon', relay_token_device: 'anon', create_access_key: 'auth', revoke_access_key: 'auth', rename_access_key: 'auth', admin_verify_handle: 'auth' }
ok(fns.length === 14 && fns.every(f => f.sp && (openTo[f.n] === 'anon' ? f.anon && f.auth : openTo[f.n] === 'auth' ? !f.anon && f.auth : !f.anon && !f.auth)), 'all 14 new functions pin their search path and are reachable only as intended: ' + fns.filter(f => !(f.sp && (openTo[f.n] === 'anon' ? f.anon && f.auth : openTo[f.n] === 'auth' ? !f.anon && f.auth : !f.anon && !f.auth))).map(f => f.n).join(','))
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
const { fail } = T.done(); await x.close(); process.exit(fail ? 1 : 0)
