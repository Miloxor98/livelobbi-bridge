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
// ---- 1. the failure on staging, reproduced
let x = await makeDb({ security: false }); await seed(x)
ok((await state(x)).owner === 'supabase_realtime_admin' && (await state(x)).rls === true, 'test database: realtime.messages belongs to supabase_realtime_admin, row security already on (as hosted)')
let e = await throws(x.admin.query(`alter table realtime.messages enable row level security`)); ok(e && e.code === '42501' && /must be owner of table messages/.test(e.message), 'REPRODUCED: ALTER TABLE on it is refused with "must be owner of table messages", even though the setting would not change')
await x.close()
x = await makeDb({ security: false }); await seed(x)
fs.writeFileSync('/tmp/old-security-staging.sql', OLD)
e = await throws(x.run('/tmp/old-security-staging.sql')); ok(e && e.code === '42501' && /must be owner of table messages/.test(e.message), 'REPRODUCED: the file that failed on staging stops at the same place with the same error')
let st = await state(x); ok(st.tables === false && st.pols === '', 'and, being one transaction, it left nothing half-done')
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
// ---- 4. the relay role cannot even be created here
{ const y = await makeDb({ security: false }); await seed(y); const su = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await su.query(`alter role postgres nocreaterole`); await su.end()
  const err = await run(y).finally(async () => { const g = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await g.query(`alter role postgres createrole`); await g.end() }); const s = await state(y)
  ok(err === null && s.role === 'authenticated' && s.pols === 'livelobbi relay listen,livelobbi relay send', 'no right to create roles: noted, relay tokens use the authenticated role, protections still verified' + (err ? ': ' + err.message : '')); await y.close() }
// ---- 5. Realtime not installed at all: relay cannot run, nothing is exposed, the rest installs
{ const y = await makeDb({ security: false }); await seed(y); const su = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await su.query(`drop event trigger zz_supautils_start; drop event trigger zz_supautils_end; drop schema realtime cascade`); await su.end()
  const err = await run(y); const s = await state(y).catch(() => null)
  ok(err === null && (await y.q(`select to_regclass('public.access_keys') is not null t`))[0].t, 'Realtime not installed: the file still completes (relay rules skipped with a notice)' + (err ? ': ' + err.message : '')); await y.close() }
// ---- 6. a project that can give rights (self-hosted style): the relay role is used, and row security is switched on by the owner
{ const y = await makeDb({ security: false, realtime: 'open' }); await seed(y); const su = await (await import('./pg.mjs')).conn(y.db, 'supabase_admin'); await su.query(`alter table realtime.messages disable row level security`); await su.end()
  const err = await run(y); const s = await state(y)
  ok(err === null && s.role === 'll_relay' && s.rls === true && s.pols === 'livelobbi relay listen,livelobbi relay send', 'where the table is owned by the migration role: the relay role gets rights, row security is switched on, relay tokens use the relay role' + (err ? ': ' + err.message : '')); await y.close() }
// ---- 7. rollback on hosted ownership: rules gone, nothing left behind
{ const y = await makeDb({ security: true }); await y.admin.query(`set ll.confirm = 'remove security'`)
  const err = await throws(y.run(RB)); const s = await state(y).catch(() => ({}))
  ok(err === null && !/livelobbi/.test(s.pols || ''), 'rollback on hosted ownership completes and leaves none of our rules on realtime.messages' + (err ? ': ' + err.message : '')); await y.close() }
try { fs.unlinkSync('/tmp/old-security-staging.sql') } catch {}
T.done()
