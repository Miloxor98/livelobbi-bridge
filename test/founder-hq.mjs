// Founder Headquarters (A2-1, site supabase/migrations/2026-12-founder-hq.sql) on the Supabase-like local PostgreSQL (pg.mjs).
// Local only: nothing here reaches staging or production. Covers: only the founder (founder entitlement AND admin flag) gets
// any answer from any HQ function; everyone else (signed out, a plain account, an admin without founder, a founder without
// admin) gets "founder only" and no data; the Overview counts; search and filters; one creator's profile; every grant, end
// date, revoke, restore, early access change and report triage writes an audit row; no direct reads of the new table or the
// audit table; running the file twice; the rollback; and the file refusing to run without the capability layer.
import { makeDb, tally, throws, SITE } from './pg.mjs'
const T = tally('founder-hq'), ok = T.ok
const HQ = SITE + 'supabase/migrations/2026-12-founder-hq.sql', ROLLBACK = SITE + 'supabase/migrations/2026-12-founder-hq-rollback.sql'

// ---- the file refuses to run without the capability layer ----
{ const y = await makeDb({ security: true })
  const e = await throws(y.run(HQ))
  ok(e && /2026-12-capabilities\.sql first/.test(e.message) && !(await y.q(`select to_regprocedure('public.hq_me()') is not null v`))[0].v, 'without the capability layer the file stops and adds nothing')
  await y.close() }

const x = await makeDb({ security: true })
await x.run(SITE + 'supabase/migrations/2026-12-capabilities.sql')
await x.run(HQ)
ok(!(await throws(x.run(HQ))), 'the file can run twice')
const asUser = who => x.as(x.user, 'authenticated', who), asAnon = () => x.as(x.user, 'anon'), asServer = () => x.as(x.user, 'service_role')
const uq = (s, p) => x.q(s, p, x.user)
const id = c => `${c.repeat(8)}-0000-0000-0000-${c.repeat(12)}`
const [BOSS, ADMIN, FOUNDER, PLAIN, PAID, LIFE, GIFT, BETA, IDLE] = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(id)
const handles = { [BOSS]: 'miloxor', [ADMIN]: 'helper', [FOUNDER]: 'teammate', [PLAIN]: 'plainone', [PAID]: 'paidone', [LIFE]: 'lifeone', [GIFT]: 'giftone', [BETA]: 'beta_one', [IDLE]: 'idleone' }
for (const [u, h] of Object.entries(handles)) { await x.q(`insert into auth.users (id, email) values ($1, $2)`, [u, h.replace(/\W/g, '') + '@example.test']); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, $3)`, [u, h, u === PAID ? 'pro' : 'free']) }
await x.q(`update public.profiles set is_admin = true where id = any($1)`, [[BOSS, ADMIN]])
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder'), ($2, 'founder'), ($3, 'premium_lifetime'), ($4, 'early:voice')`, [BOSS, FOUNDER, LIFE, BETA])
await x.q(`insert into public.entitlements (profile_id, kind, ends_at) values ($1, 'premium_gift', now() + interval '7 days')`, [GIFT])
await x.q(`update public.profiles set created_at = now() - interval '60 days' where id = $1`, [IDLE])
// activity: PAID went LIVE 2 days ago, LIFE only opened the Bridge 10 days ago, PLAIN only used Test mode today
await x.q(`insert into public.app_daily (day, profile_id, opens, live_beats, conn_ok, conn_fail, diags) values
  (current_date - 2, $1, 1, 40, 2, 1, 2), (current_date - 10, $2, 1, 0, 1, 0, 0), (current_date, $3, 0, 0, 0, 0, 0)`, [PAID, LIFE, PLAIN])
await x.q(`update public.app_daily set test_events = 5 where profile_id = $1`, [PLAIN])
await x.q(`insert into public.installs (install_id, version, last_seen) values (gen_random_uuid(), '3.6.0', now()), (gen_random_uuid(), '3.6.0', now()), (gen_random_uuid(), '3.5.2', now()), (gen_random_uuid(), '3.1.0', now() - interval '90 days')`)
await x.q(`insert into public.devices (profile_id, name, platform, version, secret_hash, last_seen) values ($1, 'Studio Mac', 'darwin', '3.6.0', 'secret-hash-never-shown', now())`, [PAID])
await x.q(`insert into public.feedback_reports (kind, message, page, handle, profile_id, bridge) values ('bug', 'Snipe played at 1 minute', 'https://livelobbi.com/play/battle/?u=paidone#k=llk_secret', 'paidone', $1, '3.6.0 live'), ('idea', 'Let chat vote on the next game', '/app/', null, null, null)`, [PAID])
const [REPORT] = (await x.q(`select id from public.feedback_reports where kind = 'bug'`)).map(r => r.id)
const auditN = async () => (await x.q(`select count(*)::int n from public.capability_audit`))[0].n

