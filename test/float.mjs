// Float, the small always-on-top quick control window.
// Part A (always): where the window goes (float-win.cjs: pure sums, no Electron) and what a page may store as preferences.
// Part B (needs Chrome): the Float page itself, opened in a normal browser against a real running Bridge, the way the
// desktop window loads it. The Bridge here is not linked to any account, so it shows the "no team features" Float as it is;
// for the full Float the page's own reads (/api/state, /api/voice, /api/moments, /api/act) are answered by a small
// stand-in in this test that records every call, while the page, its preferences store and its live connection are real.
// Not covered here: the Electron window (always on top, dragging, the real screens). Those need a desktop.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/float.mjs
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { tally } from './tally.mjs'
import { cleanPrefs, FLOAT_HTML } from '../float.mjs'
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
const require = createRequire(import.meta.url), FW = require('../float-win.cjs')
const T = tally('float'), ok = T.ok, eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + ' (got ' + JSON.stringify(a) + ')')

// ---------- A: where the window goes ----------
const LAPTOP = { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 875 } }, RIGHT = { id: 2, workArea: { x: 1440, y: 0, width: 1920, height: 1080 } }, LEFT = { id: 3, workArea: { x: -1920, y: 0, width: 1920, height: 1040 } }
let p = FW.place(null, [LAPTOP], 'compact', 1)
ok(p.width === 92 && p.height === 470 && p.x === 1440 - 92 - 24 && p.y === 105 && p.why === 'default', 'first time: the bar opens at the top right of the main screen')
p = FW.place(null, [LAPTOP], 'expanded', 1); ok(p.width === 330 && p.height === 620 && FW.isVisible(p, [LAPTOP]), 'first time, panel size: on screen as well')
let saved = FW.remember(null, { x: 2000, y: 300, width: 100, height: 500 }, [LAPTOP, RIGHT], 'compact')
ok(saved.last === 2 && saved.screens['2'].compact.x === 2000 && saved.screens['2'].compact.width === 100, 'where it was left is noted under the screen it was on, with its size')
saved = FW.remember(saved, { x: 2100, y: 200, width: 360, height: 700 }, [LAPTOP, RIGHT], 'expanded')
saved = FW.remember(saved, { x: 40, y: 60, width: 92, height: 470 }, [LAPTOP, RIGHT], 'compact')
ok(saved.last === 1 && saved.screens['1'].compact.x === 40 && saved.screens['2'].compact.x === 2000 && saved.screens['2'].expanded.width === 360, 'each screen keeps its own place for each size')
p = FW.place(saved, [LAPTOP, RIGHT], 'compact', 1); eq([p.x, p.y, p.width, p.height, p.display], [40, 60, 92, 470, 1], 'it reopens where it was last left, on the screen it was last on')
p = FW.place(Object.assign({}, saved, { last: 2 }), [LAPTOP, RIGHT], 'expanded', 1); eq([p.x, p.y, p.width, p.height, p.display], [2100, 200, 360, 700, 2], 'and in the panel size it reopens at the panel\'s own place and size on that screen')
// the second screen is unplugged
p = FW.place(Object.assign({}, saved, { last: 2 }), [LAPTOP], 'compact', 1); eq([p.x, p.y, p.display, p.why], [40, 60, 1, 'saved on the main screen'], 'the screen it was on is unplugged: it comes back on the main screen, at its place there')
p = FW.place({ v: 2, last: 2, screens: { 2: { compact: { x: 2000, y: 300, width: 92, height: 470 } } } }, [LAPTOP], 'compact', 1)
ok(p.why === 'default' && p.display === 1 && FW.isVisible(p, [LAPTOP]), 'unplugged and never used on the main screen: the safe default spot')
// a saved spot that is no longer on the screen (the screen got smaller, or the numbers are nonsense)
p = FW.place({ v: 2, last: 1, screens: { 1: { compact: { x: 5000, y: 300, width: 92, height: 470 } } } }, [LAPTOP], 'compact', 1); ok(p.why === 'default on the same screen' && FW.isVisible(p, [LAPTOP]), 'a saved spot that is off the screen: the default spot on that screen')
p = FW.place({ v: 2, last: 1, screens: { 1: { compact: { x: 'left', y: null } } } }, [LAPTOP], 'compact', 1); ok(FW.isVisible(p, [LAPTOP]), 'damaged numbers: still a visible spot')
// a vertical (portrait) monitor: the panel opens taller, about half the screen; a short screen: it fits, nothing cut off
{ const TALL = { id: 9, workArea: { x: 0, y: 0, width: 1080, height: 1880 } }, SHORT = { id: 8, workArea: { x: 0, y: 25, width: 1280, height: 655 } }, TINY = { id: 7, workArea: { x: 0, y: 0, width: 1024, height: 560 } }
  let q = FW.place(null, [TALL], 'expanded', 9); ok(q.height > 900 && q.y + q.height <= 1880 && q.x + q.width <= 1080, 'portrait screen: the panel opens taller (' + q.height + ' px) and fully on screen')
  q = FW.place(null, [TALL], 'compact', 9); ok(q.height > 470 && q.y + q.height <= 1880, 'portrait screen: the bar is taller too (' + q.height + ' px)')
  for (const [d, nm] of [[SHORT, 'a short laptop screen'], [TINY, 'a 1024x560 screen']]) for (const m of ['compact', 'expanded']) { q = FW.place(null, [d], m, d.id); ok(q.y >= d.workArea.y && q.y + q.height <= d.workArea.y + d.workArea.height && q.x + q.width <= d.workArea.x + d.workArea.width, nm + ', ' + m + ': fully on screen (' + [q.x, q.y, q.width, q.height].join(',') + ')') }
  const sv = FW.remember(null, { x: 10, y: 10, width: 330, height: 1400 }, [TALL], 'expanded'); ok(sv.screens['9'].expanded.height === 1400, 'a tall panel size chosen on a portrait screen is kept') }
