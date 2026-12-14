// Capabilities (A1-1, supabase/migrations/2026-12-capabilities.sql) on the Supabase-like local PostgreSQL (pg.mjs). Local only:
// nothing here reaches staging or production. Covers: the catalog and bundles, grandfathering of every kind of Premium that
// exists today, expiry, revoke and restore, isolation between accounts, admin-only writes, audit rows, the access answer
// pages and the Bridge read, running the file twice, the rollback, and the file on a database without the security layer.
import { makeDb, tally, throws, SITE } from './pg.mjs'
import { FREE as JS_FREE, PREMIUM_BEFORE, capsOf } from '../caps.mjs'
const T = tally('capabilities'), ok = T.ok
const CAPS = SITE + 'supabase/migrations/2026-12-capabilities.sql', ROLLBACK = SITE + 'supabase/migrations/2026-12-capabilities-rollback.sql'
const x = await makeDb({ security: true })
await x.run(SITE + 'supabase/migrations/2026-12-settings-sync.sql')
const before = (await x.q(`select pg_get_functiondef('public.ll_access(uuid)'::regprocedure) d`))[0].d
const beforeMy = (await x.q(`select pg_get_functiondef('public.my_access()'::regprocedure) d`))[0].d
await x.run(CAPS)
const asUser = who => x.as(x.user, 'authenticated', who), asAnon = () => x.as(x.user, 'anon'), asServer = () => x.as(x.user, 'service_role')
const uq = (s, p) => x.q(s, p, x.user)
const [FREE, PAID, LIFE, GIFT, REF, THEME, VOICE, FOUNDER, ADMIN, OTHER, PLUSER] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b'].map(c => `${c.repeat(8)}-0000-0000-0000-${c.repeat(12)}`)
const all = [FREE, PAID, LIFE, GIFT, REF, THEME, VOICE, FOUNDER, ADMIN, OTHER, PLUSER]
for (const [i, u] of all.entries()) { await x.q(`insert into auth.users (id) values ($1)`, [u]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, $3)`, [u, 'acct' + i, u === PAID ? 'pro' : 'free']) }
await x.q(`update public.profiles set is_admin = true where id = $1`, [ADMIN])
await x.q(`update public.profiles set theme_addon = true where id = $1`, [THEME])
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'premium_lifetime'), ($2, 'premium_referral'), ($3, 'premium_lifetime'), ($4, 'ai_voices'), ($5, 'founder')`, [LIFE, REF, THEME, VOICE, FOUNDER])
await x.q(`insert into public.entitlements (profile_id, kind, ends_at) values ($1, 'premium_gift', now() + interval '7 days')`, [GIFT])
const caps = async u => (await x.q(`select public.ll_caps($1) v`, [u]))[0].v
const plan = async u => (await x.q(`select public.ll_plan($1) v`, [u]))[0].v
const has = (list, c) => list.includes(c)

// ---- the catalog and the bundles ----
const n = (await x.q(`select count(*)::int n from public.capabilities`))[0].n
ok(n >= 45, 'the catalog lists every tool, game group and add-on (' + n + ')')
const bundle = async p => (await x.q(`select array_agg(capability_id order by capability_id) v from public.plan_capabilities where plan_id = $1`, [p]))[0].v || []
const [bFree, bPlus, bPrem, bElite, bLegacy] = [await bundle('free'), await bundle('plus'), await bundle('premium'), await bundle('elite'), await bundle('legacy_2026')]
ok(bPlus.every(c => bPrem.includes(c)) && bPrem.every(c => bElite.includes(c)) && bFree.every(c => bPlus.includes(c)), 'each plan includes the one below it')
ok(['game.hangon', 'game.scramble', 'game.trivia', 'game.wheel', 'game.hottakes'].every(c => bFree.includes(c)), 'the five proposed free games are free')
ok(['game.higher', 'game.nameit', 'game.puzzle', 'game.zoom', 'game.wordchain', 'game.describe'].every(c => bFree.includes(c)), 'games that are free today stay free until Milo decides')
ok(!bFree.includes('no_watermark') && bPlus.includes('no_watermark') && !bPlus.includes('lobbiview') && bPrem.includes('lobbiview') && !bPrem.includes('arcade') && bElite.includes('arcade'), 'Plus, Premium and Elite differ as proposed')
ok(['addon.ai_voices', 'addon.signature_themes', 'addon.fx_commission'].every(c => !bElite.includes(c)), 'add-ons are not part of any plan')
const prices = await x.q(`select id, monthly_usd::float m, yearly_usd::float y, price_approved a from public.plans order by rank`)
ok(prices.every(p => p.a === false) && prices.find(p => p.id === 'premium').m === 19.99 && prices.find(p => p.id === 'elite').y === 314.88, 'prices are stored as data and none is approved')

