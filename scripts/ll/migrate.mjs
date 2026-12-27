// Ordered, recorded, idempotent migrations for the STAGING project (ll migrate plan | apply | status).
// Every entry point takes the database as an object with async query(sql) returning an array of pg results (the shape
// hosted.connect() returns), so the same code runs against the local PostgreSQL stand-in in tests.
//
// What it does:
//   - keeps a record of every file it ran in the private schema ll_ops (file, sha256, when, by, how long, outcome)
//   - applies only the files in MANIFEST.apply, in that order; recovery and manual files are NEVER run automatically
//   - refuses when a file already applied has changed since (drift), when a .sql file in supabase/migrations or
//     supabase/fixes is not classified here, when the target looks like production, or when the target is a different
//     project than the one this record was made for
//   - runs the read-only preflight that belongs to a file first (inside a READ ONLY transaction) and stops on a blocking row
//   - runs each file in its own transaction together with its record row when the file allows it; a file containing a
//     statement that cannot run in a transaction (CREATE INDEX CONCURRENTLY, VACUUM, ALTER SYSTEM, ...) runs one statement
//     at a time without a wrapper, and the report says so
//   - stops at the first failure and records it
import fs from 'fs'; import path from 'path'; import crypto from 'crypto'
import { PROD_REF } from './guard.mjs'
import { scrub } from './secrets.mjs'

// ---- the classification of every SQL file in the site repo ----
// apply:    run in this order. probe answers "is this already installed?" (for a project set up by hand before ll kept a
//           record). rerunSafe: the file says it is safe to run again. reopensLockdown: running it again grants anon the
//           Premium lookups that 2026-12-security-lockdown.sql revoked, so it is refused while staging is locked.
// recovery: undo / disable / rollback tools. Run by a person, on purpose, never by apply.
// manual:   one-off steps a person runs on purpose (go-live lockdown, corrective grants, granting admin).
export const MANIFEST = {
  apply: [
    { file: 'supabase.sql', rerunSafe: false, reopensLockdown: true,
      probe: `select to_regclass('public.profiles') is not null and to_regclass('public.tts_usage') is not null as present` },
    { file: 'supabase/migrations/2026-12-phase1.sql', rerunSafe: true, reopensLockdown: true, preflight: 'supabase/preflight.sql',
      probe: `select to_regclass('public.devices') is not null and to_regprocedure('public.core_premium(uuid)') is not null as present` },
    { file: 'supabase/migrations/2026-12-security.sql', rerunSafe: true, reopensLockdown: false, preflight: 'supabase/preflight-security.sql',
      probe: `select to_regclass('public.access_keys') is not null and to_regprocedure('public.relay_token(text)') is not null as present` },
    { file: 'supabase/migrations/2026-12-settings-sync.sql', rerunSafe: true, reopensLockdown: false,
      probe: `select to_regclass('public.settings_sync') is not null and to_regprocedure('public.bridge_settings_pull(uuid,text,bigint)') is not null as present` },
    { file: 'supabase/migrations/2026-12-capabilities.sql', rerunSafe: true, reopensLockdown: false,
      probe: `select to_regclass('public.capability_grants') is not null and to_regprocedure('public.my_capabilities()') is not null as present` },
    { file: 'supabase/migrations/2026-12-founder-hq.sql', rerunSafe: true, reopensLockdown: false,
      probe: `select to_regclass('public.feedback_reports') is not null and to_regprocedure('public.hq_me()') is not null as present` },
    { file: 'supabase/migrations/2026-12-beta.sql', rerunSafe: true, reopensLockdown: false,
      probe: `select to_regclass('public.beta_invitations') is not null and to_regprocedure('public.beta_invite_view(text)') is not null as present` },
    { file: 'supabase/migrations/2026-12-hq-plus.sql', rerunSafe: true, reopensLockdown: false,
      probe: `select to_regclass('public.feature_stages') is not null and to_regprocedure('public.hq_revenue()') is not null as present` },
    { file: 'supabase/migrations/2026-12-fx-commissions.sql', rerunSafe: true, reopensLockdown: false,
      probe: `select to_regclass('public.fx_commissions') is not null and to_regprocedure('public.fx_commission_open()') is not null as present` },
    { file: 'supabase/migrations/2026-12-account-delete.sql', rerunSafe: true, reopensLockdown: false,
      probe: `select to_regprocedure('public.account_delete_check()') is not null and to_regprocedure('public.account_delete_log(uuid,integer)') is not null as present` },
  ],
  recovery: [
    'supabase/migrations/2026-12-phase1-disable.sql',
    'supabase/migrations/2026-12-phase1-rollback.sql',
    'supabase/migrations/2026-12-security-rollback.sql',
    'supabase/migrations/2026-12-security-lockdown-undo.sql',
    'supabase/migrations/2026-12-capabilities-rollback.sql',
    'supabase/migrations/2026-12-founder-hq-rollback.sql',
    'supabase/migrations/2026-12-beta-rollback.sql',
    'supabase/migrations/2026-12-hq-plus-rollback.sql',
    'supabase/migrations/2026-12-fx-commissions-rollback.sql',
    'supabase/migrations/2026-12-account-delete-rollback.sql',
  ],
  manual: [
    'supabase/migrations/2026-12-security-lockdown.sql',
    'supabase/fixes/2026-12-profiles-grants.sql',
    'supabase/fixes/2026-12-theme-owners.sql',
    'supabase/admin-grant.sql',
    'supabase/founder-grant.sql',
  ],
  // every .sql file directly in these folders must be classified above
  watch: ['supabase/migrations', 'supabase/fixes'],
}

