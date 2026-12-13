// A newly created hosted Supabase project no longer hands every new table to anon / authenticated / service_role by default.
// Reproduces that (makeDb defaultGrants:false) and checks: the hosted self-check passes, the dashboard's real operations work,
// nothing broader than needed is granted, protected columns stay protected, and the corrective SQL repairs a project that ran the
// older scripts (staging: permission denied for table profiles).
import fs from 'fs'
import { makeDb, SITE as R, tally, throws } from './pg.mjs'
const T = tally('hosted-grants'), ok = T.ok
const CHECK = fs.readFileSync(R + 'supabase/tests/phase1-check.sql', 'utf8'), FIX = fs.readFileSync(R + 'supabase/fixes/2026-12-profiles-grants.sql', 'utf8')
const check = async x => { const r = await x.admin.query(CHECK); return (Array.isArray(r) ? r.at(-1) : r).rows }
const bad = rows => rows.filter(z => z.result === 'FAIL').map(z => z.check_name + ': ' + z.detail).join('; ')
const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222'
// ---- 1. the self-check on both kinds of project, full install
for (const defaultGrants of [false, true]) {
  const x = await makeDb({ security: true, defaultGrants }); const rows = await check(x)
  ok(rows.length >= 20 && !bad(rows), `self-check, ${defaultGrants ? 'default grants' : 'NO default grants (new hosted project)'}: ${rows.filter(z => z.result === 'PASS').length} pass, none fail ${bad(rows)}`)
  await x.close()
}
// ---- 2. what the dashboard does, on a project without default grants
const x = await makeDb({ security: true, defaultGrants: false })
await x.admin.query(`insert into auth.users values ('${A}'),('${B}')`)
const me = await x.api(), them = await x.api(), anon = await x.api(), svc = await x.api()
await x.as(me, 'authenticated', A); await x.as(them, 'authenticated', B); await x.as(anon, 'anon'); await x.as(svc, 'service_role')
// exactly what app/index.html sends (PostgREST upsert sets every column it was given, the id included)
const save = (c, id, h) => c.query(`insert into public.profiles (id, tiktok, relay, relay_custom, updated_at) values ($1, $2, 'local', null, now()) on conflict (id) do update set id = excluded.id, tiktok = excluded.tiktok, relay = excluded.relay, relay_custom = excluded.relay_custom, updated_at = excluded.updated_at`, [id, h])
ok(await throws(save(me, A, 'milo')) === null && await throws(save(them, B, 'zay')) === null, 'the dashboard Save (upsert) works, first time and as an update')
ok((await me.query(`select * from public.profiles where id = $1`, [A])).rows.length === 1 && (await me.query(`select * from public.profiles`)).rows.length === 1, 'select * returns the signed-in account only (row security)')
ok((await me.query(`select plan from public.profiles where id = $1`, [A])).rows[0].plan === 'free', 'plan.js and theme-paid.html reads work')
for (const col of ['is_admin = true', "plan = 'premium'", "stripe_customer = 'cus_x'", "stripe_sub = 'sub_x'", 'theme_addon = true', "theme_sub = 'sub_t'", "created_at = now() - interval '1 year'"]) {
  const e = await throws(me.query(`update public.profiles set ${col} where id = $1`, [A])); ok(e && e.code === '42501', `the dashboard cannot write ${col.split(' ')[0]} (permission denied)`)
}
ok((await me.query(`update public.profiles set tiktok = 'x' where id = $1`, [B])).rowCount === 0, 'it cannot change another account (row security)')
ok(await throws(save(me, B, 'hijack')) !== null, 'it cannot save under another account id')
ok((await throws(me.query(`delete from public.profiles where id = $1`, [A]))).code === '42501', 'it cannot delete a profile')
ok((await throws(me.query(`insert into public.profiles (id, tiktok, plan) values (gen_random_uuid(), 'a', 'pro')`))).code === '42501', 'it cannot insert a plan')
ok((await throws(anon.query(`select 1 from public.profiles`))).code === '42501' && (await throws(anon.query(`update public.profiles set tiktok = 'x'`))).code === '42501', 'signed-out callers have no access to profiles')
ok((await anon.query(`select public.has_premium('milo') v`)).rows[0].v === false, 'overlays can still ask has_premium')
ok((await svc.query(`update public.profiles set plan = 'pro', stripe_customer = 'cus_1', updated_at = now() where id = $1`, [A])).rowCount === 1 && (await anon.query(`select public.has_premium('milo') v`)).rows[0].v === true, 'the payment webhook (service role) can still set a plan')
ok((await svc.query(`select count(*)::int n from public.tts_usage`)).rows[0].n === 0, 'service role can use the old voice table')
// ---- 3. nothing broader than needed
const cols = (await x.q(`select privilege_type, string_agg(column_name, ',' order by column_name) c from information_schema.column_privileges where grantee = 'authenticated' and table_name = 'profiles' and privilege_type in ('INSERT','UPDATE') group by 1 order by 1`))
ok(JSON.stringify(cols.map(z => [z.privilege_type, z.c])) === JSON.stringify([['INSERT', 'id,relay,relay_custom,tiktok,updated_at'], ['UPDATE', 'id,relay,relay_custom,tiktok,updated_at']]), 'authenticated may write exactly five profile columns')
const reach = async role => (await x.q(`select table_name from information_schema.table_privileges where grantee = $1 and table_schema = 'public' group by 1 order by 1`, [role])).map(z => z.table_name).join(',')
ok(await reach('anon') === '', 'anon has no table privileges in public')
ok(await reach('authenticated') === 'entitlements,live_sessions,profiles,signature_themes,voice_usage', 'authenticated reads only: ' + await reach('authenticated'))
await x.close()
// ---- 4. the staging project: older scripts ran without default grants, then the corrective SQL
const s = await makeDb({ security: true, defaultGrants: false })
await s.admin.query(`revoke all on public.profiles, public.tts_usage from anon, authenticated, service_role`)   // what the older supabase.sql left behind
let rows = await check(s); ok(/42501.*profiles/.test(bad(rows)) || rows.some(z => z.check_name === 'Check stopped early' && /profiles/.test(z.detail)), 'REPRODUCED: the self-check stops with permission denied for table profiles on the older setup')
await s.admin.query(FIX); await s.admin.query(FIX)
rows = await check(s); ok(rows.length >= 20 && !bad(rows), `after the corrective SQL (run twice) the self-check passes: ${rows.filter(z => z.result === 'PASS').length} pass ${bad(rows)}`)
ok(!/\b(delete|truncate|drop|update public|insert into)\b/i.test(FIX.replace(/--.*$/gm, '')), 'the corrective SQL only changes permissions')
await s.close()
// ---- 5. the migration alone repairs it too (a project that never ran the corrective file)
const m = await makeDb({ migration: false, defaultGrants: false }); await m.admin.query(`revoke all on public.profiles from anon, authenticated, service_role`)
await m.run(R + 'supabase/migrations/2026-12-phase1.sql'); rows = await check(m); ok(!bad(rows), 'running the Phase 1 migration alone also grants what the dashboard needs ' + bad(rows))
await m.close(); T.done()
