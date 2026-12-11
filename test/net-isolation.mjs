// Tests are isolated from the internet by default (default deny), so no test can ever reach livelobbi.com, Supabase,
// TikTok, Stripe or any other real service, even by mistake:
//   - this process: a connection to any other computer is refused before it is made
//   - a Node process a test starts (the Bridge, helpers) inherits the same guard
//   - every test file loads the guard (through tally.mjs, pg.mjs or browser-kit.mjs, or directly)
//   - the test browser resolves no names but this computer's
import { tally } from './tally.mjs'
import { spawnSync } from 'child_process'
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url'
const T = tally('net-isolation'), ok = T.ok
const DIR = path.dirname(fileURLToPath(import.meta.url))
const blocked = async url => { try { await fetch(url, { signal: AbortSignal.timeout(4000) }); return false } catch (e) { return /blocked by test\/no-net/.test(String(e && e.cause && e.cause.message || e.message)) } }
ok(await blocked('https://towipxebbouslkhygfvb.supabase.co/rest/v1/'), 'this test process cannot reach the production database')
ok(await blocked('https://livelobbi.com/'), 'nor livelobbi.com')
ok(await blocked('https://www.tiktok.com/'), 'nor TikTok')
ok(await blocked('http://1.1.1.1/'), 'nor a bare internet address')
const child = spawnSync(process.execPath, ['-e', "fetch('https://api.stripe.com/').then(() => console.log('REACHED'), e => console.log(String(e.cause && e.cause.message || e.message)))"], { encoding: 'utf8', timeout: 15000 })
ok(/blocked by test\/no-net/.test(child.stdout), 'a Node process started by a test is blocked too (' + child.stdout.trim().slice(0, 80) + ')')
const local = spawnSync(process.execPath, ['-e', "require('net').createServer().listen(0, '127.0.0.1', function () { const p = this.address().port; fetch('http://127.0.0.1:' + p).catch(() => {}).finally(() => { console.log('local ok'); process.exit(0) }); this.on('connection', s => s.end('HTTP/1.1 200 OK\\r\\ncontent-length: 0\\r\\n\\r\\n')) })"], { encoding: 'utf8', timeout: 15000 })
ok(/local ok/.test(local.stdout), 'this computer stays reachable')
// every test file loads the guard
const HELPERS = new Set(['browser-kit', 'child', 'mock-realtime', 'obs-mock', 'pg', 'page', 'no-net', 'net-log', 'tally', 'hosted-relay-check', 'wire-realtime'])
const bad = fs.readdirSync(DIR).filter(f => f.endsWith('.mjs') && !HELPERS.has(f.slice(0, -4)) && !f.startsWith('_'))
  .filter(f => !/from '\.\/(tally|pg|browser-kit)\.mjs'|import '\.\/no-net\.mjs'/.test(fs.readFileSync(path.join(DIR, f), 'utf8')))
ok(!bad.length, 'every test file loads the network guard' + (bad.length ? ': missing in ' + bad.join(', ') : ''))
// every browser a test starts outside the kit's launch() denies the internet too
const loose = fs.readdirSync(DIR).filter(f => f.endsWith('.mjs') && f !== 'browser-kit.mjs').flatMap(f => fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').map((l, i) => [f, i + 1, l]))
  .filter(([, , l]) => /chromium\.launch\(/.test(l) && !/--host-resolver-rules=MAP \* ~NOTFOUND/.test(l) || /chromium\.launch\(/.test(l) && !/--no-proxy-server/.test(l)).map(([f, n]) => f + ':' + n)
ok(!loose.length, 'every other browser launch in the tests denies the internet' + (loose.length ? ': open in ' + loose.join(', ') : ''))
ok(!process.env.HTTPS_PROXY && !process.env.https_proxy && !process.env.HTTP_PROXY && !process.env.ALL_PROXY, 'no proxy settings reach the test or what it starts')
const kit = fs.readFileSync(path.join(DIR, 'browser-kit.mjs'), 'utf8')
ok(/--host-resolver-rules=MAP \* ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127\.0\.0\.1/.test(kit) && /--no-proxy-server/.test(kit), 'the test browser resolves no names but this computer and uses no proxy')
const { fail } = T.done(); process.exit(fail ? 1 : 0)