// the Bridge's fallback (used before this file has run) must say exactly what the server says
ok(JSON.stringify(JS_FREE) === JSON.stringify(bFree), 'the Bridge\'s free list matches the server\'s free bundle')
ok(JSON.stringify([...PREMIUM_BEFORE].sort()) === JSON.stringify(bLegacy), 'the Bridge\'s list of what Premium gave before matches the grandfather bundle')
// ---- grandfathering: everyone keeps what they have today ----
const freeCaps = await caps(FREE)
ok(JSON.stringify(freeCaps) === JSON.stringify(bFree), 'a free account has exactly the free bundle')
ok(JSON.stringify(await caps(null)) === JSON.stringify(bFree), 'no account (signed out) has the free bundle')
const today = ['themes.premium', 'game.wordrace', 'game.draw', 'game.tug', 'game.feud', 'battle.standard', 'battle.advanced', 'no_watermark']
for (const [u, what] of [[PAID, 'paid Premium (Stripe)'], [LIFE, 'Lifetime'], [GIFT, 'gifted Premium'], [REF, 'referral Premium'], [THEME, 'Lifetime with a Signature Theme']]) {
  const c = await caps(u)
  ok(today.every(k => has(c, k)) && bLegacy.every(k => has(c, k)) && bPrem.every(k => has(c, k)), what + ' keeps everything Premium gives today and gets the Premium bundle')
  ok(await plan(u) === 'premium', what + ' shows as Premium')
}
ok(has(await caps(THEME), 'addon.signature_themes') && !has(await caps(LIFE), 'addon.signature_themes'), 'the Signature Theme add-on is its own capability, as today')
await x.q(`update public.profiles set theme_addon = true where id = $1`, [FREE])
ok(!has(await caps(FREE), 'addon.signature_themes'), 'the theme add-on without Premium gives nothing, as today')
await x.q(`update public.profiles set theme_addon = false where id = $1`, [FREE])
ok(has(await caps(VOICE), 'addon.ai_voices') && !has(await caps(VOICE), 'themes.premium') && !has(await caps(LIFE), 'addon.ai_voices'), 'AI voices is its own add-on, not Premium, as today')
ok(JSON.stringify(await caps(FOUNDER)) === JSON.stringify(bFree) && await plan(FOUNDER) === 'free', 'founder status alone gives no plan (independent, as today)')
// the access answer pages and the Bridge read
const acc = (await x.q(`select public.ll_access($1) v`, [LIFE]))[0].v
ok(Array.isArray(acc.capabilities) && acc.capabilities.includes('themes.premium') && acc.plan === 'premium' && acc.premium === true, 'the access answer carries capabilities and the plan')
const strip = o => { const c = { ...o }; delete c.capabilities; delete c.plan; return c }
ok(JSON.stringify(Object.keys(strip(acc)).sort()) === JSON.stringify(['early', 'founder', 'handle', 'premium', 'theme', 'themes', 'verified', 'voices']), 'every other field of the access answer is unchanged')
const fa = (await x.q(`select public.ll_access($1) v`, [FOUNDER]))[0].v
{ const lifeAcc = { ...acc }; delete lifeAcc.capabilities
  const server = acc.capabilities, fallback = capsOf(lifeAcc)
  ok(fallback.every(c => server.includes(c)) && server.filter(c => !fallback.includes(c)).every(c => bPrem.includes(c)), 'before the migration the Bridge works out a subset of the same answer (Premium today), never more') }
ok(fa.founder === true && fa.premium === false, 'the founder flag still reaches the Bridge as before (team-only features unchanged)')

