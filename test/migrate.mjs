// ll migrate: ordered, recorded, idempotent staging migrations, against the local PostgreSQL stand-in (local, never hosted).
// The harness normally runs supabase.sql itself; here it is pointed at an empty base so ll migrate applies every file.
import './no-net.mjs'   // default deny: no test reaches anything but this computer
import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url'
const REAL_SITE = (process.env.LL_SITE_REPO || fileURLToPath(new URL('../../ll-repo/', import.meta.url))).replace(/\/?$/, '/')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llmig-'))
const EMPTY = path.join(tmp, 'empty-site'); fs.mkdirSync(EMPTY); fs.writeFileSync(path.join(EMPTY, 'supabase.sql'), '-- base is applied by ll migrate in this test\nselect 1;\n')
process.env.LL_SITE_REPO = EMPTY
process.env.LL_SECRETS_FILE = path.join(tmp, 'secrets.json'); process.env.LL_TEST = '1'
const { makeDb, tally, RELAY_SECRET } = await import('./pg.mjs')
const M = await import('../scripts/ll/migrate.mjs')
const { PROD_REF } = await import('../scripts/ll/guard.mjs')
const T = tally('migrate (local)'), ok = T.ok
const N = M.MANIFEST.apply.length   // the files ll migrate applies, in order
const R = { stagingRef: 'local' }
const wrap = x => ({ query: async sql => { const r = await x.admin.query(sql); return Array.isArray(r) ? r : [r] } })
const fresh = async () => { const x = await makeDb({ migration: false }); await x.admin.query(`insert into vault.secrets values ('ll_relay_jwt_secret', $1) on conflict (name) do nothing`, [RELAY_SECRET]); return { x, db: wrap(x) } }
// a copy of the site repo's SQL files that a test may change
const copySite = name => { const d = path.join(tmp, name); fs.cpSync(path.join(REAL_SITE, 'supabase'), path.join(d, 'supabase'), { recursive: true, filter: s => !/\/functions(\/|$)/.test(s) }); fs.copyFileSync(path.join(REAL_SITE, 'supabase.sql'), path.join(d, 'supabase.sql')); return d }
const recs = async x => (await x.q(`select file, outcome, mode, detail from ll_ops.applied_sql order by id`))
const reg = async (x, n) => (await x.q(`select to_regclass($1) is not null as v`, [n]))[0].v

// ---- the SQL reader ----
{ const s = M.splitSql(`select 'a;b'; select $$ x; y $$; do $f$ begin perform 1; end $f$; -- c;\nselect "q;"; /* a; /* b; */ */ select E'\\';'; select 1`)
  ok(s.length === 6, 'statements are split only on top-level semicolons (quotes, dollar quotes, comments, nested comments, E strings)')
  ok(M.analyze('begin;\ncreate table t(a int);\ncommit;\n').mode === 'stripped' && M.analyze('create table t(a int); select 1').mode === 'wrapped', 'a file with one begin ... commit around it is run inside our transaction; a file without is wrapped')
  ok(M.analyze('create index concurrently i on t (a);').mode === 'raw' && M.analyze('vacuum analyze t').mode === 'raw' && M.analyze('alter system set work_mem = 1').mode === 'raw' && M.analyze('begin; select 1; commit; begin; select 2; commit;').mode === 'raw', 'statements that cannot run in a transaction, and files managing several transactions, are run unwrapped')
  ok(M.analyze(`do $$ begin perform 1; commit; end $$; select 'begin;'`).mode === 'wrapped', 'begin / commit inside a function body or a string is not transaction control')
  for (const f of ['supabase.sql', 'supabase/migrations/2026-12-phase1.sql', 'supabase/migrations/2026-12-security.sql']) ok(M.analyze(fs.readFileSync(REAL_SITE + f, 'utf8')).mode !== 'raw', `${f} can run in one transaction with its record row`)
}