// ---- who gets an answer ----
const call = async (fn, args = {}) => x.rpc(x.user, fn, args)
await asUser(BOSS)
const me = await call('hq_me')
ok(me.allowed === true && me.handle === 'miloxor', 'the founder (founder entitlement and admin flag) is let in')
const denied = { hq_me: null, hq_overview: {}, hq_creators: { p_search: null, p_filter: 'all', p_limit: 50, p_offset: 0 }, hq_creator: { p_profile: PAID },
  hq_grant: { p_profile: PLAIN, p_source: 'gift', p_plan: 'premium', p_capability: null, p_ends_at: null, p_note: null }, hq_set_end: { p_grant: id('f'), p_ends_at: null, p_note: null },
  hq_revoke: { p_grant: id('f'), p_note: null }, hq_restore: { p_grant: id('f') }, hq_set_early: { p_profile: PLAIN, p_feature: 'voice', p_ends_at: null, p_note: null },
  hq_end_early: { p_entitlement: id('f') }, hq_restore_early: { p_entitlement: id('f') }, hq_audit: { p_profile: null, p_limit: 50, p_before: null }, hq_feature_testers: {},
  hq_inbox: { p_status: 'all', p_limit: 100 }, hq_triage: { p_id: REPORT, p_status: 'resolved', p_priority: 'urgent', p_note: 'x' } }
const before = { grants: (await x.q(`select count(*)::int n from public.capability_grants`))[0].n, ents: (await x.q(`select count(*)::int n from public.entitlements`))[0].n, audit: await auditN(),
  report: JSON.stringify((await x.q(`select status, priority, triage_note from public.feedback_reports where id = $1`, [REPORT]))[0]) }
for (const [who, label] of [[null, 'signed out'], [PLAIN, 'a plain account'], [ADMIN, 'an admin without the founder entitlement'], [FOUNDER, 'a founder entitlement without the admin flag']]) {
  if (who) await asUser(who); else await asAnon()
  const m = await throws(call('hq_me')).then(e => e) || null
  const meAns = who ? await call('hq_me') : null
  ok(who ? JSON.stringify(meAns) === '{"allowed": false}' || JSON.stringify(meAns) === '{"allowed":false}' : !!m, label + ': the yes or no question answers only no' + (who ? '' : ' (signed out may not even ask)'))
  const leaks = []
  for (const [fn, args] of Object.entries(denied)) { if (fn === 'hq_me') continue
    const e = await throws(call(fn, args)); if (!e || e.code !== '42501') leaks.push(fn + (e ? ' ' + e.code : ' answered')) }
  ok(!leaks.length, label + ': every Headquarters function refuses (' + (leaks.join(', ') || Object.keys(denied).length - 1 + ' functions') + ')')
}
await asServer()
ok((await throws(call('hq_overview'))) && (await throws(call('hq_creator', { p_profile: PAID }))), 'the server key gets nothing either (no signed-in founder)')
const after = { grants: (await x.q(`select count(*)::int n from public.capability_grants`))[0].n, ents: (await x.q(`select count(*)::int n from public.entitlements`))[0].n, audit: await auditN(),
  report: JSON.stringify((await x.q(`select status, priority, triage_note from public.feedback_reports where id = $1`, [REPORT]))[0]) }
ok(JSON.stringify(before) === JSON.stringify(after), 'refused calls changed nothing: no grant, no early access, no triage, no audit row')
// direct reads, around the functions
for (const [who, label] of [[PLAIN, 'a plain account'], [BOSS, 'even the founder']]) {
  await asUser(who)
  const a = await throws(uq(`select * from public.feedback_reports`)), b = await throws(uq(`select * from public.capability_audit`)), c = await throws(uq(`select public.hq_row($1)`, [PAID])), d = await throws(uq(`select public.hq_allowed()`))
  ok(a && b && c && d, label + ': the reports table, the audit table and the helper functions cannot be read directly, only through the checked functions')
}
await asAnon(); ok(!!(await throws(uq(`select * from public.feedback_reports`))), 'signed out: the reports table cannot be read')

