// The app as people install it (START-1): packed by the real packer, opened as a real window, started over a creator's data
// folder. Healthy, offline, over a damaged settings file, while an older Bridge is still running, opened twice, and with a part
// of the app missing. The app runs in a network of its own that holds nothing but this computer (Linux, unshare), so it cannot
// reach LiveLobbi, TikTok, GitHub or anything else, whatever its code says. This is the Linux build of the same files: the Mac
// and Windows installers, signing and the update itself still need a real Mac and a real Windows computer.
import './no-net.mjs'
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawnSync, spawn } from 'child_process'; import { fileURLToPath, pathToFileURL } from 'url'
const ME = fileURLToPath(import.meta.url), ROOT = path.resolve(path.dirname(ME), '..'), IN = process.env.LL_PACK_DIR || ''
const skip = why => { console.log('packaged-app: passed 0, failed 0, skipped 1  (' + why + ')'); process.exit(0) }
const has = c => spawnSync('sh', ['-c', 'command -v ' + c], { stdio: 'ignore' }).status === 0
if (!IN) {
  if (process.platform !== 'linux') skip('runs on Linux only; on a Mac open the test build itself')
  for (const c of ['unshare', 'python3', 'xvfb-run']) if (!has(c)) skip(c + ' is not installed')
  if (spawnSync('unshare', ['-n', 'true'], { stdio: 'ignore' }).status !== 0) skip('this account may not make a separate network')
  if (!fs.existsSync(path.join(ROOT, 'node_modules/electron/dist/electron'))) skip('Electron is not installed')
  const D = fs.mkdtempSync(path.join(os.tmpdir(), 'llpack-'))
  const b = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/electron-builder/cli.js'), '--linux', 'dir', '--publish', 'never', '-c.directories.output=' + D, '-c.electronDist=' + path.join(ROOT, 'node_modules/electron/dist'), '-c.npmRebuild=false'], { cwd: ROOT, encoding: 'utf8' })
  if (b.status !== 0) { console.log('  FAIL the app can be packed: ' + String(b.stdout + b.stderr).slice(-600)); console.log('packaged-app: passed 0, failed 1'); process.exit(1) }
  const LO = 'import socket,fcntl,struct; fcntl.ioctl(socket.socket(), 0x8914, struct.pack("16sh", b"lo", 0x41))'   // the loopback, and nothing else, comes up in there
  const r = spawnSync('unshare', ['-n', 'sh', '-c', 'python3 -c "$2" && exec xvfb-run -a "$0" "$1"', process.execPath, ME, LO], { stdio: 'inherit', env: { ...process.env, LL_PACK_DIR: D } })
  fs.rmSync(D, { recursive: true, force: true }); process.exit(r.status === null ? 1 : r.status)
}
await import('./no-net.mjs')
const { tally } = await import('./tally.mjs'), T = tally('packaged-app'), ok = (c, m, x) => { T.ok(c, m); if (!c && x !== undefined) console.log('     ', JSON.stringify(x).slice(0, 400)) }
const { _electron } = await import('playwright-core'), START = (await import('../startup.cjs')).default, asar = (await import('@electron/asar')).default || await import('@electron/asar')
const EXE = path.join(IN, 'linux-unpacked/livelobbi-bridge'), RES = path.join(IN, 'linux-unpacked/resources'), V = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, B = 'http://localhost:8787'
const wait = ms => new Promise(r => setTimeout(r, ms)), until = async (f, ms) => { const t = Date.now(); for (;;) { try { const v = await f(); if (v) return v } catch {} if (Date.now() - t > ms) return null; await wait(200) } }
const state = () => fetch(B + '/api/state', { signal: AbortSignal.timeout(1500) }).then(r => r.json()), free = () => state().then(() => false, () => true)
const env = (HOME, more) => { const e = { ...process.env, HOME, XDG_CONFIG_HOME: path.join(HOME, '.config'), LL_SB_URL: 'http://127.0.0.1:9', LL_SITE: 'http://127.0.0.1:9', LL_TIKTOK_OFF: '1', LL_NO_OPEN: '1', ...more }; delete e.NODE_OPTIONS; delete e.LL_PACK_DIR; return e }
const home = () => { const H = fs.mkdtempSync(path.join(os.tmpdir(), 'llapp-')), D = path.join(H, '.livelobbi'); fs.mkdirSync(D, { recursive: true }); fs.writeFileSync(path.join(D, 'bridge.json'), JSON.stringify({ username: 'miloxor' }))
  fs.writeFileSync(path.join(D, 'sets.json'), JSON.stringify({ list: [{ id: 'aa', name: 'Battle night', onAir: 'scoreboard', extra: [], always: {}, lay: {} }], cur: 'aa', token: 'x', keys: { on: true } })); return { H, D } }
