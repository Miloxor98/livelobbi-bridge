// Regression tests for QA review 2 (QA-015 to QA-022). Each one failed on the reviewed revision
// (site fdb58df / Bridge 2e8bb14) and passes on the fix. To see them fail on an older revision:
//   LL_MIG=/path/to/old-migration.sql LL_TRACK=/path/to/old-track.mjs node test/qa-review2.mjs
import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto'
import { tally, throws, SITE } from './pg.mjs'
import { makeApi, sleep, until, gate, roomHash } from './api.mjs'
const MIG = process.env.LL_MIG || true
const T = tally('qa-review2'), ok = T.ok
const api = await makeApi({ migration: MIG, port: 8898 }), x = api.x
process.env.LL_SB_URL = api.url; process.env.LL_TRACK_BEAT = '250'; process.env.LL_TRACK_GRACE = '1500'
const { makeTrack } = await import(process.env.LL_TRACK ? path.resolve(process.env.LL_TRACK) : new URL('../track.mjs', import.meta.url).href)
const uid = () => crypto.randomUUID(), MIN = 60000
const ev = (k, o = {}) => ({ id: uid(), t: Date.now(), k, ...o })
const room = () => crypto.randomBytes(16).toString('hex')
const A = await api.acct('acct.a'), B = await api.acct('acct.b')
const link = async (who, install = uid()) => { const code = await api.code(who); await x.as(x.user, 'anon'); const P = await x.rpc(x.user, 'bridge_pair', { p_code: code, p_install: install, p_name: 'pc', p_platform: 'darwin', p_version: 't' }); await api.backdate(); return { ...P, install } }
const sync = async (P, evs, now = Date.now()) => { await x.as(x.user, 'anon'); return x.rpc(x.user, 'bridge_sync', now === null ? { p_device: P.device_id, p_secret: P.secret, p_events: evs } : { p_device: P.device_id, p_secret: P.secret, p_events: evs, p_now: now }) }
const tryq = async (s, p) => { try { return await x.q(s, p) } catch (e) { return [{ err: e.message }] } }
const coins = async who => +(await x.q(`select coalesce(sum(coins), 0) c from public.live_sessions where profile_id = $1`, [who]))[0].c

