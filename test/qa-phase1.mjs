// Regression tests for QA-001 to QA-007 and the extra checks asked for in the first QA review.
// Real PostgreSQL configured like hosted Supabase (see pg.mjs), several connections at once for the concurrency checks.
import { makeDb, tally, throws, SITE, hasCron } from './pg.mjs'
import crypto from 'crypto'
const T = tally('qa-phase1'), ok = T.ok
const MIG = SITE + 'supabase/migrations/2026-12-phase1.sql'
const uid = () => crypto.randomUUID()
const ev = (k, x = {}) => ({ id: uid(), t: Date.now(), k, ...x })
const room = () => crypto.randomBytes(16).toString('hex')
const MIN = 60000

async function world(opts) {
  const x = await makeDb(opts)
  const acct = async (handle, plan) => { const id = uid(); await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, coalesce($3, 'free'))`, [id, handle, plan || null]); return id }
  const link = async (A, c = x.user) => {
    await x.as(c, 'authenticated', A); const code = (await x.rpc(c, 'create_pair_code', {})).code
    await x.as(c, 'anon'); const P = await x.rpc(c, 'bridge_pair', { p_code: code, p_install: uid(), p_name: 'pc', p_platform: 'darwin', p_version: '3.4.0' }); await x.q(`update public.devices set created_at = now() - interval '1 hour' where id = $1`, [P.device_id]); return P   // linked an hour ago, so tests can use events from a few minutes ago
  }
  const sync = async (P, evs, c = x.user, now = Date.now()) => { await x.as(c, 'anon'); return x.rpc(c, 'bridge_sync', { p_device: P.device_id, p_secret: P.secret, p_events: evs, p_now: now }) }
  const sess = async (A, rh) => (await x.q(`select * from public.live_sessions where profile_id = $1 and room_hash = $2`, [A, rh]))[0]
  return { x, acct, link, sync, sess }
}

// ================= QA-004 pgcrypto location =================
for (const where of ['extensions', 'public']) {
  const { x, acct, link, sync } = await world({ pgcryptoIn: where })
  const A = await acct('m' + where); const P = await link(A)
  const r = await sync(P, [ev('start', { d: 'darwin 3.4.0' })])
  ok(P.ok && r.ok && r.acked.length === 1, `QA-004 linking and syncing work with pgcrypto in ${where}`)
  await x.close()
}

// ================= QA-001 admin and @ ownership =================
{
  const { x, acct } = await world()
  const M = await acct('miloxor'), O = await acct('other')
  ok((await x.q(`select count(*)::int n from public.profiles where is_admin`))[0].n === 0, 'QA-001 the migration grants nobody admin')
  await x.as(x.user, 'authenticated', M); await x.q(`update public.profiles set tiktok = 'milo.new' where id = '${M}'`, [], x.user)
  await x.as(x.user, 'authenticated', O); await x.q(`update public.profiles set tiktok = 'miloxor' where id = '${O}'`, [], x.user)
  await x.run(MIG)
  ok((await x.q(`select count(*)::int n from public.profiles where is_admin`))[0].n === 0, 'QA-001 re-running after someone takes @miloxor grants nobody admin')
  const grant = (await import('fs')).readFileSync(SITE + 'supabase/admin-grant.sql', 'utf8')
  ok(/Paste your account id/.test((await throws(x.sql(grant)))?.message || ''), 'QA-001 admin-grant refuses until an id is pasted')
  ok(/No account has that id/.test((await throws(x.sql(grant.replace(/00000000-0000-0000-0000-000000000000'; n int/, `${uid()}'; n int`))))?.message || ''), 'QA-001 admin-grant refuses an unknown id and changes nothing')
  await x.sql(grant.replace(/00000000-0000-0000-0000-000000000000'; n int/, `${M}'; n int`))
  const adm = await x.q(`select id from public.profiles where is_admin`)
  ok(adm.length === 1 && adm[0].id === M, 'QA-001 admin-grant makes exactly that account admin, whatever its @')
  ok((await x.q(`select count(*)::int n from public.admin_audit where action = 'admin_grant' and target = '${M}'`))[0].n === 1, 'QA-001 the grant is in the audit log')
  await x.as(x.user, 'authenticated', O); await x.q(`update public.profiles set is_admin = true where id = '${O}'`, [], x.user).catch(e => { if (e.code !== '42501') throw e })
  ok(!(await x.q(`select is_admin from public.profiles where id = '${O}'`))[0].is_admin, 'QA-001 nobody can make themselves admin (keep_plan)')
  await x.as(x.user, 'anon'); await x.q(`update public.profiles set is_admin = true`, [], x.user).catch(e => { if (e.code !== '42501') throw e })
  ok((await x.q(`select count(*)::int n from public.profiles where is_admin`))[0].n === 1, 'QA-001 signed-out callers cannot change profiles')
  // uniqueness
  const U = await acct('fresh')
  await x.as(x.user, 'authenticated', U)
  for (const v of ['MILOXOR', '@miloxor', ' miloxor ']) ok(['23505', '23514'].includes((await throws(x.q(`update public.profiles set tiktok = $1 where id = '${U}'`, [v], x.user)))?.code), `@ uniqueness: "${v}" refused for a second account`)
  await x.q(`update public.profiles set tiktok = '' where id = '${U}'`, [], x.user)
  const V = await acct(null); ok(!!V, 'several accounts without an @ are fine')
  await x.close()
}
{ // migration guards
  const x = await makeDb({ migration: false })
  await x.q(`alter table public.profiles disable trigger keep_plan`)
  ok(/keep_plan trigger/.test((await throws(x.run(MIG)))?.message || ''), 'guard: the migration stops if keep_plan is disabled')
  ok((await x.q(`select to_regclass('public.entitlements') t`))[0].t === null, 'guard: and changes nothing')
  await x.q(`alter table public.profiles enable trigger keep_plan`)
  const a = uid(), b = uid(); await x.q(`insert into auth.users (id) values ('${a}'),('${b}'); insert into public.profiles (id, tiktok) values ('${a}','Twin'),('${b}','@twin')`)
  ok(/same TikTok @/.test((await throws(x.run(MIG)))?.message || ''), 'guard: the migration stops if two accounts share an @')
  await x.q(`update public.profiles set tiktok = 'twin2' where id = '${b}'`); await x.run(MIG)
  ok((await x.q(`select to_regclass('public.entitlements') t`))[0].t !== null, 'guard: runs once the duplicate is fixed')
  await x.close()
}

// ================= QA-003 per-event answers =================
{
  const { x, acct, link, sync, sess } = await world()
  const A = await acct('acker'); const P = await link(A); const rh = room(), s = Date.now() - 5 * MIN
  const good = ev('sess_start', { room: rh, s, t: s }), kind = ev('evil'), badn = ev('sess_beat', { room: rh, s, n: { gifts: 'lots' } }), badroom = ev('sess_beat', { room: 'NOT A ROOM' })
  let r = await sync(P, [good, kind, { k: 'start', id: 'nope', t: Date.now() }, badn, badroom, ev('conn_ok')])
  const stored = (await x.q(`select count(*)::int n from public.app_events where profile_id = $1`, [A]))[0].n
  ok(r.accepted === 2 && r.acked.length === 2 && stored === 2, `QA-003 accepted (${r.accepted}) equals rows stored (${stored})`)
  { const dd = (await x.q(`select sum(live_events)::int l, sum(conn_ok)::int c from public.app_daily where profile_id = $1`, [A]))[0]; ok(dd.l === 1 && dd.c === 1, 'QA-006 daily activity kept separately from events (2 accepted = 1 LIVE event + 1 connection)') }
  ok(r.rejected.length === 4 && r.retry.length === 0, 'QA-003 bad events are named as rejected')
  ok(r.rejected.every(j => /^[A-Za-z_0-9]{2,20}$/.test(j.code)), 'QA-003 error answers are short codes, never database messages: ' + r.rejected.map(j => j.code).join(','))
  ok(!JSON.stringify(r).match(/relation|column|violates|syntax|public\./), 'QA-003 no table or column names leak')
  // a temporary failure: another connection holds the LIVE row; this event must come back as retry, store nothing, and work later
  const lockC = await x.locker(); await lockC.query('begin'); await lockC.query(`select 1 from public.live_sessions where room_hash = $1 for update`, [rh])
  const slow = await x.api(); await slow.query(`set lock_timeout = '300ms'`)
  const beat = ev('sess_beat', { room: rh, s, n: { gifts: 7 } })
  r = await sync(P, [beat, ev('conn_ok')], slow)
  ok(r.retry.length === 1 && r.retry[0].id === beat.id && r.acked.length === 1 && r.accepted === 1, 'QA-003 a locked LIVE row gives "retry" for that event only: ' + JSON.stringify(r.retry))
  ok((await x.q(`select count(*)::int n from public.app_events where id = $1`, [beat.id]))[0].n === 0, 'QA-003 a retried event leaves nothing half-written')
  await lockC.query('rollback')
  r = await sync(P, [beat], slow); 
  ok(r.acked[0] === beat.id && r.accepted === 1 && +(await sess(A, rh)).gifts === 7, 'QA-003 sent again, it is stored and counted once')
  r = await sync(P, [beat])
  ok(r.acked[0] === beat.id && r.accepted === 0 && +(await sess(A, rh)).gifts === 7, 'QA-003 a repeat is acked without counting twice')
  await x.close()
}

// ================= QA-005 session totals =================
{
  const { x, acct, link, sync, sess } = await world()
  const A = await acct('hand'); const D1 = await link(A), D2 = await link(A)
  { const h = room(); await sync(D1, [ev('sess_start', { room: h, s: Date.now(), h: '@Hand<b>' })]); ok((await sess(A, h)).handle === 'Handb', 'the streamer\'s own @ is kept with safe characters only') }
  const now = Date.now(), s0 = now - 9 * MIN
  // handoff: desktop sees 500, then the laptop takes over and sees 300 more
  let rh = room()
  await sync(D1, [ev('sess_start', { room: rh, s: s0, t: s0 }), ev('sess_beat', { room: rh, s: s0, t: s0 + 3 * MIN, n: { gifts: 500, coins: 5000, chats: 40, peak: 90 } })])
  await sync(D2, [ev('sess_beat', { room: rh, s: s0 + 4 * MIN, t: s0 + 7 * MIN, n: { gifts: 300, coins: 1000, chats: 10, peak: 70 } })])
  let S = await sess(A, rh)
  ok(+S.gifts === 800 && +S.coins === 6000 && +S.chats === 50 && +S.peak_viewers === 90, `QA-005 handoff adds up: gifts ${S.gifts} coins ${S.coins} chats ${S.chats} peak ${S.peak_viewers}`)
  // two computers watching at the same time count once
  rh = room()
  for (const [m, g] of [[1, 100], [2, 200], [3, 260]]) { await sync(D1, [ev('sess_beat', { room: rh, s: s0, t: s0 + m * MIN, n: { gifts: g } })]); await sync(D2, [ev('sess_beat', { room: rh, s: s0 + 20000, t: s0 + m * MIN + 5000, n: { gifts: g - 3 } })]) }
  // the first computer saw 260; the second reported 5 seconds after the first one's last report, which is worth 5 more
  S = await sess(A, rh); ok(+S.gifts === 265, `QA-005 two computers at once count once (gifts ${S.gifts}, expected 265; adding them up would be 517)`)
  // the Bridge restarts without its saved session: a new run from zero adds on
  rh = room()
  await sync(D1, [ev('sess_beat', { room: rh, s: s0, t: s0 + 2 * MIN, n: { gifts: 400 } })])
  await sync(D1, [ev('sess_beat', { room: rh, s: s0 + 3 * MIN, t: s0 + 5 * MIN, n: { gifts: 150 } })])
  S = await sess(A, rh); ok(+S.gifts === 550, `QA-005 counter reset after a restart adds on (gifts ${S.gifts}, expected 550)`)
  // a crash with the saved session: same run continues, no double count
  await sync(D1, [ev('sess_beat', { room: rh, s: s0 + 3 * MIN, t: s0 + 6 * MIN, n: { gifts: 180 } })])
  S = await sess(A, rh); ok(+S.gifts === 580, `QA-005 crash recovery continues the same run (gifts ${S.gifts}, expected 580)`)
  // out of order: a newer heartbeat arrives before an older one
  rh = room()
  await sync(D1, [ev('sess_beat', { room: rh, s: s0, t: s0 + 4 * MIN, n: { gifts: 200, likes: 900 } }), ev('sess_beat', { room: rh, s: s0, t: s0 + 2 * MIN, n: { gifts: 120, likes: 500 } })])
  S = await sess(A, rh); ok(+S.gifts === 200 && +S.likes === 900, `QA-005 out-of-order heartbeats never lower totals (gifts ${S.gifts})`)
  // delayed end, late heartbeats
  rh = room()
  await sync(D1, [ev('sess_end', { room: rh, s: s0, t: now - 2 * MIN, d: 'stream-end', n: { gifts: 10 } }), ev('sess_beat', { room: rh, s: s0, t: now - 150000, n: { gifts: 9 } })])
  S = await sess(A, rh); ok(S.ended_at && S.closed_by === 'stream-end', 'QA-005 a heartbeat from before the end does not reopen the LIVE')
  await sync(D1, [ev('sess_end', { room: rh, s: s0, t: now - 4 * MIN, d: 'disconnected' })])
  S = await sess(A, rh); ok(Math.abs(new Date(S.ended_at) - (now - 2 * MIN)) < 1000 && S.closed_by === 'stream-end', 'QA-005 an older end arriving late keeps the real end')
  await sync(D1, [ev('sess_beat', { room: rh, s: s0, t: now - 10000, n: { gifts: 12 } })])
  S = await sess(A, rh); ok(S.ended_at === null && S.closed_by === null, 'QA-005 a heartbeat from after the end reopens it (the LIVE came back)')
  // Test mode never touches LIVE stats
  rh = room()
  await sync(D1, [ev('sess_start', { room: rh, s: s0, t: s0, test: true }), ev('sess_beat', { room: rh, s: s0, test: true, n: { gifts: 900 } })])
  ok(!(await sess(A, rh)), 'QA-005 a Test mode LIVE creates no LIVE row')
  await sync(D1, [ev('sess_beat', { room: rh, s: s0, t: now - 3 * MIN, n: { gifts: 5 } }), ev('sess_beat', { room: rh, s: s0, test: true, t: now - 2 * MIN, n: { gifts: 905 } }), ev('sess_beat', { room: rh, s: s0, t: now - MIN, n: { gifts: 6 } })])
  S = await sess(A, rh); ok(+S.gifts === 6, `QA-005 Test mode heartbeats inside a real LIVE are ignored (gifts ${S.gifts}, expected 6)`)
  ok((await x.q(`select count(*)::int n from public.app_events where profile_id = $1 and test`, [A]))[0].n === 3, 'QA-005 Test mode events are still kept, marked test')
  // a LIVE whose Bridge never said it ended is closed by the nightly cleanup
  await x.q(`update public.live_sessions set last_at = now() - interval '7 hours', srv_last = now() - interval '7 hours', ended_at = null where room_hash = $1`, [rh])
  await x.q(`select public.ll_retention()`)
  S = await sess(A, rh); ok(S.closed_by === 'timeout' && S.ended_at, 'QA-005 abandoned LIVEs are closed after 6 hours')
  // clock 2 hours behind: times are corrected with p_now, so heartbeats still count as live and are not "before linking"
  rh = room(); const skew = -2 * 3600000
  const r = await sync(D1, [ev('sess_start', { room: rh, s: now + skew, t: now + skew }), ev('sess_beat', { room: rh, s: now + skew, t: now + skew + 1000, n: { likes: 3 } })], x.user, Date.now() + skew)
  S = await sess(A, rh)
  ok(r.acked.length === 2 && S.live_beats === 2 && Math.abs(new Date(S.started_at) - now) < 5000, 'QA-005 a computer with a wrong clock is corrected (start ' + new Date(S.started_at).toISOString() + ')')
  ok(x.q && (await x.q(`select public.session_plausible(s) v from public.live_sessions s where room_hash = $1`, [rh]))[0].v === false, 'QA-002 two heartbeats are never "plausible"')
  await x.close()
}

// ================= QA-006 limits, growth, concurrency =================
{
  const { x, acct, link, sync } = await world({ name: 'postgres' })
  const A = await acct('limits'); const P = await link(A)
  ok((await sync(P, Array.from({ length: 201 }, () => ev('conn_ok')))).error === 'bad', 'QA-006 more than 200 events in a batch refused')
  ok((await sync(P, Array.from({ length: 30 }, () => ev('diag', { d: 'x'.repeat(10000) })))).error === 'bad', 'QA-006 a batch over 256 KB refused')
  await x.q(`update public.devices set ev_n = 20000, ev_day = current_date where id = $1`, [P.device_id])
  ok((await sync(P, [ev('conn_ok')])).error === 'quota', 'QA-006 20,000 events a day per computer')
  await x.q(`update public.devices set ev_n = 0 where id = $1`, [P.device_id])
  await x.q(`insert into public.live_sessions (profile_id, room_hash) select $1, md5(g::text) from generate_series(1, 50) g`, [A])
  const q = await sync(P, [ev('sess_start', { room: room(), s: Date.now() })])
  ok(q.rejected[0]?.code === 'quota', 'QA-006 at most 50 new LIVEs a day per account')
  await x.as(x.user, 'anon'); let made = 0; const already = (await x.q(`select count(*)::int n from public.installs where first_seen > now() - interval '1 minute'`))[0].n
  for (let i = 0; i < 320; i++) if (await x.rpc(x.user, 'bridge_hello', { p_install: uid(), p_platform: 'x', p_version: 'x' })) made++
  ok(made + already === 300, `QA-006 at most 300 new anonymous installs a minute (${made} + ${already} already)`)
  // wrong codes: 8 per install per 10 minutes
  const inst = uid(); let last
  for (let i = 0; i < 9; i++) last = await x.rpc(x.user, 'bridge_pair', { p_code: 'ZZZZZZZZ', p_install: inst, p_name: 'x', p_platform: 'x', p_version: 'x' })
  ok(last.error === 'wait', 'QA-006 guessing codes is slowed down')
  // retention
  await x.q(`insert into public.app_events (id, profile_id, kind, server_at) values
    (gen_random_uuid(), $1, 'diag', now() - interval '31 days'), (gen_random_uuid(), $1, 'diag', now() - interval '29 days'),
    (gen_random_uuid(), $1, 'conn_fail', now() - interval '91 days'), (gen_random_uuid(), $1, 'sess_beat', now() - interval '91 days'),
    (gen_random_uuid(), $1, 'start', now() - interval '401 days')`, [A])
  await x.q(`insert into public.pair_fails (at, install_id) values (now() - interval '2 days', gen_random_uuid())`)
  const before = (await x.q(`select count(*)::int n from public.app_events where profile_id = $1`, [A]))[0].n
  const ret = (await x.q(`select public.ll_retention() r`))[0].r
  const after = (await x.q(`select count(*)::int n from public.app_events where profile_id = $1`, [A]))[0].n
  ok(before - after === 3 && ret.pair_fails >= 1, `QA-006 cleanup removes old diagnostics, old connection events and anything over 400 days (${before} -> ${after})`)
  if (hasCron()) ok((await x.q(`select count(*)::int n from cron.job where jobname = 'll-retention' and schedule = '17 4 * * *'`))[0].n === 1, 'QA-006 nightly cleanup scheduled with pg_cron')
  else T.skip('QA-006 nightly cleanup scheduled with pg_cron (pg_cron is not installed on this computer)')
  await x.run(SITE + 'supabase/migrations/2026-12-phase1.sql')
  if (hasCron()) ok((await x.q(`select count(*)::int n from cron.job where jobname = 'll-retention'`))[0].n === 1, 'QA-006 re-running keeps one schedule, not two')
  else T.skip('QA-006 re-running keeps one schedule (pg_cron is not installed on this computer)')
  await x.close()
}
{ // concurrency on separate connections
  const { x, acct, link } = await world()
  const A = await acct('race')
  await x.as(x.user, 'authenticated', A); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  const cs = await Promise.all(Array.from({ length: 6 }, () => x.api()))
  for (const c of cs) await x.as(c, 'anon')
  const res = await Promise.all(cs.map(c => x.rpc(c, 'bridge_pair', { p_code: code, p_install: uid(), p_name: 'race', p_platform: 'x', p_version: 'x' })))
  ok(res.filter(r => r.ok).length === 1 && (await x.q(`select count(*)::int n from public.devices where profile_id = $1`, [A]))[0].n === 1, 'QA-006 six computers using one code at the same moment: exactly one links')
  for (const c of cs) await x.as(c, 'authenticated', A)
  await Promise.all(cs.map(c => x.rpc(c, 'create_pair_code', {})))
  ok((await x.q(`select count(*)::int n from public.pair_codes where profile_id = $1 and used_at is null`, [A]))[0].n === 1, 'QA-006 six quick taps on "Link a computer": only the newest code works')
  // two computers of one account sending the same LIVE at the same time, 10 batches each
  const D1 = await link(A, cs[0]), D2 = await link(A, cs[1]); const rh = room(), s0 = Date.now() - 9 * MIN
  const errs = []
  await Promise.all([[D1, cs[2], 0], [D2, cs[3], 1000]].map(async ([P, c, off]) => { await x.as(c, 'anon'); for (let i = 1; i <= 10; i++) { const r = await x.rpc(c, 'bridge_sync', { p_device: P.device_id, p_secret: P.secret, p_events: [ev('sess_beat', { room: rh, s: s0 + off, t: s0 + i * 30000 + off, n: { gifts: i * 10 } })], p_now: Date.now() }); if (r.retry.length) errs.push(r.retry) } }))
  const S = (await x.q(`select gifts, cardinality(devices) d from public.live_sessions where room_hash = $1`, [rh]))[0]
  ok(errs.length === 0 && +S.gifts === 100 && S.d === 2, `QA-006 parallel syncs from two computers: no lost or doubled counts (gifts ${S.gifts}, retries ${errs.length})`)
  await x.close()
}

// ================= relinking, diagnostics, permissions =================
{
  const { x, acct, link, sync } = await world()
  const A = await acct('acct.a'), B = await acct('acct.b')
  const PA = await link(A)
  const queuedForA = [ev('sess_start', { room: room(), s: Date.now() - 20 * MIN, t: Date.now() - 20 * MIN }), ev('conn_ok', { t: Date.now() - 15 * MIN })]
  // the same computer is linked to account B: its old key stops working
  await x.as(x.user, 'authenticated', B); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  await x.as(x.user, 'anon'); const inst = (await x.q(`select install_id from public.devices where id = $1`, [PA.device_id]))[0].install_id
  const PB = await x.rpc(x.user, 'bridge_pair', { p_code: code, p_install: inst, p_name: 'pc', p_platform: 'darwin', p_version: '3.4.0' })
  ok((await sync(PA, [ev('conn_ok')])).ok === true, 'relink: the server does not remove another account\'s computer on the caller\'s word (QA-020)')
  await x.as(x.user, 'anon'); await x.rpc(x.user, 'bridge_unlink', { p_device: PA.device_id, p_secret: PA.secret })
  ok((await sync(PA, [ev('conn_ok')])).error === 'revoked', 'relink: the Bridge gives its old key back itself, after which it is refused')
  const r = await sync(PB, queuedForA)
  ok(r.acked.length === 0 && r.rejected.every(j => j.code === 'before_link'), 'relink: events queued before this link never count for the new account')
  ok((await x.q(`select count(*)::int n from public.app_events where profile_id = $1`, [B]))[0].n === 0 && (await x.q(`select count(*)::int n from public.live_sessions where profile_id = $1`, [B]))[0].n === 0, 'relink: account B has none of account A\'s activity')
  ok(PA.account !== PB.account && /^[a-f0-9]{16}$/.test(PB.account), 'relink: the Bridge is told which account it now belongs to')
  // diagnostics never keep personal details
  const nasty = 'Error at /Users/milo/Desktop/x.js for milo@gmail.com https://livelobbi.com/api/hotkey/clear?k=abcd1234 room 7456123498761234567 by @nova.kid from 192.168.1.20 key sb_secret_abcDEF123 jwt eyJhbGciOiJIUzI1NiJ9.x C:\\Users\\Milo\\AppData'
  await sync(PB, [ev('diag', { d: nasty }), ev('conn_fail', { d: 'not-live <script>@nova.kid' })])
  const kept = (await x.q(`select kind, detail from public.app_events where profile_id = $1 order by kind`, [B]))
  const all = kept.map(k => k.detail).join(' ')
  ok(!/milo|Milo|gmail|abcd1234|7456123498761234567|nova|192\.168|sb_secret|eyJ|livelobbi\.com/.test(all), 'diagnostics are scrubbed on the server: ' + all)
  ok(kept.find(k => k.kind === 'conn_fail').detail === 'not-live scriptuser', 'other details keep only plain words')
  await x.close()
}
{ // SECURITY DEFINER audit
  const x = await makeDb()
  const rows = await x.q(`select p.proname n, p.oid::regprocedure::text sig, p.prosecdef def,
      has_function_privilege('anon', p.oid, 'execute') anon, has_function_privilege('authenticated', p.oid, 'execute') auth,
      exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%') sp
    from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`)
  const expectAnon = ['has_premium', 'has_theme_addon', 'has_voices', 'early_access', 'bridge_pair', 'bridge_hello', 'bridge_sync', 'bridge_unlink', 'norm_handle']
  const expectAuthOnly = ['my_access', 'rename_device', 'revoke_device', 'create_pair_code']
  for (const r of rows.filter(r => r.def)) {
    ok(r.sp, `audit: ${r.sig} pins search_path`)
    if (expectAnon.includes(r.n)) ok(r.anon && r.auth, `audit: ${r.sig} callable by Bridge/overlays (intended)`)
    else if (expectAuthOnly.includes(r.n)) ok(!r.anon && r.auth, `audit: ${r.sig} signed-in only`)
    else ok(!r.anon && !r.auth, `audit: ${r.sig} not callable through the API`)
  }
  console.log('  SECURITY DEFINER functions: ' + rows.filter(r => r.def).map(r => `${r.n}${r.anon ? ' [anon]' : r.auth ? ' [signed-in]' : ' [internal]'}`).join(', '))
  await x.close()
}

// ================= QA-007 recovery =================
{
  const { x, acct, link, sync } = await world()
  const A = await acct('keep', 'free'); const P = await link(A)
  await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'premium_lifetime'), ($1, 'founder')`, [A])
  await sync(P, [ev('start'), ev('sess_start', { room: room(), s: Date.now(), t: Date.now() })])
  const count = async () => +(await x.q(`select (select count(*) from public.entitlements) + (select count(*) from public.app_events) + (select count(*) from public.devices) + (select count(*) from public.live_sessions) n`))[0].n
  const before = await count()
  const prem = async () => { await x.as(x.user, 'anon'); return x.rpc(x.user, 'has_premium', { handle: 'keep' }) }
  ok(await prem() === true, 'QA-007 lifetime member is Premium before')
  await x.run(SITE + 'supabase/migrations/2026-12-phase1-disable.sql')
  ok(await count() === before, 'QA-007 disable keeps every row')
  ok(await prem() === false, 'QA-007 disabled: Premium comes only from paid plans again')
  ok((await throws(sync(P, [ev('conn_ok')])))?.code === '42501', 'QA-007 disabled: Bridges are refused (they keep their queue and retry)')
  await x.run(MIG)
  ok(await prem() === true && (await sync(P, [ev('conn_ok')])).ok, 'QA-007 re-running the migration turns it all back on with the data intact')
  const rb = SITE + 'supabase/migrations/2026-12-phase1-rollback.sql'
  ok(/Not removed/.test((await throws(x.run(rb)))?.message || '') && await count() === before + 1, 'QA-007 full removal refuses without the confirmation line')
  const n = { ent: (await x.q(`select count(*)::int n from public.entitlements`))[0].n, ev: (await x.q(`select count(*)::int n from public.app_events`))[0].n }
  await x.admin.query(`set ll.confirm = 'remove phase 1'`); await x.run(rb); await x.admin.query(`reset ll.confirm`)
  const arch = await x.q(`select table_name t from information_schema.tables where table_schema = 'phase1_archive'`)
  const cnt = async p => (await x.q(`select count(*)::int n from phase1_archive.${arch.find(a => a.t.startsWith(p)).t}`))[0].n
  ok(await cnt('entitlements_') === n.ent && await cnt('app_events_') === n.ev, 'QA-007 full removal archives every row first')
  ok((await x.q(`select count(*)::int n from public.entitlements`))[0].n === n.ent && (await x.q(`select not has_table_privilege('authenticated', 'public.entitlements', 'select') and not has_table_privilege('anon', 'public.entitlements', 'select') v`))[0].v && await prem() === false, 'QA-007 full removal leaves the pre-Phase-1 behaviour and keeps every row, closed (QA-117)')
  await x.as(x.user, 'anon'); ok((await throws(x.q(`select * from phase1_archive.${arch[0].t}`, [], x.user)))?.code === '42501', 'QA-007 the archive is private')
  await x.close()
}
const { fail } = T.done(); process.exit(fail ? 1 : 0)
