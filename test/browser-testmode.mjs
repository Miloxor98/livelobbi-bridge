// Browser QA (local): Test mode end to end. A real Bridge, the real Trivia overlay and a real LobbiView page:
// pretend contestants answer Trivia's question through the overlay's own chat handling; a typed line, a gift, a walk-in and a
// pretend battle reach LobbiView and the pages listening; none of it touches the real LIVE numbers or win record; and the
// Test mode page itself works and meets the size rules.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-testmode.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, probe, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-testmode'), ok = (c, m, d) => { T.ok(c, m); if (!c && d !== undefined) console.log('      detail:', JSON.stringify(d).slice(0, 300)) }
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8958 }), site = startSite({ port: 8957, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', 'miloxor', 'free')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor', env: { LL_FEATURE_TICK: '300' } })
const J = async (p, body) => { const r = await fetch(B + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify(body) } : {}); return r.json().catch(() => null) }
await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code; await J('/api/account/link', { code })
ok(await until(async () => (await J('/api/state'))?.features?.lobbiview === true, 15000, 400), 'local: linked, LobbiView is allowed')
const browser = await launch(chromium), ctx = await localContext(browser, { viewport: { width: 1280, height: 900 } }), P = await probe(ctx, S), errs = []
const open = async (url, wait = 1800) => { const pg = await ctx.newPage(); pg.on('pageerror', e => errs.push(url.split('?')[0] + ': ' + String(e).slice(0, 160))); await pg.goto(url); await sleep(wait); return pg }
try {
  const quiet = Object.fromEntries(['chat', 'gift', 'tap', 'like', 'follow', 'share', 'join', 'recog'].map(k => [k, 0]))
  let s = await J('/api/test/config', { level: 'normal', names: [], rates: quiet, players: { on: true, n: 6, smart: 1 }, autoBattle: false })
  ok(s && s.config && s.config.players.n === 6, 'local: Test mode settings are saved through the Bridge')
  const trivia = await open(`${B}/play/trivia/?u=miloxor&theme=onyx`, 2500), lv = await open(`${B}/lobbiview/?u=miloxor`, 2500)

  // ---- contestants answer Trivia through the overlay
  await J('/api/test', { level: 'normal' })
  ok((await J('/api/state')).test === true, 'local: Test mode is on')
  let m = await P.mark(); await P.send({ type: 'tq', cmd: 'start' })
  const asked = await P.wait(f => f.type === 'tqstate' && f.state && f.state.phase === 'ask', 8000, m)
  ok(!!asked, 'local: Trivia asks a question on the overlay')
  const answered = await P.wait(f => f.type === 'tqstate' && f.state && f.state.phase === 'ask' && f.state.answers >= 3, 15000, m)
  ok(!!answered, 'local: pretend contestants answer it through the overlay\'s own chat handling (' + (answered ? answered.state.answers : 0) + ' answers)')
  ok(!!(await P.wait(f => f.type === 'chat' && f.test && /^[A-D]$/.test(f.text) && /^test_p_/.test(f.user.id), 3000, m)), 'local: their answers are ordinary chat lines marked test')
  const g = await J('/api/test'); ok(g.games.includes('tqstate'), 'local: Test mode says it is answering Trivia')
  await P.send({ type: 'tq', cmd: 'stop' }).catch(() => {})

  // ---- typed chat, a gift, a walk-in reach LobbiView
  const line = 'typed line ' + Date.now()
  ok((await J('/api/test/fire', { kind: 'chat', name: 'milo_tester', text: line })).ok, 'local: a typed line is accepted')
  ok(await until(async () => (await lv.evaluate(() => document.body.innerText)).includes(line), 6000, 300), 'local: LobbiView shows the typed line from the chosen name')
  await J('/api/test/fire', { kind: 'gift', name: 'big_tester', gift: 'Lion', count: 1 })
  ok(await until(async () => /Lion/.test(await lv.evaluate(() => document.getElementById('b-gifts').innerText)), 6000, 300), 'local: LobbiView shows the pretend gift')
  m = await P.mark(); await J('/api/test/fire', { kind: 'gradeEnter', name: 'walk_tester', level: 40 })
  ok(!!(await P.wait(f => f.type === 'banner' && f.kind === 'gradeEnter' && f.test && f.level === 40, 3000, m)), 'local: a pretend walk-in goes out in the shape of TikTok\'s entrance notice')
  ok(await until(async () => /walk_tester/.test(await lv.evaluate(() => (document.getElementById('b-walk') || {}).innerText || '')), 6000, 300), 'local: LobbiView shows the pretend walk-in')

  // ---- battle: start, score, a loss, then a draw
  m = await P.mark(); await J('/api/test/battle', { action: 'start', opponent: 'rival.test', secs: 60 })
  ok(!!(await P.wait(f => f.type === 'battleStart' && f.test, 3000, m)), 'local: a pretend battle starts on every listening page')
  await J('/api/test/battle', { action: 'score', us: 100 }); await J('/api/test/battle', { action: 'score', them: 250 })
  ok(!!(await P.wait(f => f.type === 'battleScore' && f.hosts && f.hosts[0].score === 100 && f.hosts[1].score === 250, 3000, m)), 'local: scores reach the pages')
  const end = await J('/api/test/battle', { action: 'end' })
  ok(end.result === 'lose' && !!(await P.wait(f => f.type === 'battleEnd' && f.results && f.results[0].result === 'lose', 3000, m)), 'local: ending by score gives the right result')
  await J('/api/test/battle', { action: 'start' }); await J('/api/test/battle', { action: 'score', us: 50, them: 50 })
  ok((await J('/api/test/battle', { action: 'end' })).result === 'draw', 'local: a tie is a draw')

  // ---- nothing counted for real
  await sleep(1500)
  const live = await J('/api/live'); const rc = live && live.recap
  ok(rc && !(rc.total > 0) && !(rc.gifts > 0), 'local: the real LIVE recap counts no pretend coins or gifts', rc)
  await J('/api/test', { on: false }); ok((await J('/api/state')).test === false, 'local: Test mode stops')

  // ---- the page
  const tp = await open(`${B}/test`, 1500)
  await tp.evaluate(() => { const x = document.querySelector('.lls-tip [data-a="x"]'); if (x) x.click() }); await sleep(300)   // its first-open lesson closed for the checks below
  ok(await tp.evaluate(() => /Test mode/.test(document.body.innerText) && document.querySelectorAll('[data-r]').length === 8), 'local: the Test mode page shows its controls (8 "how often" sliders)')
  // (the LobbiSchool card is the lesson engine's own, left out)
  const small = await tp.evaluate(() => [...document.querySelectorAll('button,select,input:not([type=checkbox]):not([type=range]),textarea')].filter(e => e.offsetParent && !e.closest('.lls-tip') && e.getBoundingClientRect().height < 44).map(e => e.id || e.textContent.trim()))
  ok(!small.length, 'local: every button and field is at least 44 px tall', small)
  await tp.fill('#who', 'page_tester'); await tp.fill('#text', 'from the page'); await tp.click('#send')
  ok(await until(async () => (await lv.evaluate(() => document.body.innerText)).includes('from the page'), 6000, 300), 'local: typing on the page and pressing Send reaches LobbiView')
  await tp.click('#go'); ok(await until(async () => (await J('/api/state')).test === true, 4000, 200), 'local: Start on the page turns Test mode on'); await tp.click('#go')
  ok(await until(async () => (await J('/api/state')).test === false, 4000, 200), 'local: and Stop turns it off')
  await tp.setViewportSize({ width: 360, height: 800 }); await sleep(300)
  ok(await tp.evaluate(() => document.documentElement.scrollWidth <= 361), 'local: no sideways scroll at 360 px')
  if (process.env.TM_SHOTS) { await tp.setViewportSize({ width: 1280, height: 900 }); await tp.screenshot({ path: process.env.TM_SHOTS + '/testmode.png', fullPage: true }) }
  ok(!errs.length, 'local: no script errors on any page', errs)
} catch (e) { ok(false, 'the test ran to the end: ' + (e && e.message || e)) }
const { fail } = T.done(); cleanup(); process.exit(fail ? 1 : 0)
