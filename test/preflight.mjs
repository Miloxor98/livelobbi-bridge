// The two read-only preflight scripts, on databases that lack the things they look at (QA: preflight failed in production on a
// missing public.tts_usage). Each scenario is a fresh PostgreSQL set up like hosted Supabase, then damaged on purpose.
import fs from 'fs'
import { execFileSync } from 'child_process'
import { makeDb, conn, SITE as R, tally } from './pg.mjs'
const T = tally('preflight'), ok = T.ok
const PRE = fs.readFileSync(R + 'supabase/preflight.sql', 'utf8'), SEC = fs.readFileSync(R + 'supabase/preflight-security.sql', 'utf8')
// the script as it was when it failed in production (site repo commit 8cc97a0, before the fix)
const OLD_SEC = execFileSync('git', ['-C', R, 'show', '8cc97a0:supabase/preflight-security.sql'], { encoding: 'utf8' })
const U = '11111111-1111-1111-1111-111111111111', V = '22222222-2222-2222-2222-222222222222', W = '33333333-3333-3333-3333-333333333333'
// run a script inside a READ ONLY transaction (so any write, even to a temp table, fails), return every result set
async function ro(x, text) {
  await x.admin.query('begin read only')
  try { const r = await x.admin.query(text); await x.admin.query('rollback'); return Array.isArray(r) ? r : [r] }
  catch (e) { await x.admin.query('rollback').catch(() => {}); throw e }
}
const rows = r => Object.fromEntries(r.rows.map(z => [z.item, z]))
const fp = async x => JSON.stringify([
  (await x.q(`select count(*)::int n, coalesce(sum(xact_commit),0) from pg_stat_database where datname = current_database()`)).length,
  (await x.q(`select count(*)::int n from pg_class`))[0].n, (await x.q(`select count(*)::int n from pg_proc`))[0].n,
  (await x.q(`select count(*)::int n from pg_policy`))[0].n, (await x.q(`select count(*)::int n from public.profiles`).catch(() => [{ n: -1 }]))[0].n,
  (await x.q(`select count(*)::int n from pg_extension`))[0].n, (await x.q(`select count(*)::int n from pg_namespace`))[0].n])
