// KI-NEW-3: no local test may even try production's database. Checks the three layers that make every local run fail closed:
//   1. the proxy trap (scripts/ll/nettrap.mjs): with the environment `ll check` gives every suite, a program that ignores the
//      Node guard and follows a proxy setting (curl, Python, a Node process started without the guard) is refused on this
//      computer and its host written down, and a host naming production fails the suite
//   2. the Node guard (no-net.mjs) keeps proxy settings pointed at the trap, never at the computer's real proxy
//   3. the test files themselves: every browser is started with no proxy and no name lookups, every process started with a
//      fresh environment still gets the guard, the test site server refuses any file that names production, and the site
//      repo's own test guard (ops/tests/net_isolation.mjs) passes
// The addresses used below end in .invalid, which never resolves anywhere, so even a program that ignored every layer could
// not leave this computer; they still name production's project, which is what the runner looks for.
import './no-net.mjs'
import { tally } from './tally.mjs'
import { spawnSync, spawn } from 'child_process'
// (the trap runs in this process, so the programs it must catch are started without blocking it)
const run = (cmd, args, opts = {}) => new Promise(res => { let out = ''; const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] }); const t = setTimeout(() => p.kill('SIGKILL'), 15000); p.stdout.on('data', d => out += d); p.stderr.on('data', () => {}); p.on('close', code => { clearTimeout(t); res({ status: code, stdout: out }) }) })
import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url'
import { startTrap, trapEnv, prodTried, PROXY_VARS as TRAP_VARS } from '../scripts/ll/nettrap.mjs'
import { PROXY_VARS as GUARD_VARS } from './no-net.mjs'
import { PROD_REF } from '../scripts/ll/guard.mjs'
const T = tally('prod-guard'), ok = T.ok, skip = m => console.log('  SKIP ' + m)
const DIR = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(DIR, '..')
const SITE = (process.env.LL_SITE_REPO || path.join(ROOT, '..', 'll-repo')).replace(/\/?$/, '/')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llpg-guard-')), log = path.join(tmp, 'hosts'); process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
const PROD_HOST = PROD_REF + '.supabase.co.invalid', PROD_URL = 'https://' + PROD_HOST + '/rest/v1/'
const hosts = () => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) } catch { return [] } }
const has = b => spawnSync('sh', ['-c', 'command -v ' + b], { stdio: 'ignore' }).status === 0