// ---- grants: plan, single capability, expiry, start date ----
await asUser(ADMIN)
const grant = args => x.rpc(x.user, 'admin_grant_capability', { p_plan: null, p_capability: null, p_ends_at: null, p_note: null, p_starts_at: null, ...args })
const gPlus = await grant({ p_profile: PLUSER, p_source: 'plan', p_plan: 'plus' })
ok(typeof gPlus === 'string', 'an admin can grant a plan')
ok(has(await caps(PLUSER), 'no_watermark') && !has(await caps(PLUSER), 'lobbiview') && await plan(PLUSER) === 'plus', 'a Plus grant gives the Plus bundle and shows as Plus')
const gOne = await grant({ p_profile: FREE, p_source: 'beta', p_capability: 'lobbiview', p_ends_at: new Date(Date.now() + 86400000).toISOString(), p_note: 'beta tester' })
ok(has(await caps(FREE), 'lobbiview') && await plan(FREE) === 'free', 'a single capability can be granted without a plan')
const gElite = await grant({ p_profile: LIFE, p_source: 'promo', p_plan: 'elite', p_ends_at: new Date(Date.now() + 3600000).toISOString() })
ok(has(await caps(LIFE), 'arcade') && await plan(LIFE) === 'elite', 'a Lifetime account can be given Elite for a while')
await asServer(); await x.q(`update public.capability_grants set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where id = $1`, [gElite], x.user); await asUser(ADMIN)
ok(!has(await caps(LIFE), 'arcade') && has(await caps(LIFE), 'themes.premium') && await plan(LIFE) === 'premium', 'when the Elite promo expires, Lifetime keeps Premium')
const gLater = await grant({ p_profile: OTHER, p_source: 'gift', p_plan: 'premium', p_starts_at: new Date(Date.now() + 3600000).toISOString() })
ok(!has(await caps(OTHER), 'themes.premium'), 'a grant that starts later gives nothing yet')
await x.q(`update public.entitlements set ends_at = now() - interval '1 second', starts_at = now() - interval '8 days' where profile_id = $1`, [GIFT])
ok(!has(await caps(GIFT), 'themes.premium') && JSON.stringify(await caps(GIFT)) === JSON.stringify(bFree), 'an expired Premium gift (Phase 1) ends its capabilities too')
ok((await throws(grant({ p_profile: FREE, p_source: 'lifetime', p_plan: 'elite', p_ends_at: new Date(Date.now() + 1e6).toISOString() })))?.code === '22023', 'lifetime cannot have an end date')
ok((await throws(grant({ p_profile: FREE, p_source: 'gift', p_plan: 'premium', p_capability: 'arcade' })))?.code === '22023', 'a plan or a capability, not both')
ok((await throws(grant({ p_profile: FREE, p_source: 'gift', p_capability: 'everything' })))?.code === '22023', 'unknown capability refused')
ok(!!(await throws(grant({ p_profile: FREE, p_source: 'stolen', p_capability: 'arcade' }))), 'unknown source refused')
ok((await throws(grant({ p_profile: FREE, p_source: 'gift', p_plan: 'legacy_2026' })))?.code === '22023', 'the grandfather bundle cannot be handed out')
ok((await throws(grant({ p_profile: FREE, p_source: 'gift', p_capability: 'arcade', p_ends_at: new Date(Date.now() - 1000).toISOString() })))?.code === '22023', 'an end date in the past is refused')

// ---- change the end date, revoke, restore ----
ok(await x.rpc(x.user, 'admin_set_grant_end', { p_grant: gOne, p_ends_at: null, p_note: 'kept' }) === true && (await x.q(`select ends_at from public.capability_grants where id = $1`, [gOne]))[0].ends_at === null, 'an admin can remove an end date')
ok(await x.rpc(x.user, 'admin_revoke_capability', { p_grant: gOne, p_note: 'beta over' }) === true && !has(await caps(FREE), 'lobbiview'), 'revoke takes it away at once')
ok(await x.rpc(x.user, 'admin_revoke_capability', { p_grant: gOne, p_note: null }) === false, 'revoking twice does nothing')
ok(await x.rpc(x.user, 'admin_restore_capability', { p_grant: gOne }) === true && has(await caps(FREE), 'lobbiview'), 'a revoke made by mistake can be undone')
await x.rpc(x.user, 'admin_revoke_capability', { p_grant: gOne, p_note: null })
const look = await x.rpc(x.user, 'admin_account_capabilities', { p_profile: FREE })
ok(look.grants.length === 1 && look.grants[0].revoked_at && look.plan === 'free', 'the admin view shows revoked grants too')