p = FW.place({ v: 2, last: 1, screens: { 1: { compact: { x: 1370, y: 800, width: 92, height: 470 } } } }, [LAPTOP], 'compact', 1)
ok(p.why === 'saved' && p.x + p.width <= 1440 && p.y + p.height <= 900, 'a spot half over the edge is pulled fully onto the screen')
p = FW.place({ v: 2, last: 3, screens: { 3: { expanded: { x: -1800, y: 100, width: 330, height: 620 } } } }, [LEFT, LAPTOP], 'expanded', 1); eq([p.x, p.y, p.display], [-1800, 100, 3], 'a screen to the left of the main one (negative positions) works')
ok(FW.place(null, [], 'compact', null).width === 92, 'no screen reported at all: still an answer, never a crash')
ok(!FW.isVisible({ x: 100, y: -200, width: 92, height: 470 }, [LAPTOP]) && !FW.isVisible({ x: 1430, y: 100, width: 92, height: 470 }, [LAPTOP]) && FW.isVisible({ x: 1370, y: 100, width: 92, height: 470 }, [LAPTOP]) && !FW.isVisible({ x: NaN, y: 0, width: 92, height: 470 }, [LAPTOP]), 'visible means: its top is on a screen and enough of it shows to grab')
eq(FW.clampSize('compact', 5000, 10), { width: 130, height: 260 }, 'sizes stay inside what each size allows')
eq(FW.remember(saved, { x: 9000, y: 9000, width: 92, height: 470 }, [LAPTOP, RIGHT], 'compact').screens, saved.screens, 'dragged off every screen: the last good place is kept')
let up = FW.upgrade({ x: 1500, y: 120, on: true }, [LAPTOP, RIGHT]); ok(up.v === 2 && up.on === true && up.last === 2 && up.screens['2'].compact.x === 1500, 'the place an older Bridge saved carries over')
ok(FW.upgrade(null, [LAPTOP]).on === false && FW.modeOf('huge') === 'compact', 'nothing saved, or a size that does not exist: compact, off')
// preferences written by the page
eq(cleanPrefs({ mode: 'expanded', pins: ['cc', 'p:abc', '<script>', 'cc', 'e:x_1', 42], esBar: false, top: 'yes', extra: 1 }), { v: 1, mode: 'expanded', pins: ['cc', 'p:abc', 'e:x_1'], esBar: false, top: true }, 'preferences keep only known fields in safe shapes')
ok(cleanPrefs(null).pins.length === 6 && cleanPrefs({ mode: 'giant' }).mode === 'compact', 'missing or odd preferences fall back to the standard ones')
ok(!/[—–]/.test(FLOAT_HTML) && !/\p{Extended_Pictographic}/u.test(FLOAT_HTML.replace(/[©®™]/g, '')), 'the Float page has no em dashes and no emojis')