// ================= QA-017 totals when computers hand off inside one minute =================
{
  const D1 = await link(A), D2 = await link(A)
  const m0 = Math.floor(Date.now() / MIN) * MIN - 10 * MIN   // a whole minute, ten minutes ago
  let rh = room()   // desktop until :15, laptop from :30 to :50, all inside the same minute
  await sync(D1, [ev('sess_start', { room: rh, s: m0 - 5 * MIN, t: m0 - 5 * MIN }), ev('sess_beat', { room: rh, s: m0 - 5 * MIN, t: m0 - 50000, n: { gifts: 400 } }), ev('sess_end', { room: rh, s: m0 - 5 * MIN, t: m0 + 15000, n: { gifts: 500 }, d: 'disconnected' })])
  await sync(D2, [ev('sess_start', { room: rh, s: m0 + 30000, t: m0 + 30000 }), ev('sess_end', { room: rh, s: m0 + 30000, t: m0 + 50000, n: { gifts: 300 }, d: 'stream-end' })])
  let S = await api.sess(A, rh); ok(+S.gifts === 800, `QA-017 handoff inside one minute adds up (gifts ${S.gifts}, expected 800)`)
  rh = room()       // one computer, the Bridge restarted inside the same minute: two counter runs
  await sync(D1, [ev('sess_beat', { room: rh, s: m0 - MIN, t: m0 + 10000, n: { gifts: 400 } }), ev('sess_beat', { room: rh, s: m0 + 20000, t: m0 + 45000, n: { gifts: 150 } })])
  S = await api.sess(A, rh); ok(+S.gifts === 550, `QA-017 two runs on one computer inside one minute add up (gifts ${S.gifts}, expected 550)`)
  rh = room()       // two computers watching at once, heartbeats 30 seconds apart: counted once
  for (const m of [0, 1, 2]) {
    await sync(D1, [ev('sess_beat', { room: rh, s: m0 - MIN + 10000, t: m0 + m * MIN + 10000, n: { gifts: (m + 1) * 100 } })])
    await sync(D2, [ev('sess_beat', { room: rh, s: m0 - MIN + 40000, t: m0 + m * MIN + 40000, n: { gifts: (m + 1) * 95 } })])
  }
  S = await api.sess(A, rh); // the first computer saw 300 up to its last report; the second watched 30 seconds longer, half of its last 95
  ok([347, 348].includes(+S.gifts), `QA-017 two computers at once with offset heartbeats count once (gifts ${S.gifts}, expected 300 + 47.5; adding them up would be 585)`)
  rh = room()       // the same, arriving in the opposite order (laptop's batch first)
  const b1 = [0, 1, 2].map(m => ev('sess_beat', { room: rh, s: m0 - MIN + 10000, t: m0 + m * MIN + 10000, n: { gifts: (m + 1) * 100 } }))
  const b2 = [0, 1, 2].map(m => ev('sess_beat', { room: rh, s: m0 - MIN + 40000, t: m0 + m * MIN + 40000, n: { gifts: (m + 1) * 95 } }))
  await sync(D2, b2.reverse()); await sync(D1, b1.reverse())
  S = await api.sess(A, rh); ok([347, 348].includes(+S.gifts), `QA-017 same result when the batches arrive late and backwards (gifts ${S.gifts})`)
  rh = room()       // one burst of 100 gifts while two computers watch with heartbeats 30 seconds apart: each reports it in a different minute
  await sync(D1, [ev('sess_beat', { room: rh, s: m0 - 3 * MIN + 10000, t: m0 - 50000, n: { gifts: 0 } }), ev('sess_beat', { room: rh, s: m0 - 3 * MIN + 10000, t: m0 + 10000, n: { gifts: 0 } }), ev('sess_beat', { room: rh, s: m0 - 3 * MIN + 10000, t: m0 + 70000, n: { gifts: 100 } }), ev('sess_beat', { room: rh, s: m0 - 3 * MIN + 10000, t: m0 + 130000, n: { gifts: 100 } })])
  await sync(D2, [ev('sess_beat', { room: rh, s: m0 - 3 * MIN + 40000, t: m0 - 20000, n: { gifts: 0 } }), ev('sess_beat', { room: rh, s: m0 - 3 * MIN + 40000, t: m0 + 40000, n: { gifts: 100 } }), ev('sess_beat', { room: rh, s: m0 - 3 * MIN + 40000, t: m0 + 100000, n: { gifts: 100 } })])
  S = await api.sess(A, rh); ok(+S.gifts === 100, `QA-022 a burst seen by two computers in different minutes is counted once (gifts ${S.gifts}, expected 100)`)
  rh = room()       // handoff across a minute boundary
  await sync(D1, [ev('sess_end', { room: rh, s: m0 - 5 * MIN, t: m0 + 15000, n: { gifts: 500 }, d: 'disconnected' })])
  await sync(D2, [ev('sess_beat', { room: rh, s: m0 + 30000, t: m0 + MIN + 30000, n: { gifts: 300 } })])
  S = await api.sess(A, rh); ok(+S.gifts === 800, `QA-017 handoff across a minute boundary adds up (gifts ${S.gifts})`)
  rh = room()       // documented approximation: a partial overlap lands between "counted once" and "added up"
  await sync(D1, [ev('sess_beat', { room: rh, s: m0 - 30000, t: m0 + 30000, n: { gifts: 60 } })])
  await sync(D2, [ev('sess_beat', { room: rh, s: m0, t: m0 + 55000, n: { gifts: 50 } })])
  S = await api.sess(A, rh); ok(+S.gifts >= 60 && +S.gifts <= 110, `QA-017 partial overlap stays between max and sum (gifts ${S.gifts}, true value somewhere in 60..110)`)
}

