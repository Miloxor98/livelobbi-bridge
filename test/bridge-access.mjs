// The real Bridge vouching for its linked account to pages on the same computer (/api/access), against the test database:
// what it answers, what it remembers when LiveLobbi cannot be reached, and when it forgets (QA-012, QA-028).
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto'
import { tally } from './pg.mjs'
import { makeApi, sleep, until } from './api.mjs'
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
const T = tally('bridge-access'), ok = T.ok
// These tests send requests to port 8787. If anything already answers there (the real Bridge, or one a test left running), stop before sending a thing.
if (await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { console.log('  FAIL port 8787 is free for this test (another Bridge is running: close it and run again)'); console.log('bridge-access: passed 0, failed 1'); process.exit(1) }
const api = await makeApi({ port: 8893, security: true }), x = api.x
const A = await api.acct('alpha'); await x.q(`update public.profiles set plan = 'premium', theme_addon = true where id = $1`, [A]); await x.q(`insert into public.signature_themes values ($1, 'c_halo_ks9o')`, [A])
const Bf = await api.acct('bravo')
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llba-')), B = 'http://localhost:8787'
const start = () => { const p = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: api.url, LL_SITE: 'http://127.0.0.1:9', LL_ACCESS_TTL: '400', LL_ACCESS_GRACE: '6000' }, stdio: 'ignore' }); process.on('exit', () => p.kill('SIGKILL')); return p }
let bridge = start()
const get = async () => (await fetch(B + '/api/access')).json()
const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json())
await until(async () => { try { return (await fetch(B + '/api/state')).ok } catch { return false } }, 12000, 250)
ok((await get()).ok === false, 'not linked: the Bridge vouches for nothing')
let r = await post('/api/account/link', { code: await api.code(A) }); await sleep(500)
let a = await get(); ok(r.ok && a.ok && a.handle === 'alpha' && a.premium === true && a.themes.join() === 'c_halo_ks9o' && !a.cached, 'linked: it answers for its own account, with that account\'s Premium and themes')
ok(!JSON.stringify(a).match(/secret|device|profile|[0-9a-f]{8}-[0-9a-f]{4}/), 'the answer carries no ids or secrets')
api.down = true; await sleep(600); a = await get()
ok(a.ok && a.premium === true && a.cached === true, 'LiveLobbi unreachable: the last confirmed answer is used, marked as remembered')
bridge.kill('SIGKILL'); await sleep(400); bridge = start(); await until(async () => { try { return (await fetch(B + '/api/state')).ok } catch { return false } }, 12000, 250)
a = await get(); ok(a.ok && a.cached === true, 'also after the Bridge is restarted while offline')
await sleep(6500); a = await get(); ok(a.ok === false && a.offline === true, 'when the allowed time without confirmation is over (12 hours; shortened here) it is dropped')
api.down = null; await sleep(600); a = await get(); ok(a.ok && !a.cached, 'back online: confirmed again')
await x.q(`update public.profiles set plan = 'free' where id = $1`, [A]); await sleep(600); a = await get()
ok(a.ok && a.premium === false, 'a membership that ended is reflected within the re-check time (5 minutes; shortened here)')
await x.q(`update public.profiles set plan = 'premium' where id = $1`, [A]); await sleep(600); await get()
await x.q(`update public.devices set revoked_at = now()`); await sleep(600); a = await get()
ok(a.ok === false && !a.offline && !fs.existsSync(path.join(HOME, '.livelobbi', 'access.json')), 'the computer is removed from the account: refused at once and the remembered answer is erased')
api.down = true; await sleep(600); a = await get(); api.down = null
ok(a.ok === false, 'so going offline afterwards does not bring it back')
r = await post('/api/account/link', { code: await api.code(Bf) }); await sleep(600); a = await get()
ok(r.ok && a.ok && a.handle === 'bravo' && a.premium === false && a.themes.length === 0, 'linked to another account: answers for that one only, nothing carried over')
const { fail } = T.done(); bridge.kill('SIGKILL'); await api.close().catch(() => {}); process.exit(fail ? 1 : 0)
