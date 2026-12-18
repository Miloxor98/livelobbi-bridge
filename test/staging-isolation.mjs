// Staging must not be able to talk to production. This starts the staging site and the staging Bridge exactly as the runbook
// does (pointed at a stand-in for the staging server), then checks every file the site serves, every request a real browser
// makes on the main pages, and every connection the Bridge process opens.
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { fileURLToPath } from 'url'
import { spawn, spawnSync } from 'child_process'; import http from 'http'; import { pathToFileURL } from 'url'; import fs from 'fs'; import os from 'os'; import path from 'path'
import { chromium } from 'playwright-core'
import { launch } from './browser-guard.mjs'
import { tally, SITE as REPO } from './pg.mjs'
const T = tally('staging-isolation'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const PROD = /towipxebbouslkhygfvb|sb_publishable_4h1QuVszyMvqKJGjlAsWqg_itsdlEPG/, PRODNET = /towipxebbouslkhygfvb|(^|[./])livelobbi\.com|stripe\.com|supabase\.co/
const here = path.dirname(fileURLToPath(import.meta.url)), siteScript = REPO + 'scripts/staging-site.mjs', bridgeScript = path.join(here, '..', 'scripts', 'staging.mjs')
// (KI-NEW-3) a fresh environment, but never without the network guard: these start with production's address on purpose
const NONET = '--import ' + pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'no-net.mjs')).href
const run = (file, env) => spawnSync(process.execPath, [file], { env: { PATH: process.env.PATH, HOME: os.tmpdir(), NODE_OPTIONS: NONET, ...(process.env.LL_NONET_LOG ? { LL_NONET_LOG: process.env.LL_NONET_LOG } : {}), ...(process.env.LL_NONET_TRAP ? { LL_NONET_TRAP: process.env.LL_NONET_TRAP } : {}), ...env }, timeout: 8000 })
// refusals
ok(run(siteScript, {}).status === 2 && run(siteScript, { LL_STAGING_URL: 'https://towipxebbouslkhygfvb.supabase.co', LL_STAGING_KEY: 'k' }).status === 3 && run(siteScript, { LL_STAGING_URL: 'https://stage.supabase.co', LL_STAGING_KEY: 'sb_publishable_4h1QuVszyMvqKJGjlAsWqg_itsdlEPG' }).status === 3, 'the staging site refuses to start without settings, with production\'s address, or with production\'s key')
const core = path.join(here, '..', 'core.mjs'), tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'llsd-'))
const g = env => run(core, { LL_STAGING: '1', LL_NO_OPEN: '1', ...env })
ok(g({ LL_SB_URL: 'https://towipxebbouslkhygfvb.supabase.co', LL_SB_KEY: 'x', LL_SITE: 'http://localhost:8091', LL_DATA: tmpData }).status === 3 && g({ LL_SB_URL: 'http://localhost:8092', LL_SB_KEY: 'x', LL_SITE: 'https://livelobbi.com', LL_DATA: tmpData }).status === 3
  && g({ LL_SB_URL: 'http://localhost:8092', LL_SB_KEY: 'x', LL_SITE: 'http://localhost:8091' }).status === 3 && g({ LL_SB_URL: 'http://localhost:8092', LL_SITE: 'http://localhost:8091', LL_DATA: tmpData }).status === 3 && fs.readdirSync(tmpData).length === 0,
  'a Bridge in staging mode refuses to start if its server, key, site or data folder is missing or is production\'s (and writes nothing first)')
