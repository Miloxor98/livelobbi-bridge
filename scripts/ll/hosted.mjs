// Checks that run against the STAGING project. Every entry point takes the staging database as an object with query(sql),
// so the same code is tested against the local stand-in. Nothing here can be pointed at production: the connection is
// built only from the stored staging address, which is checked again right before connecting.
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'
import { PROD_REF } from './guard.mjs'
import * as secrets from './secrets.mjs'
import { getJournal, setJournal, clearJournal, setCooldown, cooldownLeft } from './state.mjs'
const sleep = ms => new Promise(r => setTimeout(r, ms))

export async function connect() {
  const url = secrets.get('STAGING_DB_URL'), ref = secrets.refOf(secrets.get('STAGING_URL'))
  if (!url || !ref || url.includes(PROD_REF) || !url.includes(ref)) throw new Error('no staging database is set up on this Mac (or the stored address is not the staging project\'s). Run: ll setup')
  const { default: pg } = await import('pg')
  // Supabase's database certificate is signed by Supabase's own authority, which is not in the system store: the
  // connection is encrypted but the certificate is not verified. Staging only; recorded in QA/KNOWN_ISSUES.md.
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false }, statement_timeout: 120000, connectionTimeoutMillis: 15000 })
  await c.connect()
  return { query: async sql => { const r = await c.query(sql); return Array.isArray(r) ? r : [r] }, end: () => c.end().catch(() => {}) }
}
const rowsOf = results => { for (let i = results.length - 1; i >= 0; i--) if (results[i].rows && results[i].rows.length) return results[i].rows; return [] }

