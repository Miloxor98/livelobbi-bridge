// Team-only features are unlocked by the linked account's entitlement on LiveLobbi's server, never by the @ typed into
// the app. Runs the real Bridge against the test database: typed team handle with no link, a linked ordinary account,
// early access to one feature, the founder entitlement, an offline remembered answer, and a revoked entitlement.
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './pg.mjs'
import { makeApi, sleep, until } from './api.mjs'
import { makeFeatures, FEATURES } from '../features.mjs'
import { makeActions } from '../actions.mjs'
const T = tally('features'), ok = T.ok
ok(Object.values(FEATURES).every(v => v === 'dev' || v === 'public'), 'every feature is dev or public')
for (const f of ['voice', 'moments', 'capture', 'essentials', 'lobbiview', 'moderation', 'playground', 'school', 'sync', 'fx', 'arcade']) ok(FEATURES[f] === 'dev', f + ' is team-only')
ok(makeFeatures({ isDev: f => f === 'moments' }).can('moments') === true && makeFeatures({ isDev: f => f === 'moments' }).can('voice') === false && makeFeatures({ isDev: () => true }).can('nope') === false, 'access is asked per feature; an unknown feature is never allowed')
ok(makeFeatures({ isDev: () => false, table: { moments: 'public' } }).can('moments') === true, 'a promoted feature is open to everyone')
let ran = 0; const A0 = makeActions({ can: f => f !== 'essentials' }); A0.register('es.flash', { name: 'x' }, () => { ran++; return true }); A0.register('moment.save', { name: 'y' }, () => true)
ok(A0.run('es.flash', {}).ok === false && ran === 0 && !A0.list().some(a => a.id === 'es.flash') && A0.list().some(a => a.id === 'moment.save'), 'a locked action cannot run and is not listed')
if (await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { console.log('  FAIL port 8787 is free for this test (another Bridge is running: close it and run again)'); T.done(); process.exit(1) }
const api = await makeApi({ port: 8894, security: true }), x = api.x
const Founder = await api.acct('miloxor'), Plain = await api.acct('bravo'), Tester = await api.acct('charlie')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [Founder])
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'early:moments')`, [Tester])
const FxT = await api.acct('delta'); await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'early:fx')`, [FxT])
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llft-')), B = 'http://localhost:8787'
// the app is set to the team's @ from the start: on its own that must unlock nothing
fs.mkdirSync(path.join(HOME, '.livelobbi'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username: 'miloxor' }))
const start = () => { const p = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: api.url, LL_SITE: 'http://127.0.0.1:9', LL_ACCESS_TTL: '2500', LL_ACCESS_GRACE: '6000', LL_FEATURE_TICK: '300', LL_TEAM_GRACE: '1500' }, stdio: 'ignore' }); process.on('exit', () => p.kill('SIGKILL')); return p }
let bridge = start()
const state = async () => (await fetch(B + '/api/state')).json(), code = async u => (await fetch(B + u)).status
const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
const settle = async () => { for (let i = 0; i < 7; i++) { await state(); await sleep(500) } return state() }
await until(async () => { try { return (await fetch(B + '/api/state')).ok } catch { return false } }, 12000, 250)
let s = await settle()
ok(s.username === 'miloxor' && Object.values(s.features).every(v => v === false), 'the team @ typed into the app, computer not linked: every team-only feature stays off')
ok(s.fxDev === false && (await (await fetch(B + '/api/fx')).json()).dev === false && s.features.fx === false && s.features.arcade === false, 'typed @ only: Overlay FX and LobbiArcade stay closed (the old handle check is gone)')
for (const u of ['/api/moments', '/api/voice', '/api/act/list', '/api/live/census']) ok(await code(u) === 404, 'typed @ only: ' + u + ' does not exist')
ok((await post('/api/moments/config', { on: true, src: 'tiktok', exp: true })).status === 404 && (await post('/api/act', { id: 'es.flash', args: { text: 'x2' } })).status === 404, 'typed @ only: recording and actions are refused')
await (await post('/api/account/link', { code: await api.code(Plain) })).json(); s = await settle()
ok(Object.values(s.features).every(v => v === false) && await code('/api/moments') === 404, 'linked to an ordinary account (still with the team @ typed): off')
await (await post('/api/account/link', { code: await api.code(Tester) })).json(); s = await settle()
ok(s.features.moments === true && s.features.voice === false && s.features.capture === false && s.features.essentials === false, 'early access to Moments unlocks Moments and nothing else')
ok(await code('/api/moments') === 200 && await code('/api/voice') === 404, 'and the routes follow')
const cf = await (await post('/api/moments/config', { src: 'tiktok', exp: true })).json()
ok(cf.cfg.src !== 'tiktok' && cf.cfg.exp === false, 'the experimental playback recording needs its own access: a Moments tester cannot switch it on')
await (await post('/api/account/link', { code: await api.code(FxT) })).json(); s = await settle()
ok(s.features.fx === true && s.fxDev === true && (await (await fetch(B + '/api/fx')).json()).dev === true && s.features.arcade === false && s.features.moments === false, 'early access to Overlay FX opens Overlay FX only (a beta tester can be given one feature)')
await (await post('/api/account/link', { code: await api.code(Founder) })).json(); s = await settle()
ok(Object.values(s.features).every(v => v === true), 'linked to the account with the founder entitlement: everything on')
ok(await code('/api/moments') === 200 && await code('/api/live/census') === 200 && (await (await fetch(B + '/api/act/list')).json()).actions.some(a => a.id === 'es.flash'), 'founder: Moments, the census and actions answer')
{ const al = (await (await fetch(B + '/api/act/list')).json()).actions, pl = await (await fetch(B + '/api/act', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify({ id: 'moment.play', args: { id: 'no-such-clip' } }) })).json()
  ok(al.some(x => x.id === 'moment.play') && al.some(x => x.id === 'moment.stop') && pl.ok === false && pl.why === 'nothing to do', 'founder: a saved moment can be sent to the stream by an action; an unknown clip does nothing') }
