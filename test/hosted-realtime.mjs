// Hosted Supabase does not let the migration role own or alter Realtime's table (realtime.messages belongs to supabase_realtime_admin).
// The staging project failed with "must be owner of table messages". This reproduces that ownership (harness realtime: 'hosted') and
// checks the corrected migration: it reads instead of altering, verifies what it relies on, picks the relay role from facts, and
// stops (changing nothing) when a protection cannot be put in place.
import fs from 'fs'
import { execFileSync } from 'child_process'
import { makeDb, SITE as R, RELAY_SECRET, tally, throws } from './pg.mjs'
const T = tally('hosted-realtime'), ok = T.ok
const FILE = R + 'supabase/migrations/2026-12-security.sql', RB = R + 'supabase/migrations/2026-12-security-rollback.sql'
const OLD = execFileSync('git', ['-C', R, 'show', '28a197a:supabase/migrations/2026-12-security.sql'], { encoding: 'utf8' })   // the file that failed on staging
const seed = x => x.admin.query(`insert into vault.secrets values ('ll_relay_jwt_secret', $1) on conflict (name) do nothing`, [RELAY_SECRET])
const state = async x => ({
  owner: (await x.q(`select pg_get_userbyid(relowner) o from pg_class where oid = 'realtime.messages'::regclass`))[0].o,
  rls: (await x.q(`select relrowsecurity r from pg_class where oid = 'realtime.messages'::regclass`))[0].r,
  pols: (await x.q(`select policyname from pg_policies where schemaname = 'realtime' and tablename = 'messages' order by 1`)).map(z => z.policyname).join(','),
  role: (await x.q(`select v from public.ll_settings where k = 'relay_role'`).catch(() => [{ v: null }]))[0]?.v ?? null,
  tables: (await x.q(`select to_regclass('public.access_keys') is not null t`))[0].t })
const run = async (x, f = FILE) => throws(x.run(f))
// ---- 0. the relay role cannot be created (runs first: roles are shared by every database on this test server, so it must not exist yet)
{ const y = await makeDb({ security: false }); await seed(y); const su = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await su.query(`alter role postgres nocreaterole`); await su.end()
  ok(!(await y.q(`select 1 from pg_roles where rolname = 'll_relay'`)).length, 'precondition: the relay role does not exist on this server yet')
  const err = await run(y).finally(async () => { const g = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await g.query(`alter role postgres createrole`); await g.end() }); const s = await state(y)
  const roles = (await y.q(`select string_agg(distinct r, ',') v from pg_policies, unnest(roles) r where schemaname = 'realtime' and tablename = 'messages'`))[0].v
  ok(!(await y.q(`select 1 from pg_roles where rolname = 'll_relay'`)).length && roles === 'authenticated' && err === null && s.role === 'authenticated' && s.pols === 'livelobbi relay listen,livelobbi relay send', 'no right to create roles: the relay role does not exist, the rules name only authenticated, relay tokens use it, protections verified' + (err ? ': ' + err.message : '')); await y.close() }
