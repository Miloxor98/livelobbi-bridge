import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import fs from 'fs'
const db = new PGlite({ extensions: { pgcrypto } })
const R = (process.env.LL_SITE_REPO || new URL('../../ll-repo/', import.meta.url).pathname).replace(/\/?$/, '/')
let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m) } }
const q = async (s, p) => (await db.query(s, p)).rows
const as = async (role, uid) => { await db.exec(`reset role; select set_config('t.role','${role}',false), set_config('t.uid','${uid || ''}',false);`); if (role !== 'service') await db.exec(`set role ${role}`) }
await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('t.role', true), '') $$;
create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit int, allowed_mime_types text[]);
create table storage.objects (id serial, bucket_id text, name text);
create function storage.foldername(n text) returns text[] language sql as $$ select string_to_array(n, '/') $$;
grant usage on schema public, auth to anon, authenticated; grant execute on all functions in schema auth to anon, authenticated;
`)
await db.exec(fs.readFileSync(R + 'supabase.sql', 'utf8'))
await db.exec('grant select, insert, update on public.profiles to authenticated')
await db.exec(fs.readFileSync(R + 'supabase/migrations/2026-12-phase1.sql', 'utf8'))
await db.exec(fs.readFileSync(R + 'supabase/migrations/2026-12-phase1.sql', 'utf8'))   // safe to run twice
const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222', C = '33333333-3333-3333-3333-333333333333'
await db.exec(`insert into auth.users values ('${A}'),('${B}'),('${C}');
insert into public.profiles (id, tiktok, plan) values ('${A}','miloxor','free'),('${B}','nova.kid','pro'),('${C}','zay','free');`)
await db.exec(`update public.profiles set is_admin = true where tiktok = 'miloxor'`)

// ---- memberships ----
const prem = async h => (await q('select public.has_premium($1) v', [h]))[0].v
ok(await prem('nova.kid') === true, 'paid premium')
ok(await prem('zay') === false, 'free not premium')
await db.exec(`insert into public.entitlements (profile_id, kind) values ('${C}','founder')`)
ok(await prem('zay') === false, 'founder alone is not premium')
await db.exec(`insert into public.entitlements (profile_id, kind) values ('${C}','premium_lifetime')`)
ok(await prem('@ZAY') === true, 'lifetime is premium (case and @ ignored)')
ok((await q(`select public.has_voices('zay') v`))[0].v === false, 'lifetime has no AI voices')
ok((await q(`select public.has_theme_addon('zay') v`))[0].v === false, 'lifetime has no signature theme')
await db.exec(`insert into public.entitlements (profile_id, kind, ends_at) values ('${A}','premium_gift', now() - interval '1 day')`)
ok(await prem('miloxor') === false, 'expired gift')
await db.exec(`insert into public.entitlements (profile_id, kind, ends_at) values ('${A}','premium_gift', now() + interval '7 days')`)
ok(await prem('miloxor') === true, 'active gift')
await db.exec(`update public.entitlements set revoked_at = now() where profile_id = '${A}' and kind = 'premium_gift'`)
ok(await prem('miloxor') === false, 'revoked gift')
await db.exec(`insert into public.entitlements (profile_id, kind) values ('${C}','early:tts'), ('${C}','early:lobbiview')`)
ok(JSON.stringify((await q(`select public.early_access('zay') v`))[0].v.sort()) === '["lobbiview","tts"]', 'early access list')
ok((await q(`select public.early_access('nova.kid') v`))[0].v.length === 0, 'no early access')
let bad = false; try { await db.exec(`insert into public.entitlements (profile_id, kind) values ('${C}','everything')`) } catch { bad = true }
ok(bad, 'unknown membership kind rejected')
// renaming the TikTok @ keeps memberships
await as('authenticated', C); await db.exec(`update public.profiles set tiktok = 'zay.live' where id = '${C}'`); await as('service')
ok(await prem('zay.live') === true && await prem('zay') === false, 'membership follows the account, not the @')
// people cannot make themselves admin, paid or give themselves memberships
await as('authenticated', C)
await db.exec(`update public.profiles set is_admin = true, plan = 'pro' where id = '${C}'`)
let denied = false; try { await db.exec(`insert into public.entitlements (profile_id, kind) values ('${C}','ai_voices')`) } catch { denied = true }
ok(denied, 'cannot grant self a membership')
const acc = (await q('select public.my_access() v'))[0].v
ok(acc.lifetime && acc.founder && !acc.admin && !acc.paid && acc.premium && !acc.voices, 'my_access + no self-admin/self-pay')
let seeOther = (await q(`select count(*)::int n from public.entitlements where profile_id <> '${C}'`))[0].n
ok(seeOther === 0, 'only sees own memberships')
await as('anon'); let anonRead = false; try { await q('select * from public.entitlements') } catch { anonRead = true }
ok(anonRead, 'anon cannot read memberships')
await as('service')

// ---- pairing ----
await as('authenticated', A); const pc = (await q('select public.create_pair_code() v'))[0].v; await as('service')
ok(/^[A-Z2-9]{8}$/.test(pc.code), 'code format ' + pc.code)
const I1 = 'aaaaaaaa-0000-0000-0000-000000000001', I2 = 'aaaaaaaa-0000-0000-0000-000000000002'
await as('anon')
let r = (await q(`select public.bridge_pair($1, $2, 'Studio Mac', 'darwin', '3.3.0') v`, [pc.code.toLowerCase().slice(0, 4) + '-' + pc.code.slice(4), I1]))[0].v
ok(r.ok && r.secret.length === 64 && r.handle === 'miloxor', 'pair works (dash and lowercase ok)')
const D1 = r.device_id, S1 = r.secret
let r2 = (await q(`select public.bridge_pair($1, $2, 'x', 'win32', '3.3.0') v`, [pc.code, I2]))[0].v
ok(!r2.ok && r2.error === 'code', 'code is single use')
await as('authenticated', A); const pc2 = (await q('select public.create_pair_code() v'))[0].v; const pc3 = (await q('select public.create_pair_code() v'))[0].v; await as('anon')
r2 = (await q(`select public.bridge_pair($1, $2, 'x', 'win32', '3.3.0') v`, [pc2.code, I2]))[0].v
ok(!r2.ok, 'a newer code cancels the older one')
await as('service'); await db.exec(`update public.pair_codes set expires_at = now() - interval '1 second' where used_at is null`); await as('anon')
r2 = (await q(`select public.bridge_pair($1, $2, 'x', 'win32', '3.3.0') v`, [pc3.code, I2]))[0].v
ok(!r2.ok, 'expired code fails')
for (let i = 0; i < 9; i++) await q(`select public.bridge_pair('ZZZZZZZZ', $1, 'x', 'x', 'x') v`, [I2])
await as('authenticated', A); const pc4 = (await q('select public.create_pair_code() v'))[0].v; await as('anon')
r2 = (await q(`select public.bridge_pair($1, $2, 'Windows PC', 'win32', '3.3.0') v`, [pc4.code, I2]))[0].v
ok(!r2.ok && r2.error === 'wait', 'too many wrong tries from one install are slowed down')
r2 = (await q(`select public.bridge_pair($1, $2, 'Windows PC', 'win32', '3.3.0') v`, [pc4.code, 'aaaaaaaa-0000-0000-0000-000000000003']))[0].v
ok(r2.ok, 'second computer links')
const D2 = r2.device_id, S2 = r2.secret
let tableRead = false; try { await q('select * from public.pair_codes') } catch { tableRead = true }
ok(tableRead, 'anon cannot read codes')
await as('authenticated', A)
const devs = await q('select id, name from public.devices order by created_at')
ok(devs.length === 2, 'owner sees 2 computers')
let keyRead = false; try { await q('select secret_hash from public.devices') } catch { keyRead = true }
ok(keyRead, 'owner cannot read device keys')
ok((await q(`select public.rename_device($1, 'Gaming PC') v`, [D2]))[0].v, 'rename own')
await as('authenticated', B)
ok((await q(`select count(*)::int n from public.devices`))[0].n === 0, 'other account sees no computers')
ok((await q(`select public.revoke_device($1) v`, [D1]))[0].v === false, 'cannot remove someone else\'s computer')
await as('anon')

// ---- tracking ----
const now = Date.now(), room = 'ab'.repeat(16)
const ev = (k, x = {}) => ({ id: crypto.randomUUID(), t: now, k, room, h: 'miloxor', s: now - 60000, ...x })
const sync = async (d, s, list) => (await q('select public.bridge_sync($1, $2, $3::jsonb) v', [d, s, JSON.stringify(list)]))[0].v
let s1 = await sync(D1, 'wrong', [ev('start')])
ok(!s1.ok && s1.error === 'auth', 'wrong key rejected')
const e1 = ev('sess_start'), b1 = ev('sess_beat', { n: { gifts: 3, coins: 50, likes: 400, chats: 20, chatters: 9, peak: 120 }, tools: ['hangon', 'overlays', 'BAD TOOL!'] })
s1 = await sync(D1, S1, [ev('start'), ev('conn_ok'), e1, b1])
ok(s1.ok && s1.accepted === 4 && s1.handle === 'miloxor', 'sync accepted')
s1 = await sync(D1, S1, [e1, b1])
ok(s1.ok && s1.accepted === 0, 'repeated events ignored')
// the second computer watching the same LIVE: counted once, biggest numbers kept
await sync(D2, S2, [ev('sess_beat', { n: { gifts: 2, coins: 40, likes: 900, chats: 25, chatters: 10, peak: 100 }, tools: ['songs'] })])
await as('service')
let L = await q('select * from public.live_sessions')
ok(L.length === 1, 'one session for two computers')
ok(L[0].likes == 900 && L[0].coins == 50 && L[0].peak_viewers === 120 && L[0].devices.length === 2, 'max not sum')
ok(L[0].tools.sort().join() === 'hangon,overlays,songs', 'tools merged, junk dropped')
ok(L[0].live_beats === 3, 'live beats counted (start + 2 beats)')
// replayed old heartbeats (offline queue) never count as live time
await as('anon'); await sync(D1, S1, [{ ...ev('sess_beat', { n: { likes: 950 } }), t: now - 3600000 }]); await as('service')
L = await q('select live_beats, likes from public.live_sessions'); ok(L[0].live_beats === 3 && L[0].likes == 950, 'replayed beat updates counts, not live time')
// server-checked 15 minutes: fake the server clock by moving srv_first back, with few beats -> still not verified
await db.exec(`update public.live_sessions set srv_first = srv_first - interval '20 minutes'`)
ok((await q('select public.session_verified(s) v from public.live_sessions s'))[0].v === false, 'needs real heartbeats across 15 minutes, not just two')
await db.exec(`update public.live_sessions set beat_minutes = (select array_agg(g) from generate_series(1, 16) g)`)
ok((await q('select public.session_verified(s) v from public.live_sessions s'))[0].v === true, 'verified with 16 minutes of live heartbeats')
// Test mode never verifies
await as('anon'); await sync(D1, S1, [{ ...ev('sess_start'), room: 'cd'.repeat(16), test: true }]); await as('service')
await db.exec(`update public.live_sessions set srv_first = now() - interval '30 minutes', beat_minutes = (select array_agg(g) from generate_series(1, 30) g), likes = 99 where test`)
ok((await q('select public.session_verified(s) v from public.live_sessions s where test'))[0].v === false, 'test mode never verified')
// bad events don't break the batch
await as('anon'); s1 = await sync(D1, S1, [{ id: 'not-a-uuid', k: 'start' }, { k: 'evil', id: crypto.randomUUID() }, ev('conn_fail', { d: 'not-live' })]); ok(s1.ok && s1.accepted === 1, 'bad events skipped, good ones kept')
// rate limit
let slow = false; for (let i = 0; i < 32; i++) { const x = await sync(D2, S2, [ev('start')]); if (x.error === 'slow') slow = true } ok(slow, 'rate limited')
// revoke -> told so
await as('authenticated', A); await q('select public.revoke_device($1)', [D1]); await as('anon')
s1 = await sync(D1, S1, [ev('start')]); ok(!s1.ok && s1.error === 'revoked', 'removed computer is told')
ok((await q('select public.bridge_hello($1, $2, $3) v', ['aaaaaaaa-0000-0000-0000-000000000009', 'win32', '3.3.0']))[0].v, 'install ping')
// no chat text stored anywhere
await as('service')
const cols = (await q(`select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name in ('app_events','live_sessions')`)).map(x => x.column_name)
ok(!cols.some(c => /text|message|viewer_name|comment/.test(c)), 'no chat columns')
// rollback works and has_premium returns to old behaviour
await db.exec(fs.readFileSync(R + 'supabase/migrations/2026-12-phase1-rollback.sql', 'utf8'))
ok(await prem('zay.live') === false && await prem('nova.kid') === true, 'rollback restores old premium check')
await db.exec(fs.readFileSync(R + 'supabase/migrations/2026-12-phase1.sql', 'utf8'))
ok(await prem('nova.kid') === true, 're-apply after rollback works')
console.log(`passed ${pass}, failed ${fail}`)