// ---- 1. the trap ----
const trap = await startTrap(log)
// the environment a suite gets from the runner (no-net.mjs is not loaded into these children on purpose: they stand for
// programs that ignore it)
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_OPTIONS'))
const env = { ...base, ...trapEnv(trap.url), NODE_USE_ENV_PROXY: '1' }
ok(TRAP_VARS.every(k => k in env) && env.NO_PROXY === 'localhost,127.0.0.1,::1', 'every proxy setting a common tool reads points at the trap; this computer stays direct')
ok(JSON.stringify([...TRAP_VARS].sort()) === JSON.stringify([...GUARD_VARS].sort()), 'the Node guard and the trap know the same proxy settings')
const node = await run(process.execPath, ['-e', `fetch(${JSON.stringify(PROD_URL)}).then(r => console.log('ANSWER', r.status), e => console.log('REFUSED'))`], { env })
ok(/REFUSED|ANSWER 403/.test(node.stdout) && hosts().some(h => h.includes(PROD_REF)), 'a Node process started without the guard is caught by the trap (' + node.stdout.trim().slice(0, 40) + ')')
if (has('curl')) { const before = hosts().length
  const c = await run('curl', ['-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '8', PROD_URL], { env })
  ok(c.status !== 0 && hosts().length > before && hosts().slice(before).some(h => h.includes(PROD_REF)), 'curl is caught by the trap and refused') }
else skip('curl is not installed here')
if (has('python3')) { const before = hosts().length
  const py = await run('python3', ['-I', '-c', `import urllib.request\ntry:\n  urllib.request.urlopen(${JSON.stringify(PROD_URL)}, timeout=8); print('REACHED')\nexcept Exception as e: print('REFUSED')`], { env })
  ok(/REFUSED/.test(py.stdout) && hosts().slice(before).some(h => h.includes(PROD_REF)), 'Python is caught by the trap and refused') }
else skip('python3 is not installed here')
// a local server is still reached directly with these settings
{ const srv = await new Promise(r => { const s = spawn(process.execPath, ['-e', "require('http').createServer((q, s) => s.end('local')).listen(0, '127.0.0.1', function () { console.log(this.address().port) })"], { stdio: ['ignore', 'pipe', 'ignore'] }); s.stdout.once('data', d => r({ s, port: +String(d).trim() })) })
  const c = has('curl') ? (await run('curl', ['-sS', '--max-time', '5', 'http://127.0.0.1:' + srv.port + '/'], { env })).stdout : 'local'
  srv.s.kill(); ok(c === 'local', 'and this computer is still reached directly (local test servers keep working)') }
trap.close()
ok(prodTried(['www.tiktok.com', 'abcdefghijklmnopqrst.supabase.co']).length === 0 && prodTried(['livelobbi.com', PROD_HOST]).length === 1, 'the runner tells a production host from other refused hosts')
const ll = fs.readFileSync(path.join(ROOT, 'scripts', 'll.mjs'), 'utf8')
ok(/nettrap\.startTrap\(nonet\)/.test(ll) && /nettrap\.trapEnv\(trap\.url\)/.test(ll) && /nettrap\.prodTried\(allHosts\)/.test(ll), 'll check runs every local suite behind the trap and fails a suite that tried production')

// ---- 2. the Node guard under the runner ----
{ const r = spawnSync(process.execPath, ['--import', new URL('./no-net.mjs', import.meta.url).href, '-e', "console.log(JSON.stringify([process.env.HTTPS_PROXY, process.env.https_proxy, process.env.npm_config_https_proxy, process.env.NODE_USE_ENV_PROXY || '']))"],
    { env: { ...base, HTTPS_PROXY: 'http://proxy.example:3128', https_proxy: 'http://proxy.example:3128', npm_config_https_proxy: 'http://proxy.example:3128', NODE_USE_ENV_PROXY: '1', LL_NONET_TRAP: 'http://127.0.0.1:9' }, encoding: 'utf8' })
  const v = JSON.parse(r.stdout || '[]')
  ok(v[0] === 'http://127.0.0.1:9' && v[1] === v[0] && v[2] === v[0] && v[3] === '', 'under ll the guard points every proxy setting at the trap and never at the computer\'s real proxy')
  const r2 = spawnSync(process.execPath, ['--import', new URL('./no-net.mjs', import.meta.url).href, '-e', "console.log(JSON.stringify([process.env.HTTPS_PROXY || '', process.env.npm_config_https_proxy || '']))"],
    { env: { ...base, HTTPS_PROXY: 'http://proxy.example:3128', npm_config_https_proxy: 'http://proxy.example:3128', LL_NONET_TRAP: 'http://proxy.example:3128' }, encoding: 'utf8' })
  ok(r2.stdout.trim() === '["",""]', 'on its own (or with a trap address that is not this computer) the guard removes the proxy settings') }

// ---- 3. the test files ----
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.mjs') && f !== 'prod-guard.mjs').map(f => [f, fs.readFileSync(path.join(DIR, f), 'utf8')])
const launches = files.flatMap(([f, s]) => s.split('\n').map((l, i) => [f + ':' + (i + 1), l])).filter(([, l]) => /chromium\.launch\(/.test(l) && !/^\s*\/\//.test(l))
// the one place browsers start (QA-160): browser-guard.mjs, whose NOWHERE carries both flags; the kit's launch() goes through it
const guardSrc = (files.find(x => x[0] === 'browser-guard.mjs') || [, ''])[1]
const guardFlags = /NO_PROXY_FLAG = '--no-proxy-server'/.test(guardSrc) && /NO_NAMES_FLAG = '--host-resolver-rules=MAP \* ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127\.0\.0\.1'/.test(guardSrc) && /export const NOWHERE = \[NO_PROXY_FLAG, NO_NAMES_FLAG/.test(guardSrc) && /\.\.\.NOWHERE\]/.test(guardSrc)
const kitSrc = files.find(x => x[0] === 'browser-kit.mjs')[1], kitFlags = (/const NOWHERE = \['--no-proxy-server', '--host-resolver-rules=MAP \* ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127\.0\.0\.1'\]/.test(kitSrc) && /\.\.\.NOWHERE\]/.test(kitSrc)) || (/from '\.\/browser-guard\.mjs'/.test(kitSrc) && guardFlags)
// net-guard.mjs's control browser deliberately keeps a proxy setting (pointed at the test's own trap) to prove the guard is needed
const openLaunch = launches.filter(([w, l]) => !(/--no-proxy-server/.test(l) && /--host-resolver-rules=MAP \* ~NOTFOUND/.test(l)) && !(w.startsWith('browser-kit.mjs:') && kitFlags) && !(w.startsWith('browser-guard.mjs:') && guardFlags) && !(w.startsWith('net-guard.mjs:') && /QA-160 control/.test(l) && /--proxy-server=' \+ TRAP/.test(l)))
ok(launches.length >= 2 && !openLaunch.length, `every browser a test starts has no proxy and resolves no outside names (${launches.length} launches)` + (openLaunch.length ? ': open in ' + openLaunch.map(x => x[0]).join(', ') : ''))
const kitUsers = files.filter(([, s]) => /launch\(chromium/.test(s)).map(([f]) => f)
ok(kitUsers.every(f => /from '\.\/browser-(kit|guard)\.mjs'|browser-(kit|guard)\.mjs/.test(files.find(x => x[0] === f)[1]) || f === 'browser-kit.mjs' || f === 'browser-guard.mjs'), 'the other browser suites start Chrome through the kit (same flags)')
// a process started with a fresh environment (env: { PATH: ... }) still gets the guard
const fresh = files.flatMap(([f, s]) => s.split('\n').map((l, i) => [f + ':' + (i + 1), l])).filter(([, l]) => /env: \{ PATH: process\.env\.PATH/.test(l) && /process\.execPath/.test(l))
const unguarded = fresh.filter(([, l]) => !/NONET|no-net/.test(l))
ok(!unguarded.length, 'every Node process a test starts with a fresh environment still loads the network guard' + (unguarded.length ? ': not in ' + unguarded.map(x => x[0]).join(', ') : ` (${fresh.length})`))
const replaced = files.flatMap(([f, s]) => s.split('\n').map((l, i) => [f + ':' + (i + 1), l])).filter(([, l]) => /NODE_OPTIONS: '--import/.test(l))
ok(!replaced.length, 'no test replaces NODE_OPTIONS (which would drop the guard); they add to it' + (replaced.length ? ': ' + replaced.map(x => x[0]).join(', ') : ''))
// the test site server refuses to serve a file that names production
{ const kit = fs.readFileSync(path.join(DIR, 'browser-kit.mjs'), 'utf8')
  ok(/if \(text\.includes\(PROD\)\) \{ res\.writeHead\(500\)/.test(kit) && /export const PROD = 'towipxebbouslkhygfvb'/.test(kit), 'the test site server refuses any page or script that still names production (so config.js is always rewritten first)') }
// the site repo's own guard for its Node and Python tests
if (fs.existsSync(SITE + 'ops/tests/net_isolation.mjs')) {
  // (that guard checks itself by trying production and livelobbi.com on purpose: its refusals go to its own log, not the runner's)
  const r = spawnSync(process.execPath, [SITE + 'ops/tests/net_isolation.mjs'], { env: { ...process.env, LL_NONET_LOG: path.join(tmp, 'site-guard') }, encoding: 'utf8', timeout: 60000 })
  const m = /passed (\d+), failed (\d+)/.exec(r.stdout || '')
  ok(m && +m[2] === 0 && r.status === 0, 'the site repo\'s own test guard passes (its Node tests load the guard, its Python browsers deny the internet)' + (m && +m[2] ? ': ' + r.stdout.split('\n').filter(l => /FAIL/.test(l)).join('; ').slice(0, 200) : ''))
} else skip('the site repo was not found (set LL_SITE_REPO)')

const { fail } = T.done(); process.exit(fail ? 1 : 0)