// ---------- B: the page, in a browser, against a running Bridge ----------
const kit = await import('./browser-kit.mjs'), { hasChrome, startSite, bridgeFree, launch, localContext, watch, until, sleep, B, tmpDir, onExit, ANON_KEY, BRIDGE_VERSION, cleanup } = kit
if (!hasChrome()) { console.log('  not run: the Float page checks (Google Chrome was not found; set LL_CHROME)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const { chromium } = await import('playwright-core'), WS = (await import('ws')).default
const SHOTS = process.env.LL_SHOTS || tmpDir('llfloat-'); fs.mkdirSync(SHOTS, { recursive: true })
const site = startSite({ port: 8934, cloud: 'http://127.0.0.1:9' }), S = site.url
const HOME = tmpDir('llbr-float-'); fs.mkdirSync(path.join(HOME, '.livelobbi'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username: 'miloxor' }))
let proc = null
const stopBridge = () => { if (proc) { try { process.kill(-proc.pid, 'SIGKILL') } catch { try { proc.kill('SIGKILL') } catch {} } proc = null } }
const startBridge = async () => { proc = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: 'http://127.0.0.1:9', LL_SB_KEY: ANON_KEY, LL_SITE: S, LL_DEV_ORIGIN: S, LL_VERSION: BRIDGE_VERSION }, detached: true, stdio: 'ignore' }); return !!(await until(async () => (await fetch(B + '/api/state')).ok, 12000, 250)) }
onExit(stopBridge)
ok(await startBridge(), 'local: the Bridge starts (not linked to an account, pointed at nothing outside this computer)')
const browser = await launch(chromium)
const names = pg => pg.evaluate(() => [...document.querySelectorAll('#fl .tool')].filter(b => b.offsetParent).map(b => b.querySelector('span').textContent))
const shot = async (pg, name) => { await pg.evaluate(() => { document.documentElement.style.background = 'linear-gradient(135deg,#3a2d5c,#1c2536)' }); await pg.screenshot({ path: path.join(SHOTS, name + '.png') }); await pg.evaluate(() => { document.documentElement.style.background = '' }) }
try {
  // ---- 1. an account with no team features: Float still works, and shows only what it may ----
  {
    const ctx = await localContext(browser, { viewport: { width: 92, height: 470 }, deviceScaleFactor: 2 }), pg = await ctx.newPage(), st = watch(pg), asked = []
    pg.on('request', q => asked.push(new URL(q.url()).pathname))
    await pg.goto(B + '/float'); await sleep(1800)
    const n = await names(pg)
    eq(n, ['Controls', 'Test'], 'local: no team features: the bar shows only the tools every account has')
    ok(await pg.evaluate(() => document.getElementById('fl').classList.contains('compact')) && st.clean(), 'local: no team features: opens compact, no errors' + (st.clean() ? '' : ': ' + st.why()))
    ok(!asked.some(u => /^\/api\/(voice|moments|act)/.test(u)), 'local: no team features: LobbiVoice, Moments and shared actions are never asked for')
    ok(st.ws.some(u => /^ws:\/\/localhost:8787/.test(u)), 'local: Float connects to the Bridge on this computer')
    ok(/^\d of 2$/.test(await pg.locator('#rdyC').textContent()), 'local: no team features: the readiness count covers TikTok and the stream source only (' + await pg.locator('#rdyC').textContent() + ')')
    await pg.locator('.tool[data-t=test]').click()
    ok(await until(async () => (await (await fetch(B + '/api/state')).json()).test === true, 4000) && await until(async () => (await names(pg)).includes('Stop test'), 4000), 'local: one click on Test turns Test mode on in the real Bridge, and the button says Stop test')
    await pg.locator('.tool[data-t=test]').click(); await until(async () => (await (await fetch(B + '/api/state')).json()).test === false, 4000)
    await shot(pg, 'float-compact-no-features')
    await pg.setViewportSize({ width: 330, height: 620 }); await pg.locator('#size').click(); await sleep(500)
    const txt = await pg.locator('#panel').innerText()
    ok(/READY TO GO LIVE/i.test(txt) && /TOOLS/i.test(txt) && !/LobbiVoice|Essentials|Presets|Effects/i.test(txt) && st.clean(), 'local: no team features: the panel has readiness, tools and preferences, and no LobbiVoice or Essentials sections' + (st.clean() ? '' : ': ' + st.why()))
    await shot(pg, 'float-expanded-no-features'); await pg.locator('#size').click(); await sleep(400); await ctx.close()
  }
  // ---- 2. every feature on (answers from a stand-in that records each call) ----
  const calls = [], model = { features: { voice: true, moments: true, essentials: true, lobbiview: true }, state: 'live', test: false,
    voice: { on: true, listening: true, engine: 'ready', micLive: true, micChosen: true, micName: 'Shure MV7', micWhy: '', muted: false, paused: false, level: 0.3, mode: 'natural', waiting: 0 },
    moments: { cfg: { on: true, src: 'obs' }, recording: true, obs: { state: 'ready', msg: '' }, source: { kind: 'obs' } }, clipOk: true }
  const ES = { els: [{ id: 'el1', name: 'Welcome banner', kind: 'text', text: 'Welcome', on: true }, { id: 'el2', name: 'Logo', kind: 'image', src: '', on: false }], presets: [{ id: 'pr1', name: 'Battle' }, { id: 'pr2', name: 'Chill' }], fx: [{ id: 'fx1', name: 'x2' }, { id: 'fx2', name: 'x3' }], pins: ['e:el1', 'f:fx1'], hideAll: false, fxOn: [], playing: [] }
  const ctx = await localContext(browser, { viewport: { width: 92, height: 560 }, deviceScaleFactor: 2 })
  const json = (r, o, code = 200) => r.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(o) })
  let lastState = {}
  await ctx.route(B + '/api/state', async r => { let real = lastState; try { real = lastState = await (await fetch(B + '/api/state')).json() } catch {} real = JSON.parse(JSON.stringify(real)); real.features = real.features || {}; json(r, Object.assign(real, { features: Object.assign(real.features, model.features), state: model.state, test: model.test })) })
  model.devices = [{ id: 'shure', name: 'Shure MV7', kind: 'mic' }, { id: 'usb2', name: 'USB Headset', kind: 'mic' }, { id: 'mix', name: 'Stereo Mix', kind: 'system' }]; model.mic = 'shure'
  await ctx.route(B + '/api/voice', r => model.features.voice ? json(r, { status: model.voice, devices: model.devices, config: { mic: model.mic }, diag: [{ kind: 'command', name: 'Doubles', ok: true, why: 'done' }] }) : json(r, {}, 404))
  await ctx.route(B + '/api/voice/config', r => { const j = r.request().postDataJSON(); calls.push(['mic', j.mic]); if (j.mic) model.mic = j.mic; json(r, { ok: true }) })
  await ctx.route(B + '/api/act/list', r => json(r, { actions: [{ id: 'tool.trivia', name: 'Trivia: next question', group: 'Games' }, { id: 'tool.wheel', name: 'Spin the wheel', group: 'Games' }, { id: 'es.hideall', name: 'Hide all', group: 'Essentials' }] }))
  await ctx.route(B + '/api/voice/quick', r => { const j = r.request().postDataJSON(); calls.push(['quick', j]); if ('muted' in j) { model.voice.muted = j.muted; model.voice.listening = !j.muted; model.voice.micLive = !j.muted } if ('paused' in j) model.voice.paused = j.paused; json(r, { ok: true, status: model.voice }) })
  await ctx.route(B + '/api/moments', r => model.features.moments ? json(r, model.moments) : json(r, {}, 404))
  await ctx.route(B + '/api/moments/clip', r => { calls.push(['clip', r.request().postDataJSON()]); json(r, model.clipOk ? { ok: true, item: { id: 'm1' } } : { ok: false, why: 'OBS is not connected.' }) })
  await ctx.route(B + '/api/act', r => { const j = r.request().postDataJSON(); calls.push(['act', j.id, j.args, j.src]); if (j.id === 'es.hideall') ES.hideAll = !!j.args.on; json(r, { ok: true, why: '' }) })
  // (a read already on its way when a feature is taken away gets "not found" once: that one answer is expected)
  const pg = await ctx.newPage(), st = watch(pg, { ignore: [/\/api\/(voice|moments)$/] }), asked = []; pg.on('request', q => asked.push(new URL(q.url()).pathname))
  // a second connection to the real Bridge plays the stream source and the Essentials overlay answering Float
  const peer = new WS('ws://localhost:8787', { origin: B }); await new Promise(r => peer.on('open', r))
  // This Bridge is not linked, so it does not pass Essentials messages on (checked below). The page's own connection is
  // wrapped so the test can hand it the Essentials state an entitled Bridge would have passed on.
  let pageWs = null
  await pg.routeWebSocket('ws://localhost:8787', ws => { const srv = ws.connectToServer(); pageWs = ws; ws.onMessage(m => srv.send(m)); srv.onMessage(m => ws.send(m)) })
  const tell = () => { peer.send(JSON.stringify({ type: 'livesrcstate', sid: 't1', app: 'OBS', size: '1080x1920', game: 'trivia' })); if (pageWs) pageWs.send(JSON.stringify({ type: 'esstate', state: ES, sim: true })) }
  { const ear = new WS('ws://localhost:8787', { origin: B }), heard = []; await new Promise(r => ear.on('open', r)); ear.on('message', d => { try { heard.push(JSON.parse(String(d)).type) } catch {} })
    peer.send(JSON.stringify({ type: 'sim', event: { type: 'esstate', state: ES } })); peer.send(JSON.stringify({ type: 'sim', event: { type: 'tq', cmd: 'ping' } })); await sleep(700)
    ok(heard.includes('tq') && !heard.includes('esstate'), 'local: a Bridge whose account lacks Essentials passes game messages on but not Essentials ones'); ear.close() }
  await pg.goto(B + '/float'); await sleep(1500); tell()
  ok(await until(async () => (await names(pg)).includes('Welcome banner'), 5000), 'sim: all features: the bar adds what is pinned in Essentials')
  { await pg.setViewportSize({ width: 330, height: 900 }); await pg.locator('#size').click()
    await until(async () => /LobbiPlay games/i.test(await pg.locator('#panel').innerText()) && await pg.locator('#vMic').count() === 1, 8000)
    const txt = await pg.locator('#panel').innerText()
    ok(/LobbiPlay games/i.test(txt) && /Trivia: next question/.test(txt) && /Spin the wheel/.test(txt) && !/Hide all\s+Press/.test(txt), 'sim: the expanded panel lists the games\' main buttons (only tool actions)')
    const c0 = calls.length; await pg.locator('[data-t="a:tool.trivia"]').click(); await sleep(400)
    ok(calls.slice(c0).some(c => c[0] === 'act' && c[1] === 'tool.trivia' && c[3] === 'button'), 'sim: Press runs that game\'s shared action')
    await pg.locator('[data-pin="a:tool.trivia"]').click()
    ok(await until(async () => (await (await fetch(B + '/api/float/prefs')).json()).pins.includes('a:tool.trivia'), 4000), 'sim: a game button can be pinned to the small bar, and the pin is kept')
    const sel = pg.locator('#vMic'); ok(await sel.count() === 1 && (await sel.locator('option').allInnerTexts()).join() === 'Shure MV7,USB Headset', 'sim: the LobbiVoice box offers the real microphones only (no computer-sound input)')
    await sel.selectOption('usb2'); await sleep(500); ok(calls.some(c => c[0] === 'mic' && c[1] === 'usb2'), 'sim: choosing another microphone in Float sends it to the Bridge')
    await pg.locator('[data-pin="a:tool.trivia"]').click(); await until(async () => !(await (await fetch(B + '/api/float/prefs')).json()).pins.includes('a:tool.trivia'), 4000)
    await pg.setViewportSize({ width: 92, height: 560 }); await pg.evaluate(() => mode('compact')); await sleep(500) }
  let n = await names(pg)
  eq(n, ['Controls', 'Save Moment', 'Emergency mute', 'Pause voice', 'Hide all', 'Test', 'Welcome banner', 'x2'], 'sim: all features: the bar shows the pinned tools, then the Essentials pins (an element and an effect)')
  ok(await until(async () => (await pg.locator('#rdyC').textContent()) === 'Ready', 4000), 'sim: TikTok connected, source seen, recording ready, microphone live: the bar says Ready')
  await shot(pg, 'float-compact')
  // one click each
  await pg.locator('#bar .tool[data-t=moment]').click(); await sleep(300)
  ok(calls.filter(c => c[0] === 'clip').length === 1 && /Saved/.test(await pg.locator('#bar .tool[data-t=moment]').innerText()), 'sim: Save Moment: one click asks Moments for a clip once and says Saved')
  await sleep(2400); model.clipOk = false; await pg.locator('#bar .tool[data-t=moment]').click(); await sleep(300)
  ok(/OBS is not connected/.test(await pg.locator('#bar .tool[data-t=moment]').innerText()), 'sim: Save Moment with no recording: the reason shows on the button'); model.clipOk = true
  await pg.locator('#bar .tool[data-t=vmute]').click(); await sleep(400)
  ok(JSON.stringify(calls.filter(c => c[0] === 'quick')) === JSON.stringify([['quick', { muted: true }]]) && (await names(pg)).includes('Unmute voice'), 'sim: Emergency mute: one click, no question asked, and the button becomes Unmute voice')
  ok(await until(async () => /^\d of 4$/.test(await pg.locator('#rdyC').textContent()), 4000), 'sim: muted: the readiness count drops (' + await pg.locator('#rdyC').textContent() + ')')
  await pg.locator('#bar .tool[data-t=vmute]').click(); await sleep(300); await pg.locator('#bar .tool[data-t=vpause]').click(); await sleep(300)
  ok(calls.filter(c => c[0] === 'quick').length === 3 && calls.at(-1)[1].paused === true && (await names(pg)).includes('Resume voice'), 'sim: Unmute, then Pause: each one click')
  await pg.locator('#bar .tool[data-t=vpause]').click(); await sleep(200)
  await pg.locator('#bar .tool[data-t="e:el1"]').click(); await pg.locator('#bar .tool[data-t="f:fx1"]').click(); await pg.locator('#bar .tool[data-t=hideall]').click(); await sleep(400)
  const acts = calls.filter(c => c[0] === 'act' && !/^tool\./.test(c[1])).map(c => [c[1], c[2], c[3]])   // (the game button pressed earlier is checked above)
  eq(acts, [['es.toggle', { id: 'el1' }, 'button'], ['es.fx', { id: 'fx1' }, 'button'], ['es.hideall', { on: true }, 'button']], 'sim: an Essentials element, an effect and Hide all each run as a shared action from one click')
  tell(); ok(await until(async () => (await names(pg)).includes('Restore all'), 3000), 'sim: after Hide all the same button offers Restore all (its undo)')
  // the panel
  await pg.setViewportSize({ width: 330, height: 760 }); await pg.locator('#size').click(); await sleep(600); tell(); await sleep(400)
  const chk = await pg.evaluate(() => [...document.querySelectorAll('.chk')].map(c => [c.dataset.chk, c.className.replace('chk ', ''), c.querySelector('span').textContent]))
  ok(chk.length === 4 && chk.every(c => c[1] === 'ok') && /Connected to your LIVE/.test(chk[0][2]) && /Open in OBS at 1080x1920/.test(chk[1][2]) && /OBS replay buffer is running/.test(chk[2][2]) && /Live: Shure MV7/.test(chk[3][2]), 'sim: the panel lists the four checks before going LIVE: ' + chk.map(c => c[0] + ' ' + c[1]).join(', '))
  const txt = await pg.locator('#panel').innerText()
  ok(/Listening/.test(txt) && /Live microphone: Shure MV7/.test(txt) && /Doubles: done/.test(txt) && /Battle/.test(txt) && /Chill/.test(txt) && /x3/.test(txt) && /Welcome banner/.test(txt), 'sim: the panel shows LobbiVoice (listening, which microphone, last command), Essentials pins, presets and effects')
  await shot(pg, 'float-expanded')
  await pg.locator('.rowb .go[data-t="p:pr1"]').click(); await sleep(300); eq(calls.at(-1).slice(1, 3), ['es.preset', { id: 'pr1' }], 'sim: a preset shows from one click in the panel')
  // readiness reflects trouble, in plain words
  model.state = 'connecting'; model.moments.recording = false; model.moments.obs = { state: 'error', msg: 'OBS is not open.' }; Object.assign(model.voice, { micLive: false, listening: false, micWhy: 'Your microphone was unplugged, so LobbiVoice stopped listening' })
  ok(await until(async () => { const c = await pg.evaluate(() => [...document.querySelectorAll('.chk')].map(c => c.className + '|' + c.textContent)); return /wait/.test(c[0]) && /bad[\s\S]*OBS is not open/.test(c[2]) && /bad[\s\S]*unplugged/.test(c[3]) && c }, 8000), 'sim: not connected, OBS closed, microphone unplugged: each check says what is wrong')
  ok(/^1 of 4$/.test(await pg.locator('#rdyX').textContent()), 'sim: and the count shows it (' + await pg.locator('#rdyX').textContent() + ')')
  model.state = 'live'; model.moments.recording = true; Object.assign(model.voice, { micLive: true, listening: true, micWhy: '' })
  // pin a preset to the bar, take a standard tool off it, and switch the Essentials pins off
  await pg.locator('#pinB').click(); await pg.locator('.rowb .pin[data-pin="p:pr2"]').click(); await pg.locator('.cell .pin[data-pin=test]').click(); await pg.locator('#pinB').click(); await sleep(500)
  let prefs = await (await fetch(B + '/api/float/prefs')).json()
  ok(prefs.mode === 'expanded' && prefs.pins.includes('p:pr2') && !prefs.pins.includes('test'), 'local: the size and the pins are kept by the real Bridge: ' + JSON.stringify(prefs.pins))
  await pg.setViewportSize({ width: 92, height: 560 }); await pg.locator('#size').click(); await sleep(500); tell(); await sleep(300)
  n = await names(pg); ok(n.includes('Chill') && !n.includes('Test') && n.includes('Welcome banner'), 'sim: back on the bar: the pinned preset is there, the unpinned tool is gone (' + n.join(', ') + ')')
  await pg.locator('#size').click(); await pg.setViewportSize({ width: 330, height: 760 }); await sleep(400); await pg.locator('#pfEs').uncheck(); await sleep(400)
  // reload, then restart the Bridge: everything is as it was left
  await pg.reload(); await sleep(1500); tell(); await sleep(400)
  ok(await pg.evaluate(() => document.getElementById('fl').classList.contains('expanded') && !document.getElementById('pfEs').checked), 'local: after a reload: still the panel, still with Essentials pins off the bar')
  stopBridge(); await sleep(600); ok(await startBridge(), 'local: the Bridge restarts')
  prefs = await (await fetch(B + '/api/float/prefs')).json()
  ok(prefs.mode === 'expanded' && prefs.esBar === false && prefs.pins.includes('p:pr2') && !prefs.pins.includes('test') && fs.existsSync(path.join(HOME, '.livelobbi', 'float.json')), 'local: after a Bridge restart the preferences are the same (kept in a file on this computer)')
  const peer2 = new WS('ws://localhost:8787', { origin: B }); await new Promise(r => peer2.on('open', r))
  await pg.reload(); await sleep(1500); if (pageWs) pageWs.send(JSON.stringify({ type: 'esstate', state: ES, sim: true })); await sleep(300)
  await pg.setViewportSize({ width: 92, height: 560 }); await pg.locator('#size').click(); await sleep(500)
  n = await names(pg); ok(n.includes('Chill') && !n.includes('Welcome banner') && !n.includes('x2'), 'sim: with that preference off, Essentials\' own pins stay off the bar but the one pinned in Float stays (' + n.join(', ') + ')')
  // the show from Essentials: a break screen, a timer, slides and announcements are offered when Essentials has them
  { ES.hideAll = false; ES.els.push({ id: 'el3', name: 'BRB', kind: 'inter', on: false }, { id: 'el4', name: 'Clock', kind: 'timer', on: true }, { id: 'el5', name: 'Deck', kind: 'slides', on: true }, { id: 'el6', name: 'News', kind: 'ticker', on: true }); ES.tm = { el4: ['1:00', true, false] }; tell()
    const isC = () => pg.evaluate(() => document.getElementById('fl').classList.contains('compact'))
    await pg.setViewportSize({ width: 330, height: 900 }); if (await isC()) await pg.locator('#size').click(); await sleep(800)
    const txt = await pg.locator('#panel').innerText()
    ok(['Be right back', 'Pause timer', 'Next slide', 'Next announcement', 'LobbiVoice'].every(w => txt.toLowerCase().includes(w.toLowerCase())), 'sim: the panel offers the show controls Essentials has (break, timer, slide, announcement) and LobbiVoice', txt.slice(0, 300))
    await pg.locator('#panel .tool', { hasText: 'Be right back' }).first().scrollIntoViewIfNeeded().catch(() => {}); await pg.screenshot({ path: SHOTS + '/float-show-controls.png' })
    for (const [label, id] of [['Be right back', 'es.intermission'], ['Pause timer', 'es.timer.pause'], ['Next slide', 'es.slides.next'], ['Next announcement', 'es.announce.next']]) {
      const c0 = calls.length; await pg.locator('#panel .tool', { hasText: label }).first().click(); await sleep(400)
      ok(calls.slice(c0).some(c => c[0] === 'act' && c[1] === id), 'sim: "' + label + '" runs the shared action ' + id) }
    ES.tm = { el4: ['1:00', false, false] }; ES.els.find(e => e.id === 'el3').on = true; tell(); await sleep(600)
    const t2 = await pg.locator('#panel').innerText(); ok(/Start timer/.test(t2) && /End the break/.test(t2), 'sim: the buttons follow what is on stream (timer stopped: Start timer; break on: End the break)')
    ES.els = ES.els.filter(e => !['el3', 'el4', 'el5', 'el6'].includes(e.id)); delete ES.tm; tell(); await sleep(600)
    ok(!/Be right back|End the break|Next slide|Next announcement|Start timer/.test(await pg.locator('#panel').innerText()), 'sim: and are not offered when Essentials has no such piece')
    // small screens: the narrowest panel and the shortest bar never scroll sideways, and the bottom buttons stay in view
    for (const [w, h, label] of [[290, 380, 'the smallest panel'], [330, 560, 'a short laptop screen']]) { await pg.setViewportSize({ width: w, height: h }); await sleep(300)
      ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && (() => { const f = document.querySelector('.foot'); if (!f) return true; const r = f.getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.top >= 0 })()), 'sim: ' + label + ' (' + w + 'x' + h + '): nothing sideways, the bottom buttons in view') }
    if (!(await isC())) await pg.locator('#size').click(); await pg.setViewportSize({ width: 84, height: 260 }); await sleep(400)
    ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && (() => { const f = document.querySelector('.foot'); if (!f) return true; const r = f.getBoundingClientRect(); return r.bottom <= innerHeight + 1 })()), 'sim: the shortest bar (84x260): nothing sideways, its bottom buttons in view; the rest scrolls')
    await pg.setViewportSize({ width: 92, height: 560 }); await sleep(300) }
  // the standard tools come back with one tap
  await pg.locator('#size').click(); await pg.setViewportSize({ width: 330, height: 760 }); await sleep(300); await pg.locator('#pfReset').click(); await sleep(500)
  prefs = await (await fetch(B + '/api/float/prefs')).json(); eq(prefs.pins, ['cc', 'moment', 'vmute', 'vpause', 'hideall', 'test'], 'local: Reset puts the standard tools back')
  // a feature goes away while Float is open
  model.features.voice = false; model.features.moments = false
  ok(await until(async () => !/LobbiVoice|Recording|Microphone/.test(await pg.locator('#panel').innerText()), 8000), 'sim: LobbiVoice and Moments taken away while open: their section, their tools and their checks disappear')
  const before = asked.length; await pg.setViewportSize({ width: 92, height: 560 }); await pg.locator('#size').click(); await sleep(6500)
  n = await names(pg); ok(!n.some(x => /voice|mute|Moment/i.test(x)) && n.some(x => /Hide all|Restore all/.test(x)) && !asked.slice(before).some(u => /^\/api\/(voice|moments)/.test(u)), 'sim: and they are no longer asked for (' + n.join(', ') + ')')
  ok(st.clean(), 'sim: no script errors, failed requests or error answers through all of it' + (st.clean() ? '' : ': ' + st.why()))
  // another website may not read or change the quick bar
  const other = await fetch(B + '/api/float/prefs', { headers: { Origin: 'https://evil.example' } }), otherW = await fetch(B + '/api/float/prefs', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"pins":[]}' })
  ok(other.status === 403 && otherW.status === 403 && (await (await fetch(B + '/api/float/prefs')).json()).pins.length === 6, 'local: a page from another website can neither read nor change Float\'s preferences')
  ok(!ctx.blocked.some(u => /towipxebbouslkhygfvb/.test(u)), 'local: nothing tried to reach the production server')
  peer.close(); peer2.close()
} catch (e) { ok(false, 'the run finished without an exception: ' + String(e && e.stack || e).slice(0, 500)) }
console.log('  screenshots: ' + SHOTS)
const { fail } = T.done(); await browser.close().catch(() => {}); stopBridge(); cleanup(); process.exit(fail ? 1 : 0)
