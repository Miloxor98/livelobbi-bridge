// Browser QA (local): every game overlay, LobbiArcade, LobbiView, Overlay FX and the one-source LIVE page, loaded through
// the Bridge (http://localhost:8787/play/...) the way the Control Center and the dashboard hand them out, in headless Chrome
// (playwright-core chromium). For each page: no script or console errors and no failed requests, something is actually
// drawn on screen, and the page reacts to an event sent through the Bridge the same way compat-pages.mjs sends one (a page
// on this computer sends { type: 'sim', event }): a game command, a chat line or Test mode, answered with the page's own
// state or a visible change. Pages come from this site folder, served locally (browser-kit.mjs); the server is the local
// stand-in over the Supabase-like test database (makeDb( in pg.mjs).
// Not covered: OBS, TikTok LIVE Studio, real TikTok events, sound output.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-games.mjs
import { chromium } from 'playwright-core'
import fs from 'fs'
import { tally, makeDb, SITE } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, watch, probe, tmpDir, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-games'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const SHOTS = tmpDir('llshots-')
const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8936 }), site = startSite({ port: 8935, cloud: cloud.url }), S = site.url
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor' })
ok(br.up, 'local: the Bridge starts against the local stand-in server')
const browser = await launch(chromium), ctx = await localContext(browser, { viewport: { width: 540, height: 960 } })
const P = await probe(ctx, S)
ok(await P.page.evaluate(() => window.ws.readyState === 1), 'local: a test page on this computer can talk to the Bridge')

