// Release compatibility: the Bridge that is already on people's computers (3.3.0, commit 93e9493) against the revised
// database, and the update from 3.3.0 to the current Bridge on the same computer. Each Bridge runs in its own process.
//   LL_MIG=/path/to/older-migration.sql node test/compat-330.mjs     shows the same checks against an older database revision
import { fileURLToPath } from 'url'
import { spawn, execSync } from 'child_process'
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './pg.mjs'
import { makeApi, sleep, until, roomHash } from './api.mjs'
const T = tally('compat-330'), ok = T.ok
const here = path.dirname(fileURLToPath(import.meta.url))
const OLD = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'll330-')), 'track-330.mjs')
fs.writeFileSync(OLD, execSync('git show 93e9493:track.mjs', { cwd: path.join(here, '..') }))
const NEW = path.join(here, '..', 'track.mjs')
const api = await makeApi({ migration: process.env.LL_MIG || true, port: 8897 }), x = api.x
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'llc-'))
function bridge(track, HOME, beat = 400) {
  const p = spawn(process.execPath, [path.join(here, 'child.mjs'), track, HOME, api.url, track === OLD ? '3.3.0' : '3.4.0'], { env: { ...process.env, LL_TRACK_BEAT: String(beat), LL_TRACK_GRACE: '1500' }, stdio: ['pipe', 'pipe', 'inherit'] })
  let n = 0, buf = ''; const wait = new Map(); let ready; const up = new Promise(r => { ready = r })
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id === 0) ready(); else { wait.get(m.id)?.(m.v); wait.delete(m.id) } } })
  const call = (op, ...args) => new Promise(r => { const id = ++n; wait.set(id, r); p.stdin.write(JSON.stringify({ id, op, args }) + '\n') })
  return { up, call, kill: () => new Promise(r => { p.on('exit', r); p.kill('SIGKILL') }) }
}
const sum = async (who, col = 'coins') => +(await x.q(`select coalesce(sum(${col}), 0) c from public.live_sessions where profile_id = $1`, [who]))[0].c
const gift = (b, c) => b.call('event', { type: 'gift', count: 1, coins: c })

// 1. 3.3.0, the everyday path
{
  const A = await api.acct('old.a'), b = bridge(OLD, home()); await b.up
  const r = await b.call('link', await api.code(A)); await api.backdate()
  await b.call('state', 'live'); await b.call('live', '9100001', 'old.a'); await gift(b, 100)
  ok(r.ok && await until(async () => await sum(A) === 100, 6000), `3.3.0 links and its LIVE counts arrive (coins ${await sum(A)})`)
  ok(await until(async () => (await b.call('status')).queued === 0, 4000), '3.3.0 empties its queue')
  // 2. a temporary database problem while 3.3.0 is sending: it must keep the batch, not lose it
  const lk = await x.locker(); await lk.query('begin'); await lk.query(`select 1 from public.live_sessions where profile_id = $1 for update`, [A])
  api.lockTimeout = 250; await b.call('event', { type: 'like', count: 70 }); await sleep(1500)   // several heartbeats hit the lock
  await lk.query('rollback'); api.lockTimeout = 0
  const got = await until(async () => await sum(A, 'likes') === 70, 45000, 500)   // 3.3.0 waits 20 seconds before it tries again
  ok(got, `3.3.0 loses nothing when the database is briefly busy (likes ${await sum(A, 'likes')}, expected 70)`)
  await b.kill()
}
// 3. 3.3.0 moved from account A to account B during a LIVE (3.3.0 keeps one running total and one queue)
{
  const A = await api.acct('old.b'), B = await api.acct('old.c'), b = bridge(OLD, home()); await b.up
  await b.call('link', await api.code(A)); await api.backdate()
  await b.call('state', 'live'); await b.call('live', '9200002', 'old.b'); await gift(b, 1200)
  await until(async () => await sum(A) === 1200, 6000); await sleep(6000)
  await b.call('link', await api.code(B)); await sleep(800); await gift(b, 7)
  await until(async () => await sum(B) >= 7, 6000); await sleep(1500)
  ok(await sum(B) === 7, `3.3.0 relinked mid-LIVE: the new account gets only what happened after the link (B coins ${await sum(B)}, expected 7)`)
  ok(await sum(A) === 1200, `and the old account keeps exactly its own (A coins ${await sum(A)})`)
  await b.kill()
}
// 4. 3.3.0 that streamed before any account was linked, then links
{
  const A = await api.acct('old.d'), b = bridge(OLD, home()); await b.up
  await b.call('state', 'live'); await b.call('live', '9300003', 'old.d'); await gift(b, 300); await sleep(6000)
  await b.call('link', await api.code(A)); await sleep(800); await gift(b, 7)
  await until(async () => await sum(A) >= 7, 6000); await sleep(1500)
  ok(await sum(A) === 7, `3.3.0: activity from before linking is not credited to the account (coins ${await sum(A)}, expected 7)`)
  await b.kill()
}
// 5. updating 3.3.0 to the current Bridge with unsent events and an open LIVE on disk
{
  const A = await api.acct('old.e'), H = home(); let b = bridge(OLD, H, 2000); await b.up
  await b.call('link', await api.code(A)); await api.backdate()
  await b.call('state', 'live'); await b.call('live', '9400004', 'old.e'); await b.call('event', { type: 'like', count: 200 })
  await until(async () => await sum(A, 'likes') === 200, 8000)
  api.down = true; await b.call('event', { type: 'like', count: 50 }); await sleep(4200)   // offline: a heartbeat with 250 waits on disk
  const onDisk = JSON.parse(fs.readFileSync(path.join(H, 'track-queue.json'), 'utf8')).length
  await b.kill(); api.down = null                                                          // the update: the old app is gone
  b = bridge(NEW, H, 400); await b.up
  await b.call('state', 'live'); await b.call('live', '9400004', 'old.e'); await b.call('event', { type: 'like', count: 7 })
  const got = await until(async () => await sum(A, 'likes') === 257, 8000)
  const st = await b.call('status')
  ok(onDisk > 0 && got, `update 3.3.0 -> 3.4.0: ${onDisk} unsent events and the open LIVE carry over, counted once (likes ${await sum(A, 'likes')}, expected 257)`)
  ok(st.linked && st.handle === 'old.e' && st.lost === 0, 'update: still linked to the same account, nothing given up')
  const dup = (await x.q(`select count(*)::int n, count(distinct id)::int d from public.app_events where profile_id = $1`, [A]))[0]; ok(dup.n === dup.d, 'update: no event stored twice')
  ok((await x.q(`select count(*)::int n from public.live_session_runs r join public.live_sessions s on s.id = r.session_id where s.profile_id = $1`, [A]))[0].n === 1, 'update: the LIVE continues as the same counter run')
  await b.kill()
}
const { fail } = T.done(); await api.close().catch(() => {}); process.exit(fail ? 1 : 0)
