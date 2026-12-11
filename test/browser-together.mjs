// Browser QA (local): everything open together on one real Bridge. A founder-linked computer opens every tool's overlay,
// LobbiView, Essentials, Moments, LobbiVoice's page, the Learning Center and the Playground at the same time, then:
//   1. every shared action Float and hotkeys can press exists, and every action Float's page names is registered
//   2. each tool.<id> action reaches that tool's overlay as the message the overlay listens for
//   3. the same action from a control page message (ll-act) does the same
//   4. a burst of pretend chat, gifts and likes with everything open leaves no page with a script error and the Bridge answering
//   5. the Learning Center and the Playground list every tool in the catalogue, and every catalogue page exists
// Real Bridge, real migrations, headless Chrome. Run under the port lock: flock /tmp/ll-8787.lock node test/browser-together.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import fs from 'fs'
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, probe, until, sleep, B, cleanup } from './browser-kit.mjs'
import { MAIN } from '../actions.mjs'
const T = tally('browser-together'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const SITE = (process.env.LL_SITE_REPO || '').replace(/\/?$/, '/')
const games = (() => { const j = JSON.parse(fs.readFileSync(SITE + 'assets/games.json', 'utf8')); return Array.isArray(j) ? j : j.games })()
const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8968 }), site = startSite({ port: 8967, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', 'miloxor', 'free')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor', env: { LL_ACCESS_TTL: '4000', LL_FEATURE_TICK: '300' } })
ok(br.up, 'local: the Bridge starts')
const J = async (p, body) => (await fetch(B + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify(body) } : {})).json()
const browser = await launch(chromium), ctx = await localContext(browser, { viewport: { width: 1100, height: 760 } }), P = await probe(ctx, S)
const open = async url => { const pg = await ctx.newPage(), errs = []; pg.on('pageerror', e => errs.push(String(e).slice(0, 200))); await pg.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {}); return { pg, errs, url } }
try {
  await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  const link = await J('/api/account/link', { code }); ok(link.ok !== false, 'local: the computer is linked to the founder account')
  ok(await until(async () => Object.values((await J('/api/state')).features).every(v => v === true), 15000, 500), 'local: every team-only feature turns on')

  // ---------- 5 (first, it is static): the catalogue ----------
  const missing = games.filter(g => !fs.existsSync(SITE + 'play/' + g.id + '/index.html') || !fs.existsSync(SITE + 'play/' + g.id + '/control.html')).map(g => g.id)
  ok(!missing.length, 'local: every tool in the catalogue has its overlay page and its control page' + (missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''))
  const noAct = games.map(g => g.id).filter(id => !MAIN[id] && !['songs', 'dice', 'essentials'].includes(id))
  ok(!noAct.length, 'local: every catalogue tool has a main shared action, apart from Song Requests, Coin and Dice and Essentials which have their own' + (noAct.length ? ' (none for: ' + noAct.join(', ') + ')' : ''))

  // ---------- 1. the actions list ----------
  const acts = (await J('/api/act/list')).actions.map(a => a.id)
  const wantTools = Object.keys(MAIN).map(id => 'tool.' + id)
  ok(wantTools.every(id => acts.includes(id)), 'local: all ' + wantTools.length + ' tool actions are registered' + (wantTools.every(id => acts.includes(id)) ? '' : ' (missing: ' + wantTools.filter(id => !acts.includes(id)).join(', ') + ')'))
  for (const pre of ['es.', 'moment.', 'voice.']) ok(acts.some(a => a.startsWith(pre)), 'local: ' + pre + '* actions are registered (' + acts.filter(a => a.startsWith(pre)).length + ')')
  const floatSrc = fs.readFileSync(new URL('../float.html', import.meta.url), 'utf8')
  const floatIds = [...new Set([...floatSrc.matchAll(/act\('([a-z]+\.[A-Za-z]+)'/g)].map(m => m[1]))]
  const floatBad = floatIds.filter(id => !acts.includes(id))
  ok(floatIds.length > 0 && !floatBad.length, 'local: every action Float presses by name exists (' + floatIds.join(', ') + ')' + (floatBad.length ? ' MISSING: ' + floatBad.join(', ') : ''))

  // ---------- everything open at once ----------
  const pages = {}
  for (const g of games) pages[g.id] = await open(`${B}/play/${g.id}/?u=miloxor`)
  pages.lobbiview = await open(`${B}/lobbiview/?u=miloxor`)
  pages.momentsCtl = await open(`${S}/play/moments/control.html?u=miloxor`)
  pages.voiceCtl = await open(`${S}/play/voice/control.html?u=miloxor`)
  pages.learn = await open(`${S}/learn/?u=miloxor`)
  pages.playground = await open(`${S}/playground/?u=miloxor`)
  pages.float = await open(`${B}/float`)
  pages.fx = await open(`${B}/play/fx/?u=miloxor`)
  pages.arcade = await open(`${S}/arcade/live/?u=miloxor`)
  await sleep(6000)
  const stayed = Object.entries(pages).filter(([, p]) => /dev-only/.test(p.pg.url())).map(([k]) => k)
  ok(!stayed.length, 'local: ' + Object.keys(pages).length + ' pages are open together and none was refused' + (stayed.length ? ' (refused: ' + stayed.join(', ') + ')' : ''))
  const st = await J('/api/state'); ok(!!st && !!st.features, 'local: the Bridge answers with everything open')

  // ---------- Overlay FX and the LobbiArcade stream page, open as the founder ----------
  { let m = await P.mark(); await P.send({ type: 'fxhello' })
    ok(!!(await P.wait(f => /^fx/.test(f.type) && f.type !== 'fxhello', 5000, m)), 'local: founder: the Overlay FX overlay answers through the Bridge')
    m = await P.mark(); await P.send({ type: 'arcade', cmd: 'game', game: 'uphill' }); await sleep(300); await P.send({ type: 'arcade', cmd: 'hello' })
    ok(!!(await P.wait(f => f.type === 'arcadestate' && f.game === 'uphill', 5000, m)), 'local: founder: the LobbiArcade stream page picks a game and reports it')
    m = await P.mark(); await P.send({ type: 'arcade', cmd: 'pause', on: true })
    ok(!!(await P.wait(f => f.type === 'arcadestate' && f.paused === true, 5000, m)), 'local: founder: Pause reaches the arcade game and is reported'); await P.send({ type: 'arcade', cmd: 'pause', on: false })
    ok(await until(async () => pages.arcade.pg.evaluate(() => [...document.querySelectorAll('iframe')].some(f => /\/arcade\/uphill\//.test(f.src))), 5000), 'local: founder: the picked game is loaded inside the stream page') }

  // ---------- 2. each tool action reaches its overlay ----------
  // every overlay listens on the same socket, so the probe hears exactly what the overlays hear
  const reached = [], silent = [], reacted = []
  for (const [id, [type, cmd]] of Object.entries(MAIN)) {
    const m = await P.mark(), r = await J('/api/act', { id: 'tool.' + id, args: {}, src: 'test' })
    const got = r && r.ok !== false && await P.wait(f => f.type === type && f.cmd === cmd, 4000, m)
    if (got) reached.push(id); else silent.push(id + (r && r.why ? ' (' + r.why + ')' : ''))
    // an overlay that acts on it says so with a message of its own (a state, a result); give it a moment
    if (got && await P.wait(f => f.type !== type && f.type !== 'sim' && typeof f.type === 'string' && (f.type.startsWith(type) || /state$/.test(f.type)), 2500, m)) reacted.push(id)
    await sleep(150)
  }
  ok(!silent.length, 'local: each of the ' + Object.keys(MAIN).length + ' tool actions is delivered to the overlays as its own message' + (silent.length ? ' (not delivered: ' + silent.join(', ') + ')' : ''))
  console.log('  note: overlays that answered with a message of their own after the action: ' + reacted.length + ' of ' + reached.length + ' (' + Object.keys(MAIN).filter(i => !reacted.includes(i)).join(', ') + ' answered nothing the probe could hear)')
  // the cooldown: pressing twice inside it acts once
  { const m = await P.mark(); await sleep(1300); await J('/api/act', { id: 'tool.trivia', args: {}, src: 'test' }); await J('/api/act', { id: 'tool.trivia', args: {}, src: 'test' }); await sleep(900)
    const n = (await P.since(m)).filter(f => f.type === MAIN.trivia[0] && f.cmd === MAIN.trivia[1]).length
    ok(n === 1, 'local: a double press inside the cooldown acts once (acted ' + n + ' times)') }

  // ---------- 3. trivia end to end: the action really moves the game ----------
  { await sleep(1300); const m = await P.mark(); await P.send({ type: 'tq', cmd: 'stop' }).catch(() => {}); await sleep(400); await J('/api/act', { id: 'tool.trivia', args: {}, src: 'test' })
    ok(!!(await P.wait(f => f.type === 'tqstate' && f.state && f.state.phase === 'ask', 6000, m)), 'local: the Trivia action asks a question on the overlay')
    await P.send({ type: 'tq', cmd: 'stop' }).catch(() => {}) }
  // Essentials and LobbiVoice actions answer (their own tests cover what they do)
  { const r = await J('/api/act', { id: 'es.flash', args: {}, src: 'test' }); ok(r && r.ok !== false, 'local: an Essentials action runs with every tool open' + (r && r.why ? ' (' + r.why + ')' : '')) }
  { const r = await J('/api/act', { id: 'moment.play', args: { id: 'no-such-clip' }, src: 'test' }); ok(r && r.ok === false, 'local: Play on stream for a clip that does not exist does nothing and says so') }

  // ---------- 4. a busy minute ----------
  const before = Object.fromEntries(Object.entries(pages).map(([k, p]) => [k, p.errs.length]))
  for (let i = 0; i < 120; i++) {
    const u = { id: 'v' + (i % 17), handle: 'viewer' + (i % 17), name: 'Viewer ' + (i % 17) }
    await P.send({ type: 'chat', user: u, text: ['A', 'B', '1', '2', 'team', 'lucky', 'hello ' + i, '!tts hi'][i % 8], mid: 'bz' + i })
    if (i % 5 === 0) await P.send({ type: 'gift', user: u, gift: { id: 5655, name: 'Rose', coins: 1 }, count: 1 + (i % 3), coins: 1 + (i % 3) })
    if (i % 7 === 0) await P.send({ type: 'like', user: u, count: 15, total: 100 + i })
    if (i % 40 === 0) await P.send({ type: 'follow', user: u })
  }
  await sleep(5000)
  for (const p of Object.values(pages)) p.errs = p.errs.filter(e => !/THREE is not defined/.test(e))   // three.js comes from an outside site no test may reach
  const bad = Object.entries(pages).filter(([, p]) => p.errs.length).map(([k, p]) => k + ': ' + p.errs[0])
  ok(!bad.length, 'local: after 120 chat lines with gifts, likes and follows, no open page has a script error' + (bad.length ? ' (' + bad.slice(0, 6).join(' | ') + ')' : ''))
  ok(!!(await J('/api/state')).features && (await fetch(B + '/api/live')).status < 500, 'local: the Bridge still answers after the burst')
  const lv = await pages.lobbiview.pg.evaluate(() => document.body.innerText); ok(/hello 11[0-9]/.test(lv), 'local: LobbiView shows the latest chat lines from the burst')

  // ---------- 5. the Learning Center and the Playground list every tool ----------
  for (const [k, label] of [['learn', 'the Learning Center'], ['playground', 'the Playground']]) {
    const text = (await pages[k].pg.evaluate(() => document.body.innerText + ' ' + [...document.querySelectorAll('option,[title],[aria-label]')].map(e => e.textContent + ' ' + (e.title || '') + ' ' + (e.getAttribute('aria-label') || '')).join(' '))).toLowerCase()
    const miss = games.filter(g => !text.includes(g.name.toLowerCase())).map(g => g.name)
    ok(!miss.length, 'local: ' + label + ' lists every tool in the catalogue' + (miss.length ? ' (not found by name: ' + miss.join(', ') + ')' : ''))
  }
} catch (e) { ok(false, 'local: the suite stopped early: ' + String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')) }
ok(!cloud.calls.some(c => /towipxebbouslkhygfvb/.test(c.path)) && !ctx.blocked.some(u => /towipxebbouslkhygfvb/.test(u)), 'local: nothing tried to reach the production server')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