// ================= QA-018 the end of a LIVE, in every arrival order =================
{
  const D = await link(A), t0 = Date.now() - 20 * MIN
  const perms = a => a.length < 2 ? [a] : a.flatMap((v, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [v, ...p]))
  const mk = rh => ({ s: ev('sess_start', { room: rh, s: t0, t: t0 }), b1: ev('sess_beat', { room: rh, s: t0, t: t0 + MIN, n: { likes: 5 } }), e1: ev('sess_end', { room: rh, s: t0, t: t0 + 2 * MIN, d: 'disconnected', n: { likes: 6 } }),
    b2: ev('sess_beat', { room: rh, s: t0, t: t0 + 4 * MIN, n: { likes: 9 } }), e2: ev('sess_end', { room: rh, s: t0, t: t0 + 6 * MIN, d: 'stream-end', n: { likes: 11 } }) })
  let badOpen = [], badClosed = []
  for (const p of perms(['s', 'b1', 'e1', 'b2'])) {      // the LIVE dropped and came back: it must end up open, whatever arrives last
    const rh = room(), E = mk(rh); for (const k of p) await sync(D, [E[k]])
    const S = await api.sess(A, rh); if (S.ended_at !== null || +S.likes !== 9) badOpen.push(p.join('>'))
    await x.q(`delete from public.live_sessions where room_hash = $1`, [rh]); await x.q(`update public.devices set syncs = 0`)   // stay under the test-irrelevant daily LIVE and per-minute sync limits
  }
  ok(badOpen.length === 0, `QA-018 drop then resume ends up open in all 24 arrival orders (wrong in ${badOpen.length}: ${badOpen.slice(0, 3).join('  ')})`)
  for (const p of perms(['s', 'b1', 'e1', 'b2', 'e2'])) { // ... and then really ended: closed at the real end, whatever arrives last
    const rh = room(), E = mk(rh); for (const k of p) await sync(D, [E[k]])
    const S = await api.sess(A, rh); if (!S.ended_at || Math.abs(new Date(S.ended_at) - (t0 + 6 * MIN)) > 1000 || S.closed_by !== 'stream-end' || +S.likes !== 11) badClosed.push(p.join('>'))
    await x.q(`delete from public.live_sessions where room_hash = $1`, [rh]); await x.q(`update public.devices set syncs = 0`)
  }
  ok(badClosed.length === 0, `QA-018 drop, resume, real end: closed at the real end in all 120 arrival orders (wrong in ${badClosed.length}: ${badClosed.slice(0, 3).join('  ')})`)
  const rh = room(); await sync(D, [ev('sess_beat', { room: rh, s: t0, t: t0 + MIN })])
  await x.q(`update public.live_sessions set last_at = now() - interval '7 hours', srv_last = null where room_hash = $1`, [rh]); await x.q(`select public.ll_retention()`)
  let S = await api.sess(A, rh); ok(S.closed_by === 'timeout', 'QA-018 an abandoned LIVE is still closed by the cleanup')
  await sync(D, [ev('sess_beat', { room: rh, s: t0, t: Date.now() - 1000 })])
  S = await api.sess(A, rh); ok(S.ended_at === null, 'QA-018 and reopens if a newer heartbeat turns up')
}

// ================= QA-019 what counts as activity =================
{
  const C = await api.acct('acct.daily'), D = await link(C), rh = room(), now = Date.now()
  await sync(D, [ev('start', { test: true }), ev('conn_ok', { test: true }), ev('sess_start', { room: rh, s: now, test: true }), ev('sess_beat', { room: rh, s: now, test: true, n: { gifts: 5 } })])
  let r = (await tryq(`select * from public.app_daily where profile_id = $1`, [C]))
  ok(r.length === 1 && !r[0].err && r[0].test_events === 4 && r[0].opens === 0 && r[0].conn_ok === 0 && r[0].live_events === 0 && r[0].live_beats === 0, 'QA-019 Test mode activity is counted only as test activity: ' + JSON.stringify(r[0]))
  await sync(D, [ev('start'), ev('conn_ok'), ev('conn_fail', { d: 'not-live' })])
  r = (await tryq(`select * from public.app_daily where profile_id = $1`, [C]))
  ok(r[0] && r[0].opens === 1 && r[0].conn_ok === 1 && r[0].conn_fail === 1 && r[0].live_events === 0 && r[0].live_beats === 0, 'QA-019 opening the Bridge and connecting are counted, and are not LIVE activity')
  await sync(D, [ev('sess_start', { room: rh, s: now }), ev('sess_beat', { room: rh, s: now, n: { gifts: 1 }, tools: ['hangon', 'songs'] }), ev('sess_beat', { room: rh, s: now, n: { gifts: 2 }, tools: ['songs', 'tts'] })])
  r = (await tryq(`select * from public.app_daily where profile_id = $1`, [C]))
  ok(r[0] && r[0].live_events === 3 && r[0].live_beats === 2 && r[0].test_events === 4 && (r[0].tools || []).sort().join() === 'hangon,songs,tts', 'QA-019 real LIVE activity and tools used are counted separately: ' + JSON.stringify(r[0]))
  const act = await tryq(`select public.ll_active_streamers(current_date - 1, current_date + 1) n`)
  const E = await api.acct('acct.testonly'), DE = await link(E)
  await sync(DE, [ev('start'), ev('conn_ok'), ev('sess_beat', { room: room(), s: now, test: true })])
  const act2 = await tryq(`select public.ll_active_streamers(current_date - 1, current_date + 1) n`)
  ok(!act[0].err && act2[0].n === act[0].n, `QA-019 an account that only opened the Bridge and used Test mode is not an active streamer (${act[0].n} -> ${act2[0].n})`)
}