// ---- classification ----
ok(M.unclassified(REAL_SITE).length === 0, 'every .sql file in the site repo\'s supabase/migrations and supabase/fixes is classified')
{ const all = [...M.MANIFEST.apply.map(e => e.file), ...M.MANIFEST.recovery, ...M.MANIFEST.manual]
  ok(all.every(f => fs.existsSync(REAL_SITE + f)), 'every file named in the manifest exists in the site repo')
  ok(!M.MANIFEST.apply.some(e => /disable|rollback|undo|lockdown/.test(e.file)) && M.MANIFEST.recovery.every(f => /disable|rollback|undo/.test(f)), 'disable, rollback, undo and lockdown files are never in the apply list') }

// ---- production refusal ----
{ const { x, db } = await fresh()
  for (const ref of [PROD_REF, '', undefined, 'not-a-ref']) { let e = null; try { await M.apply(db, REAL_SITE, { stagingRef: ref }) } catch (er) { e = er } ok(!!e && /refused/.test(e.message), `apply refuses stagingRef ${ref === PROD_REF ? 'production' : JSON.stringify(ref)}`) }
  await x.admin.query(`set ll.project_ref = '${PROD_REF}'`); let e = null; try { await M.plan(db, REAL_SITE, R) } catch (er) { e = er }
  ok(!!e && /PRODUCTION/.test(e.message), 'a database that reports the production project id is refused'); await x.admin.query(`reset ll.project_ref`)
  ok(!(await reg(x, 'll_ops.applied_sql')) && !(await reg(x, 'public.profiles')), 'nothing was created by a refused run')
  await x.close() }

// ---- fresh apply, in order; dry run first; then re-run is a no-op ----
{ const { x, db } = await fresh()
  const p0 = await M.plan(db, REAL_SITE, R)
  ok(p0.ok && p0.pending.join() === M.MANIFEST.apply.map(e => e.file).join() && p0.where === 'local', 'a fresh database: plan lists every apply file as pending, in order, labelled local')
  const d = await M.apply(db, REAL_SITE, { ...R, dryRun: true })
  ok(d.ok && d.steps.length === N && d.steps.every(s => /would apply/.test(s.action)), 'dry run reports what it would do')
  ok(!(await reg(x, 'll_ops.applied_sql')) && !(await reg(x, 'public.profiles')) && !(await reg(x, 'll_ops.target')), 'dry run changes nothing (no record schema, no tables)')
  const a = await M.apply(db, REAL_SITE, R)
  ok(a.ok && a.steps.filter(s => s.action === 'applied').length === N, 'apply runs every file in order: ' + (a.stopped || ''))
  const r = await recs(x)
  ok(r.map(z => z.file).join() === M.MANIFEST.apply.map(e => e.file).join() && r.every(z => z.outcome === 'applied'), 'the record lists each file once, in order, as applied')
  ok(r[0].mode === 'wrapped' && r[1].mode === 'stripped' && r[2].mode === 'stripped', 'each file ran inside our own transaction together with its record row')
  const row = (await x.q(`select applied_by, duration_ms, sha256, applied_at from ll_ops.applied_sql limit 1`))[0]
  ok(row.applied_by === 'll' && row.duration_ms >= 0 && /^[0-9a-f]{64}$/.test(row.sha256) && row.applied_at, 'each record has who, how long, the sha256 and when')
  ok(await reg(x, 'public.access_keys') && await reg(x, 'public.devices') && await reg(x, 'public.profiles'), 'the schema is installed')
  ok((await x.q(`select project_ref from ll_ops.target`))[0].project_ref === 'local', 'the record is marked with the project it belongs to')
  const priv = await x.q(`select has_schema_privilege('anon', 'll_ops', 'usage') a, has_schema_privilege('authenticated', 'll_ops', 'usage') b, has_table_privilege('service_role', 'll_ops.applied_sql', 'select') c`)
  ok(!priv[0].a && !priv[0].b && !priv[0].c, 'the API roles cannot read the migration record')
  const b = await M.apply(db, REAL_SITE, R)
  ok(b.ok && b.steps.length === 0 && (await recs(x)).length === N, 're-running apply is a no-op')
  const s = await M.status(db, REAL_SITE, R)
  ok(s.upToDate && s.recorded === N && /up to date/.test(s.text) && s.files.every(f => f.state === 'applied'), 'status says up to date')
  let other = null; try { await M.plan(db, REAL_SITE, { stagingRef: 'abcdefghijklmnopqrst' }) } catch (e) { other = e }
  ok(!!other && /another project/.test(other.message), 'a record made for one project refuses a different staging project id')
  // the site repo's own self check passes after a migrate-built schema
  const chk = (await x.admin.query(fs.readFileSync(REAL_SITE + 'supabase/tests/phase1-check.sql', 'utf8'))); const rows = (Array.isArray(chk) ? chk : [chk]).flatMap(z => z.rows || []).filter(z => z.result)
  ok(rows.length > 0 && !rows.some(z => z.result === 'FAIL'), 'supabase/tests/phase1-check.sql passes on the schema ll migrate built: ' + rows.filter(z => z.result === 'FAIL').map(z => z.check_name).join(', '))

  // ---- drift ----
  const site = copySite('drift'); fs.appendFileSync(path.join(site, 'supabase/migrations/2026-12-phase1.sql'), '\n-- edited after it was applied\n')
  const p = await M.plan(db, site, R)
  ok(!p.ok && p.drift.join() === 'supabase/migrations/2026-12-phase1.sql' && p.problems.some(z => /^drift:/.test(z)), 'a file changed after it was applied is reported as drift')
  const c = await M.apply(db, site, R)
  ok(!c.ok && /refused before running anything/.test(c.stopped) && (await recs(x)).length === N, 'apply refuses on drift and never re-applies silently')
  // recovery files never auto-applied, even when the record is otherwise up to date
  ok(!(await M.plan(db, REAL_SITE, R)).files.some(f => /disable|rollback|undo|lockdown/.test(f.file)) && (await x.q(`select count(*)::int n from ll_ops.applied_sql where file ~ '(disable|rollback|undo|lockdown)'`))[0].n === 0, 'recovery and lockdown files were never applied')
  // ---- locked-down staging: a pending file that would reopen the lockdown is blocked ----
  await x.admin.query(fs.readFileSync(REAL_SITE + 'supabase/migrations/2026-12-security-lockdown.sql', 'utf8'))
  const lk = copySite('lock'); await x.admin.query(`delete from ll_ops.applied_sql where file = 'supabase/migrations/2026-12-phase1.sql'`)
  const pl = await M.plan(db, lk, R)
  ok(pl.lockedDown && !pl.ok && pl.problems.some(z => /^blocked:/.test(z)), 'while staging is locked down, a file that grants anon the Premium lookups again is blocked')
  await x.close() }

