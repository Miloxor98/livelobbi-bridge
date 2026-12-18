// Test accounts on the STAGING project (ll accounts ensure | reset).
// Two fixed accounts, A and B, that are unmistakably test data: fixed ids, emails on the reserved .invalid domain (they can
// never receive mail), no password (nobody can sign in as them), raw_app_meta_data.ll_test = true where the column exists,
// and TikTok @s that start with ll_test_. Every change checks those markers first and refuses to touch any row that lacks them.
//
// ensure() issues the private links the hosted checks need with the site's own create_access_key (so they are exactly the
// links the site makes) and returns their values ONLY to the caller (the CLI stores them in the Keychain; they are never
// printed). Links the caller already holds are checked against the database and kept when they still work, so running
// ensure again creates nothing new.
//
// Every function takes the database as an object with async query(sql) returning an array of pg results (hosted.connect()).
import { linkKey } from './secrets.mjs'

export const TEST = {
  A: { id: '11e57e57-0000-4000-8000-00000000000a', email: 'll-test-a@livelobbi.invalid', tiktok: 'll_test_a' },
  B: { id: '11e57e57-0000-4000-8000-00000000000b', email: 'll-test-b@livelobbi.invalid', tiktok: 'll_test_b' },
}
// Keychain name -> which account, which permissions (the site's own sets: overlay, control, game host)
export const LINKS = {
  LINK_VIEW: { who: 'A', caps: ['view'], label: 'LL test overlay' },
  LINK_CONTROL: { who: 'A', caps: ['control', 'view'], label: 'LL test control' },
  LINK_HOST: { who: 'A', caps: ['report', 'view'], label: 'LL test game host' },
  LINK_OTHER: { who: 'B', caps: ['control', 'view'], label: 'LL test other control' },
}
const IDS = Object.values(TEST).map(t => t.id)
const lit = v => `'${String(v).replace(/'/g, "''")}'`
const idList = `array[${IDS.map(i => lit(i) + '::uuid').join(', ')}]`
const rowsOf = results => { for (let i = results.length - 1; i >= 0; i--) if (results[i] && results[i].rows && results[i].rows.length) return results[i].rows; return [] }
const q = async (db, sql) => rowsOf(await db.query(sql))
const KEY = /^llk_[A-Za-z0-9_-]{43}$/

// Refuses (throws) unless every row that holds a test id carries the test markers. Returns which accounts exist.
export async function checkMarkers(db) {
  const users = await q(db, `select id::text as id, email from auth.users where id = any(${idList})`)
  const profs = await q(db, `select id::text as id, tiktok from public.profiles where id = any(${idList})`)
  for (const t of Object.values(TEST)) {
    const u = users.find(r => r.id === t.id), p = profs.find(r => r.id === t.id)
    if (u && u.email !== t.email) throw new Error(`refused: the account with test id ${t.id.slice(-4)} is not a test account (its email is not the test marker). Nothing was changed.`)
    if (p && !u) throw new Error(`refused: a profile holds test id ${t.id.slice(-4)} without the marked test user. Nothing was changed.`)
    if (p && p.tiktok && p.tiktok !== t.tiktok) throw new Error(`refused: the profile with test id ${t.id.slice(-4)} has an @ that is not the test marker. Nothing was changed.`)
  }
  // the test @s must not belong to anyone else
  const taken = await q(db, `select id::text as id, tiktok from public.profiles where lower(trim(leading '@' from coalesce(tiktok, ''))) in (${Object.values(TEST).map(t => lit(t.tiktok)).join(', ')}) and not (id = any(${idList}))`)
  if (taken.length) throw new Error('refused: a non-test account uses a test @ (ll_test_...). Nothing was changed.')
  return { A: !!users.find(r => r.id === TEST.A.id), B: !!users.find(r => r.id === TEST.B.id) }
}

// the live link rows for a key the caller holds (by its SHA-256, as the site stores it); never sends the key anywhere else
async function keyRow(db, key) {
  if (!KEY.test(key)) return null
  return (await q(db, `select profile_id::text as profile, caps, revoked_at from public.access_keys where key_hash = encode(sha256(convert_to(${lit(key)}, 'UTF8')), 'hex')`))[0] || null
}
const sameCaps = (a, b) => [...a].sort().join() === [...b].sort().join()

