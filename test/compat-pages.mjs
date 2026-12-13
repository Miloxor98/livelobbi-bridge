// Compatibility: every kind of LiveLobbi page, loaded in a real (headless) Chrome the way an existing browser source is
// (plain ?u= link, no key), against the real Bridge with the new security rules, with the site set to its after-lockdown
// behaviour. Checks that each page still connects to the Bridge on this computer, receives live events and Test mode events,
// that commands still travel between pages, and that hotkey links (Stream Deck) still work.
// Not covered here: OBS, TikTok LIVE Studio, a physical Stream Deck and global keyboard shortcuts (manual checks M11, M13).
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'
import WebSocket from 'ws'
import { chromium } from 'playwright-core'
import { tally, SITE as REPO } from './pg.mjs'
import { until } from './browser-kit.mjs'
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
const T = tally('compat-pages'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', webp: 'image/webp', png: 'image/png', mp3: 'audio/mpeg', svg: 'image/svg+xml', txt: 'text/plain', woff2: 'font/woff2' }
const site = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'
  const f = path.join(REPO, p); if (!f.startsWith(REPO) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end() }
  let body = fs.readFileSync(f)
  if (p === '/assets/config.js') body = Buffer.from(String(body).replace('legacyRelay: true', 'legacyRelay: false').replace('legacyAccess: true', 'legacyAccess: false').replace(/supabaseUrl: '[^']+'/, "supabaseUrl: 'http://localhost:8092'"))   // the site after the lockdown, with a stand-in for LiveLobbi's server
  res.writeHead(200, { 'Content-Type': TYPES[p.split('.').pop()] || 'application/octet-stream' }); res.end(body)
}).listen(8091)
// stand-in for LiveLobbi's server: knows one private key
const KEY = 'llk_' + 'K7'.repeat(21) + 'x', seen = []
const cloud = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { seen.push({ url: req.url, body: b, referer: req.headers.referer || '' })
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
  let j = {}; try { j = JSON.parse(b) } catch {}
  res.writeHead(200, cors); res.end(JSON.stringify(req.url.endsWith('/key_access') ? (j.p_key === KEY ? { ok: true, handle: 'miloxor', premium: true, theme: false, themes: [], caps: ['view'], early: [] } : { ok: false, error: 'key' }) : { ok: false, error: 'off' })) }) }).listen(8092)
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llcp-')), B = 'http://localhost:8787', S = 'http://localhost:8091'
fs.mkdirSync(path.join(HOME, '.livelobbi'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username: 'miloxor' }))
const bridge = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: 'http://127.0.0.1:9', LL_SITE: S, LL_DEV_ORIGIN: S }, stdio: 'ignore' })
process.on('exit', () => bridge.kill('SIGKILL'))
let up = false; for (let i = 0; i < 40 && !up; i++) { await sleep(250); try { up = (await fetch(B + '/api/state')).ok } catch {} }
ok(up, 'the Bridge starts')
const browser = await chromium.launch({ executablePath: process.env.LL_CHROME || '/usr/bin/google-chrome', args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
const ctx = await browser.newContext({ viewport: { width: 540, height: 960 } })
// anything outside this computer is unreachable here (and a stream must not depend on it)
await ctx.route(u => !/^(http|ws)s?:\/\/(localhost|127\.0\.0\.1)/.test(u.toString()), r => r.abort())
const pages = {}
async function open(name, url) {
  const page = await ctx.newPage(), st = { ws: [], frames: [], errors: [] }
  page.on('websocket', w => { st.ws.push(w.url()); w.on('framereceived', f => { try { st.frames.push(JSON.parse(f.payload)) } catch {} }) })
  page.on('pageerror', e => st.errors.push(String(e.message).slice(0, 120)))
  if (process.env.LL_DEBUG) { page.on('console', m => m.type() === 'error' && console.log('   [' + name + '] ' + m.text().slice(0, 140))); page.on('requestfailed', q => /localhost/.test(q.url()) && console.log('   [' + name + '] failed ' + q.url().slice(0, 100))) }
  await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(e => st.errors.push('load: ' + e.message.slice(0, 80)))
  pages[name] = { page, st }; return st
}
const LIST = [
  ['game overlay (Hang On)', S + '/play/hangon/?u=miloxor&theme=onyx'], ['game controls (Hang On)', S + '/play/hangon/control.html?u=miloxor'],
  ['game overlay (Trivia)', S + '/play/trivia/?u=miloxor'], ['Battle Tools', S + '/play/battle/?u=miloxor'], ['Battle Scoreboard', S + '/play/scoreboard/?u=miloxor'],
  ['Stream Overlays', S + '/play/overlays/?u=miloxor'], ['Song Requests', S + '/play/songs/?u=miloxor'], ['TextHooks', S + '/play/texthooks/?u=miloxor'], ['Chat Voices', S + '/play/tts/?u=miloxor'],
  ['one-source LIVE page', S + '/play/live/?u=miloxor'], 
  ['Control Center (served by the Bridge)', B + '/control'],
]
for (const [name, url] of LIST) await open(name, url)
// LobbiView is team-only now: with the team's @ in the link but no founder-linked computer it must stay closed
await open('LobbiView (team-only)', S + '/lobbiview/?u=miloxor')
await open('LobbiArcade (team-only)', S + '/arcade/?u=miloxor')
await sleep(3500)
ok(/dev-only\.html/.test(pages['LobbiView (team-only)'].page.url()) && pages['LobbiView (team-only)'].st.ws.length === 0 && pages['LobbiView (team-only)'].st.errors.length === 0, 'LobbiView: the team @ in the link opens nothing without the founder entitlement (no connection, no errors)')
ok(await pages['LobbiArcade (team-only)'].page.evaluate(() => getComputedStyle(document.getElementById('gate')).display !== 'none') && pages['LobbiArcade (team-only)'].st.ws.length === 0 && pages['LobbiArcade (team-only)'].st.errors.length === 0, 'LobbiArcade controls: the team @ in the link shows the closed notice without the entitlement (no connection, no errors)')
for (const [name] of LIST) { const st = pages[name].st
  ok(st.ws.some(u => /^ws:\/\/localhost:8787/.test(u)) && st.frames.some(f => f.type === 'hello'), `${name}: connects to the Bridge on this computer` + (st.ws.length ? '' : ' (no connection opened)'))
  ok(st.errors.length === 0, `${name}: no script errors` + (st.errors.length ? ': ' + st.errors[0] : '')) }
// a command from a control page reaches the overlay; Test mode events reach every page; a real-looking event cannot be injected by a page
const mark = n => Object.fromEntries(Object.entries(pages).map(([k, v]) => [k, v.st.frames.length]))
await pages['game controls (Hang On)'].page.evaluate(() => { const ws = new WebSocket('ws://localhost:8787'); ws.onopen = () => ws.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'compatping' } })) }); await sleep(600)
ok(pages['game overlay (Hang On)'].st.frames.some(f => f.type === 'hangon' && f.cmd === 'compatping' && f.sim === true), 'a command sent from a control page reaches the overlay')
ok(pages['game overlay (Hang On)'].st.frames.filter(f => f.cmd === 'compatping').every(f => f.sim === true), 'and anything a page sends is marked as a test, never as real activity')
const m0 = mark(); const r = await (await fetch(B + '/api/test', { method: 'POST', headers: { Origin: S } })).json(); await sleep(4500)
const gotTest = LIST.filter(([n]) => pages[n].st.frames.slice(m0[n]).some(f => f.type === 'chat' || f.type === 'gift' || f.type === 'like' || (f.type === 'hello' && f.mode === 'test')))
ok(r.test === true && gotTest.length === LIST.length, `Test mode reaches every page (${gotTest.length} of ${LIST.length})` + (gotTest.length < LIST.length ? ': missing ' + LIST.filter(([n]) => !gotTest.some(g => g[0] === n)).map(l => l[0]).join(', ') : ''))
await fetch(B + '/api/test', { method: 'POST', headers: { Origin: S } })
// hotkey links (Stream Deck "open website in background"): a plain GET with the streamer's key, no browser Origin
const live = await (await fetch(B + '/api/live')).json()
ok((await fetch(B + '/api/hotkey/clear?k=' + live.token)).status === 200 && (await fetch(B + '/api/hotkey/clear?k=wrong')).status === 403, 'Stream Deck hotkey links still work with their key, and only with it')
await sleep(1600)   // past the Clear screen cooldown, so the second press is not refused as a double press
const before = pages['one-source LIVE page'].st.frames.length; await fetch(B + '/api/hotkey/clear?k=' + live.token)
ok(await until(() => pages['one-source LIVE page'].st.frames.slice(before).some(f => f.type === 'livesrc'), 3000), 'a hotkey reaches the stream page (Clear screen)')
// ---------- a private link in the browser engine OBS and LIVE Studio are built on ----------
{
  const page = await ctx.newPage(), urls = []
  page.on('request', q => urls.push(q.url() + ' ' + (q.headers().referer || '')))
  await page.goto(S + '/play/hangon/?u=miloxor&theme=onyx#k=' + KEY, { waitUntil: 'domcontentloaded' })
  let a = await page.evaluate(() => window.LL_ACCESS())
  ok(a.via === 'key' && a.premium === true, 'a link with the key after # works: the page reads it and is recognised')
  await page.reload({ waitUntil: 'domcontentloaded' }); a = await page.evaluate(() => window.LL_ACCESS())
  ok(a.via === 'key' && a.premium === true && (await page.evaluate(() => location.hash)).includes('k=llk_'), 'and still after the source is refreshed (the part after # stays with the link)')
  await sleep(1500)
  const withKey = seen.filter(q => q.body.includes(KEY))
  ok(withKey.length >= 2 && withKey.every(q => /\/rpc\/(key_access|relay_token)$/.test(q.url)), 'the key is sent only in the body of the two requests that need it')
  ok(!urls.some(u => u.includes('llk_')) && !seen.some(q => q.url.includes('llk_') || q.referer.includes('llk_')), `it is in no address the page requests and in no referrer (${urls.length} requests checked)`)
  ok(await page.evaluate(() => document.querySelector('meta[name=referrer]')?.content) === 'no-referrer', 'pages also tell the browser to send no referrer at all')
  const wrong = await ctx.newPage(); await wrong.goto(S + '/play/hangon/?u=miloxor#k=llk_' + 'Z'.repeat(43), { waitUntil: 'domcontentloaded' })
  ok((await wrong.evaluate(() => window.LL_ACCESS())).premium === false, 'a made-up key unlocks nothing')
  const stor = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)))
  ok(!stor.includes(KEY) && /llAcc:k:/.test(stor) && !/llAcc:[^"]*miloxor/.test(stor), 'what the page remembers is filed under the link, and the key itself is not written to the browser\'s storage')
}
// a page from some other website open in the same browser gets nothing
const evil = await ctx.newPage(); await ctx.unroute(() => true).catch(() => {}); await ctx.route('http://evil.example/**', r => r.fulfill({ contentType: 'text/html', body: '<html></html>' })); await evil.goto('http://evil.example/')
const res = await evil.evaluate(async () => { const out = {}
  try { const r = await fetch('http://localhost:8787/api/state'); out.read = await r.text() } catch { out.read = 'blocked' }
  try { const r = await fetch('http://localhost:8787/api/quit', { method: 'POST', mode: 'no-cors' }); out.quit = 'sent' } catch { out.quit = 'blocked' }
  out.ws = await new Promise(res => { const w = new WebSocket('ws://localhost:8787'); let got = false; w.onmessage = () => { got = true }; w.onclose = () => res(got); setTimeout(() => res(got), 1200) })
  return out })
ok(res.read === 'blocked' && res.ws === false && (await fetch(B + '/api/state')).ok, 'in a real browser, another website can neither read the Bridge, nor quit it, nor open its live connection: ' + JSON.stringify(res))
const { fail } = T.done(); await browser.close(); bridge.kill('SIGKILL'); site.close(); cloud.close(); process.exit(fail ? 1 : 0)