// ---- an unclassified new file ----
{ const { x, db } = await fresh()
  const site = copySite('stray'); fs.writeFileSync(path.join(site, 'supabase/migrations/2027-01-new-thing.sql'), 'create table public.new_thing (a int);\n')
  const p = await M.plan(db, site, R)
  ok(!p.ok && p.unclassified.join() === 'supabase/migrations/2027-01-new-thing.sql', 'a new .sql file in supabase/migrations that is not classified is detected')
  const a = await M.apply(db, site, R)
  ok(!a.ok && !(await reg(x, 'public.profiles')) && !(await reg(x, 'public.new_thing')), 'apply refuses to run anything while a file is unclassified')
  await x.close() }

// ---- a failure mid-way stops, rolls that file back and records it ----
{ const { x, db } = await fresh()
  const site = copySite('fail'), f = path.join(site, 'supabase/migrations/2026-12-security.sql')
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\ncommit;\s*$/, '\nselect 1 / 0;\ncommit;\n'))
  const a = await M.apply(db, site, R)
  ok(!a.ok && /2026-12-security\.sql failed/.test(a.stopped) && a.steps.filter(s => s.ok && s.action === 'applied').length === 2, 'apply stops at the failing file after applying the ones before it')
  const r = await recs(x)
  ok(r.length === 3 && r[2].outcome === 'failed' && /division by zero/.test(r[2].detail), 'the failure is recorded with its error')
  ok(!(await reg(x, 'public.access_keys')) && await reg(x, 'public.devices'), 'the failed file was rolled back as a whole; earlier files stay applied')
  const p = await M.plan(db, site, R)
  ok(p.pending[0] === 'supabase/migrations/2026-12-security.sql' && /division by zero/.test(p.files[2].lastFailure || ''), 'plan shows the failed file as pending, with its last failure')
  const b = await M.apply(db, REAL_SITE, R)
  ok(b.ok && b.steps.length === N - 2 && await reg(x, 'public.access_keys'), 'after the file is fixed, apply continues from there')
  await x.close() }