// Both launchers from a folder whose name has a space (QA-046: on the Mac the projects live under "/Volumes/Main Drive/...",
// (macOS reports temp folders under /private/var, so paths are compared by their real location)
// and a path taken from a URL's pathname reads "Main%20Drive", which does not exist)
{ const sp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'llsp-')), 'Main Drive'), bdir = path.join(sp, 'bridge'), sdir = path.join(sp, 'site'), outFile = path.join(sp, 'started.txt')
  fs.mkdirSync(path.join(bdir, 'scripts'), { recursive: true }); fs.copyFileSync(bridgeScript, path.join(bdir, 'scripts', 'staging.mjs'))
  fs.writeFileSync(path.join(bdir, 'core.mjs'), "import fs from 'fs'; fs.writeFileSync(process.env.LL_OUT, process.argv[1] + '|' + process.env.LL_STAGING); process.exit(0)\n")   // stands in for the Bridge: records how it was started
  const rb = run(path.join(bdir, 'scripts', 'staging.mjs'), { LL_STAGING_URL: 'http://localhost:8092', LL_STAGING_KEY: 'k', LL_STAGING_DATA: path.join(sp, 'data'), LL_OUT: outFile })
  const started = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : ''
  ok(rb.status === 0 && started === fs.realpathSync(path.join(bdir, 'core.mjs')) + '|1', 'the staging Bridge launcher starts the Bridge from a folder with a space in its name' + (rb.status === 0 ? '' : ': ' + String(rb.stderr).split('\n').find(l => /Error|Cannot/.test(l))))
  fs.mkdirSync(path.join(sdir, 'scripts'), { recursive: true }); fs.mkdirSync(path.join(sdir, 'assets')); fs.copyFileSync(siteScript, path.join(sdir, 'scripts', 'staging-site.mjs')); fs.copyFileSync(REPO + 'assets/config.js', path.join(sdir, 'assets', 'config.js')); fs.writeFileSync(path.join(sdir, 'index.html'), '<p>spaced</p>')
  const sp2 = spawn(process.execPath, [path.join(sdir, 'scripts', 'staging-site.mjs')], { env: { ...process.env, LL_STAGING_URL: 'http://localhost:8092', LL_STAGING_KEY: 'sb_publishable_STAGINGKEY', LL_STAGING_PORT: '8094' }, stdio: 'ignore' })
  let cfgOk = false, home = ''; for (let i = 0; i < 30 && !cfgOk; i++) { await sleep(150); try { const r = await fetch('http://localhost:8094/assets/config.js'); cfgOk = r.ok && (await r.text()).includes('staging: true'); home = await (await fetch('http://localhost:8094/')).text() } catch {} }
  sp2.kill('SIGKILL')
  ok(cfgOk && home.includes('spaced'), 'the staging site launcher serves its pages from a folder with a space in its name')
  fs.rmSync(path.dirname(sp), { recursive: true, force: true }) }
