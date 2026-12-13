// The Bridge's own local server (QA-023): a web page from any other site must not be able to change anything or read answers.
// Starts the real Bridge (no TikTok account set, tracking pointed at nothing) and talks to it the way browsers do.
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'
import WebSocket from 'ws'
import { tally } from './pg.mjs'
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
const T = tally('local-api'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
// These tests send requests to port 8787. If anything already answers there (the real Bridge, or one a test left running), stop before sending a thing.
if (await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { console.log('  FAIL port 8787 is free for this test (another Bridge is running: close it and run again)'); console.log('local-api: passed 0, failed 1'); process.exit(1) }
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llb-')), PORT = 8787, base = 'http://localhost:' + PORT
let bridgeErr = ''
const p = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: 'http://127.0.0.1:9', LL_SITE: 'http://127.0.0.1:9' }, stdio: 'ignore' })
p.stderr && p.stderr.on('data', d => { bridgeErr = (bridgeErr + d).slice(-4000) })
process.on('exit', () => p.kill('SIGKILL'))
let up = false; for (let i = 0; i < 40 && !up; i++) { await sleep(250); try { up = (await fetch(base + '/api/state')).ok } catch {} }
ok(up, 'the Bridge starts')
const post = (pathname, origin, body = {}) => fetch(base + pathname, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) })
const EVIL = 'https://evil.example', SITE = 'https://livelobbi.com'
for (const [pn, body] of [['/api/user', { username: 'hijacked' }], ['/api/test', { on: true }], ['/api/backup?u=miloxor', { items: { llx: { v: 'x', at: 1 } } }], ['/api/account/unlink', {}], ['/api/quit', {}]])
  ok((await post(pn, EVIL, body)).status === 403, `another website cannot POST ${pn.split('?')[0]}`)