// ================= QA-020 (new) a pairing call must not unlink someone else's computer =================
{
  const V = await api.acct('victim'), X = await api.acct('attacker')
  const PV = await link(V)
  await link(X, PV.install)   // the attacker links their own account but names the victim's install id
  ok((await x.q(`select revoked_at from public.devices where id = $1`, [PV.device_id]))[0].revoked_at === null, 'QA-020 linking with someone else\'s install id does not remove their computer')
  ok((await sync(PV, [ev('conn_ok')])).ok === true, 'QA-020 the victim keeps syncing')
  const again = await link(V, PV.install)
  ok((await x.q(`select revoked_at from public.devices where id = $1`, [PV.device_id]))[0].revoked_at !== null && again.ok, 'the same computer linking to the same account again still replaces its own old key')
}

// ================= QA-021 (new) counters from before a computer was linked never count =================
{
  const N = await api.acct('newowner'), now = Date.now(), rh = room()
  const code = await api.code(N); await x.as(x.user, 'anon')
  const P = await x.rpc(x.user, 'bridge_pair', { p_code: code, p_install: uid(), p_name: 'pc', p_platform: 'win32', p_version: '3.3.0' })   // linked just now
  await sleep(20)   // the link and the first reading are not in the same millisecond
  // an older Bridge keeps one running total across accounts: this LIVE started 30 minutes before the link and already has 1200 coins
  await sync(P, [ev('sess_beat', { room: rh, s: now - 30 * MIN, n: { coins: 1200, gifts: 40, peak: 300 } })], null)
  await sync(P, [ev('sess_beat', { room: rh, s: now - 30 * MIN, n: { coins: 1207, gifts: 41, peak: 300 } })], null)
  const S = await api.sess(N, rh)
  ok(S && +S.coins === 7 && +S.gifts === 1 && +S.peak_viewers === 0, `QA-021 a counter run that began before the link starts from its first reading (coins ${S?.coins}, expected 7)`)
  ok(S && new Date(S.started_at) >= new Date(Date.now() - 60000), 'QA-021 and the LIVE does not start before the link for this account')
  const r = await sync(P, [ev('conn_ok', { t: Date.now() - 90000 })])
  ok(r.rejected?.[0]?.code === 'before_link', 'QA-021 with the Bridge clock known, events from before the link are refused to the second')
}

// ================= older Bridges: a temporary failure must not be answered with "ok" =================
{
  const D = await link(A), rh = room(), s = Date.now() - 5 * MIN
  await sync(D, [ev('sess_start', { room: rh, s, t: s })], null)
  const lk = await x.locker(); await lk.query('begin'); await lk.query(`select 1 from public.live_sessions where room_hash = $1 for update`, [rh])
  const slow = await x.api(); await x.as(slow, 'anon'); await slow.query(`set lock_timeout = '300ms'`)
  const beat = ev('sess_beat', { room: rh, s, n: { likes: 7 } })
  const r = await x.rpc(slow, 'bridge_sync', { p_device: D.device_id, p_secret: D.secret, p_events: [ev('conn_ok'), beat] })
  ok(r.ok === false && r.error === 'retry', 'Bridge 3.3.0 (no per-event answers): a temporary failure fails the batch so it is kept and re-sent: ' + JSON.stringify(r).slice(0, 80))
  await lk.query('rollback')
  const r2 = await x.rpc(slow, 'bridge_sync', { p_device: D.device_id, p_secret: D.secret, p_events: [beat] })
  ok(r2.ok === true && +(await api.sess(A, rh)).likes === 7, 'and the re-sent batch is stored once')
}