// ---- isolation between accounts ----
await asUser(PLUSER)
ok((await uq(`select count(*)::int n from public.capability_grants`))[0].n === 1, 'an account sees only its own grants')
ok((await uq(`select count(*)::int n from public.capability_grants where profile_id <> $1`, [PLUSER]))[0].n === 0, 'another account\'s grants are invisible')
const mine = await x.rpc(x.user, 'my_capabilities', {})
{ const ma = await x.rpc(x.user, 'my_access', {})
  ok(ma.plan === 'plus' && JSON.stringify(ma.capabilities) === JSON.stringify(mine.capabilities) && ma.premium === false, 'my_access (the dashboard\'s answer) carries the same list and plan; its old fields are unchanged') }
ok(mine.signed_in && mine.plan === 'plus' && mine.grants.length === 1 && !('granted_by' in mine.grants[0]) && mine.capabilities.includes('no_watermark'), 'my_capabilities answers for the caller only, without who granted it')
ok((await throws(uq(`select public.ll_caps($1)`, [LIFE])))?.code === '42501', 'nobody can ask for another account\'s capabilities directly')
ok((await throws(x.rpc(x.user, 'admin_account_capabilities', { p_profile: LIFE })))?.code === '42501', 'the admin lookup refuses ordinary accounts')
ok((await throws(uq(`select * from public.capability_audit`)))?.code === '42501', 'accounts cannot read the audit log')
ok(!!(await throws(uq(`insert into public.capability_grants (profile_id, plan_id, source) values ($1, 'elite', 'gift')`, [PLUSER]))), 'an account cannot grant itself anything')
ok(!!(await throws(uq(`update public.capability_grants set ends_at = null`))) || (await x.q(`select ends_at from public.capability_grants where id = $1`, [gPlus]))[0].ends_at === null, 'an account cannot change its grants')
ok(!!(await throws(uq(`insert into public.plan_capabilities values ('free', 'arcade')`))) && !(await bundle('free')).includes('arcade'), 'an account cannot change a bundle')
ok(!!(await throws(uq(`update public.plans set monthly_usd = 0`))), 'an account cannot change a price')
await asAnon()
ok((await throws(uq(`select * from public.capability_grants`)))?.code === '42501', 'signed-out callers cannot read grants')
const anonMine = await x.rpc(x.user, 'my_capabilities', {})
ok(anonMine.signed_in === false && JSON.stringify(anonMine.capabilities) === JSON.stringify(bFree) && anonMine.grants.length === 0, 'signed out: the free bundle only')
ok((await uq(`select count(*)::int n from public.capabilities`))[0].n === n, 'the catalog is readable by anyone (for the pricing page)')

// ---- admin-only writes ----
for (const [who, label] of [[PLUSER, 'an ordinary account'], [FOUNDER, 'the founder entitlement without admin']]) {
  await asUser(who)
  ok((await throws(grant({ p_profile: who, p_source: 'gift', p_plan: 'elite' })))?.code === '42501', label + ' cannot grant')
  ok((await throws(x.rpc(x.user, 'admin_revoke_capability', { p_grant: gPlus, p_note: null })))?.code === '42501', label + ' cannot revoke')
  ok((await throws(x.rpc(x.user, 'admin_set_grant_end', { p_grant: gPlus, p_ends_at: null, p_note: null })))?.code === '42501', label + ' cannot change an end date')
}
await asAnon(); ok((await throws(grant({ p_profile: FREE, p_source: 'gift', p_plan: 'elite' })))?.code === '42501', 'signed-out callers cannot grant')
ok(has(await caps(PLUSER), 'no_watermark') && !has(await caps(PLUSER), 'arcade'), 'nothing changed after the refused attempts')