async function both(x, label, expect = {}) {
  const before = await fp(x)
  const a = await ro(x, PRE).then(r => r, e => ({ err: e.message })), b = await ro(x, SEC).then(r => r, e => ({ err: e.message }))
  ok(!a.err, `${label}: preflight.sql runs (${a.err || ''})`); ok(!b.err, `${label}: preflight-security.sql runs (${b.err || ''})`)
  ok(await fp(x) === before, `${label}: nothing changed (objects, policies, extensions, rows)`)
  return { a: a.err ? null : a, b: b.err ? null : b }
}
// ---- 1. a project like production before Phase 1: supabase.sql run, tts_usage there or not
let x = await makeDb({ migration: false })
await x.admin.query(`insert into auth.users values ('${U}'),('${V}'),('${W}'); insert into public.profiles (id, tiktok) values ('${U}','miloxor'),('${V}','MiloXor'),('${W}','bad&<name>')`)
let r = await both(x, 'before Phase 1, tts_usage present')
let m = rows(r.b[0]); ok(m['Phase 1 installed'].value === 'no' && m['voice usage rows recorded under an @'].value === '0', 'tts_usage present, empty: counted as 0')
await x.admin.query(`insert into public.tts_usage values ('miloxor', to_char(now(), 'YYYY-MM'), 5)`).catch(async () => { const c = (await x.q(`select column_name from information_schema.columns where table_name = 'tts_usage' order by ordinal_position`)).map(z => z.column_name); console.log('  tts_usage columns', c.join(',')) })
r = await both(x, 'after a usage row'); m = rows(r.b[0]); ok(m['voice usage rows recorded under an @'].value === '1', 'counts the old usage rows')
let pm = rows(r.a[0]); ok(pm['accounts sharing a TikTok @'].value === '1' && /FIX/.test(pm['accounts sharing a TikTok @'].status), 'two accounts on one @ (miloxor / MiloXor) are found')
ok(pm['saved TikTok @s with spaces or symbols'].value === '1' && r.a[2].rows.length === 1 && r.a[2].rows[0].tiktok === 'bad&<name>' && r.a[1].rows.length === 1, 'the lists show the shared @ and the bad @ with its symbols intact')
// ---- 2. the failing case: tts_usage does not exist
await x.admin.query(`drop table public.tts_usage`)
const old = await ro(x, OLD_SEC).then(() => null, e => e.message)
ok(old && /tts_usage/.test(old), 'the OLD security preflight fails on this database with the reported error (reproduced: ' + (old || 'no error') + ')')
r = await both(x, 'tts_usage missing'); m = rows(r.b[0]); ok(m['voice usage rows recorded under an @'].value === '0' && m['voice usage under an @ with no account'].value === '0', 'missing tts_usage reads as 0 rows')
// ---- 3. tts_usage without its handle column
await x.admin.query(`create table public.tts_usage (other text)`)
r = await both(x, 'tts_usage without a handle column'); ok(rows(r.b[0])['voice usage rows recorded under an @'].value === '0', 'treated as nothing to move')
await x.admin.query(`drop table public.tts_usage`)
// ---- 4. no Realtime, no Vault
{ const su = await conn(x.db, 'supabase_admin'); await su.query(`drop schema realtime cascade; drop schema vault cascade`); await su.end() }
r = await both(x, 'no realtime, no vault'); m = rows(r.b[0])
ok(m['Realtime installed'].value === 'no' && /not installed/.test(m['relay signing secret in Vault'].value) && m['other rules on realtime.messages'].value === '0' && r.b[1].rows.length === 0, 'missing Realtime and Vault are reported, not fatal')
// ---- 5. profiles without a TikTok column, then no profiles at all, no cron, no pgcrypto
await x.admin.query(`alter table public.profiles drop column tiktok cascade`)
r = await both(x, 'profiles without a tiktok column'); pm = rows(r.a[0])
ok(pm['profiles has a TikTok @ column'].value === 'no' && pm['accounts sharing a TikTok @'].value === 'n/a' && pm['accounts'].value === '3' && r.a[1].rows.length === 0 && r.a[2].rows.length === 0, 'a missing @ column is reported and the lists are empty')
await x.admin.query(`drop table public.profiles cascade`)
r = await both(x, 'profiles missing'); pm = rows(r.a[0]); m = rows(r.b[0])
ok(pm['profiles table'].value === 'missing' && /supabase.sql/.test(pm['profiles table'].status) && pm['accounts'].value === 'n/a' && pm['row level security on profiles'].value === 'missing' && pm['keep_plan trigger'].value === 'missing', 'no profiles table: every row says what to do')
ok(m['voice usage under an @ with no account'].value === '0', 'security preflight copes with no profiles')
{ const su = await conn(x.db, 'supabase_admin'); await su.query(`drop extension if exists pgcrypto cascade; drop extension if exists pg_cron cascade`).catch(e => console.log('  ext drop:', e.message)); await su.end() }
r = await both(x, 'no pgcrypto, no pg_cron'); pm = rows(r.a[0]); ok(pm['pgcrypto installed in schema'].value === 'not installed' && /migration installs/.test(pm['pgcrypto installed in schema'].status) && pm['pg_cron (nightly cleanup)'].value === 'off', 'no pgcrypto and no pg_cron are fine')
await x.close()
// ---- 6. completely empty database (not even supabase.sql)
const bare = await makeDb({ migration: false }); await bare.admin.query(`drop schema public cascade; create schema public`).catch(e => console.log('  ', e.message))
r = await both(bare, 'empty public schema'); await bare.close()
// ---- 7. a fully installed project, with the relay secret set and a foreign Realtime rule
const full = await makeDb({ security: true }); await full.admin.query(`insert into auth.users values ('${U}'); insert into public.profiles (id, tiktok) values ('${U}', 'miloxor')`)
await full.admin.query(`create policy "someone elses" on realtime.messages for select to anon using (true)`).catch(e => console.log('  policy:', e.message))
r = await both(full, 'everything installed'); m = rows(r.b[0]); pm = rows(r.a[0])
ok(m['Phase 1 installed'].value === 'yes' && m['relay signing secret in Vault'].value === 'set' && m['Realtime installed'].value === 'yes', 'installed project is described correctly')
ok(Number(m['other rules on realtime.messages'].value) >= 1 && /REVIEW/.test(m['other rules on realtime.messages'].status) && r.b[1].rows.length >= 1, 'a foreign Realtime rule is flagged and listed')
ok(pm['Phase 1 already installed'].value === 'yes' && pm['keep_plan trigger'].value === 'enabled' && pm['row level security on profiles'].value === 'true', 'preflight.sql on an installed project')
// ---- 8. a role that may not look inside Vault, and a short secret
await full.admin.query(`update vault.secrets set decrypted_secret = 'short' where name = 'll_relay_jwt_secret'`).catch(e => console.log('  vault update:', e.message))
r = await both(full, 'short secret'); ok(rows(r.b[0])['relay signing secret in Vault'].value === 'not set', 'a secret under 32 characters counts as not set')
const made = await (async () => { const su = await conn(full.db, 'supabase_admin'); try { await su.query(`create role qa_reader nologin; grant qa_reader to postgres`); return true } catch (e) { console.log('  role:', e.message); return false } finally { await su.end() } })()
if (made) {
  await full.admin.query(`grant usage on schema public, storage to qa_reader; grant select on all tables in schema public to qa_reader`).catch(() => {})
  await full.admin.query(`set role qa_reader`)
  const res = await ro(full, SEC).then(r => r, e => ({ err: e.message })); await full.admin.query(`reset role`)
  ok(!res.err && /cannot check|not installed|not set/.test(res[0].rows.find(z => z.item === 'relay signing secret in Vault').value), 'a role without Vault access gets a plain answer, not an error' + (res.err ? ' (' + res.err + ')' : ''))
}
// ---- 9. the scripts themselves contain no write statements
const code = (PRE + SEC).replace(/--.*$/gm, '').replace(/\$q\$[\s\S]*?\$q\$/g, '')
ok(!/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke|vacuum|set\s+role|set\s+local)\b/i.test(code), 'neither script contains a write statement (outside quoted read-only lookups)')
const dyn = [...(PRE + SEC).matchAll(/\$q\$([\s\S]*?)\$q\$/g)].map(z => z[1].trim())
ok(dyn.length > 0 && dyn.every(q => /^select\b/i.test(q) && !/\b(insert|update|delete|drop|create|alter|truncate)\b/i.test(q)), `all ${dyn.length} dynamic lookups are single SELECT statements`)
await full.close(); T.done()