// game overlays built on the shared game kit: their id comes from the page itself
const kitId = f => { const m = /LLGame\(\{\s*id:\s*'([a-z]+)'/.exec(fs.readFileSync(SITE + f, 'utf8')); return m ? m[1] : null }
const dirs = fs.readdirSync(SITE + 'play').filter(d => fs.existsSync(SITE + 'play/' + d + '/index.html'))
// team-only pages (features.mjs) are closed for the unlinked account this run uses: they are checked as closed further down
const TEAM = ['essentials', 'moments', 'voice']
const KIT = dirs.filter(d => !TEAM.includes(d)).map(d => [d, kitId('play/' + d + '/index.html')]).filter(([, id]) => id)
const rnd = () => 'qa' + Math.random().toString(36).slice(2, 8)
// what "drawn" means here: visible boxes of real size inside the screen, a canvas with a size, and a screenshot that is not empty
const drawn = page => page.evaluate(() => {
  const vis = [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width * r.height > 1500 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 })
  const cv = [...document.querySelectorAll('canvas')].filter(c => c.width > 0 && c.height > 0)
  const txt = (document.body.innerText || '').trim().length, img = [...document.images].filter(i => i.complete && i.naturalWidth > 0).length
  const fr = [...document.querySelectorAll('iframe')].filter(f => { const r = f.getBoundingClientRect(); return r.width * r.height > 1500 && f.src }).length
  return { vis: vis.length, canvas: cv.length, txt, img, fr }
})
const shot = async (page, name) => (await page.screenshot({ path: SHOTS + '/' + name + '.png' })).length

// kitId: for kit overlays that show nothing at rest (by design: a transparent stream source), the drawing check is repeated in
// layout edit mode, where every piece is shown. after: measure after the reaction (pages that are empty until told what to show).
// ignore: known, reported requests that are not counted as failures here.
async function check(name, url, react, { wait = 2500, needCanvas = false, kitId: kid = null, after = false, skipDraw = '', ignore = [] } = {}) {
  const page = await ctx.newPage(), st = watch(page, { ignore })
  await page.goto(url, { waitUntil: 'load' }).catch(e => st.errors.push('load: ' + e.message.slice(0, 80)))
  await sleep(wait)
  const draw = async () => {
    let d = await drawn(page), size = await shot(page, name.replace(/\W+/g, '_')), how = ''
    const good = () => d.vis >= 1 && (d.txt > 0 || d.img > 0 || d.canvas > 0 || d.fr > 0) && size > 4000 && (!needCanvas || d.canvas > 0)
    if (!good() && kid) { await P.send({ type: kid, cmd: 'edit', on: true }); await sleep(900); d = await drawn(page); size = await shot(page, name.replace(/\W+/g, '_') + '_edit'); how = ', in layout edit mode: empty at rest by design'; await P.send({ type: kid, cmd: 'edit', on: false }) }
    ok(good(), `local: ${name}: draws something on screen (${d.vis} boxes, ${d.canvas} canvas, ${d.img} pictures, ${d.fr} frames, screenshot ${Math.round(size / 1024)} KB${how})`)
  }
  if (skipDraw) console.log(`  skipped: ${name}: drawing check (${skipDraw})`)
  else if (!after) await draw()
  ok(st.ws.some(u => /^ws:\/\/localhost:8787/.test(u)), `local: ${name}: connects to the Bridge on this computer`)
  let r; try { r = await react(page, st) } catch (e) { r = 'error: ' + e.message.split('\n')[0] }
  ok(r === true, `local: ${name}: reacts to an event sent through the Bridge` + (r === true ? '' : ' (' + r + ')'))
  if (after && !skipDraw) { await sleep(1200); await draw() }
  await sleep(300)
  ok(st.clean(), `local: ${name}: no script errors, console errors or failed requests` + (st.clean() ? '' : ': ' + st.why()))
  return { page, st }
}
try {
  // ---------- every kit game overlay: a command round trip (the overlay applies a setting and reports its state) ----------
  const open = []
  for (const [dir, id] of KIT) {
    const res = await check(`${dir} overlay`, `${B}/play/${dir}/?u=miloxor&theme=onyx`, async () => {
      const v = rnd(), m = await P.mark(); await P.send({ type: id, cmd: 'opt', k: 'qaMark', v })
      return !!(await P.wait(f => f.type === id + 'state' && f.state && f.state.opts && f.state.opts.qaMark === v, 4000, m)) || 'no ' + id + 'state with the new setting'
    }, { kitId: id })
    open.push([dir, id, res])
  }
  ok(KIT.length >= 18, `local: all kit game overlays were checked (${KIT.length}: ${KIT.map(k => k[0]).join(', ')})`)
  // Test mode switched on at the Bridge: its pretend chat reaches every open overlay (as compat-pages checks for its pages).
  // (Observed, not changed here: the Bridge's hello to pages on this computer always says mode "live", so a kit overlay's own
  // status line never reads "test mode" through the local connection; only the cloud room hello carries the test flag.)
  const marks = open.map(([, , r]) => r.st.frames.length)
  const t = await (await fetch(B + '/api/test', { method: 'POST', headers: { Origin: S } })).json()
  const all = await until(() => open.every(([, , r], i) => r.st.frames.slice(marks[i]).some(f => f.type === 'chat' && f.test === true)), 9000, 300)
  const missing = open.filter(([, , r], i) => !r.st.frames.slice(marks[i]).some(f => f.type === 'chat' && f.test === true)).map(o => o[0])
  ok(t.test === true && all, `local: Test mode: pretend chat reaches every open kit overlay (${open.length - missing.length} of ${open.length})` + (missing.length ? ': missing ' + missing.join(', ') : ''))
  const errs = open.filter(([, , r]) => !r.st.clean()).map(o => o[0])
  ok(!errs.length, 'local: and no kit overlay shows an error while Test mode chat flows' + (errs.length ? ': ' + errs.join(', ') : ''))
  await fetch(B + '/api/test', { method: 'POST', headers: { Origin: S } })
  for (const [, , r] of open) await r.page.close()

  // ---------- pages with their own wiring ----------
  await check('Hang On overlay', `${B}/play/hangon/?u=miloxor&theme=onyx`, async () => {
    let m = await P.mark(); await P.send({ type: 'hh', cmd: 'custom', word: 'QATEST' })
    if (!(await P.wait(f => f.type === 'hhstate' && f.state && f.state.word === 'QATEST', 4000, m))) return 'custom word not taken'
    m = await P.mark(); await P.send({ type: 'chat', user: { id: 'u1', handle: 'viewer1', name: 'Viewer 1' }, text: 'e' })
    return !!(await P.wait(f => f.type === 'hhstate' && f.state && (f.state.guessed || []).includes('E'), 5000, m)) || 'a guessed letter from chat did not show in its state'
  }, { needCanvas: true }).then(r => r.page.close())
  await check('Trivia overlay', `${B}/play/trivia/?u=miloxor&theme=onyx`, async () => {
    const m = await P.mark(); await P.send({ type: 'tq', cmd: 'start' })
    return !!(await P.wait(f => f.type === 'tqstate' && f.state && f.state.phase === 'ask' && f.state.q, 5000, m)) || 'Start did not ask a question'
  }).then(r => r.page.close())
  await check('Battle Scoreboard', `${B}/play/scoreboard/?u=miloxor`, async () => {
    const m = await P.mark(); await P.send({ type: 'sb', cmd: 'hello' })
    return !!(await P.wait(f => f.type === 'sbstate' && f.state && f.state.S, 4000, m)) || 'no sbstate'
  }).then(r => r.page.close())
  await check('Overlay FX', `${B}/play/fx/?u=miloxor`, async () => {
    const m = await P.mark(); await P.send({ type: 'fxhello' })
    return !!(await P.wait(f => /^fx/.test(f.type) && f.type !== 'fxhello', 4000, m)) || 'no answer to fxhello'
  }, { wait: 1500, skipDraw: 'it shows nothing until an animation from the streamer\'s own library plays; that library lives in the Bridge app' }).then(r => r.page.close())
  // LobbiView opens in the Bridge's own window from http://localhost:8787/lobbiview/ (main.cjs). Its new-Bridge check asks for
  // /downloads/latest.json on the same address, which the Bridge does not pass through, so that one request gets a 404 there
  // (reported; the page carries on without it). It is the only request not counted here.
  // LobbiView and Essentials are team-only: with the team's @ in the link and no founder-linked computer they stay closed,
  // open no connection and raise no error (the working pages are covered by the founder-linked checks in test/features.mjs)
  for (const [name, url] of [['LobbiView', `${B}/lobbiview/?u=miloxor`], ['Essentials overlay', `${B}/play/essentials/?u=miloxor`], ['Essentials controls', `${B}/play/essentials/control.html?u=miloxor`]]) {
    const pg = await ctx.newPage(), errs = [], socks = []; pg.on('pageerror', e => errs.push(String(e))); pg.on('websocket', w => socks.push(w.url()))
    await pg.goto(url).catch(() => {}); await sleep(1500)
    ok(/\/dev-only\.html/.test(pg.url()) && !socks.length && !errs.length, `local: ${name}: team-only, stays closed without the founder entitlement` + (errs.length ? ': ' + errs[0] : socks.length ? ': opened ' + socks[0] : /dev-only/.test(pg.url()) ? '' : ': stayed on ' + pg.url()))
    await pg.close()
  }
  await check('one-source LIVE page', `${B}/play/live/?u=miloxor`, async page => {
    const m = await P.mark(); await P.send({ type: 'livesrc', cmd: 'game', game: 'trivia' })
    const fr = await until(async () => page.evaluate(() => [...document.querySelectorAll('iframe')].some(f => /\/play\/trivia\//.test(f.src))), 5000)
    return !!fr || 'no trivia frame on the page'
  }, { after: true, wait: 1500 }).then(async r => { await P.send({ type: 'livesrc', cmd: 'game', game: '' }); await r.page.close() })
  // The LobbiArcade games load three.js from outside sites (cdnjs.cloudflare.com, cdn.jsdelivr.net), which nothing here may
  // reach, so inside the game frame THREE is missing: that error is not counted, and the 3D drawing check is skipped (reported).
  // LobbiArcade runs from the site itself, not through the Bridge (core.mjs TOOLS: ctl and src are site links); the stream page
  // shows the picked game and the game itself draws with WebGL
  const arc = await check('LobbiArcade stream page', `${S}/arcade/live/?u=miloxor`, async page => {
    let m = await P.mark(); await P.send({ type: 'arcade', cmd: 'game', game: 'uphill' }); await sleep(300); await P.send({ type: 'arcade', cmd: 'hello' })
    if (!(await P.wait(f => f.type === 'arcadestate' && f.game === 'uphill', 4000, m))) return 'no arcadestate for the picked game'
    m = await P.mark(); await P.send({ type: 'arcade', cmd: 'pause', on: true })
    if (!(await P.wait(f => f.type === 'arcadestate' && f.paused === true, 4000, m))) return 'Pause not reported'
    await P.send({ type: 'arcade', cmd: 'pause', on: false })
    return !!(await until(async () => page.evaluate(() => [...document.querySelectorAll('iframe')].some(f => /\/arcade\/uphill\//.test(f.src))), 4000)) || 'the game frame did not load'
  }, { wait: 2000, ignore: [/THREE is not defined/] })
  {
    await sleep(3000)
    const fr = arc.page.frames().find(f => /\/arcade\/uphill\//.test(f.url()))
    const gl = fr ? await fr.evaluate(() => { const c = document.querySelector('canvas'); if (!c) return 'no canvas'; return c.width > 0 && c.height > 0 ? 'ok' : 'empty canvas' }).catch(e => 'error ' + e.message.slice(0, 60)) : 'no frame'
    const three = fr ? await fr.evaluate(() => typeof window.THREE !== 'undefined').catch(() => false) : false
    if (!three) console.log('  skipped: LobbiArcade: the Uphill game\'s 3D drawing (three.js comes from cdnjs.cloudflare.com and cdn.jsdelivr.net, outside this computer)')
    else if (await arc.page.evaluate(() => !!window.LL_NO3D)) console.log('  skipped: LobbiArcade: 3D drawing (this headless Chrome has no WebGL; the page said so instead of showing nothing)')
    else ok(gl === 'ok', 'local: LobbiArcade: the Uphill game draws into its canvas (' + gl + ')')
    ok(!!fr, 'local: LobbiArcade: the picked game\'s page is loaded inside the stream page')
    // this run is an account without the arcade: the game page inside the stream page stays locked and does nothing with a gift
    if (fr) {
      const playing = () => fr.evaluate(() => { try { return st.playing === true } catch { return false } })
      ok(await fr.evaluate(() => window.LL_LOCKED === true && getComputedStyle(document.getElementById('llgate')).display !== 'none'), 'local: LobbiArcade without the entitlement: the game inside the stream page stays locked (its closed notice shows)')
      await P.send({ type: 'gift', user: { id: 'u5', handle: 'gifter5', name: 'Gifter' }, gift: 'Rose', count: 1, coins: 1 }); await sleep(900)
      ok(await fr.evaluate(() => window.LL_LOCKED === true) && !(await playing()), 'local: LobbiArcade without the entitlement: a viewer gift starts nothing in the locked game')
    }
    await shot(arc.page, 'arcade_uphill'); await arc.page.close()
  }
  // LobbiArcade's controls are team-only: for this unlinked account they show the closed notice and open no connection
  // (they are opened as the founder in test/browser-team.mjs)
  { const pg = await ctx.newPage(), socks = [], errs = []; pg.on('websocket', w => socks.push(w.url())); pg.on('pageerror', e => errs.push(String(e)))
    await pg.goto(`${S}/arcade/?u=miloxor`).catch(() => {}); await sleep(1500)
    ok(await pg.evaluate(() => getComputedStyle(document.getElementById('gate')).display !== 'none') && !socks.length && !errs.length, 'local: LobbiArcade controls: team-only, closed notice without the entitlement' + (errs[0] ? ': ' + errs[0] : ''))
    await pg.close() }
  // each arcade game opened on its own (the hub's "Play here" link): locked, its closed notice showing, and no connection
  // to the Bridge or anywhere else is opened
  for (const g of ['chase', 'uphill', 'lastlight']) {
    const pg = await ctx.newPage(), socks = [], errs = []; pg.on('websocket', w => socks.push(w.url())); pg.on('pageerror', e => errs.push(String(e).slice(0, 120)))
    await pg.goto(`${S}/arcade/${g}/?u=miloxor`, { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(1500)
    const lock = await pg.evaluate(() => ({ locked: window.LL_LOCKED === true, gate: getComputedStyle(document.getElementById('llgate')).display !== 'none', playing: (() => { try { return st.playing === true } catch { return false } })() })).catch(() => ({}))
    const bad = errs.filter(e => !/THREE is not defined|GLTFLoader|DRACOLoader/.test(e))
    ok(lock.locked && lock.gate && !lock.playing && !socks.length && !bad.length, `local: LobbiArcade without the entitlement: ${g} opened directly stays locked, shows its closed notice and opens no connection` + (socks[0] ? ' (opened ' + socks[0] + ')' : '') + (bad[0] ? ': ' + bad[0] : ''))
    await pg.close()
  }
} catch (e) { ok(false, 'local: the suite stopped early: ' + String(e.message).split('\n')[0] + ' (' + (String(e.stack).match(/browser-games.mjs:(\d+)/) || [])[1] + ')') }
ok(!ctx.blocked.some(u => /towipxebbouslkhygfvb/.test(u)), 'local: nothing tried to reach the production server (' + ctx.blocked.length + ' outside requests were refused: ' + [...new Set(ctx.blocked.map(u => new URL(u).host))].join(', ') + ')')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