const open = (H, more) => _electron.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-gpu'], env: env(H, more), timeout: 40000 })
const words = async app => { const w = app.windows()[0] || await app.firstWindow({ timeout: 20000 }); return (await w.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ') }
const quit = async app => { await Promise.race([app.evaluate(({ app }) => app.exit(0)).catch(() => {}), wait(3000)]); await Promise.race([app.close().catch(() => {}), wait(3000)]); try { app.process().kill('SIGKILL') } catch {} ; await until(free, 8000) }
const sets = () => fetch(B + '/api/live').then(r => r.json()).then(j => j.sets.map(s => s.name).join())
ok(asar.listPackage(path.join(RES, 'app.asar')).some(f => /startup\.cjs$/.test(f)), 'the app is packed')
try {
  const { H, D } = home()
  // ---------- 1. a normal start, with no internet ----------
  let app = await open(H); const t0 = Date.now(), st = await until(state, 25000)
  ok(st && st.app === 'livelobbi-bridge' && st.version === V && String(st.username).replace('@', '') === 'miloxor', 'the installed app starts its Bridge (' + V + ', ' + (Date.now() - t0) + ' ms after the window), with the creator\'s name', st && { v: st.version, u: st.username })
  ok(await until(async () => /localhost:8787/.test(app.windows()[0].url()), 8000) && !/Starting the Bridge/.test(await words(app)), 'its window shows the Bridge itself, offline too', (await words(app)).slice(0, 200))
  ok(await sets() === 'Battle night', 'and the creator\'s layout sets are there')
  for (const p of ['/', '/control', '/float', '/test']) { const r = await fetch(B + p).catch(() => null); if (!r || r.status >= 500) ok(false, 'the app\'s own page ' + p + ' opens', r && r.status) }
  // opened a second time: the first one stays, there is only one
  const two = spawn(EXE, ['--no-sandbox', '--disable-gpu'], { env: env(H), stdio: 'ignore' }), code = await Promise.race([new Promise(r => two.on('exit', c => r('gone ' + c))), wait(12000).then(() => 'still open')]); try { two.kill('SIGKILL') } catch {}
  ok(/^gone/.test(code) && (await state()).version === V, 'opening it twice keeps one Bridge', code)
  await quit(app); ok(await free(), 'turned off, it lets go of its place')
  // ---------- 2. settings damaged while it was off ----------
  ok(fs.existsSync(path.join(D, 'last-good/sets.json')), 'a last good copy of the settings was kept'); fs.writeFileSync(path.join(D, 'sets.json'), '')
  app = await open(H); await until(state, 25000); ok(await sets() === 'Battle night', 'a settings file emptied by a power cut is back at the next start'); await quit(app)
  // ---------- 3. an older Bridge still running ----------
  { const old = spawn(process.execPath, [path.join(ROOT, 'core.mjs')], { env: env(H, { LL_VERSION: '3.0.1' }), stdio: 'ignore' }); await until(state, 15000); const was = (await state()).version
    app = await open(H); const now = await until(async () => { const s = await state(); return s.version === V && s }, 30000); ok(was === '3.0.1' && now, 'an older Bridge still running is turned off and replaced', { was, now: now && now.version })
    ok(await until(async () => /localhost:8787/.test(app.windows()[0].url()), 8000), 'and the window goes on to the Bridge'); await quit(app); try { old.kill('SIGKILL') } catch {} ; await until(free, 5000) }
  // ---------- 4. a part of the app is missing (this shipped once, in 3.3.1) ----------
  { const A = path.join(RES, 'app.asar'), keep = A + '.keep', X = path.join(IN, 'x'); fs.renameSync(A, keep); if (fs.existsSync(A + '.unpacked')) fs.cpSync(A + '.unpacked', keep + '.unpacked', { recursive: true })
    asar.extractAll(keep, X); fs.rmSync(path.join(X, 'gifts.mjs')); await asar.createPackageWithOptions(X, A, { unpack: '**/{node_modules/sherpa-onnx-*/**,voice-engine.cjs,voice-kws-en/**}' })
    app = await open(H); const w = await until(async () => { const t = await words(app); return /could not start/.test(t) && t }, 20000) || await words(app)
    ok(/could not start/.test(w) && /missing or damaged/.test(w) && /settings are safe/.test(w) && /Try again/.test(w) && /Download it again/.test(w) && /Turn it off/.test(w), 'START-1: with a part missing the window says so in plain words, with a way out (it said "Starting the Bridge..." for ever)', w)
    ok(!w.includes(H) && !/at .*\.mjs:\d+/.test(w), 'and shows no folder names or code')
    const gone = new Promise(r => app.process().on('exit', () => r(true))); await app.windows()[0].click('text=Turn it off').catch(() => {}); ok(await Promise.race([gone, wait(8000)]), '"Turn it off" closes the app'); await quit(app)
    fs.rmSync(A); fs.renameSync(keep, A) }
  // ---------- 4b. what a page inside the app's windows can do (WIN-1 to 3): a page of somebody else in a frame, and our own ----------
  { const http = await import('http'), evil = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<title>evil</title>somebody else') }).listen(9911, '127.0.0.1')
    app = await open(H); await until(state, 25000); const w = app.windows()[0]; await until(async () => /localhost:8787/.test(w.url()), 8000)
    await app.evaluate(({ shell }) => { globalThis.OUT = []; shell.openExternal = async u => { globalThis.OUT.push(u) } }); const out = () => app.evaluate(() => globalThis.OUT)
    const ask = f => f.evaluate(async () => { const r = {}; r.notif = await Notification.requestPermission().catch(() => 'error'); r.full = await Promise.race([document.documentElement.requestFullscreen().then(() => document.exitFullscreen().then(() => 'yes'), () => 'no'), new Promise(z => setTimeout(z, 3000, 'no answer'))])   /* refused: Electron never answers the page */
      r.wake = await navigator.wakeLock.request('screen').then(l => (l.release(), 'yes'), e => 'no ' + e.name); return r })
    const mine = await w.evaluate(() => 1) && await ask(w); ok(mine.wake === 'yes' && mine.full === 'yes', 'WIN-2 our own page may keep the screen awake and go full screen', mine)
    await w.evaluate(() => { const f = document.createElement('iframe'); f.id = 'evil'; f.allow = 'fullscreen; screen-wake-lock; geolocation; microphone'; f.src = 'http://127.0.0.1:9911/'; document.body.appendChild(f) })
    const fr = await until(() => w.frames().find(f => /9911/.test(f.url())), 8000); const theirs = await ask(fr)
    ok(theirs.wake !== 'yes' && theirs.notif !== 'granted' && theirs.full !== 'yes', 'WIN-2 a page of somebody else inside a frame gets none of it, although the frame allows it', theirs)
    await fr.evaluate(() => { for (let i = 0; i < 20; i++) window.open('https://spam.example/' + i) }); await wait(800)
    ok((await out()).length <= 3 && app.windows().length === 1, 'WIN-3 it cannot open 20 browser windows, or one inside the app', await out())
    await wait(10200); await w.evaluate(() => { location.href = 'http://localhost:8787@127.0.0.1:9911/' }); await wait(1200)
    ok(/^http:\/\/localhost:8787\//.test(w.url()) && /LiveLobbi/i.test(await w.title() + await words(app)), 'WIN-1 an address dressed up as the Bridge does not open in the window', w.url())
    await app.evaluate(() => { globalThis.OUT.length = 0 }); await w.evaluate(() => { location.href = 'https://livelobbi.com/app/' }); await wait(800)
    ok((await out()).join() === 'https://livelobbi.com/app/' && /^http:\/\/localhost:8787\//.test(w.url()), 'a link to the website opens in the normal browser', await out())
    await quit(app); evil.close() }
  // ---------- 5. very slow to start ----------
  { ok(/Still starting/.test(decodeURIComponent(START.slow())) && START.pressed(START.GO + 'again') === 'again' && START.pressed('http://localhost:8787/again') === '', 'a slow start has its own words, and only its own buttons are caught')
    ok(!/<img/.test(decodeURIComponent(START.failed(new Error('<img src=x onerror=1> /home/milo/x'), '/home/milo'))) && START.reason(new Error('at /home/milo/x'), '/home/milo') === 'at ~/x', 'an error is shown as text, without the person\'s folder') }
  fs.rmSync(H, { recursive: true, force: true })
} catch (e) { ok(false, 'the run finished: ' + String(e && e.stack || e).slice(0, 500)) }
T.done(); process.exit(T.fail ? 1 : 0)