// ---- audit ----
const audit = await x.q(`select actor, action, profile_id, grant_id, details from public.capability_audit where grant_id is not null order by id`)
const acts = audit.map(a => a.action)
ok(['grant', 'expiry', 'revoke', 'restore'].every(a => acts.includes(a)), 'grants, end-date changes, revokes and restores are logged (' + [...new Set(acts)].join(', ') + ')')
ok(audit.filter(a => a.grant_id === gOne).map(a => a.action).join() === 'grant,expiry,revoke,restore,revoke', 'one grant\'s history is complete and in order')
ok(audit.filter(a => a.action !== 'expiry' || a.grant_id !== gElite).every(a => a.actor === ADMIN), 'admin changes name the admin')
ok(audit.find(a => a.grant_id === gElite && a.action === 'expiry').actor === null, 'a change made by the server is logged too, without an account')
ok(audit.find(a => a.grant_id === gOne && a.action === 'grant').details.note === 'beta tester', 'the note is kept in the log')
ok((await x.q(`select count(*)::int n from public.capability_audit where grant_id is not null and action in ('grant','expiry','revoke','restore')`))[0].n === audit.length && audit.length >= 9, 'no change without a row (' + audit.length + ' rows)')
ok(/cannot be changed/.test((await throws(x.q(`update public.capability_audit set action = 'x'`)))?.message || '') && /cannot be changed/.test((await throws(x.q(`delete from public.capability_audit`)))?.message || ''), 'audit rows cannot be changed or removed, even from the SQL Editor')
await x.q(`insert into public.plan_capabilities values ('plus', 'moments')`); await x.q(`delete from public.plan_capabilities where plan_id = 'plus' and capability_id = 'moments'`)
ok((await x.q(`select count(*)::int n from public.capability_audit where action in ('bundle_add', 'bundle_remove') and details->>'capability' = 'moments'`))[0].n === 2, 'bundle changes are logged')
ok(/only grow/.test((await throws(x.q(`delete from public.plan_capabilities where plan_id = 'legacy_2026' and capability_id = 'themes.premium'`)))?.message || ''), 'nothing can be taken out of the grandfather bundle')
ok(has(await caps(PAID), 'themes.premium'), 'paid Premium still has the premium themes after that attempt')
await x.q(`delete from public.plan_capabilities where plan_id = 'premium' and capability_id in ('game.feud', 'no_watermark')`)
ok(has(await caps(PAID), 'game.feud') && has(await caps(LIFE), 'no_watermark') && !has(await caps(OTHER), 'game.feud'), 'taking something out of the Premium bundle later never takes it from existing Premium or Lifetime customers')
await x.q(`insert into public.plan_capabilities values ('premium', 'game.feud'), ('premium', 'no_watermark')`)

// ---- running the file again keeps later changes ----
await x.q(`delete from public.plan_capabilities where plan_id = 'plus' and capability_id = 'songs'`)
await x.q(`update public.plans set monthly_usd = 8.99 where id = 'plus'`)
await x.run(CAPS)
ok(!(await bundle('plus')).includes('songs') && (await x.q(`select monthly_usd::float m from public.plans where id = 'plus'`))[0].m === 8.99, 'running the file again does not undo a bundle or price change')
ok((await x.q(`select count(*)::int n from public.capability_grants`))[0].n === 4 && has(await caps(PLUSER), 'no_watermark'), 'running the file again keeps every grant')

// ---- key and Bridge doors carry it (security layer) ----
await asUser(LIFE); const key = (await x.rpc(x.user, 'create_access_key', { p_caps: '{view}', p_label: 'cap test' })).key
await asAnon(); const ka = await x.rpc(x.user, 'key_access', { p_key: key })
ok(ka.ok && ka.capabilities.includes('themes.premium') && JSON.stringify(ka.caps) === '["view"]', 'a private link\'s answer carries capabilities; its link permissions keep their own field')
await asServer()

// ---- who may call what: every new function is pinned to a search path and opened only on purpose ----
const fns = await x.q(`select p.proname n, has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
  exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') sp from pg_proc p where p.pronamespace = 'public'::regnamespace
  and (p.proname like '%capabilit%' or p.proname in ('ll_caps', 'll_plan', 'll_is_admin', 'admin_set_grant_end', 'll_cap_audit', 'll_cap_guard', 'll_cap_audit_lock'))`)