// ---- reading SQL: top-level statements, aware of quotes, dollar quotes and comments ----
export function splitSql(text) {
  const s = String(text), out = []; let i = 0, start = 0
  const push = end => { const raw = s.slice(start, end); if (strip(raw).trim()) out.push(raw); start = end + 1 }
  while (i < s.length) {
    const c = s[i], n = s[i + 1]
    if (c === '-' && n === '-') { const e = s.indexOf('\n', i); i = e < 0 ? s.length : e + 1; continue }
    if (c === '/' && n === '*') { let d = 1; i += 2; while (i < s.length && d) { if (s[i] === '/' && s[i + 1] === '*') { d++; i += 2 } else if (s[i] === '*' && s[i + 1] === '/') { d--; i += 2 } else i++ } continue }
    if (c === "'") { const esc = /[eE]/.test(s[i - 1] || '') && !/[A-Za-z0-9_]/.test(s[i - 2] || ''); i++
      while (i < s.length) { if (esc && s[i] === '\\') { i += 2; continue } if (s[i] === "'") { if (s[i + 1] === "'") { i += 2; continue } i++; break } i++ } continue }
    if (c === '"') { i++; while (i < s.length) { if (s[i] === '"') { if (s[i + 1] === '"') { i += 2; continue } i++; break } i++ } continue }
    if (c === '$' && !/[A-Za-z0-9_]/.test(s[i - 1] || '')) { const m = s.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/)
      if (m) { const e = s.indexOf(m[0], i + m[0].length); i = e < 0 ? s.length : e + m[0].length; continue } }
    if (c === ';') push(i)
    i++
  }
  push(s.length)
  return out
}
// the statement without comments, collapsed, lower case (for classification only)
const strip = t => String(t).replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ')
const head = t => strip(t).replace(/\s+/g, ' ').trim().toLowerCase()
const TX = /^(begin|start transaction|commit|end|rollback|abort|savepoint|release|prepare transaction|commit prepared|rollback prepared)\b/
const NO_TX = [/^(create|drop)( unique)? index concurrently\b/, /^(create|drop) index( if (not )?exists)? concurrently\b/, /^create unique index concurrently\b/,
  /^reindex\b.*\bconcurrently\b/, /^reindex (system|database)\b/, /^alter system\b/, /^vacuum\b/, /^(create|drop|alter) database\b/, /^(create|drop) tablespace\b/,
  /^alter table\b.*\bdetach partition\b.*\bconcurrently\b/, /^(create|alter|drop) subscription\b/, /^refresh materialized view concurrently\b/]
