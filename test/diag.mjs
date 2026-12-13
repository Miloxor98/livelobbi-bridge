// scripts/ll/diag.mjs against LOCAL stand-ins only (a fake Bridge, the mock OBS, a fake relay, all on free ports; never 8787,
// never a hosted service). Checks that each part is reported correctly and that nothing secret reaches the summary.
import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './pg.mjs'
import { makeObs } from './obs-mock.mjs'
import { diagnose, format, scrub, logErrors, bridge, relay } from '../scripts/ll/diag.mjs'
const T = tally('diag'), ok = T.ok
const serve = handler => new Promise(r => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)) })
const port = s => s.address().port
let ver = '3.4.0', extra = {}
const fakeBridge = await serve((q, r) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ app: 'livelobbi-bridge', version: ver, username: 'secret_handle', state: 'live', test: false, cloud: true, games: 3, error: '', live: null, account: { linked: true }, ...extra })) })
const notBridge = await serve((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<html>some other app</html>') })
const relayHits = []; const fakeRelay = await serve((q, r) => { relayHits.push(q.url); r.writeHead(426, { 'Content-Type': 'text/plain' }); r.end('Upgrade Required: secret body text') })
const closed = await serve(() => {}); const closedPort = port(closed); await new Promise(r => closed.close(r))
const OBS_PW = 'obs-Pass-42-secret', M = await makeObs({ password: OBS_PW })
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lldiag-')), STAGING_KEY = 'sb_publishable_DIAGTESTKEY123456'
fs.writeFileSync(path.join(dir, 'check.log'), [
  'suite relay-wire: passed 17, failed 0',
  'Error: connect ECONNREFUSED 10.1.2.3:5432 password=hunter2hunter',
  'relay token refused for llk_' + 'A'.repeat(43) + ' at https://abc.supabase.co/rest/v1/rpc/relay_token?apikey=' + STAGING_KEY,
  'FAIL could not open /Users/milo/Library/thing for milo@example.com with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig',
  'all good here',
  'Unhandled rejection: token: abcdef0123456789abcdef0123456789abcdef',
].join('\n'))

// ---------- the parts ----------
let b = await bridge({ port: port(fakeBridge) })
ok(b.listening && b.kind === 'real' && b.version === '3.4.0' && b.pages === 3 && b.linked === true && b.tiktok === 'set', 'a real Bridge is recognised (version, pages, linked)')
ok(!JSON.stringify(b).includes('secret_handle'), 'the TikTok @ is never repeated, only whether one is set')
ver = '3.4.0-staging'; b = await bridge({ port: port(fakeBridge) }); ver = '3.4.0'
ok(b.kind === 'staging', 'a staging Bridge is told apart from the real one')
b = await bridge({ port: port(notBridge) })
ok(b.listening && b.kind === 'other' && /not a LiveLobbi Bridge/.test(b.note), 'something else on the port is reported as such')
b = await bridge({ port: closedPort })
ok(!b.listening && b.kind === 'none', 'nothing on the port: not running')
extra = { error: 'failed for llk_' + 'Z'.repeat(43) + ' at /home/milo/x' }; b = await bridge({ port: port(fakeBridge) }); extra = {}
ok(b.lastError && !/llk_|milo/.test(b.lastError), 'the Bridge\'s last error is shown scrubbed')
let r = await relay('http://127.0.0.1:' + port(fakeRelay) + '/?apikey=' + STAGING_KEY)
ok(r.checked && r.reachable && r.status === 426 && r.url === 'http://127.0.0.1:' + port(fakeRelay) && !JSON.stringify(r).includes('secret body'), 'a reachable relay: status and time only (no query, no reply body)')
r = await relay('http://127.0.0.1:' + closedPort)
ok(r.checked && !r.reachable && r.error, 'an unreachable relay is reported')
const hits = relayHits.length
r = await relay('https://towipxebbouslkhygfvb.supabase.co'); const r2 = await relay('https://livelobbi.com')
ok(!r.checked && !r2.checked && /production/.test(r.note) && relayHits.length === hits, 'production addresses are never probed')
ok((await relay('')).checked === false && (await relay('not a url')).checked === false, 'no or bad relay address: not checked, no error')

// ---------- scrubbing ----------
const s1 = scrub('key llk_' + 'B'.repeat(43) + ' jwt eyJabc.def.ghi pw password=abc123xyz url https://u:p@h.example/x?token=1#k=llk_x mail a.b@c.io path /Users/milo/a ip 192.168.1.5 local 127.0.0.1')
ok(!/llk_B|eyJabc|abc123xyz|u:p@|token=1|a\.b@c|milo|192\.168/.test(s1) && /127\.0\.0\.1/.test(s1), 'scrub removes keys, tokens, passwords, credentials in addresses, queries, e-mails, home folders and IPs (keeps 127.0.0.1)')
ok(scrub('the value is MyOwnSecretValue', ['MyOwnSecretValue']) === 'the value is [secret]', 'scrub removes any value it is told is secret')
const le = logErrors(fs.readFileSync(path.join(dir, 'check.log'), 'utf8'))
ok(le.count === 4 && !le.recent.some(l => /passed 17, failed 0|all good/.test(l)), 'error lines are picked out of a log (a passing summary line is not an error)')

// ---------- the whole summary ----------
const S = await diagnose({ port: port(fakeBridge), obs: { url: M.url, password: OBS_PW }, obsGuard: true, relayUrl: 'http://127.0.0.1:' + port(fakeRelay), logDir: dir, secrets: [STAGING_KEY], timeoutMs: 2000 })
ok(S.bridge.kind === 'real' && S.obs.ok && S.obs.configured && S.obs.streaming === false && S.obs.overlay.present && S.obs.guard.safe === true && S.relay.reachable && S.logs.files === 1 && S.logs.count === 4, 'diagnose: Bridge, OBS (mock), relay and logs in one summary')
const all = JSON.stringify(S) + '\n' + format(S)
ok(![OBS_PW, STAGING_KEY, 'hunter2hunter', 'llk_A', 'eyJhbGci', 'milo@example.com', '/Users/milo', '10.1.2.3', 'secret_handle', 'abcdef0123456789abcdef0123456789'].some(x => all.includes(x)), 'no password, key, token, link, e-mail, home folder, IP or @ anywhere in the summary or its printed form')
const txt = format(S)
ok(txt.split('\n').length <= 10 && /^Bridge +REAL 3\.4\.0/m.test(txt) && /^OBS .*not streaming/m.test(txt) && /heavy tests OK/.test(txt) && /^Relay .*answers/m.test(txt), 'format(): a few readable lines')
M.streaming = true
const S2 = await diagnose({ port: closedPort, obs: { url: M.url, password: OBS_PW }, obsGuard: true, timeoutMs: 1500 })
ok(S2.bridge.kind === 'none' && S2.obs.streaming === true && S2.obs.guard.safe === false && /STREAMING/.test(format(S2)) && /NOT SAFE/.test(format(S2)) && S2.relay.checked === false && S2.logs.files === 0, 'OBS streaming is shown loudly and heavy tests are marked not safe; missing parts are reported, not thrown')
M.streaming = false
const S3 = await diagnose({ port: closedPort, obs: { url: M.url, password: 'wrong-pass-xyz' }, timeoutMs: 1500 })
ok(S3.obs.ok === false && S3.obs.code === 'auth' && !JSON.stringify(S3).includes('wrong-pass-xyz'), 'a refused OBS password is reported without the password')
const S4 = await diagnose({ port: closedPort, timeoutMs: 1000 })
ok(S4.obs.configured === false && /not configured/.test(format(S4)), 'OBS not configured: said so')
ok(!M.requests.some(t => !/^Get/.test(t)), 'diagnostics sent OBS nothing but Get requests')

fakeBridge.close(); notBridge.close(); fakeRelay.close(); await M.close(); fs.rmSync(dir, { recursive: true, force: true })
const { fail } = T.done(); process.exit(fail ? 1 : 0)