// ================= limits found while reviewing nearby code =================
{
  const L = await api.acct('limits2'); let last
  for (let i = 0; i < 21; i++) { last = await link(L); await x.q(`delete from public.pair_codes`) }
  ok(last.ok === false && last.error === 'limit' && (await x.q(`select count(*)::int n from public.devices where profile_id = $1 and revoked_at is null`, [L]))[0].n === 20, 'at most 20 computers linked to one account')
  const D = await link(A), rh = room(), now = Date.now(); let rej = 0
  for (let b = 0; b < 2; b++) { const r = await sync(D, Array.from({ length: 60 }, (_, i) => ev('sess_beat', { room: rh, s: now - 1000 * (b * 60 + i + 1), n: { gifts: 1 } }))); rej += r.rejected.filter(j => j.code === 'quota').length }
  ok(rej === 20 && (await x.q(`select count(*)::int n from public.live_session_runs r join public.live_sessions s on s.id = r.session_id where s.room_hash = $1`, [rh]))[0].n === 100, `one computer cannot create unlimited counter runs in a LIVE (${rej} of 120 refused)`)
}

// ================= TikTok @ format =================
{
  const U = await api.acct('fmt'); await x.as(x.user, 'authenticated', U)
  for (const bad of ['two words', 'x'.repeat(40), 'emoji\u{1F600}', 'a<script>']) ok(!!(await throws(x.q(`update public.profiles set tiktok = $1 where id = $2`, [bad, U], x.user))), `@ format: ${JSON.stringify(bad.slice(0, 12))} is refused by the database`)
  ok(!(await throws(x.q(`update public.profiles set tiktok = $1 where id = $2`, ['Good.name_1', U], x.user))), '@ format: a normal @ is accepted')
}

