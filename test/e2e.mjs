// End-to-end: the real Bridge tracking module against a stand-in Supabase backed by real Postgres with the real migration.
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'
const R = (process.env.LL_SITE_REPO || new URL('../../ll-repo/', import.meta.url).pathname).replace(/\/?$/, '/')
const db = new PGlite({ extensions: { pgcrypto } })
await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('t.role', true), '') $$;
create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit int, allowed_mime_types text[]); create table storage.objects (id serial, bucket_id text, name text);
create function storage.foldername(n text) returns text[] language sql as $$ select string_to_array(n, '/') $$;
grant usage on schema public, auth to anon, authenticated; grant execute on all functions in schema auth to anon, authenticated;`)
await db.exec(fs.readFileSync(R + 'supabase.sql', 'utf8')); await db.exec(fs.readFileSync(R + 'supabase/migrations/2026-12-phase1.sql', 'utf8'))
const A = '11111111-1111-1111-1111-111111111111'
await db.exec(`insert into auth.users values ('${A}'); insert into public.profiles (id, tiktok, plan) values ('${A}','miloxor','free');`)
const code = async () => { await db.exec(`select set_config('t.role','authenticated',false), set_config('t.uid','${A}',false); set role authenticated`); const c = (await db.query('select public.create_pair_code() v')).rows[0].v.code; await db.exec(`reset role; select set_config('t.role','',false)`); return c }
let down = false, calls = 0
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', d => b += d); req.on('end', async () => {
    calls++
    if (down) { res.writeHead(503); return res.end() }
    const fn = req.url.split('/rpc/')[1], j = JSON.parse(b || '{}'), keys = Object.keys(j)
    try {
      await db.exec(`set role anon`)
      const r = await db.query(`select public.${fn}(${keys.map((k, i) => k + ' => $' + (i + 1)).join(',')}) v`, keys.map(k => typeof j[k] === 'object' ? JSON.stringify(j[k]) : j[k]))
      await db.exec('reset role'); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r.rows[0].v))
    } catch (e) { await db.exec('reset role'); res.writeHead(400); res.end(JSON.stringify({ message: e.message })) }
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
let r = await T1.link('bad-code'); ok(!r.ok, 'bad code refused')
r = await T1.link(await code()); ok(r.ok && r.handle === 'miloxor', 'linked')
const st = fs.statSync(path.join(H1, 'device.json')); ok((st.mode & 0o777) === 0o600, 'key file private (0600) when no OS storage')
// a LIVE
T1.state('live'); T1.live('7391234567890', 'miloxor')
for (let i = 0; i < 30; i++) T1.event({ type: 'chat', user: { id: 'v' + (i % 7) }, text: 'secret chat text ' + i })
T1.event({ type: 'gift', count: 5, coins: 50, user: { id: 'v1' } }); T1.event({ type: 'like', count: 200 }); T1.event({ type: 'viewers', count: 88 })
await sleep(800); await T1.flush(true)
let L = (await db.query('select * from public.live_sessions')).rows
ok(L.length === 1 && L[0].chats === 30 && L[0].chatters === 7 && L[0].coins == 50 && L[0].peak_viewers === 88, 'session counts arrive')
const blob = JSON.stringify((await db.query('select * from public.app_events')).rows) + JSON.stringify(L) + fs.readFileSync(path.join(H1, 'track-queue.json'), 'utf8')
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
r = await T2.link(await code()); ok(r.ok, 'second computer linked')
T2.state('live'); T2.live('7391234567890', 'miloxor'); T2.event({ type: 'like', count: 100 }); await sleep(400); await T2.flush(true)
L = (await db.query('select devices, likes from public.live_sessions')).rows
ok(L.length === 1 && L[0].devices.length === 2 && L[0].likes == 250, 'same LIVE from two computers counted once')
// crash: a new Bridge process starts on the same computer while the LIVE was open
const T1b = makeTrack({ HOME: H1, VERSION: '3.3.0', isTest: () => false })
T1b.state('live'); T1b.live('7391234567890', 'miloxor'); await sleep(700); await T1b.flush(true)
ok(T1b.status().live, 'after a crash the same LIVE continues')
// crash and the LIVE is over: it gets ended with its last time
const H3 = fs.mkdtempSync(path.join(os.tmpdir(), 'llh3-')); fs.copyFileSync(path.join(H1, 'device.json'), path.join(H3, 'device.json'))
fs.writeFileSync(path.join(H3, 'track-session.json'), JSON.stringify({ room: 'ef'.repeat(16), start: Date.now() - 3600e3, last: Date.now() - 1800e3, gifts: 1, coins: 1, likes: 1, chats: 1, chatters: 1, peak: 1, battles: 0 }))
const T3 = makeTrack({ HOME: H3, VERSION: '3.3.0', isTest: () => false })
await sleep(1600); await T3.flush(true)
L = (await db.query(`select ended_at, last_at from public.live_sessions where room_hash = '${'ef'.repeat(16)}'`)).rows
ok(L.length === 1 && L[0].ended_at && Math.abs(new Date(L[0].ended_at) - (Date.now() - 1800e3)) < 5000, 'an interrupted LIVE is closed at its last heartbeat')
// disconnect and come back inside the grace time: same session
T2.state('offline', 'not-live'); await sleep(300); T2.state('live'); T2.live('7391234567890', 'miloxor'); await sleep(1200)
ok(T2.status().live, 'short drop keeps the LIVE going')
// test mode never counts
test = true; T1.live('5550001', 'miloxor'); await sleep(400); await T1.flush(true); test = false
L = (await db.query(`select test from public.live_sessions where not test is false`)).rows; ok(L.length === 1, 'test mode sessions are marked test')
// corrupted files on disk don't break anything
const H4 = fs.mkdtempSync(path.join(os.tmpdir(), 'llh4-')); fs.writeFileSync(path.join(H4, 'track-queue.json'), '{{{nope'); fs.writeFileSync(path.join(H4, 'install.json'), 'garbage'); fs.writeFileSync(path.join(H4, 'track-session.json'), '[1,2')
let T4; try { T4 = makeTrack({ HOME: H4, VERSION: '3.3.0', isTest: () => false }); T4.event({ type: 'chat' }); T4.state('offline', 'x') } catch (e) { T4 = null }
ok(!!T4 && T4.status().install, 'corrupted local files are replaced, not fatal')
// server completely unreachable: calls never throw

// removed from the dashboard: the Bridge unlinks itself
await db.exec(`update public.devices set revoked_at = now()`)
T1.event({ type: 'like', count: 1 }); T1.live('999', 'miloxor'); await sleep(400); await T1.flush(true)
ok(!T1.status().linked && /removed/.test(T1.status().error), 'a removed computer unlinks itself')
console.log(`passed ${pass}, failed ${fail}, server calls ${calls}`)
srv.close(); process.exit(0)
