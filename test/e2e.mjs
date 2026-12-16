// End-to-end: the real Bridge tracking module against a stand-in Supabase (an HTTP server that calls the functions the way
// PostgREST does) backed by real PostgreSQL set up like hosted Supabase, with the real migration.
import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto'
import { makeDb } from './pg.mjs'
const x = await makeDb()
const A = crypto.randomUUID(), B = crypto.randomUUID()
await x.q(`insert into auth.users (id) values ('${A}'), ('${B}'); insert into public.profiles (id, tiktok, plan) values ('${A}','miloxor','free'), ('${B}','second.acct','free')`)
const db = { query: (s, p) => x.admin.query(s, p), exec: s => x.admin.query(s) }
const code = async (who = A) => { await x.as(x.user, 'authenticated', who); return (await x.rpc(x.user, 'create_pair_code', {})).code }
const pool = await Promise.all([1, 2, 3, 4].map(() => x.api())); for (const c of pool) await x.as(c, 'anon')
let down = false, downSync = false, calls = 0, lastBody = null, lockTimeout = 0
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', d => b += d); req.on('end', async () => {
    calls++
    const fn = req.url.split('/rpc/')[1], j = JSON.parse(b || '{}')
    if (down || (downSync && fn === 'bridge_sync')) { res.writeHead(503); return res.end() }
    if (fn === 'bridge_sync') lastBody = j
    const c = pool.shift(); 
    try {
      await c.query(`set lock_timeout = ${lockTimeout || 0}`)
      const v = await x.rpc(c, fn, j)
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v))
    } catch (e) { res.writeHead(e.code === '42501' ? 401 : 400); res.end(JSON.stringify({ code: e.code })) }
    finally { pool.push(c) }
  })
}).listen(8899)
process.env.LL_SB_URL = 'http://localhost:8899'; process.env.LL_TRACK_BEAT = '300'; process.env.LL_TRACK_GRACE = '1200'
const { makeTrack } = await import(new URL('../track.mjs', import.meta.url).href)
const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m) } }
const H1 = fs.mkdtempSync(path.join(os.tmpdir(), 'llh1-')), H2 = fs.mkdtempSync(path.join(os.tmpdir(), 'llh2-'))
let test = false
const T1 = makeTrack({ HOME: H1, VERSION: '3.3.0', isTest: () => test })
await sleep(3500)
ok((await db.query('select count(*)::int n from public.installs')).rows[0].n === 1, 'unlinked install says hello')
ok(T1.status().queued === 0, 'nothing is queued before an account is linked')
let r = await T1.link('bad-code'); ok(!r.ok, 'bad code refused')
r = await T1.link(await code()); ok(r.ok && r.handle === 'miloxor', 'linked')
const backdate = () => db.exec(`update public.devices set created_at = now() - interval '1 hour' where created_at > now() - interval '1 hour'`)
await backdate()
const st = fs.statSync(path.join(H1, 'device.json')); ok((st.mode & 0o777) === 0o600, 'key file private (0600) when no OS storage')
// a LIVE
T1.state('live'); T1.live('7391234567890', 'miloxor')
for (let i = 0; i < 30; i++) T1.event({ type: 'chat', user: { id: 'v' + (i % 7) }, text: 'secret chat text ' + i })
T1.event({ type: 'gift', count: 5, coins: 50, user: { id: 'v1' } }); T1.event({ type: 'like', count: 200 }); T1.event({ type: 'viewers', count: 88 })
await sleep(800); await T1.flush(true)
let L = (await db.query('select * from public.live_sessions')).rows
ok(L.length === 1 && L[0].chats == 30 && L[0].chatters == 7 && L[0].coins == 50 && L[0].peak_viewers == 88, 'session counts arrive ' + [L[0]?.chats, L[0]?.chatters, L[0]?.coins, L[0]?.peak_viewers])
ok(typeof lastBody.p_now === 'number' && lastBody.p_events.every(e => !('a' in e) && !('tries' in e)), 'the Bridge sends its clock and no internal fields')
const blob = JSON.stringify((await db.query('select * from public.app_events')).rows) + JSON.stringify(L) + JSON.stringify(T1._q())
ok(!/secret chat text|"v1"|"v3"/.test(blob), 'no chat text or viewer ids leave the computer')
// outage: queue grows and is kept on disk, then catches up with no duplicates
down = true
for (let i = 0; i < 5; i++) T1.event({ type: 'like', count: 10 })
await sleep(1200); await T1.flush(true)
const queued = T1.status().queued
ok(queued > 0 && T1.status().error, 'events wait while the server is down (' + queued + ')')
await sleep(1700)
ok(JSON.parse(fs.readFileSync(path.join(H1, 'track-queue.json'), 'utf8')).length > 0, 'queue saved to disk')
down = false; await T1.flush(true)
ok(T1.status().queued === 0, 'queue empties when the server is back')
const evs = (await db.query('select count(*)::int n, count(distinct id)::int d from public.app_events')).rows[0]; ok(evs.n === evs.d, 'no duplicates')
L = (await db.query('select likes from public.live_sessions')).rows; ok(L[0].likes == 250, 'counts correct after outage (' + L[0].likes + ')')
// a second computer on the same account watching the same LIVE
const T2 = makeTrack({ HOME: H2, VERSION: '3.3.0', isTest: () => false })
r = await T2.link(await code()); ok(r.ok, 'second computer linked'); await backdate()
// both computers are connected to the same LIVE, so both see the same 100 likes
T2.state('live'); T2.live('7391234567890', 'miloxor'); await sleep(350); T1.event({ type: 'like', count: 100 }); T2.event({ type: 'like', count: 100 }); await sleep(700); await T1.flush(true); await T2.flush(true)
L = (await db.query('select devices, likes from public.live_sessions')).rows
ok(L.length === 1 && L[0].devices.length === 2 && L[0].likes == 350, 'same LIVE from two computers: what both saw is counted once (250 before the second joined + 100 = ' + L[0].likes + ')')
// crash: a new Bridge process starts on the same computer while the LIVE was open
const T1b = makeTrack({ HOME: H1, VERSION: '3.3.0', isTest: () => false })
T1b.state('live'); T1b.live('7391234567890', 'miloxor'); await sleep(700); await T1b.flush(true)
ok(T1b.status().live, 'after a crash the same LIVE continues')
// crash and the LIVE is over: it gets ended with its last time
const H3 = fs.mkdtempSync(path.join(os.tmpdir(), 'llh3-')); fs.copyFileSync(path.join(H1, 'device.json'), path.join(H3, 'device.json'))
const LAST3 = Date.now() - 360e3
fs.writeFileSync(path.join(H3, 'track-session.json'), JSON.stringify({ room: 'ef'.repeat(16), start: Date.now() - 540e3, last: LAST3, gifts: 1, coins: 1, likes: 1, chats: 1, chatters: 1, peak: 1, battles: 0 }))
const T3 = makeTrack({ HOME: H3, VERSION: '3.3.0', isTest: () => false })
// (polls: on a busy machine the background close can take longer than a fixed wait)
for (let i = 0; i < 40; i++) { await sleep(400); await T3.flush(true); L = (await db.query(`select ended_at, last_at from public.live_sessions where room_hash = '${'ef'.repeat(16)}'`)).rows; if (L.length && L[0].ended_at) break }
ok(L.length === 1 && L[0].ended_at && Math.abs(new Date(L[0].ended_at) - LAST3) < 8000, 'an interrupted LIVE is closed at its last heartbeat')
// disconnect and come back inside the grace time: same session
T2.state('offline', 'not-live'); await sleep(300); T2.state('live'); T2.live('7391234567890', 'miloxor'); await sleep(1200)
ok(T2.status().live, 'short drop keeps the LIVE going')
// test mode never counts
test = true; T1.live('5550001', 'miloxor'); T1.event({ type: 'gift', count: 50, coins: 5000 }); await sleep(400); await T1.flush(true); test = false
const th = crypto.createHash('sha256').update('ll:5550001').digest('hex').slice(0, 32)
L = (await db.query(`select count(*)::int n from public.live_sessions where room_hash = $1`, [th])).rows
const te = (await db.query(`select count(*)::int n from public.app_events where test`)).rows[0].n
ok(L[0].n === 0 && te >= 1, 'Test mode is kept as test events and never becomes a LIVE')
// a temporary database problem: the event is kept and sent again, stored once
const lk = await x.locker(); await lk.query('begin'); await lk.query(`select 1 from public.live_sessions for update`)
const rh7 = crypto.createHash('sha256').update('ll:7391234567890').digest('hex').slice(0, 32)
lockTimeout = 300; T2.event({ type: 'like', count: 7 }); T1b.event({ type: 'like', count: 7 })
let held = null; for (let i = 0; i < 30 && !held; i++) { await T2.flush(true); await sleep(100); const s2 = T2.status(); if (/retrying/.test(s2.error)) held = s2 }
ok(held && held.queued >= 1, 'a "retry" answer keeps the event (' + (held ? held.queued + ' waiting: ' + held.error : 'never saw a retry') + ')')
await lk.query('rollback'); lockTimeout = 0
let seen = 0; for (let i = 0; i < 30; i++) { await T2.flush(true); await sleep(100); seen = (await db.query(`select r.n[3]::int v from public.live_session_runs r join public.live_sessions s on s.id = r.session_id where s.room_hash = $1 order by r.first_t desc limit 1`, [rh7])).rows[0].v; if (seen >= 107) break }
ok(seen === 107 && T2.status().lost === 0, 'sent again once the problem clears: that computer\'s total moves 100 -> 107, nothing lost (' + seen + ')')
{ const lk7 = +(await db.query(`select likes from public.live_sessions where room_hash = $1`, [rh7])).rows[0].likes; const b1 = T1b.status(); ok(lk7 === 357, 'and the 7 likes both computers saw are counted once (357; got ' + lk7 + ', other computer queued ' + b1.queued + ', error ' + (b1.error || 'none') + ')') }
const dup = (await db.query('select count(*)::int n, count(distinct id)::int d from public.app_events')).rows[0]; ok(dup.n === dup.d, 'still no duplicates after retries')
// corrupted files on disk don't break anything
const H4 = fs.mkdtempSync(path.join(os.tmpdir(), 'llh4-')); fs.writeFileSync(path.join(H4, 'track-queue.json'), '{{{nope'); fs.writeFileSync(path.join(H4, 'install.json'), 'garbage'); fs.writeFileSync(path.join(H4, 'track-session.json'), '[1,2')
let T4; try { T4 = makeTrack({ HOME: H4, VERSION: '3.3.0', isTest: () => false }); T4.event({ type: 'chat' }); T4.state('offline', 'x') } catch (e) { T4 = null }
ok(!!T4 && T4.status().install, 'corrupted local files are replaced, not fatal')
// server completely unreachable: calls never throw