// ================= QA-015 / QA-016 the Bridge while accounts change =================
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'llq-'))
const mkT = H => makeTrack({ HOME: H, VERSION: 'test', isTest: () => false })
const stop = t => { try { t.stop && t.stop() } catch {} }
const gift = (t, c) => t.event({ type: 'gift', count: 1, coins: c })
{
  // QA-015a: a sync for account A is still on its way when the computer is linked to B; A's key is revoked before it lands
  const A1 = await api.acct('q15.a'), B1 = await api.acct('q15.b'), H = home(), Tk = mkT(H)
  let r = await Tk.link(await api.code(A1)); await api.backdate()
  Tk.state('live'); Tk.live('100001', 'q15.a'); gift(Tk, 100); await until(async () => await coins(A1) === 100)
  const g = gate(); let held = 0
  api.before = async (fn, body) => { if (fn === 'bridge_sync' && !held) { held = 1; await g.wait } }
  gift(Tk, 50); await until(() => held, 3000)
  api.before = null
  r = await Tk.link(await api.code(B1)); await api.backdate()
  await until(async () => (await x.q(`select count(*)::int n from public.devices where profile_id = $1 and revoked_at is null`, [A1]))[0].n === 0, 2000)
  g.open(); await sleep(600)
  ok(r.ok && Tk.status().linked && Tk.status().handle === 'q15.b', `QA-015 a late "revoked" answer for the old account does not unlink the new one (linked ${Tk.status().linked}, as ${Tk.status().handle})`)
  gift(Tk, 7)
  const got = await until(async () => await coins(B1) === 7, 3000)
  ok(got, `QA-015 the new account's events flow straight away after the switch (B coins ${await coins(B1)}, expected 7)`)
  ok(await coins(A1) <= 150 && await coins(B1) === 7, `QA-015 nothing crosses over (A ${await coins(A1)}, B ${await coins(B1)})`)
  // QA-015b: a successful answer for A arrives after the switch to another account
  const C1 = await api.acct('q15.c'), g2 = gate(); held = 0
  api.after = async (fn, body, v) => { if (fn === 'bridge_sync' && !held) { held = 1; await g2.wait } }
  gift(Tk, 1); await until(() => held, 3000); api.after = null
  r = await Tk.link(await api.code(C1)); await api.backdate(); g2.open(); await sleep(600)
  const saved = (() => { try { return JSON.parse(fs.readFileSync(path.join(H, 'device.json'), 'utf8')) } catch { return {} } })()
  ok(Tk.status().handle === 'q15.c' && saved.handle === 'q15.c', `QA-015 a late "ok" answer for the old account does not relabel the new one (shows ${Tk.status().handle}, saved ${saved.handle})`)
  // QA-015c: an error for the old account must not put the new account into a long wait
  // (the held call itself is the one that fails. Until 2026-12-14, found while fixing QA-160, the test failed whatever
  // bridge_sync came next, which was the new account's first one: it then waited 20 seconds, and the test passed only when
  // the Bridge's one-off start-up send happened to land in the 3 seconds after the switch, so a slower computer failed it)
  const D1 = await api.acct('q15.d'), g3 = gate(); held = 0; let failed = ''
  api.before = async (fn, body) => { if (fn === 'bridge_sync' && !held) { held = 1; await g3.wait; failed = body.p_device; return 'down' } }
  gift(Tk, 1); await until(() => held, 3000); api.before = null
  r = await Tk.link(await api.code(D1)); await api.backdate(); g3.open(); await until(() => failed, 2000)
  const dDev = (await x.q(`select id from public.devices where profile_id = $1 and revoked_at is null`, [D1]))[0]?.id
  ok(failed && failed !== dDev, 'QA-015 the late error is the answer to the old account\'s call (not to the new account\'s first send)')
  gift(Tk, 9)
  ok(await until(async () => await coins(D1) === 9, 3000), `QA-015 a late error for the old account does not delay the new one (D coins ${await coins(D1)}, expected 9)`)
  // two links racing
  const E1 = await api.acct('q15.e'), F1 = await api.acct('q15.f')
  const [c1, c2] = [await api.code(E1), await api.code(F1)]
  await Promise.all([Tk.link(c1), Tk.link(c2)]); await api.backdate(); await sleep(400)
  gift(Tk, 3); await sleep(900)
  const who = Tk.status().handle, owner = who === 'q15.e' ? E1 : F1
  ok(Tk.status().linked && await coins(owner) === 3 && await coins(owner === E1 ? F1 : E1) === 0, `QA-015 two links at the same moment settle on one account that works (${who}, coins ${await coins(owner)})`)
  stop(Tk)
}
{
  // QA-016: A is LIVE, unlinks, B links, same LIVE
  const A2 = await api.acct('q16.a'), B2 = await api.acct('q16.b'), H = home(), Tk = mkT(H)
  await Tk.link(await api.code(A2)); await api.backdate()
  Tk.state('live'); Tk.live('200002', 'q16.a'); gift(Tk, 500); await until(async () => await coins(A2) === 500)
  await Tk.unlink(); gift(Tk, 40); await sleep(400)
  ok(Tk._q().length === 0, `QA-016 nothing is queued while no account is linked (${Tk._q().length} waiting)`)
  await Tk.link(await api.code(B2)); await sleep(300); gift(Tk, 7)
  await until(async () => await coins(B2) >= 7, 3000); await sleep(500)
  ok(await coins(B2) === 7, `QA-016 unlink then link another account in the same LIVE: B starts from zero (B coins ${await coins(B2)}, expected 7)`)
  ok(await coins(A2) === 500, `QA-016 and A keeps exactly what it had (A coins ${await coins(A2)})`)
  stop(Tk)
  // the same across a restart: A streams, unlinks, the app is closed and reopened, B links during the same LIVE
  const A3 = await api.acct('q16.c'), B3 = await api.acct('q16.d'), H2 = home(); let T2 = mkT(H2)
  await T2.link(await api.code(A3)); await api.backdate()
  T2.state('live'); T2.live('300003', 'q16.c'); gift(T2, 500); await until(async () => await coins(A3) === 500)
  await T2.unlink(); await sleep(400); stop(T2)
  T2 = mkT(H2); T2.state('live'); T2.live('300003', 'q16.c')
  await T2.link(await api.code(B3)); await sleep(300); gift(T2, 7)
  await until(async () => await coins(B3) >= 7, 3000); await sleep(500)
  ok(await coins(B3) === 7, `QA-016 the same after closing and reopening the app (B coins ${await coins(B3)}, expected 7)`)
  stop(T2)
  // restart while still linked to A, then relink to B after the restart
  const A4 = await api.acct('q16.e'), B4 = await api.acct('q16.f'), H3 = home(); let T3 = mkT(H3)
  await T3.link(await api.code(A4)); await api.backdate()
  T3.state('live'); T3.live('400004', 'q16.e'); gift(T3, 500); await until(async () => await coins(A4) === 500); await sleep(400); stop(T3)
  T3 = mkT(H3); T3.state('live'); T3.live('400004', 'q16.e'); gift(T3, 20)
  await until(async () => await coins(A4) === 520, 3000)
  ok(await coins(A4) === 520, `restart while linked continues the same count (A coins ${await coins(A4)}, expected 520)`)
  await T3.link(await api.code(B4)); await sleep(300); gift(T3, 7); await until(async () => await coins(B4) >= 7, 3000); await sleep(500)
  ok(await coins(B4) === 7 && await coins(A4) === 520, `then relinking to B starts B from zero (A ${await coins(A4)}, B ${await coins(B4)})`)
  stop(T3)
}
// ================= a staging project that already ran revision 2 can run this revision on top =================
if (!process.env.LL_MIG) {
  const { makeDb } = await import('./pg.mjs'); const { execSync } = await import('child_process')
  const r2 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'llr2-')), 'phase1-r2.sql')
  fs.writeFileSync(r2, execSync('git show fdb58df:supabase/migrations/2026-12-phase1.sql', { cwd: SITE }))
  const y = await makeDb({ migration: r2 })
  const U = uid(); await y.q(`insert into auth.users (id) values ($1)`, [U]); await y.q(`insert into public.profiles (id, tiktok) values ($1, 'up.grade')`, [U])
  await y.as(y.user, 'authenticated', U); const code = (await y.rpc(y.user, 'create_pair_code', {})).code
  await y.as(y.user, 'anon'); const P = await y.rpc(y.user, 'bridge_pair', { p_code: code, p_install: uid(), p_name: 'pc', p_platform: 'darwin', p_version: 't' })
  const rh = room(), s0 = Date.now() - 2 * MIN
  const send = evs => y.rpc(y.user, 'bridge_sync', { p_device: P.device_id, p_secret: P.secret, p_events: evs, p_now: Date.now() })
  await send([ev('sess_start', { room: rh, s: s0, t: s0 }), ev('sess_beat', { room: rh, s: s0, t: s0 + 30000, n: { gifts: 40 } })])
  await y.q(`insert into public.entitlements (profile_id, kind) values ($1, 'premium_lifetime')`, [U])
  const e = await throws(y.run(SITE + 'supabase/migrations/2026-12-phase1.sql'))
  ok(!e, 'upgrade: revision 3 runs on top of revision 2' + (e ? ': ' + e.message : ''))
  await y.q(`update public.devices set created_at = now() - interval '1 hour'`)
  const r = await send([ev('sess_beat', { room: rh, s: s0, t: s0 + 90000, n: { gifts: 55 } })])
  const S = (await y.q(`select gifts from public.live_sessions where room_hash = $1`, [rh]))[0]
  ok(r.ok && r.acked.length === 1 && +S.gifts === 55, `upgrade: a LIVE that was open during the upgrade keeps counting correctly (gifts ${S?.gifts}, expected 55)`)
  ok((await y.rpc(y.user, 'has_premium', { handle: 'up.grade' })) === true, 'upgrade: memberships are untouched')
  await y.close()
}
const { fail } = T.done(); await api.close().catch(() => {}); process.exit(fail ? 1 : 0)