// how a file can be run: 'wrapped' (no transaction control of its own), 'stripped' (a single begin ... commit around the whole
// file, which is replaced by ours so the record row commits with it), 'raw' (cannot run in a transaction, or manages its own
// transactions in some other way: run statement by statement, unwrapped)
export function analyze(text) {
  const stmts = splitSql(text), heads = stmts.map(head)
  const noTx = heads.filter(h => NO_TX.some(r => r.test(h)))
  const txIdx = heads.map((h, i) => TX.test(h) ? i : -1).filter(i => i >= 0)
  if (noTx.length) return { mode: 'raw', stmts, why: 'contains a statement that cannot run inside a transaction: ' + noTx[0].slice(0, 60) }
  if (!txIdx.length) return { mode: 'wrapped', stmts, body: stmts }
  const first = heads[0], last = heads[heads.length - 1]
  if (txIdx.length === 2 && txIdx[0] === 0 && txIdx[1] === stmts.length - 1 && /^(begin|start transaction)( transaction| work)?( isolation level [a-z ]+)?$/.test(first) && /^(commit|end)( transaction| work)?$/.test(last))
    return { mode: 'stripped', stmts, body: stmts.slice(1, -1) }
  return { mode: 'raw', stmts, why: 'manages its own transactions' }
}

// ---- helpers ----
const rowsOf = results => { for (let i = results.length - 1; i >= 0; i--) if (results[i] && results[i].rows && results[i].rows.length) return results[i].rows; return [] }
const one = async (db, sql) => rowsOf(await db.query(sql))[0] || {}
const lit = v => v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex')
const rel = (site, f) => path.join(site, f)
const exists = (site, f) => fs.existsSync(rel(site, f))
const clean = m => scrub(String(m || '')).replace(/\s+/g, ' ').slice(0, 400)

// .sql files in the watched folders that the manifest does not know
export function unclassified(site, manifest = MANIFEST) {
  const known = new Set([...manifest.apply.map(e => e.file), ...manifest.recovery, ...manifest.manual])
  const out = []
  for (const dir of manifest.watch) { let names = []; try { names = fs.readdirSync(rel(site, dir)) } catch { continue }
    for (const n of names.sort()) if (/\.sql$/i.test(n) && !known.has(`${dir}/${n}`)) out.push(`${dir}/${n}`) }
  return out
}

// ---- production refusal ----
// stagingRef: the staging project id the CLI was set up with ('local' for the local stand-in in tests). Refused when missing,
// when it is production's, when the database names production anywhere, or when ll_ops already belongs to another project.
export async function guardTarget(db, stagingRef) {
  if (!stagingRef || !(stagingRef === 'local' || /^[a-z0-9]{20}$/.test(stagingRef))) throw new Error('refused: no staging project id was given (ll migrate needs the staging project set up by ll setup)')
  if (stagingRef === PROD_REF) throw new Error('refused: that is the PRODUCTION project. Migrations are applied to staging only.')
  const who = await one(db, `select current_database() as db, current_user as u, session_user as s, coalesce(current_setting('ll.project_ref', true), '') as ref, coalesce(inet_server_addr()::text, '') as addr`)
  if (Object.values(who).some(v => String(v).includes(PROD_REF))) throw new Error('refused: the database reports that it is the PRODUCTION project.')
  const t = await one(db, `select case when to_regclass('ll_ops.target') is null then null else (xpath('/row/v/text()', query_to_xml('select project_ref v from ll_ops.target where id = 1', false, true, '')))[1]::text end as ref`)
  if (t.ref && t.ref !== stagingRef) throw new Error(`refused: this database's migration record belongs to another project (${t.ref.slice(0, 6)}..), not ${stagingRef.slice(0, 6)}..`)
  if (t.ref === PROD_REF) throw new Error('refused: this database is marked as the PRODUCTION project.')
  return { ref: stagingRef, marked: !!t.ref }
}