// supabase/tests/phase1-check.sql: one row per check (PASS / FAIL / SKIP); it keeps nothing
export async function phase1(db, site) {
  const rows = rowsOf(await db.query(fs.readFileSync(path.join(site, 'supabase/tests/phase1-check.sql'), 'utf8')))
  const fails = rows.filter(r => r.result === 'FAIL').map(r => `${r.check_name}: ${r.detail || ''}`)
  return { name: 'hosted phase1-check.sql', where: 'hosted', pass: rows.filter(r => r.result === 'PASS').length, fail: fails.length + (rows.length ? 0 : 1), skip: rows.filter(r => r.result === 'SKIP').length, fails: rows.length ? fails : ['no rows came back'] }
}
// supabase/preflight-security.sql (read-only): after the security file is installed, its facts must hold
export async function securityFacts(db) {
  const q = async s => rowsOf(await db.query(s))
  const pols = await q(`select policyname, cmd, roles::text[] as roles from pg_policies where schemaname = 'realtime' and tablename = 'messages'`)
  const rls = (await q(`select relrowsecurity as on from pg_class where oid = 'realtime.messages'::regclass`))[0]
  const anonCan = await q(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('ll_relay_token', 'll_relay_secret', 'll_key', 'll_device') and has_function_privilege('anon', p.oid, 'execute')`)
  const secret = (await q(`select public.ll_relay_secret() is not null as ok`))[0]
  const checks = [
    ['row security is on for realtime.messages', rls && rls.on === true],
    ['exactly our two relay rules exist there', pols.length === 2 && pols.every(p => /^livelobbi relay (listen|send)$/.test(p.policyname))],
    ['no relay rule is open to anon or public', pols.every(p => !p.roles.some(r => r === 'anon' || r === 'public'))],
    ['internal relay functions cannot be called by anon', anonCan.length === 0],
    ['the relay secret is readable by the relay function', secret && secret.ok === true],
  ]
  const fails = checks.filter(c => !c[1]).map(c => c[0])
  return { name: 'hosted security facts', where: 'hosted', pass: checks.length - fails.length, fail: fails.length, fails }
}

// the hosted relay check script, with the stored links. Sets the one-minute cooldown its last test causes.
export async function relay(bridge, { expiry = false, env = {}, onWait } = {}) {
  const left = cooldownLeft(); if (left > 0) { if (onWait) onWait(left); await sleep(left) }
  const E = { ...process.env, LL_URL: secrets.get('STAGING_URL'), LL_KEY: secrets.get('STAGING_KEY'), LL_VIEW: secrets.get('LINK_VIEW'), LL_CONTROL: secrets.get('LINK_CONTROL'), LL_HOST: secrets.get('LINK_HOST'), LL_OTHER: secrets.get('LINK_OTHER'), ...(expiry ? { LL_EXPIRY: '1' } : {}), ...env }
  const out = await new Promise(res => { let o = ''; const p = spawn(process.execPath, [path.join(bridge, 'test', 'hosted-relay-check.mjs')], { env: E }); p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d); p.on('exit', code => res({ code, o })) })
  setCooldown()
  const lines = out.o.split('\n'), fails = lines.filter(l => /^FAIL/.test(l)).map(l => secrets.scrub(l.replace(/^FAIL\s+/, '')).slice(0, 260))
  const m = out.o.match(/passed (\d+), failed (\d+)/)
  return { name: 'hosted relay check' + (expiry ? ' with expiry' : ''), where: 'hosted', pass: m ? +m[1] : 0, fail: m ? +m[2] : 1, fails: m ? fails : ['the script did not finish: ' + secrets.scrub(lines.filter(Boolean).slice(-2).join(' / ')).slice(0, 200)], log: secrets.scrub(out.o) }
}

// ---- lockdown rehearsal: switch the after-lockdown state on, look, and ALWAYS put staging back ----
const LOCK_FNS = ['has_premium', 'has_theme_addon', 'has_voices', 'early_access']
export async function lockSnapshot(db) {
  const s = rowsOf(await db.query(`select k, v from public.ll_settings order by k`)), p = rowsOf(await db.query(`select p.proname as f, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (${LOCK_FNS.map(f => `'${f}'`).join(',')}) order by 1`))
  return { settings: Object.fromEntries(s.map(r => [r.k, r.v])), fns: Object.fromEntries(p.map(r => [r.f, [r.anon, r.auth]])) }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const locked = s => s.settings.legacy_relay === 'off' && Object.values(s.fns).every(v => !v[0] && !v[1])
export async function lockdownRestore(db, site) {   // put staging back to what the journal says it was
  const j = getJournal(); if (!j || j.kind !== 'lockdown') return { restored: false, reason: 'nothing to restore' }
  const now = await lockSnapshot(db)
  if (!same(now, j.before)) { await db.query(fs.readFileSync(path.join(site, 'supabase/migrations/2026-12-security-lockdown-undo.sql'), 'utf8')) }
  const after = await lockSnapshot(db)
  if (!same(after, j.before)) throw new Error('staging could NOT be put back to its state before the lockdown rehearsal. Differences: ' + JSON.stringify({ before: j.before, after }).slice(0, 400))
  clearJournal(); return { restored: true }
}
export async function lockdownRehearsal(db, site, { during } = {}) {
  const name = 'hosted lockdown rehearsal and undo', fails = []; let pass = 0
  const stale = getJournal(); if (stale) await lockdownRestore(db, site)   // an earlier run died half way: put that back first
  const before = await lockSnapshot(db)
  if (locked(before)) return { name, where: 'hosted', pass: 0, fail: 0, skip: 1, fails: [], note: 'staging is already in the locked state (someone ran the lockdown on purpose), so it was left alone' }
  setJournal({ kind: 'lockdown', at: new Date().toISOString(), pid: process.pid, before })   // written BEFORE the change
  let error = null
  try {
    await db.query(fs.readFileSync(path.join(site, 'supabase/migrations/2026-12-security-lockdown.sql'), 'utf8'))
    const mid = await lockSnapshot(db)
    if (locked(mid)) pass++; else fails.push('after the lockdown file, staging is not in the locked state')
    if (during) { const r = await during(); pass += r.pass || 0; for (const f of r.fails || []) fails.push('while locked: ' + f) }
  } catch (e) { error = e }
  try { await lockdownRestore(db, site); pass++ } catch (e) { fails.push(e.message) }   // always, also after a failure above
  if (error) fails.push('the rehearsal stopped: ' + secrets.scrub(error.message).slice(0, 200))
  return { name, where: 'hosted', pass, fail: fails.length, fails }
}
