// Phase 1 SQL tests (memberships, pairing, permissions, tracking). Runs on real PostgreSQL set up like hosted Supabase (see pg.mjs).
import { makeDb, SITE as R } from './pg.mjs'
import crypto from 'crypto'
const x = await makeDb()
await x.run(R + 'supabase/migrations/2026-12-phase1.sql')   // safe to run twice
let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m) } }
let cur = 'service'
const q = async (s, p) => cur === 'service' ? x.q(s, p) : x.q(s, p, x.user)
const as = async (role, uid) => { cur = role; if (role !== 'service') await x.as(x.user, role, uid) }
const db = { exec: s => cur === 'service' ? x.admin.query(s) : x.user.query(s) }
const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222', C = '33333333-3333-3333-3333-333333333333'
await db.exec(`insert into auth.users values ('${A}'),('${B}'),('${C}');
insert into public.profiles (id, tiktok, plan) values ('${A}','miloxor','free'),('${B}','nova.kid','pro'),('${C}','zay','free');`)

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
await db.exec(`insert into public.entitlements (profile_id, kind, starts_at, ends_at) values ('${A}','premium_gift', now() - interval '8 days', now() - interval '1 day')`)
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
await db.exec(`update public.profiles set is_admin = true, plan = 'pro' where id = '${C}'`).catch(e => { if (e.code !== '42501') throw e })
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
await as('service'); await db.exec(`update public.devices set created_at = now() - interval '1 hour'`); await as('anon')   // linked a while ago, so the LIVE below began after linking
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
// the second computer watching the same LIVE: counted once
// (it joined 30 seconds later, so it has seen a little less)
await sync(D2, S2, [ev('sess_beat', { s: now - 30000, n: { gifts: 2, coins: 40, likes: 350, chats: 15, chatters: 8, peak: 100 }, tools: ['songs'] })])
await as('service')
let L = await q('select * from public.live_sessions')
ok(L.length === 1, 'one session for two computers')
ok(L[0].likes == 400 && L[0].coins == 50 && L[0].peak_viewers == 120 && L[0].devices.length === 2, 'two computers on one LIVE are counted once, not added up ' + [L[0].likes, L[0].coins, L[0].peak_viewers, L[0].devices.length])
ok(L[0].tools.sort().join() === 'hangon,overlays,songs', 'tools merged, junk dropped')
ok(L[0].live_beats === 3, 'live beats counted (start + 2 beats)')
// replayed old heartbeats (offline queue) never count as live time
await as('anon'); await sync(D1, S1, [{ ...ev('sess_beat', { n: { likes: 300 } }), t: now - 5 * 60000 }]); await as('service')
L = await q('select live_beats, likes from public.live_sessions'); ok(L[0].live_beats === 3 && L[0].likes == 400, 'a replayed old heartbeat never counts as live time and never lowers totals')
// server-checked 15 minutes: fake the server clock by moving srv_first back, with few beats -> still not verified
await db.exec(`update public.live_sessions set srv_first = srv_first - interval '20 minutes'`)
ok((await q('select public.session_plausible(s) v from public.live_sessions s'))[0].v === false, 'needs real heartbeats across 15 minutes, not just two')
await db.exec(`update public.live_sessions set beat_minutes = (select array_agg(g) from generate_series(1, 16) g)`)
ok((await q('select public.session_plausible(s) v from public.live_sessions s'))[0].v === true, 'verified with 16 minutes of live heartbeats')
// Test mode never verifies
await as('anon'); await sync(D1, S1, [{ ...ev('sess_start'), room: 'cd'.repeat(16), test: true }]); await as('service')
ok((await q(`select count(*)::int n from public.live_sessions where room_hash = $1`, ['cd'.repeat(16)]))[0].n === 0, 'Test mode never creates a LIVE, so it can never look plausible')
// bad events don't break the batch
await as('anon'); s1 = await sync(D1, S1, [{ id: 'not-a-uuid', k: 'start' }, { k: 'evil', id: crypto.randomUUID() }, ev('conn_fail', { d: 'not-live' })]); ok(s1.ok && s1.accepted === 1 && s1.rejected.length === 2, 'bad events rejected by name, good ones kept')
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
await x.run(R + 'supabase/migrations/2026-12-phase1-disable.sql')
ok(await prem('zay.live') === false && await prem('nova.kid') === true, 'disable restores the old premium check')
await x.run(R + 'supabase/migrations/2026-12-phase1.sql')
ok(await prem('zay.live') === true && await prem('nova.kid') === true, 're-apply after disable brings memberships back')
console.log(`sqltest: passed ${pass}, failed ${fail}`); await x.close(); process.exit(fail ? 1 : 0)