let busy = false; try { busy = (await fetch('http://localhost:8787/api/state', { signal: AbortSignal.timeout(1500) })).ok } catch {}
let busySite = false; try { busySite = (await fetch('http://localhost:8091/assets/config.js', { signal: AbortSignal.timeout(1500) })).ok } catch {}
if (busy || busySite) { console.log('  FAIL another Bridge or staging site is already running on this computer (ports 8787 / 8091): close it and run again'); console.log('staging-isolation: passed 0, failed 1'); process.exit(1) }
// a stand-in for the staging server
const cloud = { hits: 0 }
const csrv = http.createServer((req, res) => { cloud.hits++; res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }); res.end('{"ok":false}') }).listen(8092)
const env = { ...process.env, LL_STAGING_URL: 'http://localhost:8092', LL_STAGING_KEY: 'sb_publishable_STAGINGKEY' }
const site = spawn(process.execPath, [siteScript], { env, stdio: 'ignore' }); process.on('exit', () => site.kill('SIGKILL'))
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'llsh-')), data = path.join(fakeHome, 'staging-data'), netlog = path.join(fakeHome, 'net.log')
fs.mkdirSync(data); fs.writeFileSync(path.join(data, 'bridge.json'), JSON.stringify({ username: 'stagingtest' }))
const bridge = spawn(process.execPath, [bridgeScript], { env: { ...env, HOME: fakeHome, USERPROFILE: fakeHome, LL_STAGING_DATA: data, LL_NO_OPEN: '1', LL_NETLOG: netlog, NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' --import ' + pathToFileURL(path.join(here, 'net-log.mjs')).href).trim() }, stdio: 'ignore' }); process.on('exit', () => bridge.kill('SIGTERM'))
const S = 'http://localhost:8091', B = 'http://localhost:8787'
let up = false; for (let i = 0; i < 50 && !up; i++) { await sleep(250); try { up = (await fetch(S + '/assets/config.js')).ok && (await fetch(B + '/api/state')).ok } catch {} }
ok(up, 'the staging site and the staging Bridge start')
// every text file the site serves
const files = []; const walk = d => { for (const n of fs.readdirSync(d)) { if (/^(\.git|node_modules|QA|ops|scripts|supabase)$/.test(n) && d === REPO.replace(/\/$/, '')) continue; const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else if (/\.(html|js|json|css)$/.test(n)) files.push('/' + path.relative(REPO, f)) } }; walk(REPO.replace(/\/$/, ''))
let leaks = [], refused = []
for (const f of files) { const r = await fetch(S + f.split('/').map(encodeURIComponent).join('/')); const t = await r.text(); if (r.status === 500) refused.push(f); else if (PROD.test(t) || /buy\.stripe\.com|billing\.stripe\.com/.test(t)) leaks.push(f) }
ok(files.length > 100 && leaks.length === 0 && refused.length === 0, `none of the ${files.length} pages, scripts and data files the staging site serves contains production's server, key or a payment link` + (leaks.concat(refused).length ? ': ' + leaks.concat(refused).slice(0, 5).join(', ') : ''))
const cfg = await (await fetch(S + '/assets/config.js')).text()
ok(cfg.includes("supabaseUrl: 'http://localhost:8092'") && cfg.includes('staging: true') && !/stripe[A-Za-z]*: 'h/.test(cfg) && (await fetch(S + '/supabase/migrations/2026-12-security.sql')).status === 404, 'the staging site points at the staging server, has payments switched off, and does not serve the private folders')
// a real browser on the main pages
const browser = await launch(chromium, { args: ['--no-sandbox'] }), ctx = await browser.newContext(), hosts = new Map()   // browser-guard.mjs (QA-160)
ctx.on('request', q => { try { const h = new URL(q.url()).host; if (PRODNET.test(h) && process.env.LL_SHOW) console.log('   LEAK', q.url().slice(0, 110), 'from', q.frame().url().slice(0, 70)); hosts.set(h, (hosts.get(h) || 0) + 1) } catch {} })
await ctx.route(u => !/^(http|ws)s?:\/\/(localhost|127\.0\.0\.1)/.test(u.toString()), r => r.abort())   // recorded above, then stopped: nothing leaves this machine in the test
for (const u of [S + '/', S + '/app/', S + '/play/hangon/?u=stagingtest', S + '/play/hangon/control.html?u=stagingtest', S + '/play/tts/?u=stagingtest#k=llk_' + 'S'.repeat(43), S + '/play/tts/control.html?u=stagingtest', S + '/play/live/?u=stagingtest', S + '/lobbiview/?u=stagingtest', B + '/', B + '/control']) { const p = await ctx.newPage(); await p.goto(u, { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(900) }
await sleep(1500)
const prodHosts = [...hosts.keys()].filter(h => PRODNET.test(h))
ok(prodHosts.length === 0 && (hosts.get('localhost:8092') || 0) > 0, `in a real browser, ten staging pages (site, dashboard, overlays, controls, Chat Voices with a key, Bridge pages) made ${[...hosts.values()].reduce((a, b) => a + b, 0)} requests: none to production, payments or any real Supabase project; ${hosts.get('localhost:8092') || 0} to the staging server` + (prodHosts.length ? ' LEAK: ' + prodHosts.join(', ') : ''))
// the Bridge process itself
await sleep(2500)
const conns = fs.existsSync(netlog) ? [...new Set(fs.readFileSync(netlog, 'utf8').trim().split('\n'))] : []
// TikTok itself is the one outside service a Bridge talks to (it is how it reads a LIVE); it is not part of LiveLobbi's production
ok(conns.length > 0 && !conns.some(c => PRODNET.test(c)) && conns.some(c => /:8092$/.test(c)) && conns.every(c => /^(localhost|127\.0\.0\.1|::1|[a-z0-9.-]*tiktok[a-z0-9.-]*\.com|api\.eulerstream\.com):/.test(c)), `the staging Bridge opened connections only to: ${conns.map(c => c.replace(/:\d+$/, '')).filter((v, i, a) => a.indexOf(v) === i).slice(0, 8).join(', ')} (its staging server, this computer, TikTok and the TikTok connector's signing service; never production)`)
ok(!fs.existsSync(path.join(fakeHome, '.livelobbi')) && fs.existsSync(path.join(data, 'install.json')), 'it keeps everything in its own data folder and never creates or touches the real Bridge\'s folder')
const st = await (await fetch(B + '/api/state')).json(); ok(/staging/.test(st.version), 'and reports itself as a staging build')
const gl = await (await fetch(B + '/assets/games.json')).text()
ok(!gl.includes('https://livelobbi.com') && gl.includes('http://localhost:8091/immersive/'), 'the game list the staging Bridge serves links every tool (Arcade, Immersive mode, the Learning Center) to the staging site, not to livelobbi.com')
const { fail } = T.done(); await browser.close(); bridge.kill('SIGTERM'); site.kill('SIGKILL'); csrv.close()
let gone = false; for (let i = 0; i < 20 && !gone; i++) { await sleep(200); try { await fetch(B + '/api/state') } catch { gone = true } }
if (!gone) { console.log('  FAIL the staging Bridge was still running after the test'); process.exit(1) }
process.exit(fail ? 1 : 0)