// moving a computer to another account: the old account's unsent events never reach the new one
downSync = true
const HM = fs.mkdtempSync(path.join(os.tmpdir(), 'llhm-')); const TM = makeTrack({ HOME: HM, VERSION: '3.4.0', isTest: () => false })
r = await TM.link(await code(A)); TM.state('live'); TM.live('4440001', 'miloxor'); for (let i = 0; i < 12; i++) TM.event({ type: 'gift', count: 1, coins: 100 }); await sleep(400)
const waitingForA = TM._q().filter(e => e.a).length
r = await TM.link(await code(B)); downSync = false; await sleep(400); await TM.flush(true)
ok(r.ok && waitingForA > 0 && TM._q().every(e => !e.a || e.a === TM._q()[0]?.a), `relink: ${waitingForA} unsent events of the old account are dropped from the queue`)
const bRows = (await db.query(`select count(*)::int n from public.app_events where profile_id = $1 and kind like 'sess%'`, [B])).rows[0].n
const bLive = (await db.query(`select coalesce(sum(coins), 0)::int c from public.live_sessions where profile_id = $1`, [B])).rows[0].c
const aLive = (await db.query(`select count(*)::int n from public.live_sessions where profile_id = $1 and room_hash = $2`, [A, crypto.createHash('sha256').update('ll:4440001').digest('hex').slice(0, 32)])).rows[0].n
ok(bLive === 0 && aLive === 0, `relink: account B gets none of account A's coins (B coins ${bLive}, B LIVE events ${bRows})`)
TM.event({ type: 'gift', count: 1, coins: 7 }); await sleep(400); await TM.flush(true)
ok((await db.query(`select coalesce(sum(coins), 0)::int c from public.live_sessions where profile_id = $1`, [B])).rows[0].c === 7, 'relink: the LIVE keeps going for account B from zero')
await TM.unlink(); ok(TM._q().every(e => !e.a), 'unlink drops that account\'s unsent events')
// removed from the dashboard: the Bridge unlinks itself
await db.exec(`update public.devices set revoked_at = now() where profile_id = '${A}'`)
T1.event({ type: 'like', count: 1 }); T1.live('999', 'miloxor'); await sleep(400); await T1.flush(true)
ok(!T1.status().linked && /removed/.test(T1.status().error), 'a removed computer unlinks itself')
console.log(`e2e: passed ${pass}, failed ${fail}, server calls ${calls}`)
srv.close(); await x.close(); process.exit(fail ? 1 : 0)
