// The Bridge's own local server (QA-023): a web page from any other site must not be able to change anything or read answers.
// Starts the real Bridge (no TikTok account set, tracking pointed at nothing) and talks to it the way browsers do.
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'
import WebSocket from 'ws'
import { tally } from './pg.mjs'
const T = tally('local-api'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llb-')), PORT = 8787, base = 'http://localhost:' + PORT
const p = spawn(process.execPath, [new URL('../core.mjs', import.meta.url).pathname], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: 'http://127.0.0.1:9', LL_SITE: 'http://127.0.0.1:9' }, stdio: 'ignore' })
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
ok((await post('/api/quit', SITE)).status === 200, 'the dashboard can still turn the Bridge off')
const { fail } = T.done(); p.kill('SIGKILL'); process.exit(fail ? 1 : 0)