// ---- 1. the failure on staging, reproduced
let x = await makeDb({ security: false }); await seed(x)
ok((await state(x)).owner === 'supabase_realtime_admin' && (await state(x)).rls === true, 'test database: realtime.messages belongs to supabase_realtime_admin, row security already on (as hosted)')
let e = await throws(x.admin.query(`alter table realtime.messages enable row level security`)); ok(e && e.code === '42501' && /must be owner of table messages/.test(e.message), 'REPRODUCED: ALTER TABLE on it is refused with "must be owner of table messages", even though the setting would not change')
await x.close()
x = await makeDb({ security: false }); await seed(x)
fs.writeFileSync('/tmp/old-security-staging.sql', OLD)
e = await throws(x.run('/tmp/old-security-staging.sql')); ok(e && e.code === '42501' && /must be owner of table messages/.test(e.message), 'REPRODUCED: the file that failed on staging stops at the same place with the same error')
let st = await state(x); ok(st.tables === false && st.pols === '', 'and, being one transaction, it left nothing half-done')
await x.close(); x = await makeDb({ security: false }); await seed(x)
ok((await x.q(`select count(*)::int n from pg_depend d join pg_class c on c.oid = d.objid where c.relkind = 'S' and d.refobjid = 'realtime.messages'::regclass`))[0].n === 0 && (await x.q(`select relkind from pg_class where oid = 'realtime.messages'::regclass`))[0].relkind === 'p', 'test database: realtime.messages is partitioned with a uuid id and has no sequence (as hosted)')
fs.writeFileSync('/tmp/old-security-staging2.sql', execFileSync('git', ['-C', R, 'show', '641cf0c:supabase/migrations/2026-12-security.sql'], { encoding: 'utf8' }))
e = await throws(x.run('/tmp/old-security-staging2.sql')); ok(e && e.code === '42P01' && /messages_id_seq/.test(e.message), 'REPRODUCED: the second file that failed on staging stops with relation "realtime.messages_id_seq" does not exist' + (e ? '' : ' (it did not fail)'))
st = await state(x); ok(st.tables === false && st.pols === '', 'and left nothing half-done')
// ---- 2. the corrected file
e = await run(x); ok(e === null, 'the corrected file runs to the end on hosted ownership' + (e ? ': ' + e.message : ''))
st = await state(x)
ok(st.owner === 'supabase_realtime_admin' && st.rls === true && st.pols === 'livelobbi relay listen,livelobbi relay send', 'row security still on, table still owned by Supabase, exactly our two rules on it')
ok(st.role === 'authenticated' && (await x.q(`select has_table_privilege('ll_relay', 'realtime.messages', 'select') a, has_schema_privilege('ll_relay', 'realtime', 'usage') b`))[0].a === false, 'the relay role could not be given rights (the grant is a silent no-op for this role), so relay tokens use the authenticated role, chosen from the rights actually found')
ok((await x.q(`select count(*)::int n from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'sfx %'`))[0].n === 3, 'the three file-storage rules were created (allowed on storage.objects) and read back')
ok(/ll_listen/.test((await x.q(`select qual from pg_policies where policyname = 'livelobbi relay listen'`))[0].qual) && /ll_send/.test((await x.q(`select with_check from pg_policies where policyname = 'livelobbi relay send'`))[0].with_check), 'the rules compare against the token\'s channel lists')
// run it again: same result, nothing duplicated
e = await run(x); const st2 = await state(x); ok(e === null && JSON.stringify(st2) === JSON.stringify(st), 'running the file again changes nothing (safe to repeat)')
await x.close()
// ---- 3. it stops, and changes nothing, when a protection cannot be put in place
const bad = async (label, setup, pattern, keep = '') => {
  const y = await makeDb({ security: false }); await seed(y); const su = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await su.query(setup); await su.end()
  const err = await run(y); const s = await state(y)
  ok(err && pattern.test(err.message) && s.tables === false && s.pols === keep && s.role === null, `${label}: the file stops with a clear message and applies nothing` + (err ? '' : ' (IT DID NOT STOP)'))
  await y.close(); return err
}
await bad('row security off on realtime.messages (cannot be switched on by this role)', `alter table realtime.messages disable row level security`, /Row level security is OFF on realtime.messages/)
await bad('another rule already on realtime.messages', `create policy "anyone" on realtime.messages for select using (true)`, /already has other rules/, 'anyone')
await bad('neither role can use realtime.messages', `revoke select, insert on realtime.messages from authenticated`, /Neither the relay role nor the authenticated role/)
await bad('no usage on the realtime schema', `revoke usage on schema realtime from authenticated, anon`, /Neither the relay role nor the authenticated role/)
// ---- 5. Realtime not installed at all: relay cannot run, nothing is exposed, the rest installs
{ const y = await makeDb({ security: false }); await seed(y); const su = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await su.query(`drop event trigger zz_supautils_start; drop event trigger zz_supautils_end; drop schema realtime cascade`); await su.end()
  const err = await run(y); const s = await state(y).catch(() => null)
  ok(err === null && (await y.q(`select to_regclass('public.access_keys') is not null t`))[0].t, 'Realtime not installed: the file still completes (relay rules skipped with a notice)' + (err ? ': ' + err.message : '')); await y.close() }
// ---- 6. a project that can give rights (self-hosted style): the relay role is used, and row security is switched on by the owner
{ const y = await makeDb({ security: false, realtime: 'open' }); await seed(y); const su = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await su.query(`alter table realtime.messages disable row level security`); await su.end()
  const err = await run(y); const s = await state(y)
  const sq = (await y.q(`select has_sequence_privilege('ll_relay', 'realtime.messages_id_seq', 'usage') v`))[0].v
  ok(err === null && sq === true && s.role === 'll_relay' && s.rls === true && s.pols === 'livelobbi relay listen,livelobbi relay send', 'where the table is owned by the migration role and uses a sequence: the sequence is found from the catalog and given to the relay role, row security is switched on, relay tokens use the relay role' + (err ? ': ' + err.message : '')); await y.close() }
// ---- 7. rollback on hosted ownership: rules gone, nothing left behind
{ const y = await makeDb({ security: true }); await y.admin.query(`set ll.confirm = 'remove security'`)
  const err = await throws(y.run(RB)); const s = await state(y).catch(() => ({}))
  ok(err === null && !/livelobbi/.test(s.pols || ''), 'rollback on hosted ownership completes and leaves none of our rules on realtime.messages' + (err ? ': ' + err.message : '')); await y.close() }