// spec: { existing: { LINK_VIEW: value, ... } (what the Keychain holds now), rotate: false (true: issue new links and
// revoke the old ones) }. Returns { accounts, links: { NAME: 'llk_...' }, issued: [names], kept: [names], revoked: n }.
export async function ensure(db, { existing = {}, rotate = false } = {}) {
  const need = await q(db, `select to_regclass('public.access_keys') is not null as keys, to_regprocedure('public.create_access_key(text[], text)') is not null as fn, to_regclass('auth.users') is not null as auth`)
  if (!need[0] || !need[0].keys || !need[0].fn || !need[0].auth) throw new Error('the staging database does not have the security migration yet (run ll migrate apply first)')
  await db.query('begin')
  try {
    await checkMarkers(db)
    // auth users: only the columns this auth schema has (hosted Supabase has many; the local stand-in has id and email)
    const cols = new Set((await q(db, `select column_name as c from information_schema.columns where table_schema = 'auth' and table_name = 'users'`)).map(r => r.c))
    for (const t of Object.values(TEST)) {
      const c = { id: lit(t.id) + '::uuid', email: lit(t.email) }
      if (cols.has('aud')) c.aud = `'authenticated'`
      if (cols.has('role')) c.role = `'authenticated'`
      if (cols.has('instance_id')) c.instance_id = `'00000000-0000-0000-0000-000000000000'::uuid`
      if (cols.has('raw_app_meta_data')) c.raw_app_meta_data = `'{"ll_test": true, "provider": "email", "providers": ["email"]}'::jsonb`
      if (cols.has('raw_user_meta_data')) c.raw_user_meta_data = `'{"ll_test": true}'::jsonb`
      if (cols.has('created_at')) c.created_at = 'now()'
      if (cols.has('updated_at')) c.updated_at = 'now()'
      await db.query(`insert into auth.users (${Object.keys(c).join(', ')}) values (${Object.values(c).join(', ')}) on conflict (id) do nothing`)
      await db.query(`insert into public.profiles (id, tiktok) values (${lit(t.id)}::uuid, ${lit(t.tiktok)}) on conflict (id) do update set tiktok = excluded.tiktok where public.profiles.tiktok is null`)
    }
    await checkMarkers(db)
    const links = {}, issued = [], kept = []; let revoked = 0
    for (const [name, d] of Object.entries(LINKS)) {
      const have = linkKey(existing[name] || ''), row = have ? await keyRow(db, have) : null
      const good = row && !row.revoked_at && row.profile === TEST[d.who].id && sameCaps(row.caps, d.caps)
      if (good && !rotate) { links[name] = have; kept.push(name); continue }
      // as the test account itself, the way the site does it (transaction-local: nothing stays on the connection)
      await db.query(`select set_config('request.jwt.claims', ${lit(JSON.stringify({ sub: TEST[d.who].id, role: 'authenticated' }))}, true)`)
      const made = (await q(db, `select public.create_access_key(array[${d.caps.map(lit).join(', ')}]::text[], ${lit(d.label)}) as v`))[0].v
      await db.query(`select set_config('request.jwt.claims', '', true)`)
      if (!made || !KEY.test(made.key)) throw new Error('create_access_key did not return a link')
      if (row && !row.revoked_at && row.profile === TEST[d.who].id) { await db.query(`update public.access_keys set revoked_at = now() where key_hash = encode(sha256(convert_to(${lit(have)}, 'UTF8')), 'hex') and profile_id = ${lit(TEST[d.who].id)}::uuid and revoked_at is null`); revoked++ }
      links[name] = made.key; issued.push(name)
    }
    await db.query('commit')
    return { accounts: { A: TEST.A.id, B: TEST.B.id }, links, issued, kept, revoked }
  } catch (e) { await db.query('rollback').catch(() => {}); throw e }
}

