// Reproduces the QA findings against revision 1 of the Phase 1 migration (commit f2ce31c), on a Supabase-like database.
// Every line printed as REPRODUCED is a real defect in revision 1. Usage: node test/qa-repro-v1.mjs <path to v1 migration>
import { makeDb, throws } from './pg.mjs'
import crypto from 'crypto'
const V1 = process.argv[2]
if (!V1) { console.log('usage: node test/qa-repro-v1.mjs path/to/phase1-v1.sql'); process.exit(2) }
const say = (bug, m) => console.log((bug ? 'REPRODUCED  ' : 'not seen    ') + m)
const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222'
const ev = (k, x = {}) => ({ id: crypto.randomUUID(), t: Date.now(), k, ...x })

// QA-004: pgcrypto where hosted Supabase keeps it
{
  const x = await makeDb({ migration: V1 })
  await x.q(`insert into auth.users values ('${A}'); insert into public.profiles (id, tiktok) values ('${A}','miloxor')`)
  await x.as(x.user, 'authenticated', A)
  const e = await throws(x.rpc(x.user, 'create_pair_code', {}))
  say(!!e, 'QA-004 linking a computer fails when pgcrypto is in the extensions schema: ' + (e ? e.message : 'worked'))
  await x.close()
}
// the rest with pgcrypto in public, so revision 1 can run at all
const x = await makeDb({ migration: V1, pgcryptoIn: 'public' })
await x.q(`insert into auth.users values ('${A}'),('${B}'); insert into public.profiles (id, tiktok) values ('${A}','miloxor'),('${B}','other')`)
// QA-001
{
  await x.as(x.user, 'authenticated', A); await x.q(`update public.profiles set tiktok = 'milo.new' where id = '${A}'`, [], x.user)
  await x.as(x.user, 'authenticated', B); await x.q(`update public.profiles set tiktok = 'miloxor' where id = '${B}'`, [], x.user)
  await x.run(V1)
  const r = await x.q(`select id, is_admin from public.profiles order by id`)
  say(r.find(p => p.id === B).is_admin, 'QA-001 re-running the migration made the account that took the @miloxor name an admin')
  await x.q(`update public.profiles set tiktok = 'miloxor', is_admin = true where id = '${A}'; update public.profiles set tiktok = 'other', is_admin = false where id = '${B}'`).catch(e => say(true, 'QA follow-up: ' + e.message))
}
// link a computer
await x.as(x.user, 'authenticated', A); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
await x.as(x.user, 'anon'); const P = await x.rpc(x.user, 'bridge_pair', { p_code: code, p_install: crypto.randomUUID(), p_name: 'A', p_platform: 'darwin', p_version: '3.3.0' })
const sync = evs => x.rpc(x.user, 'bridge_sync', { p_device: P.device_id, p_secret: P.secret, p_events: evs })
const room = 'ab'.repeat(16)
// QA-003: an event that fails while its LIVE is being updated is counted as accepted, but nothing was stored
{
  const bad = ev('sess_beat', { room, s: Date.now(), n: { gifts: 3000000000 } })   // bigger than the int column
  const r = await sync([bad])
  const stored = (await x.q(`select count(*)::int n from public.app_events where id = $1`, [bad.id]))[0].n
  say(r.accepted === 1 && stored === 0, `QA-003 server answered accepted=${r.accepted} but stored ${stored} rows; the Bridge then deletes the event (silent loss)`)
}
// QA-005: handoff between computers keeps only the bigger half
{
  await x.as(x.user, 'authenticated', A); const c2 = (await x.rpc(x.user, 'create_pair_code', {})).code
  await x.as(x.user, 'anon'); const P2 = await x.rpc(x.user, 'bridge_pair', { p_code: c2, p_install: crypto.randomUUID(), p_name: 'B', p_platform: 'win32', p_version: '3.3.0' })
  const r2 = 'cd'.repeat(16), t0 = Date.now() - 3600000
  await sync([ev('sess_start', { room: r2, s: t0, t: t0 }), ev('sess_beat', { room: r2, s: t0, t: t0 + 1800000, n: { gifts: 500 } })])
  await x.rpc(x.user, 'bridge_sync', { p_device: P2.device_id, p_secret: P2.secret, p_events: [ev('sess_beat', { room: r2, s: t0 + 1800000, t: t0 + 3500000, n: { gifts: 300 } })] })
  const g = (await x.q(`select gifts from public.live_sessions where room_hash = $1`, [r2]))[0].gifts
  say(g === 500, `QA-005 desktop saw 500 gifts, then the laptop took over and saw 300 more: session total is ${g}, should be 800`)
  // Test mode activity merged into a real LIVE
  const r3 = 'ef'.repeat(16)
  await sync([ev('sess_beat', { room: r3, s: t0, test: true, n: { gifts: 900 } }), ev('sess_beat', { room: r3, s: t0, test: false, n: { gifts: 10 } })])
  const s3 = (await x.q(`select gifts, test from public.live_sessions where room_hash = $1`, [r3]))[0]
  say(s3.gifts === 900 && !s3.test, `QA-005 a Test mode heartbeat's 900 gifts ended up in a real LIVE (gifts=${s3.gifts}, test=${s3.test})`)
  // a late heartbeat from before the end reopens an ended LIVE
  const r4 = '12'.repeat(16), now = Date.now()
  await sync([ev('sess_end', { room: r4, s: now - 600000, t: now - 30000, d: 'stream-end' }), ev('sess_beat', { room: r4, s: now - 600000, t: now - 90000, n: {} })])
  const s4 = (await x.q(`select ended_at from public.live_sessions where room_hash = $1`, [r4]))[0]
  say(s4.ended_at === null, 'QA-005 a heartbeat that arrived after the end (but happened before it) reopened the ended LIVE')
}
// QA-006: nothing ever deletes old rows; unlimited anonymous installs
{
  const fn = (await x.q(`select count(*)::int n from pg_proc where proname ilike '%retention%' or proname ilike '%cleanup%'`))[0].n
  say(fn === 0, 'QA-006 no cleanup for app_events, pair_fails, installs')
  await x.as(x.user, 'anon'); for (let i = 0; i < 400; i++) await x.rpc(x.user, 'bridge_hello', { p_install: crypto.randomUUID(), p_platform: 'x', p_version: 'x' })
  const n = (await x.q(`select count(*)::int n from public.installs where platform = 'x'`))[0].n
  say(n === 400, `QA-006 one caller created ${n} install rows in seconds (no overall limit)`)
  const big = Array.from({ length: 200 }, () => ev('diag', { d: 'x'.repeat(100000) }))
  const e = await throws(sync(big)); const rows = (await x.q(`select count(*)::int n from public.app_events where kind = 'diag'`))[0].n
  say(!e && rows === 200, `QA-006 a 20 MB batch was processed (no payload size limit), ${rows} rows`)
}
// QA-007: rollback deletes all data
{
  const before = (await x.q(`select count(*)::int n from public.app_events`))[0].n
  await x.run(V1.replace('phase1-v1.sql', 'rollback-v1.sql'))
  const gone = (await x.q(`select to_regclass('public.app_events') t`))[0].t === null
  say(gone && before > 0, `QA-007 rollback dropped ${before} events and all memberships, with no copy kept`)
}
await x.close(); process.exit(0)