// ---- 8. the read-only diagnostic: runs on every kind of project inside a read-only transaction, and reports the facts the migration relies on
{ const D = fs.readFileSync(R + 'supabase/diagnostics/hosted-schema.sql', 'utf8')
  const ro = async (y, label) => { await y.admin.query('begin read only'); try { const r = await y.admin.query(D); await y.admin.query('rollback'); return r.rows } catch (e) { await y.admin.query('rollback').catch(() => {}); ok(false, `diagnostic on ${label}: ${e.message}`); return [] } }
  const get = (rows, item) => (rows.find(z => z.item === item) || {}).value
  const h = await makeDb({ security: true }); let d = await ro(h, 'hosted style')
  ok(get(d, 'kind') === 'partitioned table' && get(d, 'sequences it uses') === 'none' && /supabase_realtime_admin \(this role is NOT the owner\)/.test(get(d, 'owner')) && /^true/.test(get(d, 'row security')) && /livelobbi relay listen \[select to (ll_relay,)?authenticated\]/.test(get(d, 'rules')),
    'diagnostic on a hosted-style project reports: partitioned, no sequence, owned by Supabase, row security on, our rules')
  await h.close()
  const o = await makeDb({ security: false, realtime: 'open' }); d = await ro(o, 'self-hosted style'); ok(/messages_id_seq/.test(get(d, 'sequences it uses')) && get(d, 'kind') === 'plain table', 'on a self-hosted-style project it finds the sequence'); await o.close()
  const z = await makeDb({ migration: false }); const su = await (await import('./pg.mjs')).conn(z.db, 'supabase_admin'); await su.query(`drop event trigger zz_supautils_start; drop event trigger zz_supautils_end; drop schema realtime cascade; drop schema vault cascade; drop schema storage cascade`); await su.end()
  d = await ro(z, 'no realtime, vault or storage'); ok(d.length > 15 && get(d, 'exists') === 'MISSING' && /MISSING/.test(get(d, 'decrypted_secrets')), 'with Realtime, Vault and storage all missing it still runs and says MISSING'); await z.close()
  ok(!/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke)\b/i.test(D.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''")), 'the diagnostic contains no write statement') }
// ---- 9. the relay token diagnostic: read-only, prints no secret or token, and tells a right Vault value from a wrong one
{ const D = fs.readFileSync(R + 'supabase/diagnostics/relay-token.sql', 'utf8'), crypto = await import('crypto'), { RELAY_SECRET } = await import('./pg.mjs')
  const b = o => Buffer.from(JSON.stringify(o)).toString('base64url'), anon = sec => { const hb = b({ alg: 'HS256', typ: 'JWT' }) + '.' + b({ iss: 'supabase', ref: 'stagingref', role: 'anon', iat: 1, exp: 9999999999 }); return hb + '.' + crypto.createHmac('sha256', sec).update(hb).digest('base64url') }
  const y = await makeDb({ security: true })
  const ro = async sql => { await y.admin.query('begin read only'); try { const r = await y.admin.query(sql); await y.admin.query('rollback'); return r.rows } catch (e) { await y.admin.query('rollback').catch(() => {}); ok(false, 'relay token diagnostic: ' + e.message); return [] } }
  const row = (rows, n) => (rows.find(z => z.n === n) || {}).result
  const d0 = await ro(D), d1 = await ro(D.replace('PASTE_LEGACY_ANON_KEY_HERE', anon(RELAY_SECRET))), d2 = await ro(D.replace('PASTE_LEGACY_ANON_KEY_HERE', anon('some-other-secret-0123456789abcdef0123456789')))
  ok(d0.length === 8 && row(d0, 1) === 'true' && row(d0, 2) === 'false' && row(d0, 3) === 'true' && /"alg":"HS256"/.test(row(d0, 4)) && /^(ll_relay|authenticated) \/ authenticated \/ livelobbi-relay$/.test(row(d0, 5)) && row(d0, 6) === '300, true' && /^not checked/.test(row(d0, 8)), 'the relay token diagnostic runs read-only and reports the Vault value, the header, the claims and the role')
  ok(row(d1, 8) === 'yes' && /^NO:/.test(row(d2, 8)), 'given the legacy anon key it tells whether the Vault value is the secret the project signs with: yes for the right one, NO for another')
  const all = JSON.stringify([d0, d1, d2]); ok(!all.includes(RELAY_SECRET) && !/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(all) && !/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke)\b/i.test(D.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''")), 'its output contains no secret, no token and no signature, and the file contains no write statement')
  await y.close() }
for (const f of ['/tmp/old-security-staging.sql', '/tmp/old-security-staging2.sql']) try { fs.unlinkSync(f) } catch {}
T.done()