// ---- Overview ----
await asUser(BOSS)
const o = await call('hq_overview')
ok(o.accounts === 9 && o.new_accounts.d30 === 8 && o.new_accounts.d7 === 8 && o.new_accounts.daily.length === 30, 'accounts and new sign-ups (7 and 30 days, one bar per day)')
ok(o.active.live_d7 === 1 && o.active.live_d30 === 1 && o.active.opened_d7 === 1 && o.active.opened_d30 === 2, 'active creators: went LIVE vs opened the Bridge, 7 and 30 days; Test mode alone never counts')
const mb = o.membership
ok(mb.paying === 1 && mb.lifetime === 1 && mb.gifted === 1 && mb.beta === 1 && mb.founder === 2 && mb.founding === null && mb.free === 6, 'memberships: paying, Lifetime, gifted, beta, founder; Founding Creator is unknown (null), not 0')
ok(o.money.mrr === null && o.money.arr === null && /not|No/.test(o.money.why), 'MRR and ARR are "not available yet" (null), never 0, because no prices are stored')
ok(o.bridges.versions.map(v => v.version + ':' + v.n).join() === '3.6.0:2,3.5.2:1' && o.bridges.linked === 1, 'Bridge versions seen in the last 30 days, most used first; old installs drop off (' + JSON.stringify(o.bridges) + ')')
ok(o.health.conn_ok_d7 === 2 && o.health.conn_fail_d7 === 1 && o.health.diags_d7 === 2 && o.health.diags_daily.length === 14 && o.inbox.open === 2, 'platform health (connections, error reports) and open reports')
ok(!JSON.stringify(o).includes('@example.test'), 'the Overview carries no e-mail address')

// ---- Creators ----
const list = async (s, f = 'all', l = 50, off = 0) => call('hq_creators', { p_search: s, p_filter: f, p_limit: l, p_offset: off })
let L = await list(null)
ok(L.total === 9 && L.rows.length === 9 && L.rows[L.rows.length - 1].handle === 'idleone', 'every account is listed, newest first')
ok((await list('@PAID')).rows.map(r => r.handle).join() === 'paidone', 'search by @, any case, with or without the @')
ok((await list('%')).total === 0 && (await list('_')).rows.map(r => r.handle).join() === 'beta_one', 'a % or _ in the search is a letter, not a wildcard')
ok((await list(null, 'paying')).rows.map(r => r.handle).join() === 'paidone' && (await list(null, 'lifetime')).rows.map(r => r.handle).join() === 'lifeone'
  && (await list(null, 'gifted')).rows.map(r => r.handle).join() === 'giftone' && (await list(null, 'beta')).rows.map(r => r.handle).join() === 'beta_one'
  && (await list(null, 'founder')).total === 2 && (await list(null, 'active')).total === 3 && (await list(null, 'free')).total === 6, 'filters: paying, Lifetime, gifted, beta, founder, active, free')
const p1 = await list(null, 'all', 4, 0), p2 = await list(null, 'all', 4, 4)
ok(p1.rows.length === 4 && p2.rows.length === 4 && !p1.rows.some(r => p2.rows.some(s => s.id === r.id)), 'pages do not overlap')
ok(!!(await throws(list(null, 'everything'))), 'an unknown filter is refused')
const row = L.rows.find(r => r.handle === 'paidone')
ok(row.paying && row.premium && row.plan === 'premium' && row.computers === 1 && row.version === '3.6.0' && row.last_active, 'a row shows membership, computers, Bridge version and last activity')

// ---- one creator ----
let C = await call('hq_creator', { p_profile: PAID })
ok(C.handle === 'paidone' && C.bundles.includes('premium') && C.bundles.includes('legacy_2026') && C.capabilities.includes('game.feud'), 'profile: capabilities and the bundles they come from')
ok(C.devices.length === 1 && C.devices[0].name === 'Studio Mac' && C.devices[0].version === '3.6.0' && !JSON.stringify(C).includes('secret-hash'), 'profile: linked computers and Bridge versions, never their keys')
ok(C.activity.live_days === 1 && C.activity.diags === 2 && C.reports.length === 1 && C.reports[0].message.startsWith('Snipe'), 'profile: last 30 days of activity and the problems this account reported')
ok(!JSON.stringify(C).includes('@example.test'), 'profile: no e-mail address')
ok((await call('hq_creator', { p_profile: id('e') })) === null, 'an account that does not exist: nothing')