ok((await (await fetch(base + '/api/state')).json()).username !== 'hijacked', 'and nothing changed')
let r = await fetch(base + '/api/state', { headers: { Origin: EVIL } })
ok(r.headers.get('access-control-allow-origin') !== '*' && r.headers.get('access-control-allow-origin') !== EVIL, 'another website cannot read the Bridge\'s answers (the browser blocks them)')
r = await fetch(base + '/api/state', { headers: { Origin: SITE } })
ok(r.ok && r.headers.get('access-control-allow-origin') === SITE, 'livelobbi.com pages can read the Bridge state')
ok((await post('/api/backup?u=miloxor', SITE, { items: { llx: { v: 'x', at: 1 } } })).status === 200, 'livelobbi.com pages can save settings')
ok((await post('/api/backup?u=miloxor', 'http://localhost:8787', { items: {} })).status === 200, 'the Bridge\'s own pages can')
ok((await post('/api/backup?u=miloxor', '', { items: {} })).status === 200, 'apps that are not web pages (no Origin) can')
const ws = (origin) => new Promise(res => { const w = new WebSocket('ws://localhost:' + PORT, origin ? { origin } : {}); let hello = false; w.on('message', () => { hello = true }); w.on('close', () => res(hello)); w.on('error', () => res(false)); setTimeout(() => { res(hello); try { w.close() } catch {} }, 700) })
ok(await ws(EVIL) === false, 'another website cannot open the Bridge\'s live connection')
ok(await ws(SITE) === true, 'overlays on livelobbi.com can')
ok(await ws('') === true, 'local tools without an Origin can')
// ---------- who can reach the Bridge over the network (QA-024) ----------
const lanIp = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address)[0]
ok((await (await fetch(base + '/api/access')).json()).ok === false, 'a Bridge with no linked account vouches for nothing')
if (!lanIp) console.log('  (this machine has no network address: network tests skipped)')
else {
  const lan = 'http://' + lanIp + ':' + PORT, refused = async u => { try { await fetch(u); return false } catch { return true } }
  ok(await refused(lan + '/api/state'), 'by default the Bridge cannot be reached from the network at all')
  ok((await post('/api/lan', EVIL, { on: true })).status === 403, 'another website cannot turn network access on')
  let r = await (await post('/api/lan', '', { on: true })).json(); const key = r.key
  ok(r.ok && r.on && key.length >= 30 && r.links[0].includes(lanIp), 'the streamer turns it on from this computer and gets a private link, once')
  ok(!fs.readFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), 'utf8').includes(key), 'only a fingerprint of the network key is saved')
  await sleep(300)
  ok((await fetch(lan + '/api/state')).status === 401 && (await fetch(lan + '/control')).status === 401, 'from the network, without the key: refused')
  ok((await fetch(lan + '/api/state?lan=' + 'x'.repeat(32))).status === 401 && (await fetch(lan + '/api/state', { headers: { Cookie: 'll_lan=' + 'y'.repeat(32) } })).status === 401, 'a wrong key: refused')
  ok((await fetch(lan + '/api/quit', { method: 'POST' })).status === 401 && (await fetch(lan + '/api/user', { method: 'POST', body: '{"username":"x"}' })).status === 401, 'no control endpoint answers the network without the key')
  r = await fetch(lan + '/api/state?lan=' + key, { redirect: 'manual' })
  ok(r.status === 302 && /ll_lan=.*HttpOnly/.test(r.headers.get('set-cookie') || '') && !r.headers.get('location').includes(key), 'the private link signs the other computer in and takes the key out of the address')
  ok((await fetch(lan + '/api/state', { headers: { Cookie: 'll_lan=' + key } })).status === 200, 'with the key: works')
  ok((await fetch(lan + '/api/lan', { headers: { Cookie: 'll_lan=' + key } })).status === 403 && (await fetch(lan + '/api/lan', { method: 'POST', headers: { Cookie: 'll_lan=' + key, 'Content-Type': 'application/json' }, body: '{"on":true}' })).status === 403, 'even with the key, another computer cannot change the network setting or get a new key')
  const wsl = (q, cookie) => new Promise(res => { const w = new WebSocket('ws://' + lanIp + ':' + PORT + '/' + q, cookie ? { headers: { Cookie: cookie } } : {}); let hello = false; w.on('message', () => { hello = true }); w.on('close', () => res(hello)); w.on('error', () => res(false)); setTimeout(() => { res(hello); try { w.close() } catch {} }, 700) })
  ok(await wsl('') === false && await wsl('?lan=' + key) === true && await wsl('', 'll_lan=' + key) === true, 'the live connection from the network: only with the key')
  ok((await fetch(base + '/api/state')).ok && await ws(SITE) === true, 'pages on this computer are unaffected')
  const r2 = await (await post('/api/lan', '', { on: true })).json(); await sleep(300)
  ok((await fetch(lan + '/api/state', { headers: { Cookie: 'll_lan=' + key } })).status === 401 && (await fetch(lan + '/api/state', { headers: { Cookie: 'll_lan=' + r2.key } })).status === 200, 'making a new key stops the old one')
  await post('/api/lan', '', { on: false }); await sleep(300)
  ok(await refused(lan + '/api/state'), 'turned off: the network cannot reach the Bridge again')
}
// QA-052: turning network access on or off rebuilds the listeners; a request that came in over IPv6
// (what "localhost" means on many Macs) must still get its answer
{ const v6 = 'http://[::1]:' + PORT, pj = async (on) => { try { const r = await fetch(v6 + '/api/lan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) }); return (await r.json()).on === on } catch (e) { return 'error: ' + (e.cause && e.cause.message || e.message) } }
  let has6 = false; try { has6 = (await fetch(v6 + '/api/state')).ok } catch {}
  if (!has6) console.log('  (no IPv6 loopback here: the IPv6 toggle check is skipped)')
  else { const a = await pj(true); await sleep(300); const b = await pj(false); await sleep(300); let still = false; try { still = (await fetch(v6 + '/api/state')).ok } catch (e) { still = false; console.log('  IPv6 after toggling: ' + (e.cause && e.cause.code || e.message) + '; Bridge errors: ' + (bridgeErr.split('\n').filter(l => /door|Error/.test(l)).slice(-6).join(' | ') || 'none')) }
    ok(a === true && b === true && still, 'turning network access on and off from a page reached over IPv6 gets its answer, and the IPv6 address keeps working' + (a !== true ? ' (on: ' + a + ')' : '') + (b !== true ? ' (off: ' + b + ')' : '')) } }
ok((await post('/api/quit', SITE)).status === 200, 'the dashboard can still turn the Bridge off')
const { fail } = T.done(); p.kill('SIGKILL'); process.exit(fail ? 1 : 0)