// Removes every row owned by the two test accounts and nothing else. Returns the number of rows removed per table.
export async function reset(db) {
  await db.query('begin')
  try {
    const have = await checkMarkers(db)
    const removed = {}
    // every table that points at profiles is cleared by the test ids first: those that do not cascade (installs: on delete
    // set null) would otherwise keep orphaned rows, and the counts say what was removed
    const fks = await q(db, `select n.nspname || '.' || r.relname as name, quote_ident(n.nspname) || '.' || quote_ident(r.relname) as tbl, a.attname as col from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      join pg_class r on r.oid = c.conrelid join pg_namespace n on n.oid = r.relnamespace where c.contype = 'f' and c.confrelid = 'public.profiles'::regclass and cardinality(c.conkey) = 1 order by 1`)
    for (const f of fks) {
      const n = (await q(db, `with d as (delete from ${f.tbl} where ${'"' + f.col.replace(/"/g, '""') + '"'} = any(${idList}) returning 1) select count(*)::int as n from d`))[0].n
      if (n) removed[f.name] = n
    }
    // then the profiles and the marked auth users (anything still pointing at them cascades)
    const p = (await q(db, `with d as (delete from public.profiles where id = any(${idList}) returning 1) select count(*)::int as n from d`))[0].n
    if (p) removed['public.profiles'] = p
    let u = 0
    for (const t of Object.values(TEST)) u += (await q(db, `with d as (delete from auth.users where id = ${lit(t.id)}::uuid and email = ${lit(t.email)} returning 1) select count(*)::int as n from d`))[0].n
    if (u) removed['auth.users'] = u
    // their link-creation counters, so ensure can run again right away
    if ((await q(db, `select to_regclass('public.ll_rate') is not null as ok`))[0].ok) {
      const r = (await q(db, `with d as (delete from public.ll_rate where bucket in (${IDS.map(i => lit('mk:' + i)).join(', ')}) returning 1) select count(*)::int as n from d`))[0].n
      if (r) removed['public.ll_rate'] = r
    }
    await db.query('commit')
    return { existed: have, removed }
  } catch (e) { await db.query('rollback').catch(() => {}); throw e }
}

// what exists, without values
export async function status(db) {
  const have = await checkMarkers(db)
  const keys = (await q(db, `select to_regclass('public.access_keys') is not null as ok`))[0].ok
    ? await q(db, `select profile_id::text as profile, count(*) filter (where revoked_at is null)::int as live, count(*)::int as total from public.access_keys where profile_id = any(${idList}) group by 1`) : []
  return { accounts: have, links: Object.fromEntries(Object.entries(TEST).map(([k, t]) => { const r = keys.find(x => x.profile === t.id); return [k, r ? { live: r.live, total: r.total } : { live: 0, total: 0 }] })) }
}