// ---- Access: every change writes an audit row ----
const lastAudit = async () => (await x.q(`select action, actor, profile_id, details from public.capability_audit order by id desc limit 1`))[0]
let n0 = await auditN()
const soon = new Date(Date.now() + 7 * 86400000).toISOString(), later = new Date(Date.now() + 30 * 86400000).toISOString()
const g = await call('hq_grant', { p_profile: PLAIN, p_source: 'gift', p_plan: 'premium', p_capability: null, p_ends_at: soon, p_note: 'thank you' })
let a = await lastAudit()
ok(typeof g === 'string' && await auditN() === n0 + 1 && a.action === 'grant' && a.actor === BOSS && a.profile_id === PLAIN && a.details.plan === 'premium', 'a gift of a plan with an end date: granted, one audit row naming who did it')
ok((await x.q(`select public.ll_plan($1) v`, [PLAIN]))[0].v === 'premium', 'and the account has that plan at once')
n0 = await auditN(); ok(await call('hq_set_end', { p_grant: g, p_ends_at: later, p_note: null }) === true && await auditN() === n0 + 1 && (await lastAudit()).action === 'expiry', 'changing the end date: one audit row')
n0 = await auditN(); ok(await call('hq_revoke', { p_grant: g, p_note: 'mistake' }) === true && await auditN() === n0 + 1 && (await lastAudit()).action === 'revoke', 'taking it away: one audit row')
ok((await x.q(`select public.ll_plan($1) v`, [PLAIN]))[0].v === 'free', 'and the plan ends at once')
n0 = await auditN(); ok(await call('hq_restore', { p_grant: g }) === true && await auditN() === n0 + 1 && (await lastAudit()).action === 'restore', 'undo of a take-away: one audit row, and the plan is back')
const one = await call('hq_grant', { p_profile: PLAIN, p_source: 'individual', p_plan: null, p_capability: 'lobbiview', p_ends_at: null, p_note: null })
ok(typeof one === 'string' && (await lastAudit()).details.capability === 'lobbiview', 'one feature on its own')
const life = await call('hq_grant', { p_profile: IDLE, p_source: 'lifetime', p_plan: 'premium', p_capability: null, p_ends_at: null, p_note: null })
ok(typeof life === 'string' && (await throws(call('hq_grant', { p_profile: IDLE, p_source: 'lifetime', p_plan: 'premium', p_capability: null, p_ends_at: soon, p_note: null }))), 'Lifetime: given without an end date; with one it is refused')
ok(!!(await throws(call('hq_grant', { p_profile: IDLE, p_source: 'founder', p_plan: 'premium', p_capability: null, p_ends_at: null, p_note: null }))) && !!(await throws(call('hq_grant', { p_profile: IDLE, p_source: 'promo', p_plan: 'legacy_2026', p_capability: null, p_ends_at: null, p_note: null }))), 'founder status and the grandfather list cannot be given from here')
n0 = await auditN()
const ev = await call('hq_set_early', { p_profile: PLAIN, p_feature: 'moments', p_ends_at: soon, p_note: 'tester' })
a = await lastAudit()
ok(typeof ev === 'string' && await auditN() === n0 + 1 && a.action === 'early_grant' && a.details.feature === 'moments' && a.actor === BOSS, 'early access to one Bridge feature (experimental): one audit row')
ok((await x.q(`select public.ll_access($1) v`, [PLAIN]))[0].v.early.includes('moments'), 'and the Bridge reads it the way it always has (early list in the access answer)')
ok((await call('hq_feature_testers')).moments === 1 && (await call('hq_feature_testers')).voice === 1, 'the Features section counts testers per feature')
n0 = await auditN(); ok(await call('hq_end_early', { p_entitlement: ev }) === true && await auditN() === n0 + 1 && (await lastAudit()).action === 'early_revoke' && !(await x.q(`select public.ll_access($1) v`, [PLAIN]))[0].v.early.includes('moments'), 'ending early access: one audit row, and it ends')
n0 = await auditN(); ok(await call('hq_restore_early', { p_entitlement: ev }) === true && await auditN() === n0 + 1 && (await lastAudit()).action === 'early_restore', 'undo: one audit row, and it is back')
ok(!!(await throws(call('hq_set_early', { p_profile: PLAIN, p_feature: 'Bad Feature!', p_ends_at: null, p_note: null }))) && !!(await throws(call('hq_set_early', { p_profile: PLAIN, p_feature: 'voice', p_ends_at: new Date(Date.now() - 1000).toISOString(), p_note: null }))), 'a made-up feature name or an end date in the past is refused')
ok(await call('hq_end_early', { p_entitlement: (await x.q(`select id from public.entitlements where profile_id = $1 and kind = 'premium_lifetime'`, [LIFE]))[0].id }) === false, 'the early-access switch cannot end anything else (a Lifetime stays)')
// the audit history
const hist = await call('hq_audit', { p_profile: null, p_limit: 5, p_before: null })
ok(hist.length === 5 && hist[0].by === 'miloxor' && hist[0].action === 'early_restore' && hist.every((r, i) => !i || r.id < hist[i - 1].id), 'Audit history: newest first, with who did it')
const older = await call('hq_audit', { p_profile: null, p_limit: 5, p_before: hist[4].id })
ok(older.length > 0 && older.every(r => r.id < hist[4].id), 'and pages back')
ok((await call('hq_audit', { p_profile: PLAIN, p_limit: 200, p_before: null })).every(r => r.profile === PLAIN), 'filtered to one account: only that account')
C = await call('hq_creator', { p_profile: PLAIN })
ok(C.grants.length === 2 && C.grants.every(g => g.state === 'on') && C.entitlements.some(e => e.kind === 'early:moments' && e.state === 'on') && C.audit.length >= 6, 'the profile shows every grant with its state, early access and its own audit history')
// a plain account still sees only its own grants, never someone else's
await asUser(GIFT); const mine = await uq(`select profile_id from public.capability_grants`); await asUser(BOSS)
ok(mine.every(r => r.profile_id === GIFT), 'no cross-account leak: another account reads none of these grants')

