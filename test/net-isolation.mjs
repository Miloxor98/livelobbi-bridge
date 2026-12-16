// Tests are isolated from the internet by default (default deny), so no test can ever reach livelobbi.com, Supabase,
// TikTok, Stripe or any other real service, even by mistake:
//   - this process: a connection to any other computer is refused before it is made
//   - a Node process a test starts (the Bridge, helpers) inherits the same guard
//   - every test file loads the guard (through tally.mjs, pg.mjs or browser-kit.mjs, or directly)
//   - the test browser resolves no names but this computer's
//   - QA-160: every test browser starts through test/browser-guard.mjs (the kit's launch() uses it); a direct
//     chromium.launch() anywhere else fails here. The proxy itself is tested in net-guard.mjs.
import { tally } from './tally.mjs'
import { spawnSync } from 'child_process'
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url'
const T = tally('net-isolation'), ok = T.ok
const DIR = path.dirname(fileURLToPath(import.meta.url))
const blocked = async url => { try { await fetch(url, { signal: AbortSignal.timeout(4000) }); return false } catch (e) { return /blocked by test\/no-net/.test(String(e && e.cause && e.cause.message || e.message)) } }
// a decoy project name: the runner fails any test that even names production's (KI-NEW-3); the guard refuses every
// outside host the same way, so this proves the same thing
ok(await blocked('https://prod-decoy-ref.supabase.co/rest/v1/'), 'this test process cannot reach a Supabase database')
ok(await blocked('https://livelobbi.com/'), 'nor livelobbi.com')
ok(await blocked('https://www.tiktok.com/'), 'nor TikTok')
ok(await blocked('http://1.1.1.1/'), 'nor a bare internet address')
const child = spawnSync(process.execPath, ['-e', "fetch('https://api.stripe.com/').then(() => console.log('REACHED'), e => console.log(String(e.cause && e.cause.message || e.message)))"], { encoding: 'utf8', timeout: 15000 })
ok(/blocked by test\/no-net/.test(child.stdout), 'a Node process started by a test is blocked too (' + child.stdout.trim().slice(0, 80) + ')')
const local = spawnSync(process.execPath, ['-e', "require('net').createServer().listen(0, '127.0.0.1', function () { const p = this.address().port; fetch('http://127.0.0.1:' + p).catch(() => {}).finally(() => { console.log('local ok'); process.exit(0) }); this.on('connection', s => s.end('HTTP/1.1 200 OK\\r\\ncontent-length: 0\\r\\n\\r\\n')) })"], { encoding: 'utf8', timeout: 15000 })
ok(/local ok/.test(local.stdout), 'this computer stays reachable')
// every test file loads the guard
const HELPERS = new Set(['browser-kit', 'browser-guard', 'child', 'mock-realtime', 'obs-mock', 'pg', 'page', 'no-net', 'net-log', 'tally', 'hosted-relay-check', 'wire-realtime', 'fake-tiktok'])   // fake-tiktok is --import'ed into a Bridge that already runs the guard
const bad = fs.readdirSync(DIR).filter(f => f.endsWith('.mjs') && !HELPERS.has(f.slice(0, -4)) && !f.startsWith('_'))
  .filter(f => !/from '\.\/(tally|pg|browser-kit)\.mjs'|import '\.\/no-net\.mjs'/.test(fs.readFileSync(path.join(DIR, f), 'utf8')))
ok(!bad.length, 'every test file loads the network guard' + (bad.length ? ': missing in ' + bad.join(', ') : ''))
// QA-160: every browser a test starts goes through browser-guard.mjs: a direct launch anywhere else fails, whatever its flags
// (the one exception: net-guard.mjs starts a browser without it on purpose, against its own local trap, to show it can tell)
const LAUNCH = /\b(chromium|firefox|webkit)\.(launch|launchPersistentContext|launchServer|connect|connectOverCDP)\s*\(|\bchromium\b[^\n]*\[['"]launch['"]\]/
const tests = fs.readdirSync(DIR).filter(f => f.endsWith('.mjs') && f !== 'browser-guard.mjs' && f !== 'net-isolation.mjs')
const direct = tests.flatMap(f => fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').map((l, i) => [f, i + 1, l]))
  .filter(([f, , l]) => LAUNCH.test(l) && !(f === 'net-guard.mjs' && /QA-160 control/.test(l))).map(([f, n]) => f + ':' + n)
ok(!direct.length, 'no test starts a browser on its own (only through browser-guard.mjs)' + (direct.length ? ': direct launch in ' + direct.join(', ') : ''))
const noHelper = tests.filter(f => { const src = fs.readFileSync(path.join(DIR, f), 'utf8'); return /\blaunch\(chromium\b/.test(src) && !/from '\.\/browser-(guard|kit)\.mjs'|import\('\.\/browser-(guard|kit)\.mjs'\)/.test(src) })
ok(!noHelper.length, 'every browser test takes launch() from browser-guard.mjs or the kit' + (noHelper.length ? ': not in ' + noHelper.join(', ') : ''))
// under ll every proxy setting may point at the runner's own trap on this computer (KI-NEW-3), which refuses everything
const TRAP = /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.LL_NONET_TRAP || '') ? process.env.LL_NONET_TRAP : null, noProxy = v => !v || v === TRAP
ok(['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'ALL_PROXY'].every(k => noProxy(process.env[k])), 'no proxy settings reach the test or what it starts (only the runner\'s trap)')
const kit = fs.readFileSync(path.join(DIR, 'browser-kit.mjs'), 'utf8'), guard = fs.readFileSync(path.join(DIR, 'browser-guard.mjs'), 'utf8')
ok(/import \{ launch as guardedLaunch \} from '\.\/browser-guard\.mjs'/.test(kit) && /await guardedLaunch\(chromium/.test(kit) && !LAUNCH.test(kit), 'the kit starts its browsers through browser-guard.mjs')
ok(guard.split('\n').some(l => LAUNCH.test(l) && /'--no-proxy-server', '--host-resolver-rules=MAP \* ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127\.0\.0\.1'/.test(l)) && /'--disable-background-networking'/.test(guard) && /'--no-pings'/.test(guard) && /serviceWorkers: 'block'/.test(guard) && /r\.abort\(/.test(guard) && /routeWebSocket/.test(guard) && /env: browserEnv\(/.test(guard) && /import '\.\/no-net\.mjs'/.test(guard),
  'browser-guard.mjs keeps all its layers (no proxy, no outside names, no background traffic, no service workers, outside requests and WebSockets aborted, no proxy settings in its environment)')
ok(fs.existsSync(path.join(DIR, 'net-guard.mjs')), 'the proxy and browser regression test (net-guard.mjs) is here')
const { fail } = T.done(); process.exit(fail ? 1 : 0)