// Staging only: let ONE real staging account (by its TikTok @, never a test account) use the team-only tools, or take it back.
// Adds or revokes exactly one founder entitlement row. Refuses unless exactly one account has that @. Never shows an id in full.
// Staging only: Premium + Signature Theme add-on + the themes that belong to one real staging account (as granted entitlements,
// never plan changes), so the theme picker and overlays can be tested. The theme files are already in the site; this only says who owns them.
export const MY_THEMES = ['c_halo_ks9o', 'c_xmas_in_heaven_uhtf']
export async function themes(db, handle, { revoke = false, check = false } = {}) {
  const h = String(handle || '').trim().replace(/^@/, '').toLowerCase()
  if (!/^[a-z0-9._]{2,40}$/.test(h)) throw new Error('give the TikTok @ of the staging account, like  ll accounts themes miloxor')
  if (/^ll_test_/.test(h)) throw new Error('refused: that is a test account. Use a real staging account.')
  const p = await q(db, `select id::text as id from public.profiles where lower(trim(leading '@' from coalesce(tiktok, ''))) = ${lit(h)}`)
  if (p.length === 0) return { done: false, why: 'No staging account has that @. Sign up on the staging site (localhost:8091) with it first, then run this again.' }
  if (p.length > 1) return { done: false, why: 'More than one staging account has that @. Nothing was changed.' }
  const id = p[0].id, KINDS = ['premium_gift', 'signature_theme']
  const act = async k => (await q(db, `select count(*)::int as n from public.entitlements where profile_id = ${lit(id)}::uuid and kind = ${lit(k)} and revoked_at is null`))[0].n > 0
  const owned = async () => (await q(db, `select theme_id from public.signature_themes where profile_id = ${lit(id)}::uuid order by theme_id`)).map(r => r.theme_id)
  const state = async () => { const a = [await act(KINDS[0]), await act(KINDS[1])], t = await owned(); return { premium: a[0], addon: a[1], themes: t.length } }
  if (check) return { done: true, account: '...' + id.slice(-4), ...(await state()) }
  if (revoke) {
    for (const k of KINDS) await db.query(`update public.entitlements set revoked_at = now() where profile_id = ${lit(id)}::uuid and kind = ${lit(k)} and revoked_at is null`)
    await db.query(`delete from public.signature_themes where profile_id = ${lit(id)}::uuid and theme_id = any(array[${MY_THEMES.map(lit).join(', ')}])`)
    await db.query(`insert into public.admin_audit (admin_id, action, target, details) values (null, 'entitlement_revoke', ${lit(id)}::uuid, jsonb_build_object('kind', 'staging themes', 'by', 'll accounts themes'))`)
    return { done: true, account: '...' + id.slice(-4), ...(await state()), changed: true }
  }
  let changed = false
  for (const k of KINDS) if (!(await act(k))) { await db.query(`insert into public.entitlements (profile_id, kind) values (${lit(id)}::uuid, ${lit(k)})`); changed = true }
  for (const t of MY_THEMES) { const r = await db.query(`insert into public.signature_themes (profile_id, theme_id) values (${lit(id)}::uuid, ${lit(t)}) on conflict do nothing`); changed = changed || (r[0] && r[0].rowCount > 0) }
  if (changed) await db.query(`insert into public.admin_audit (admin_id, action, target, details) values (null, 'entitlement_grant', ${lit(id)}::uuid, jsonb_build_object('kind', 'staging themes', 'by', 'll accounts themes'))`)
  return { done: true, account: '...' + id.slice(-4), ...(await state()), changed }
}
// the TikTok @ is the word after "founder" (rest[0] is the word "founder" itself)
export const handleArg = rest => (rest || []).slice(1).find(x => !String(x).startsWith('--'))
export async function founder(db, handle, { revoke = false, check = false } = {}) {
  const h = String(handle || '').trim().replace(/^@/, '').toLowerCase()
  if (!/^[a-z0-9._]{2,40}$/.test(h)) throw new Error('give the TikTok @ of the staging account, like  ll accounts founder miloxor')
  if (/^ll_test_/.test(h)) throw new Error('refused: that is a test account. Use a real staging account.')
  const p = await q(db, `select id::text as id, tiktok from public.profiles where lower(trim(leading '@' from coalesce(tiktok, ''))) = ${lit(h)}`)
  if (p.length === 0) return { done: false, why: 'No staging account has that @. Sign up on the staging site (localhost:8091) with it first, then run this again.' }
  if (p.length > 1) return { done: false, why: 'More than one staging account has that @. Nothing was changed.' }
  const id = p[0].id, has = (await q(db, `select count(*)::int as n from public.entitlements where profile_id = ${lit(id)}::uuid and kind = 'founder' and revoked_at is null`))[0].n > 0
  if (check) return { done: true, account: '...' + id.slice(-4), founder: has }
  if (revoke) { if (has) { await db.query(`update public.entitlements set revoked_at = now() where profile_id = ${lit(id)}::uuid and kind = 'founder' and revoked_at is null`); await db.query(`insert into public.admin_audit (admin_id, action, target, details) values (null, 'entitlement_revoke', ${lit(id)}::uuid, jsonb_build_object('kind', 'founder', 'by', 'll accounts founder --revoke'))`) } return { done: true, account: '...' + id.slice(-4), founder: false, changed: has } }
  if (has) return { done: true, account: '...' + id.slice(-4), founder: true, changed: false }
  await db.query(`insert into public.entitlements (profile_id, kind) values (${lit(id)}::uuid, 'founder')`)
  await db.query(`insert into public.admin_audit (admin_id, action, target, details) values (null, 'entitlement_grant', ${lit(id)}::uuid, jsonb_build_object('kind', 'founder', 'by', 'll accounts founder'))`)
  return { done: true, account: '...' + id.slice(-4), founder: true, changed: true }
}