// ---- Inbox ----
let I = await call('hq_inbox', { p_status: 'open', p_limit: 100 })
const bug = I.rows.find(r => r.kind === 'bug')
ok(I.rows.length === 2 && bug.page === 'https://livelobbi.com/play/battle/' && !JSON.stringify(I).includes('llk_') && bug.handle === 'paidone' && bug.priority === 'normal' && bug.status === 'new', 'Inbox: reports with category, priority and status; the page without its address part (no private keys)')
n0 = await auditN()
ok(await call('hq_triage', { p_id: REPORT, p_status: 'resolved', p_priority: 'high', p_note: 'fixed in 3.6.1' }) === true && await auditN() === n0 + 1, 'marking a report resolved: one audit row')
a = await lastAudit(); const rr = (await x.q(`select status, priority, resolved_at from public.feedback_reports where id = $1`, [REPORT]))[0]
ok(a.action === 'report_triage' && a.details.was_status === 'new' && a.details.status === 'resolved' && rr.resolved_at && rr.priority === 'high', 'the audit row keeps what it was before (so it can be undone) and the time it was resolved')
I = await call('hq_inbox', { p_status: 'open', p_limit: 100 }); ok(I.rows.length === 1 && I.counts.resolved === 1, 'a resolved report leaves the open list')
ok(await call('hq_triage', { p_id: REPORT, p_status: 'working', p_priority: null, p_note: null }) === true && (await x.q(`select resolved_at from public.feedback_reports where id = $1`, [REPORT]))[0].resolved_at === null, 'reopening clears the resolved time (undo)')
ok(!!(await throws(call('hq_triage', { p_id: REPORT, p_status: 'done', p_priority: null, p_note: null }))) && await call('hq_triage', { p_id: id('e'), p_status: 'seen', p_priority: null, p_note: null }) === false, 'an unknown status is refused; a missing report changes nothing')

// ---- every Headquarters function is checked and pinned ----
const fns = await x.q(`select p.proname n, p.prosecdef d, array_to_string(p.proconfig, ',') c, pg_get_functiondef(p.oid) src,
  has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon
  from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like 'hq\\_%'`)
