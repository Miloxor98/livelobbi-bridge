// Browser QA (local): a long, busy LIVE, squeezed into minutes. 48 000 TikTok messages (chat, likes, gifts, joins, viewer counts,
// every viewer new) go through the real Bridge to the two pages that stay open for a whole LIVE: the one stream source (with a
// game, the overlays and the alerts on it) and LobbiView. After a warm-up the pages may not keep growing: page elements stay
// bounded, memory after a clean-up grows far slower than the messages, and both pages still answer quickly at the end.
// Run under the port lock: flock /tmp/ll-8787.lock node test/long-live.mjs     LL_LONG=<messages> changes the length
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, watch, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('long-live'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const x = await makeDb({ security: true }), cloud = await startCloud({ x, port: 8990 }), site = startSite({ port: 8989, cloud: cloud.url }), S = site.url, TT = 8988
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', 'miloxor', 'premium')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor', fakeTikTok: TT, env: { LL_ACCESS_TTL: '4000', LL_FEATURE_TICK: '300' } })
const J = async (p, body) => { const r = await fetch(B + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify(body) } : {}); return r.json().catch(() => null) }
const tt = async (p, body) => { const r = await fetch('http://127.0.0.1:' + TT + p, body ? { method: 'POST', body: JSON.stringify(body) } : {}); return r.json().catch(() => null) }
await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
await J('/api/account/link', { code })
ok(br.up && await until(async () => (await J('/api/state')).features?.lobbiview === true, 15000, 400), 'local: the Bridge runs as the founder account')
ok(await until(async () => (await J('/api/state')).state === 'live', 15000, 300), 'and is connected to the stand-in LIVE')
const browser = await launch(chromium), ctx = await localContext(browser, { viewport: { width: 1080, height: 1920 } })
await ctx.addInitScript(() => { try { localStorage.setItem('ll-tour-done', '1') } catch {} })
const names = ['stream', 'LobbiView'], pages = [], st = []
for (const u of [`${S}/play/live/?u=miloxor`, `${S}/lobbiview/?u=miloxor`]) { const p = await ctx.newPage(); st.push(watch(p)); if (/lobbiview/.test(u)) await p.setViewportSize({ width: 1400, height: 900 }); await p.goto(u, { waitUntil: 'load' }); pages.push(p) }
await sleep(3000); await J('/api/act', { id: 'game.play', args: { id: 'trivia' }, src: 'test' }); await sleep(1500)
const cdp = []; for (const p of pages) { const c = await ctx.newCDPSession(p); await c.send('Performance.enable'); cdp.push(c) }
const size = async i => { await cdp[i].send('HeapProfiler.collectGarbage'); const m = Object.fromEntries((await cdp[i].send('Performance.getMetrics')).metrics.map(q => [q.name, q.value])); return { mb: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: m.Nodes } }
const TOTAL = +process.env.LL_LONG || 48000, STEP = 400, marks = []; let from = 1000
for (let n = 0; n < TOTAL; n += STEP) { await tt('/burst', { n: STEP, from }); from += STEP; await sleep(250)
  if ((n + STEP) % (TOTAL / 4) === 0) { await sleep(4000); marks.push({ at: n + STEP, bridge: Math.round(((await tt('/mem')) || {}).heap / 1048576) || 0, p: [await size(0), await size(1)] }); console.log('  ' + JSON.stringify(marks[marks.length - 1])) } }
// the messages come about ten times faster than a very busy LIVE, so the pages are still working through them here: they must
// catch up by themselves, and then answer at once
for (const i of [0, 1]) { await pages[i].bringToFront(); const t0 = Date.now(); let quick = 0; while (quick < 3 && Date.now() - t0 < 240000) { const t = Date.now(); await pages[i].evaluate(() => 1); quick = Date.now() - t < 300 ? quick + 1 : 0; await sleep(500) }
  ok(quick >= 3, `${names[i]}: catches up after the flood by itself (${Math.round((Date.now() - t0) / 1000)} s)`) }
for (const i of [0, 1]) { const a = marks[1].p[i], z = marks[3].p[i]
  ok(z.nodes < a.nodes * 1.5 + 2000, `${names[i]}: page elements stay bounded (${marks.map(m => m.p[i].nodes).join(', ')})`)
  ok(z.mb < a.mb * 1.6 + 15 && z.mb < 260, `${names[i]}: memory after clean-up levels off (${marks.map(m => m.p[i].mb + ' MB').join(', ')})`)
  await pages[i].bringToFront(); await sleep(400); const t = Date.now(), w = await pages[i].evaluate(() => new Promise(r => { const t0 = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t0))) })); ok(w < 700 && Date.now() - t < 3000, `${names[i]}: still answers quickly at the end (${Math.round(w)} ms)`)
  ok(!st[i].errors.length, `${names[i]}: no script errors` + (st[i].errors.length ? ' (' + st[i].errors[0] + ')' : '')) }
{ const c = await pages[1].evaluate(() => (document.querySelector('#s-coins') || {}).textContent || ''); ok(/[1-9]/.test(c), 'LobbiView counted the gifts of the long LIVE (' + c.replace(/\s+/g, ' ').trim() + ')') }
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