// ---- the record ----
const RECORD_SQL = `
create schema if not exists ll_ops;
create table if not exists ll_ops.applied_sql (
  id bigint generated always as identity primary key,
  file text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz not null default now(),
  applied_by text not null default 'll',
  duration_ms integer,
  outcome text not null check (outcome in ('applied', 'failed', 'baseline')),
  mode text,
  detail text
);
create index if not exists applied_sql_file on ll_ops.applied_sql (file, id);
create table if not exists ll_ops.target (id int primary key default 1 check (id = 1), project_ref text not null, first_seen timestamptz not null default now());
revoke all on schema ll_ops from public;
revoke all on all tables in schema ll_ops from public;
do $$ declare r text; begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema ll_ops from %I', r); execute format('revoke all on all tables in schema ll_ops from %I', r);
    end if;
  end loop;
end $$;`
const hasRecord = async db => (await one(db, `select to_regclass('ll_ops.applied_sql') is not null as ok`)).ok === true
async function history(db) {
  if (!(await hasRecord(db))) return []
  return rowsOf(await db.query(`select id, file, sha256, applied_at, applied_by, duration_ms, outcome, mode, detail from ll_ops.applied_sql order by id`))
}
const recordSql = (file, digest, ms, outcome, mode, detail) =>
  `insert into ll_ops.applied_sql (file, sha256, applied_by, duration_ms, outcome, mode, detail) values (${lit(file)}, ${lit(digest)}, 'll', ${ms === null ? 'null' : Math.round(ms)}, ${lit(outcome)}, ${lit(mode)}, ${lit(detail)})`

// ---- preflight ----
// read-only, inside a READ ONLY transaction that is always rolled back. A row whose status starts FIX / STOP / needs / run
// blocks; REVIEW is a warning.
export async function preflight(db, site, file) {
  const sql = fs.readFileSync(rel(site, file), 'utf8'); let res
  try { await db.query('begin read only'); res = await db.query(sql) } finally { await db.query('rollback').catch(() => {}) }
  const rows = res.flatMap(r => (r && r.rows) || []).filter(r => 'status' in r)
  const block = rows.filter(r => /^(FIX|STOP|needs|run )/i.test(String(r.status))).map(r => `${r.item}: ${r.status}`)
  const warn = rows.filter(r => /^REVIEW/i.test(String(r.status))).map(r => `${r.item}: ${r.status}`)
  return { file, rows: rows.map(r => ({ item: r.item, value: r.value, status: r.status })), block, warn, ok: !block.length }
}

const lockedDown = async db => (await one(db, `select case when to_regclass('public.ll_settings') is null then null else (xpath('/row/v/text()', query_to_xml($q$select v from public.ll_settings where k = 'legacy_relay'$q$, false, true, '')))[1]::text end as v`)).v === 'off'