ok(fns.length === 19 && fns.every(f => f.d && /search_path=public, extensions, pg_temp/.test(f.c)), 'all 19 functions run as their owner with a fixed search path (' + fns.length + ')')
ok(fns.every(f => !f.anon), 'none can be called signed out')
const open = fns.filter(f => f.auth && !['hq_me'].includes(f.n) && !/perform public\.hq_check\(\)/.test(f.src))
ok(!open.length, 'every function a signed-in account may call checks the founder rule first (except the yes or no question)' + (open.length ? ': ' + open.map(f => f.n).join(', ') : ''))
ok(fns.filter(f => f.auth).map(f => f.n).sort().join() === ['hq_audit', 'hq_creator', 'hq_creators', 'hq_end_early', 'hq_feature_testers', 'hq_grant', 'hq_inbox', 'hq_me', 'hq_overview', 'hq_restore', 'hq_restore_early', 'hq_revoke', 'hq_set_early', 'hq_set_end', 'hq_team_grant', 'hq_triage'].join(), 'the helpers (hq_allowed, hq_check, hq_row) cannot be called through the API')

// ---- team access (A6, QA-145): early:dev only through hq_team_grant (founder, the word TEAM, audited); never Headquarters ----
{ const TEAMY = id('a'); await x.q(`insert into auth.users (id) values ($1)`, [TEAMY]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, 'teamone', 'free')`, [TEAMY])
  const err = async p => { const e = await throws(p); return e ? e.code + ' ' + e.message : 'no error' }
  const teamOf = async () => (await x.q(`select count(*)::int n from public.entitlements where profile_id = $1 and kind = 'early:dev' and revoked_at is null`, [TEAMY]))[0].n
  await asUser(BOSS)
  ok(/team access is given only as team access/.test(await err(call('hq_set_early', { p_profile: TEAMY, p_feature: 'dev', p_ends_at: null, p_note: null }))) && /team access/.test(await err(call('hq_set_early', { p_profile: TEAMY, p_feature: ' DEV ', p_ends_at: null, p_note: null }))) && await teamOf() === 0,
    'early access to "dev" (every feature in development) is refused as per-feature early access, whatever the spelling')
  ok(/type TEAM/.test(await err(call('hq_team_grant', { p_profile: TEAMY, p_confirm: 'yes', p_ends_at: null, p_note: null, p_entitlement: null }))) && /type TEAM/.test(await err(call('hq_team_grant', { p_profile: TEAMY, p_confirm: null, p_ends_at: null, p_note: null, p_entitlement: null }))) && await teamOf() === 0,
    'hq_team_grant without the word TEAM gives nothing')
  const a0 = await auditN(), tid = await call('hq_team_grant', { p_profile: TEAMY, p_confirm: 'team', p_ends_at: null, p_note: 'joins the team', p_entitlement: null })
  const ta = (await x.q(`select action, actor, profile_id, details from public.capability_audit order by id desc limit 1`))[0]
  ok(tid && await teamOf() === 1 && await auditN() === a0 + 1 && ta.action === 'team_grant' && ta.actor === BOSS && ta.profile_id === TEAMY && ta.details.entitlement === tid && ta.details.note === 'joins the team', 'the founder gives team access with the word TEAM: one early:dev entitlement and one audit row (who, whom, note)')
  ok(await call('hq_end_early', { p_entitlement: tid }) === true && await teamOf() === 0, 'team access is ended like any early access')
  ok(/given back only as team access/.test(await err(call('hq_restore_early', { p_entitlement: tid }))) && await teamOf() === 0, 'giving it back through per-feature early access is refused')
  ok(await call('hq_team_grant', { p_profile: TEAMY, p_confirm: 'TEAM', p_ends_at: null, p_note: null, p_entitlement: tid }) === tid && await teamOf() === 1 && (await x.q(`select action from public.capability_audit order by id desc limit 1`))[0].action === 'team_restore', 'given back with the word TEAM through hq_team_grant: the same entitlement, audited as team_restore')
  for (const [who, as] of [['an admin without founder', () => asUser(ADMIN)], ['a founder without admin', () => asUser(FOUNDER)], ['the team member', () => asUser(TEAMY)], ['a plain account', () => asUser(PLAIN)]]) {
    await as(); ok(/founder only/.test(await err(call('hq_team_grant', { p_profile: PLAIN, p_confirm: 'TEAM', p_ends_at: null, p_note: null, p_entitlement: null }))), who + ' cannot give team access') }
  // every other way in through the API is refused by the database itself
  for (const [who, as] of [['signed in as the account itself', () => asUser(TEAMY)], ['signed out', asAnon], ['the server key', asServer]]) {
    await as(); const e = await err(uq(`insert into public.entitlements (profile_id, kind) values ($1, 'early:dev')`, [PLAIN]))
    ok(/42501/.test(e) && (await x.q(`select count(*)::int n from public.entitlements where profile_id = $1 and kind = 'early:dev'`, [PLAIN]))[0].n === 0, 'early:dev cannot be written directly through the API (' + who + '): ' + e.slice(0, 60)) }
  await asServer(); const e2 = await err(uq(`update public.entitlements set revoked_at = now() where id = $1`, [tid]))
  ok(!/42501/.test(e2) || /permission denied/.test(e2), 'ending it is never blocked by the team guard')
  await x.q(`update public.entitlements set revoked_at = null where id = $1`, [tid])
  await x.q(`insert into public.entitlements (profile_id, kind, ends_at) values ($1, 'early:dev', now() + interval '1 day')`, [PLAIN])
  ok((await x.q(`select count(*)::int n from public.entitlements where profile_id = $1 and kind = 'early:dev'`, [PLAIN]))[0].n === 1, 'the SQL Editor (no sign-in) can still fix a row by hand')
  await x.q(`delete from public.entitlements where profile_id = $1 and kind = 'early:dev'`, [PLAIN])
  // team access never opens Headquarters: not money, not memberships, not the audit, not the inbox
  await asUser(TEAMY)
  const hqfns = [['hq_me', {}], ['hq_overview', {}], ['hq_creators', { p_search: null, p_filter: 'all', p_limit: 10, p_offset: 0 }], ['hq_creator', { p_profile: PAID }], ['hq_audit', { p_profile: null, p_limit: 10, p_before: null }], ['hq_inbox', { p_status: 'all', p_limit: 10 }], ['hq_feature_testers', {}],
    ['hq_grant', { p_profile: TEAMY, p_source: 'gift', p_plan: 'premium', p_capability: null, p_ends_at: null, p_note: null }]]
  const leaks = []; for (const [fn, args] of hqfns) { const r = await throws(call(fn, args)); if (fn === 'hq_me') { const v = await call(fn, args); if (v && v.allowed !== false) leaks.push(fn) } else if (!r || !/founder only/.test(r.message)) leaks.push(fn) }
  ok(!leaks.length, 'a team member (early:dev) gets "founder only" from every Headquarters function (memberships, creators, audit, inbox, grants)' + (leaks.length ? ': ' + leaks.join(', ') : ''))
  await x.q(`update public.entitlements set revoked_at = now() where profile_id = $1 and kind = 'early:dev'`, [TEAMY]) }

// ---- rollback ----
const grantsBefore = (await x.q(`select count(*)::int n from public.capability_grants`))[0].n, auditBefore = await auditN()
ok(/Not removed/.test((await throws(x.run(ROLLBACK)) || {}).message || ''), 'the rollback refuses without its confirmation line')
await x.sql(`set ll.confirm = 'remove founder hq'`); await x.run(ROLLBACK); await x.sql(`reset ll.confirm`)
const gone = (await x.q(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like 'hq\\_%'`))[0].n
const arch = (await x.q(`select count(*)::int n from information_schema.tables where table_schema = 'founder_hq_archive'`))[0].n
ok(gone === 0 && (await x.q(`select to_regclass('public.feedback_reports') is not null v`))[0].v && (await x.q(`select not has_table_privilege('authenticated', 'public.feedback_reports', 'select') and not has_table_privilege('anon', 'public.feedback_reports', 'select') v`))[0].v && arch === 1, 'the rollback removes every function, copies the reports to an archive and keeps the reports table, closed (QA-117)')
ok((await x.q(`select count(*)::int n from public.capability_grants`))[0].n === grantsBefore && await auditN() === auditBefore && (await x.q(`select public.ll_plan($1) v`, [PLAIN]))[0].v === 'premium', 'grants, the audit history and what accounts have are untouched by the rollback')
await x.run(HQ)
await asUser(BOSS); ok((await call('hq_me')).allowed === true, 'and the file can be run again after the rollback')

const { fail } = T.done(); await x.close().catch(() => {}); process.exit(fail ? 1 : 0)
