// Browser QA (local): likes into Tug of War, end to end, through a real Bridge and the real overlay.
//   - 100, 500, 1,000 and 10,000 taps from many players at once, in TikTok-sized groups (1 to 15 taps each)
//   - every tap from a player during the round scores exactly taps x the configured points per tap
//   - taps before the round, in the 3-2-1, after the end, from viewers not on a team, and with no viewer name never score,
//     and the overlay's like check says why for each
//   - the cloud relay's bundle form (by + others) scores the same as single messages, and its unnamed others go nowhere
//   - the overlay's connection to the Bridge drops and comes back: counting carries on
//   - the team-only like check on the Bridge (/api/likes/diag) answers the founder and is closed to anyone else
// Run under the port lock: flock /tmp/ll-8787.lock node test/browser-likes.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, probe, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-likes'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8972 }), site = startSite({ port: 8971, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', 'miloxor', 'free')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor', env: { LL_ACCESS_TTL: '4000', LL_FEATURE_TICK: '300' } })
ok(br.up, 'local: the Bridge starts')
const J = async (p, body) => { const r = await fetch(B + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify(body) } : {}); return { status: r.status, j: await r.json().catch(() => null) } }
const browser = await launch(chromium), ctx = await localContext(browser, { viewport: { width: 1000, height: 760 } }), P = await probe(ctx, S)
const PTS = 2   // points per tap, set on purpose to something other than 1
let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
try {
  // the like check is the team's: closed until the computer is linked to the founder account
  ok((await J('/api/likes/diag')).status === 404, 'local: the like check is closed for an account without the diagnostics')
  await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  ok((await J('/api/account/link', { code })).j?.ok !== false, 'local: the computer is linked to the founder account')
  ok(await until(async () => (await J('/api/state')).j?.features?.diag === true, 15000, 400), 'local: founder: the diagnostics feature turns on')
  const d = await J('/api/likes/diag'); ok(d.status === 200 && d.j && 'namedShare' in d.j && 'fields' in d.j && 'relayWaiting' in d.j, 'local: founder: the like check answers with the ledger (named share, fields TikTok sent, relay waiting)')

  const pg = await ctx.newPage(), errs = []; pg.on('pageerror', e => errs.push(String(e).slice(0, 200)))
  await pg.goto(`${B}/play/tug/?u=miloxor`); await sleep(2500)
  const state = async () => { const m = await P.mark(); await P.send({ type: 'tughello' }); const f = await P.wait(f => f.type === 'tugstate', 4000, m); return f && f.state }
  const opt = async (k, v) => { await P.send({ type: 'tug', cmd: 'opt', k, v }); await sleep(150) }
  await opt('goal', 1e12); await opt('cap', 0); await opt('time', 0); await opt('ways', { tap: { on: true, pts: PTS } })
  const st0 = await state(); ok(st0 && st0.phase === 'join' && st0.likeCheck, 'local: the overlay is open, in the joining phase, and reports its like check')

  async function round({ players, taps, label, bundles = false, extras = true }) {
    await P.send({ type: 'tug', cmd: 'newGame' }); await sleep(400)
    for (let i = 0; i < players; i++) await P.send({ type: 'chat', user: { id: 'p' + i, handle: 'player' + i, name: 'Player ' + i }, text: 'join', mid: label + 'j' + i })
    // a viewer tapping before the round starts (not counted)
    if (extras) await P.send({ type: 'like', user: { id: 'p0', name: 'Player 0' }, count: 7, total: 1000 })
    await P.send({ type: 'tug', cmd: 'start' }); await sleep(300)
    if (extras) await P.send({ type: 'like', user: { id: 'p1', name: 'Player 1' }, count: 4, total: 1004 })   // during the 3, 2, 1
    await until(async () => (await state())?.phase === 'pull', 6000, 300)
    let sent = 0, total = 2000; const want = {}, outsider = { n: 0 }, unnamed = { n: 0 }
    const t0 = Date.now()
    if (!bundles) {
      while (sent < taps) {
        const i = Math.floor(rnd() * players), n = Math.min(taps - sent, 1 + Math.floor(rnd() * 15)); sent += n; total += n
        want['p' + i] = (want['p' + i] || 0) + n
        await P.send({ type: 'like', user: { id: 'p' + i, handle: 'player' + i, name: 'Player ' + i }, count: n, total })
      }
      if (extras) { await P.send({ type: 'like', user: { id: 'outsider', name: 'Outsider' }, count: 9, total: total += 9 }); outsider.n = 9
        await P.send({ type: 'like', user: {}, count: 5, total: total += 5 }); unnamed.n = 5 }
    } else {
      // what the cloud relay delivers: bundles of up to 500 named viewers plus unnamed others
      while (sent < taps) {
        const by = {}; let bc = 0
        for (let k = 0; k < 60 && sent < taps; k++) { const i = Math.floor(rnd() * players), n = Math.min(taps - sent, 1 + Math.floor(rnd() * 15)); sent += n; bc += n; want['p' + i] = (want['p' + i] || 0) + n; (by['p' + i] = by['p' + i] || { id: 'p' + i, name: 'Player ' + i, count: 0 }).count += n }
        total += bc + 6; unnamed.n += 6
        await P.send({ type: 'like', user: Object.values(by)[0], count: bc + 6, total, by: Object.values(by), others: { viewers: 2, count: 6 } })
      }
    }
    const sendMs = Date.now() - t0
    const expect = Object.values(want).reduce((a, b) => a + b, 0) * PTS
    await until(async () => { const s = await state(); return s && s.likeCheck.points >= expect }, 15000, 400)
    const s = await state(), L = s.likeCheck
    const pulls = [...s.top.a, ...s.top.b].reduce((a, p) => a + p.pull, 0)   // the top five of each team
    // every player's score, read from the overlay itself
    const all = await pg.evaluate(() => { const r = {}; for (const t of ['a', 'b']) for (const [id, p] of Object.entries(S.teams[t])) r[id] = p.pull; return r })
    const exact = Object.entries(want).every(([id, n]) => all[id] === n * PTS) && Object.keys(all).every(id => (all[id] || 0) === (want[id] || 0) * PTS)
    ok(exact, `${label}: every player scored exactly their taps x ${PTS} (${Object.keys(want).length} players tapping, ${taps} taps)`)
    ok(L.eligible === taps && L.points === expect, `${label}: the like check counts ${taps} player taps in the round and ${expect} points given (got ${L.eligible} and ${L.points})`)
    if (extras) ok(L.ignored.beforePull === 0 && L.ignored.countdown === 4 && L.ignored.notOnTeam === outsider.n && L.ignored.noName === unnamed.n, `${label}: taps in the 3-2-1, from a viewer not on a team and with no name are not counted, each with its reason`)
    if (bundles) ok(L.ignored.unnamedInBundle === unnamed.n && Object.keys(all).every(id => id.startsWith('p')), `${label}: unnamed taps in relay bundles (${unnamed.n}) are counted as unnamed and given to no one`)
    ok(pulls <= expect, `${label}: the shown top pullers add up to no more than what was given`)
    console.log(`  note: ${label}: ${taps} taps sent in ${sendMs} ms, scored within the wait`)
    return { s, want, total }
  }
  await round({ players: 6, taps: 100, label: '100 taps' })
  await round({ players: 20, taps: 500, label: '500 taps' })
  await round({ players: 40, taps: 1000, label: '1,000 taps' })
  const big = await round({ players: 120, taps: 10000, label: '10,000 taps', extras: false })
  await round({ players: 120, taps: 10000, label: '10,000 taps in relay bundles', bundles: true, extras: false })

  // after the end of a round: taps are not counted
  { await P.send({ type: 'tug', cmd: 'stop' }); await sleep(500); const before = (await state()).likeCheck
    await P.send({ type: 'like', user: { id: 'p1', name: 'Player 1' }, count: 11, total: big.total + 99999 }); await sleep(500)
    const after = (await state()).likeCheck; ok(after.ignored.afterEnd - before.ignored.afterEnd === 11 && after.points === before.points, 'after the round ends, taps are not counted (reason: after the round ended)') }

  // the overlay's connection drops and comes back
  { await P.send({ type: 'tug', cmd: 'newGame' }); await sleep(300)
    for (let i = 0; i < 3; i++) await P.send({ type: 'chat', user: { id: 'r' + i, name: 'R' + i }, text: 'join', mid: 'rj' + i })
    await P.send({ type: 'tug', cmd: 'start' }); await until(async () => (await state())?.phase === 'pull', 6000, 300)
    await P.send({ type: 'like', user: { id: 'r0', name: 'R0' }, count: 10, total: 5010 })
    await pg.evaluate(() => { try { window.ws && window.ws.close() } catch {} }); await sleep(3500)
    await P.send({ type: 'like', user: { id: 'r1', name: 'R1' }, count: 15, total: 5025 }); await sleep(800)
    const s = await state(), all = await pg.evaluate(() => ({ r0: (S.teams.a.r0 || S.teams.b.r0 || {}).pull, r1: (S.teams.a.r1 || S.teams.b.r1 || {}).pull }))
    ok(s && all.r0 === 10 * PTS && all.r1 === 15 * PTS, 'after the overlay reconnects to the Bridge, taps count again and the earlier ones are kept (' + JSON.stringify(all) + ')') }

  // a player who joined by chat with their numeric id, whose like messages carry only their @
  { await P.send({ type: 'tug', cmd: 'newGame' }); await sleep(300)
    await P.send({ type: 'chat', user: { id: '7001', handle: 'Sunny.B', name: 'Sunny' }, text: 'join', mid: 'hj1' }); await P.send({ type: 'chat', user: { id: '7002', handle: 'kay', name: 'Kay' }, text: 'join', mid: 'hj2' })
    await P.send({ type: 'tug', cmd: 'start' }); await until(async () => (await state())?.phase === 'pull', 6000, 300)
    await P.send({ type: 'like', user: { id: '', handle: 'sunny.b', name: 'Sunny' }, count: 12, total: 9012 }); await sleep(700)
    const v = await pg.evaluate(() => (S.teams.a['7001'] || S.teams.b['7001'] || {}).pull)
    ok(v === 12 * PTS, 'a player found by their @ when a like message has no numeric id (scored ' + v + ')') }

  ok(!errs.length, 'local: no script errors in the overlay through 22,000 taps' + (errs.length ? ': ' + errs[0] : ''))
  // Stream Overlays' like goal follows TikTok's room total: viewers TikTok never named still count, nobody is credited for them
  { const ov = await ctx.newPage(); await ov.goto(`${B}/play/overlays/?u=miloxor`); await sleep(2500)
    await ov.evaluate(() => { S.likes = 0; S.likeSum = 0; S.likeGain = 0; delete S.likeBase })
    let total = 120000, first = 0, last = 0; for (let i = 0; i < 200; i++) { total += 25; if (i % 5 === 0) { first = first || total; last = total; await P.send({ type: 'like', user: { id: 'o' + (i % 30), name: 'O' + i }, count: 5, total }) } }   // 25 taps a moment; TikTok sent one message in five, naming 5 taps
    await P.send({ type: 'like', user: { id: 'late', name: 'Late' }, count: 5, total: total - 400 }); await sleep(1200)
    const v = await ov.evaluate(() => S.likes)
    ok(v === last - first + 5, 'local: Stream Overlays counts every tap from the room total (' + (last - first + 5) + ' since its first tap), not just the 205 TikTok named, and a late message is not counted twice (got ' + v + ')')
    await ov.close() }

  // Overlay FX 'every N likes' fires on the room total: once per step crossed, never early from a late message
  { const fx = await ctx.newPage(); await fx.goto(`${B}/play/fx/?u=miloxor`); await sleep(2500)
    await fx.evaluate(() => { window.__fired = []; likeTotal = 0; ITEMS.push({ id: 'likeTest', rules: [{ on: 'likes', every: 1000 }] }); fire = (id, why) => { if (id === 'likeTest') window.__fired.push(why) } })
    for (const [n, t] of [[5, 990], [5, 1990], [3, 1500], [2, 1999], [4, 1999], [5, 2004], [1, 0]]) await P.send({ type: 'like', user: { id: 'f1', name: 'F' }, count: n, total: t })
    await sleep(900); const r = await fx.evaluate(() => ({ fired: window.__fired.length, total: likeTotal }))
    ok(r.fired === 2 && r.total === 2005, 'local: Overlay FX fires an every-1,000-likes effect twice for a room total of 2,004, then adds a message with no total (' + JSON.stringify(r) + ')')
    await fx.close() }

  // the control page shows the like check to the founder
  if (process.env.LL_SHOT) {   // a busy-room round for the picture: TikTok names about four taps in ten
    await P.send({ type: 'tug', cmd: 'newGame' }); await sleep(300)
    for (let i = 0; i < 8; i++) await P.send({ type: 'chat', user: { id: 's' + i, name: 'Fan ' + i }, text: 'join', mid: 'sj' + i })
    await P.send({ type: 'tug', cmd: 'start' }); await until(async () => (await state())?.phase === 'pull', 6000, 300)
    let tt = 300000; for (let i = 0; i < 60; i++) { const n = 1 + (i % 12); tt += Math.round(n * 2.5); await P.send({ type: 'like', user: { id: 's' + (i % 8), name: 'Fan ' + (i % 8) }, count: n, total: tt }) }
    await P.send({ type: 'like', user: { id: 'x1', name: 'Lurker' }, count: 6, total: tt += 15 }); await P.send({ type: 'like', user: {}, count: 3, total: tt += 8 }); await sleep(600) }
  { const cp = await ctx.newPage(); await cp.goto(`${B}/play/tug/control.html?u=miloxor`); await sleep(2500)
    ok(await until(async () => cp.evaluate(() => { const b = document.getElementById('likeCheck'); return b && !b.hidden && /Points given for taps/.test(b.innerText) }), 6000, 300), 'local: founder: the control page shows the like check card with its reasons')
    if (process.env.LL_SHOT) { await cp.setViewportSize({ width: 430, height: 900 }); await sleep(400); const cl = cp.getByRole('button', { name: 'Close' }); if (await cl.count()) await cl.first().click().catch(() => {}); await sleep(400); await cp.evaluate(() => document.getElementById('likeCheck').scrollIntoView({ block: 'start' })); await sleep(300); await cp.screenshot({ path: process.env.LL_SHOT }) }
    await cp.close() }
} catch (e) { ok(false, 'local: the suite stopped early: ' + String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')) }
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