// ---- a file that cannot run in a transaction runs unwrapped, statement by statement ----
{ const { x, db } = await fresh()
  const site = copySite('raw'); fs.writeFileSync(path.join(site, 'supabase/raw.sql'), 'create table public.rawt (a int);\ncreate index concurrently rawt_a on public.rawt (a);\n')
  const man = { ...M.MANIFEST, apply: [{ file: 'supabase/raw.sql', rerunSafe: true }], manual: [...M.MANIFEST.manual, ...M.MANIFEST.apply.map(e => e.file)] }
  const a = await M.apply(db, site, { ...R, manifest: man })
  ok(a.ok && a.steps[0].mode === 'raw' && (await recs(x))[0].mode === 'raw' && (await x.q(`select count(*)::int n from pg_indexes where indexname = 'rawt_a'`))[0].n === 1, 'CREATE INDEX CONCURRENTLY runs without a wrapping transaction and is recorded as raw: ' + (a.stopped || ''))
  await x.close() }

// ---- the preflight that belongs to a file runs first and blocks it ----
{ const { x, db } = await fresh()
  const baseOnly = { ...M.MANIFEST, apply: M.MANIFEST.apply.slice(0, 1), manual: [...M.MANIFEST.manual, ...M.MANIFEST.apply.slice(1).map(e => e.file)] }
  ok((await M.apply(db, REAL_SITE, { ...R, manifest: baseOnly })).ok, 'base applied on its own')
  for (const h of ['DupName', 'dupname']) { const id = (await x.q(`select gen_random_uuid() v`))[0].v; await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok) values ($1, $2)`, [id, h]) }
  const p = await M.plan(db, REAL_SITE, R)
  ok(!p.ok && p.preflight.length === 1 && p.preflight[0].before === 'supabase/migrations/2026-12-phase1.sql' && p.preflight[0].block.some(b => /sharing a TikTok/.test(b)), 'plan runs preflight.sql before phase1 and reports its blocking row')
  const a = await M.apply(db, REAL_SITE, R)
  ok(!a.ok && !(await reg(x, 'public.devices')), 'apply does not run phase1 while its preflight blocks')
  ok((await x.q(`select count(*)::int n from public.profiles`))[0].n === 2, 'the preflight changed nothing (it runs in a read-only transaction)')
  await x.close() }

// ---- a project set up by hand before ll kept a record ----
{ const { x, db } = await fresh()
  await x.run(REAL_SITE + 'supabase.sql'); await x.run(REAL_SITE + 'supabase/migrations/2026-12-phase1.sql')
  const p = await M.plan(db, REAL_SITE, R)
  ok(p.ok && p.untracked.join() === 'supabase.sql,supabase/migrations/2026-12-phase1.sql' && p.pending.join() === 'supabase/migrations/2026-12-security.sql,supabase/migrations/2026-12-settings-sync.sql,supabase/migrations/2026-12-capabilities.sql,supabase/migrations/2026-12-founder-hq.sql,supabase/migrations/2026-12-beta.sql,supabase/migrations/2026-12-hq-plus.sql,supabase/migrations/2026-12-fx-commissions.sql,supabase/migrations/2026-12-account-delete.sql', 'files installed by hand are reported as untracked, not pending')
  const a = await M.apply(db, REAL_SITE, R)
  ok(!a.ok && /--adopt/.test(a.stopped) && !(await reg(x, 'll_ops.applied_sql')), 'apply refuses to touch them without --adopt (nothing changed)')
  const b = await M.apply(db, REAL_SITE, { ...R, adopt: true })
  const r = await recs(x)
  ok(b.ok && r.map(z => z.outcome).join() === 'baseline,applied,applied,applied,applied,applied,applied,applied,applied,applied', 'with --adopt the base is recorded without running, safe-to-rerun files run again, the rest applies: ' + (b.stopped || ''))
  ok((await M.status(db, REAL_SITE, R)).upToDate, 'and then status is up to date')
  await x.close() }

const { fail } = T.done(); process.exit(fail ? 1 : 0)
