// Dev-only features are locked by the Bridge itself: with an ordinary account the routes, actions, recording and events
// do not exist; with the team account they work. Runs the real Bridge twice (ordinary account, then team account).
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url'
import { makeFeatures, FEATURES } from '../features.mjs'
import { makeActions } from '../actions.mjs'
import { tally } from './tally.mjs'
const T = tally('features'), ok = T.ok, wait = ms => new Promise(r => setTimeout(r, ms)), ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
// the table
ok(Object.values(FEATURES).every(v => v === 'dev' || v === 'public'), 'every feature is dev or public')
for (const f of ['voice', 'moments', 'capture', 'essentials', 'lobbiview', 'moderation', 'playground', 'school', 'sync']) ok(FEATURES[f] === 'dev', f + ' is dev-only')
const F0 = makeFeatures({ isDev: () => false }), F1 = makeFeatures({ isDev: () => true })
ok(Object.values(F0.map()).every(v => v === false) && Object.values(F1.map()).every(v => v === true), 'ordinary account: nothing; team account: everything')
ok(makeFeatures({ isDev: () => false, table: { moments: 'public', voice: 'dev' } }).can('moments') === true && F0.can('nope') === false, 'a feature is promoted one at a time; an unknown feature is never allowed')
// actions
let ran = 0; const A = makeActions({ can: f => f !== 'essentials' }); A.register('es.flash', { name: 'x' }, () => { ran++; return true }); A.register('moment.save', { name: 'y' }, () => true)
ok(A.run('es.flash', {}).ok === false && ran === 0 && !A.list().some(a => a.id === 'es.flash') && A.list().some(a => a.id === 'moment.save'), 'a locked action cannot run and is not listed; an open one is')
// the real Bridge
async function bridge(user, port) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-')); fs.mkdirSync(path.join(HOME, '.livelobbi'), { recursive: true })
  fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username: user }))
  const p = spawn(process.execPath, ['core.mjs'], { cwd: ROOT, env: { ...process.env, HOME, USERPROFILE: HOME, LL_SB_URL: 'http://127.0.0.1:9' }, stdio: 'ignore' })
  const B = 'http://127.0.0.1:8787'; for (let i = 0; i < 40; i++) { try { await fetch(B + '/api/state'); break } catch { await wait(250) } }
  const get = async u => { const r = await fetch(B + u); return { s: r.status, j: await r.json().catch(() => null) } }, post = async (u, j) => { const r = await fetch(B + u, { method: 'POST', headers: { origin: 'https://livelobbi.com' }, body: JSON.stringify(j || {}) }); return { s: r.status, j: await r.json().catch(() => null) } }
  return { p, get, post, HOME, stop: () => new Promise(r => { p.on('exit', r); p.kill() }) }
}
try { await fetch('http://127.0.0.1:8787/api/state'); console.log('features: port 8787 is in use, stop the running Bridge first'); process.exit(1) } catch {}
const N = await bridge('someoneelse'), st = await N.get('/api/state')
if (st.s !== 200) { ok(false, 'the Bridge did not start for this test'); N.p.kill(); T.done(); process.exit(1) }
ok(st.j.fxDev === false && Object.values(st.j.features).every(v => v === false), 'ordinary account: the Bridge reports every new feature as off')
for (const u of ['/api/moments', '/api/voice', '/api/act/list', '/api/live/census', '/voice-ear']) ok((await N.get(u)).s === 404, 'ordinary account: ' + u + ' does not exist')
for (const [u, b] of [['/api/moments/config', { on: true, src: 'tiktok', exp: true }], ['/api/moments/clip', {}], ['/api/moments/import', { path: '/etc/hosts' }], ['/api/act', { id: 'es.flash', args: { text: 'x2' } }], ['/api/voice/config', { on: true }]]) ok((await N.post(u, b)).s === 404, 'ordinary account: POST ' + u + ' is refused')
ok(!fs.existsSync(path.join(N.HOME, '.livelobbi', 'moments', 'sessions.json')), 'ordinary account: nothing was recorded or logged')
await N.stop(); await wait(500)
const D = await bridge('miloxor'), sd = await D.get('/api/state')
ok(sd.j.fxDev === true && Object.values(sd.j.features).every(v => v === true), 'team account: every feature on')
ok((await D.get('/api/moments')).s === 200 && (await D.get('/api/act/list')).j.actions.some(a => a.id === 'es.flash') && (await D.get('/api/live/census')).s === 200, 'team account: Moments, actions and the census answer')
await D.stop()
T.done(); process.exit(T.fail ? 1 : 0)