// ---- access taken away while things are running ----
const REC = fs.mkdtempSync(path.join(os.tmpdir(), 'llrec-'))
await post('/api/moments/config', { on: true, src: 'folder', folder: REC }); await sleep(900); s = await state()
const mo = await (await fetch(B + '/api/moments')).json(), liveBefore = (await fetch(B + '/api/live')).status
ok(s.active.moments === true && mo.cfg.on === true && mo.source.state === 'waiting', 'founder: Moments is on and watching the recording folder')
api.down = true; await sleep(700); s = await settle(); s = await settle()
ok(Object.values(s.features).every(v => v === false) && await code('/api/moments') === 404, 'LiveLobbi unreachable: a remembered answer is not enough, team-only features switch off')
ok(s.active.moments === false, 'and Moments stops watching while access cannot be confirmed')
api.down = null; await sleep(700); s = await settle(); s = await settle(); ok(s.features.voice === true, 'back online: on again')
const back = await fetch(B + '/api/moments').then(r => r.ok ? r.json() : null)
ok(s.active.moments === true && !!back && back.cfg.on === true && back.cfg.folder === REC, 'and Moments resumes by itself with its settings untouched')
await x.q(`update public.entitlements set revoked_at = now() where profile_id = $1 and kind = 'founder'`, [Founder]); await sleep(1600); s = await settle()
ok(Object.values(s.features).every(v => v === false), 'the founder entitlement is revoked: every team-only feature goes off within the re-check time')
ok(s.active.moments === false && s.active.voice === false, 'and what was running stops by itself: no folder watching and no recording (listening is checked in test/voice.mjs)')
ok(await code('/api/moments') === 404 && (await post('/api/moments/clip', {})).status === 404 && (await post('/api/act', { id: 'es.flash', args: {} })).status === 404 && (await post('/api/voice/command', {})).status === 404, 'restricted actions are refused after the revocation')
ok((await fetch(B + '/api/live')).status === liveBefore && (await fetch(B + '/api/state')).ok && (await fetch(B + '/api/access')).ok, 'tools that are open to everyone keep answering exactly as before')
const { fail } = T.done(); bridge.kill('SIGKILL'); await api.close().catch(() => {}); process.exit(fail ? 1 : 0)