// ---- plan: what apply would do. Changes nothing. ----
export async function plan(db, site, { stagingRef, manifest = MANIFEST, runPreflight = true } = {}) {
  await guardTarget(db, stagingRef)
  const hist = await history(db), problems = [], files = []
  const strays = unclassified(site, manifest)
  for (const f of strays) problems.push(`unclassified: ${f} is in ${path.dirname(f)} but ll migrate does not know whether it is a migration, a recovery tool or a manual step. Add it to MANIFEST in scripts/ll/migrate.mjs.`)
  const locked = await lockedDown(db)
  for (const e of manifest.apply) {
    if (!exists(site, e.file)) { problems.push(`missing: ${e.file} is in the apply list but not in the site repo`); files.push({ file: e.file, state: 'missing' }); continue }
    const text = fs.readFileSync(rel(site, e.file)), digest = sha(text), a = analyze(text.toString('utf8'))
    const mine = hist.filter(h => h.file === e.file), done = [...mine].reverse().find(h => h.outcome === 'applied' || h.outcome === 'baseline'), lastFail = [...mine].reverse().find(h => h.outcome === 'failed')
    let state
    if (done && done.sha256 === digest) state = 'applied'
    else if (done) { state = 'drift'; problems.push(`drift: ${e.file} changed after it was applied (recorded ${done.sha256.slice(0, 12)}, now ${digest.slice(0, 12)}). It is not run again automatically: review the change, then apply it by hand or add a new migration file.`) }
    else if (e.probe && (await one(db, e.probe)).present === true) state = 'untracked'
    else state = 'pending'
    const item = { file: e.file, state, sha256: digest, mode: a.mode, ...(a.why ? { why: a.why } : {}), ...(done ? { appliedAt: done.applied_at, outcome: done.outcome } : {}), ...(lastFail && (!done || lastFail.id > done.id) ? { lastFailure: lastFail.detail } : {}) }
    if (state === 'untracked') item.adopt = e.rerunSafe ? 'run again (the file says it is safe to run again)' : 'record as baseline without running (running it again would undo later files)'
    if ((state === 'pending' || (state === 'untracked' && e.rerunSafe)) && locked && e.reopensLockdown) { item.blocked = 'staging is in the locked-down state and this file grants anon the Premium lookups again'; problems.push(`blocked: ${e.file}: ${item.blocked}. Run 2026-12-security-lockdown-undo.sql first if that is intended.`) }
    files.push(item)
  }
  if (files.some(f => f.state === 'untracked')) problems.push('untracked: some files look installed but were not applied by ll (set up by hand before ll kept a record). Run ll migrate apply --adopt to record them.')
  // the preflight for the first file that would run (later ones run right before their own file, during apply)
  const pre = []
  if (runPreflight) {
    const first = files.find(f => f.state === 'pending' || f.state === 'untracked'), e = first && manifest.apply.find(x => x.file === first.file)
    if (e && e.preflight && exists(site, e.preflight)) { const p = await preflight(db, site, e.preflight); pre.push({ ...p, before: e.file }); for (const b of p.block) problems.push(`preflight ${e.preflight}: ${b}`) }
  }
  const pending = files.filter(f => f.state === 'pending').map(f => f.file), untracked = files.filter(f => f.state === 'untracked').map(f => f.file)
  const fatal = problems.filter(p => !/^untracked:/.test(p))
  return { where: stagingRef === 'local' ? 'local' : 'hosted', files, pending, untracked, drift: files.filter(f => f.state === 'drift').map(f => f.file), unclassified: strays, preflight: pre, lockedDown: locked, problems, ok: !fatal.length, upToDate: !fatal.length && !pending.length && !untracked.length }
}