const open = { my_capabilities: 'anon', admin_grant_capability: 'auth', admin_set_grant_end: 'auth', admin_revoke_capability: 'auth', admin_restore_capability: 'auth', admin_account_capabilities: 'auth' }
const wrong = fns.filter(f => !f.sp || f.anon !== (open[f.n] === 'anon') || f.auth !== !!open[f.n]).map(f => f.n)
ok(fns.length === 12 && wrong.length === 0, 'new functions: search path pinned, open only where intended (' + fns.length + ' checked' + (wrong.length ? ', wrong: ' + wrong.join(', ') : '') + ')')
const rls = await x.q(`select relname, relrowsecurity r from pg_class where relnamespace = 'public'::regnamespace and relname in ('capabilities', 'plans', 'plan_capabilities', 'capability_grants', 'capability_audit')`)
ok(rls.length === 5 && rls.every(t => t.r), 'row security is on for every new table')

// ---- rollback ----
ok(/Not removed/.test((await throws(x.run(ROLLBACK)))?.message || ''), 'removal needs its confirmation line')
await x.admin.query(`set ll.confirm = 'remove capabilities'`); await x.run(ROLLBACK); await x.admin.query('reset ll.confirm')
ok((await x.q(`select pg_get_functiondef('public.ll_access(uuid)'::regprocedure) d`))[0].d === before, 'the rollback puts the access answer back exactly')
ok((await x.q(`select pg_get_functiondef('public.my_access()'::regprocedure) d`))[0].d === beforeMy, 'the rollback puts my_access back exactly')
const keptGrants = (await x.q(`select count(*)::int n from public.capability_grants`))[0].n
ok(keptGrants > 0 && (await x.q(`select not has_table_privilege('authenticated', 'public.capability_grants', 'select') and not has_table_privilege('anon', 'public.capability_grants', 'select') v`))[0].v && (await x.q(`select count(*)::int n from information_schema.tables where table_schema = 'capabilities_archive' and table_name like 'capability_grants_%'`))[0].n === 1, 'tables are archived, then kept with their rows and closed to the API (QA-117)')
ok((await x.q(`select public.has_premium('acct2') v`))[0].v === true && (await x.q(`select public.ll_access($1) v`, [LIFE]))[0].v.premium === true, 'Premium works as before after the rollback')
await x.run(CAPS)
ok(has(await caps(PAID), 'themes.premium') && (await x.q(`select count(*)::int n from public.capability_grants`))[0].n === keptGrants, 'the file can be applied again after a rollback, with the same grants (QA-117)')
await x.close()
function to(rows) { return rows[0].r }

// ---- on a database with Phase 1 only (production today has Phase 1, not the security layer) ----
const y = await makeDb()
await y.run(CAPS)
ok((await y.q(`select to_regprocedure('public.ll_access(uuid)') r`))[0].r === null, 'without the security layer nothing else is created')
await y.q(`insert into auth.users (id) values ($1)`, [PAID]); await y.q(`insert into public.profiles (id, tiktok, plan) values ($1, 'p', 'premium')`, [PAID])
ok((await y.q(`select public.ll_caps($1) v`, [PAID]))[0].v.includes('themes.premium'), 'capabilities work on Phase 1 alone')
ok(/Capabilities are built on Phase 1/.test((await throws((async () => { await y.admin.query(`set ll.confirm = 'remove phase 1'`); try { await y.run(SITE + 'supabase/migrations/2026-12-phase1-rollback.sql') } finally { await y.admin.query('reset ll.confirm') } })()))?.message || ''), 'Phase 1 cannot be removed from under capabilities')
await y.run(SITE + 'supabase/migrations/2026-12-phase1-disable.sql')
await y.as(y.user, 'authenticated', PAID); ok((await throws(y.rpc(y.user, 'my_capabilities', {})))?.code === '42501', 'turning Phase 1 off closes capabilities too (pages fall back)')
await y.close()
const r = T.done(); process.exit(r.fail ? 1 : 0)