// ---- apply ----
// opts: stagingRef (required), dryRun (plan only, nothing is changed), adopt (record / re-run files that were installed by
// hand before ll kept a record), manifest (tests).
export async function apply(db, site, { stagingRef, dryRun = false, adopt = false, manifest = MANIFEST } = {}) {
  const p = await plan(db, site, { stagingRef, manifest, runPreflight: true })
  const report = { where: p.where, dryRun, plan: p, steps: [], ok: false, stopped: null }
  if (!p.ok) { report.stopped = 'refused before running anything: ' + p.problems.filter(x => !/^untracked:/.test(x)).join(' | '); return report }
  if (p.untracked.length && !adopt) { report.stopped = 'refused: ' + p.untracked.join(', ') + ' look installed but were not applied by ll. Run with --adopt to record them (nothing was changed).'; return report }
  const todo = p.files.filter(f => f.state === 'pending' || f.state === 'untracked')
  if (dryRun) { report.steps = todo.map(f => ({ file: f.file, action: f.state === 'untracked' ? (manifest.apply.find(e => e.file === f.file).rerunSafe ? 'would run again (adopt)' : 'would record as baseline (adopt)') : 'would apply', mode: f.mode })); report.ok = true; return report }
  if (!todo.length) { report.ok = true; return report }
  const got = await one(db, `select pg_try_advisory_lock(hashtext('ll_migrate')) as ok`)
  if (got.ok !== true) { report.stopped = 'another ll migrate is running against this database'; return report }
  try {
    await db.query(RECORD_SQL)
    await db.query(`insert into ll_ops.target (id, project_ref) values (1, ${lit(stagingRef)}) on conflict (id) do nothing`)
    await guardTarget(db, stagingRef)   // the marker now exists: check it again
    for (const f of todo) {
      const e = manifest.apply.find(x => x.file === f.file), text = fs.readFileSync(rel(site, f.file)), digest = sha(text)
      if (digest !== f.sha256) { report.stopped = `${f.file} changed while apply was running`; break }
      if (f.state === 'untracked' && !e.rerunSafe) {
        await db.query(recordSql(f.file, digest, null, 'baseline', null, 'installed before ll kept a record; adopted without running'))
        report.steps.push({ file: f.file, action: 'baseline', ok: true }); continue
      }
      if (e.preflight && exists(site, e.preflight)) {
        const pf = await preflight(db, site, e.preflight)
        if (!pf.ok) { await db.query(recordSql(f.file, digest, 0, 'failed', null, 'preflight: ' + pf.block.join('; '))); report.steps.push({ file: f.file, action: 'preflight', ok: false, error: pf.block.join('; ') }); report.stopped = `preflight ${e.preflight} blocked ${f.file}`; break }
        if (pf.warn.length) report.steps.push({ file: e.preflight, action: 'preflight warning', ok: true, warn: pf.warn })
      }
      const a = analyze(text.toString('utf8')), t0 = Date.now()
      try {
        if (a.mode === 'raw') {
          for (const s of a.stmts) await db.query(s)
          await db.query(recordSql(f.file, digest, Date.now() - t0, 'applied', 'raw', a.why))
        } else {
          await db.query('begin')
          await db.query(a.body.join(';\n') + ';')
          const ms = Date.now() - t0
          await db.query(recordSql(f.file, digest, ms, 'applied', a.mode, null) + ';\ncommit')
        }
        report.steps.push({ file: f.file, action: f.state === 'untracked' ? 'ran again (adopt)' : 'applied', mode: a.mode, ms: Date.now() - t0, ok: true })
      } catch (err) {
        await db.query('rollback').catch(() => {})
        const msg = clean(err.message), note = a.mode === 'raw' ? ' (ran without a wrapping transaction: statements before the failing one stay applied)' : ' (rolled back: nothing from this file was kept)'
        await db.query(recordSql(f.file, digest, Date.now() - t0, 'failed', a.mode, msg)).catch(() => {})
        report.steps.push({ file: f.file, action: 'failed', mode: a.mode, ok: false, error: msg + note })
        report.stopped = `${f.file} failed; later files were not run`
        break
      }
    }
  } finally { await db.query(`select pg_advisory_unlock(hashtext('ll_migrate'))`).catch(() => {}) }
  report.ok = !report.stopped
  return report
}

// ---- status: a short summary ----
export async function status(db, site, { stagingRef, manifest = MANIFEST } = {}) {
  const p = await plan(db, site, { stagingRef, manifest, runPreflight: false })
  const hist = await history(db)
  const lines = p.files.map(f => `${f.state.padEnd(9)} ${f.file}${f.appliedAt ? ' (' + new Date(f.appliedAt).toISOString().slice(0, 16).replace('T', ' ') + ')' : ''}${f.lastFailure ? ' last failure: ' + f.lastFailure.slice(0, 120) : ''}`)
  return { where: p.where, upToDate: p.upToDate, ok: p.ok, files: p.files.map(({ file, state, appliedAt, mode }) => ({ file, state, appliedAt, mode })), problems: p.problems, recorded: hist.length, lastRun: hist.length ? hist[hist.length - 1].applied_at : null,
    text: [`migrations (${p.where}): ${p.upToDate ? 'up to date' : p.ok ? `${p.pending.length + p.untracked.length} to apply` : 'needs attention'}`, ...lines, ...p.problems.map(x => '  ! ' + x)].join('\n') }
}
