// Team-only features are unlocked by the linked account's entitlement on LiveLobbi's server, never by the @ typed into
// the app. Runs the real Bridge against the test database: typed team handle with no link, a linked ordinary account,
// early access to one feature, the founder entitlement, an offline remembered answer, and a revoked entitlement.
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './pg.mjs'
import { makeApi, sleep, until } from './api.mjs'
import { makeFeatures, FEATURES } from '../features.mjs'
import { makeActions } from '../actions.mjs'
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
const T = tally('features'), ok = T.ok
ok(Object.values(FEATURES).every(v => v === 'dev' || v === 'public'), 'every feature is dev or public')
for (const f of ['voice', 'moments', 'capture', 'essentials', 'lobbiview', 'moderation', 'playground', 'school', 'sync', 'fx', 'arcade', 'diag', 'gamenight']) ok(FEATURES[f] === 'dev', f + ' is team-only')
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
const start = (extra = {}) => { const p = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: api.url, LL_SITE: 'http://127.0.0.1:9', LL_ACCESS_TTL: '2500', LL_ACCESS_GRACE: '6000', LL_FEATURE_TICK: '300', LL_TEAM_GRACE: '1500', ...extra }, stdio: 'ignore' }); process.on('exit', () => p.kill('SIGKILL')); return p }
let bridge = start()
const state = async () => (await fetch(B + '/api/state')).json(), code = async u => (await fetch(B + u)).status
const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
const settle = async () => { for (let i = 0; i < 7; i++) { await state(); await sleep(500) } return state() }
// unreleased theme art in the Bridge's own folder (devart.mjs)
fs.mkdirSync(path.join(HOME, '.livelobbi', 'dev-art', 'gold-next', 'dark'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.livelobbi', 'dev-art', 'gold-next', 'dark', 'set.json'), '{"files":[]}')
const ART = '/dev-art/gold-next/dark/set.json'
await until(async () => { try { return (await fetch(B + '/api/state')).ok } catch { return false } }, 12000, 250)
let s = await settle()
ok(s.username === 'miloxor' && Object.values(s.features).every(v => v === false), 'the team @ typed into the app, computer not linked: every team-only feature stays off')
ok(s.fxDev === false && (await (await fetch(B + '/api/fx')).json()).dev === false && s.features.fx === false && s.features.arcade === false, 'typed @ only: Overlay FX and LobbiArcade stay closed (the old handle check is gone)')
for (const u of ['/api/moments', '/api/voice', '/api/act/list', '/api/live/census']) ok(await code(u) === 404, 'typed @ only: ' + u + ' does not exist')
ok((await (await post('/api/setup', { op: 'apply', answers: { kinds: ['battle'] } })).json()).why === 'off' && (await (await fetch(B + '/api/setup')).json()).why === 'off', 'typed @ only: Guided Setup is off and changes nothing')
ok(await code(ART) === 404, 'typed @ only: the unreleased theme art is not handed out')
ok(await code('/capture') === 404 && await code('/api/capture') === 404 && (await post('/api/capture/save', {})).status === 404, 'typed @ only: the live recorder (team only) does not exist: no page, no status, no save')
ok((await post('/api/moments/config', { on: true, src: 'tiktok', exp: true })).status === 404 && (await post('/api/act', { id: 'es.flash', args: { text: 'x2' } })).status === 404, 'typed @ only: recording and actions are refused')
await (await post('/api/account/link', { code: await api.code(Plain) })).json(); s = await settle()
ok(Object.values(s.features).every(v => v === false) && await code('/api/moments') === 404 && await code(ART) === 404, 'linked to an ordinary account (still with the team @ typed): off')
await (await post('/api/account/link', { code: await api.code(Tester) })).json(); s = await settle()
ok(s.features.moments === true && s.features.voice === false && s.features.capture === false && s.features.essentials === false, 'early access to Moments unlocks Moments and nothing else')
ok(await code('/api/moments') === 200 && await code('/api/voice') === 404, 'and the routes follow')
ok(await code(ART) === 404, 'early access to one feature does not open the unreleased theme art')
ok(await code('/capture') === 404 && await code('/api/capture') === 404, 'early access to Moments does not open the live recorder (team only)')
const cf = await (await post('/api/moments/config', { src: 'tiktok', exp: true })).json()
ok(cf.cfg.src !== 'tiktok' && cf.cfg.exp === false, 'the experimental playback recording needs its own access: a Moments tester cannot switch it on')
await (await post('/api/account/link', { code: await api.code(FxT) })).json(); s = await settle()
ok(s.features.fx === true && s.fxDev === true && (await (await fetch(B + '/api/fx')).json()).dev === true && s.features.arcade === false && s.features.moments === false, 'early access to Overlay FX opens Overlay FX only (a beta tester can be given one feature)')
await (await post('/api/account/link', { code: await api.code(Founder) })).json(); s = await settle()
ok(Object.values(s.features).every(v => v === true), 'linked to the account with the founder entitlement: everything on')
ok(await code(ART) === 200 && await code('/dev-art/gold-next/dark/rig/base.webp') === 404, 'founder: the unreleased theme art is handed out, a missing picture answers 404')
// Guided Setup through the running Bridge and the real owners (setup.mjs wired in core.mjs): LobbiFlow, layout sets, Layouts, Test mode
{ const J = async (p, b) => (await (await fetch(B + p, b ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify(b) } : { headers: { Origin: B } })).json())
  const ans = { kinds: ['battle', 'social'], style: 'mix', auto: 'some', extras: ['alerts', 'gifts'], theme: 'inferno', mode: 'compact', zones: { regular: [{ id: 'face', x: 300, y: 300, w: 400, h: 500 }, { id: 'input', x: 0, y: 1820, w: 1080, h: 100 }] }, guide: { rects: [{ x: 300, y: 300, w: 400, h: 500, name: 'My face' }], regions: { game: { x: 40, y: 930, w: 800, h: 320 } } } }
  const rules0 = (await J('/api/flow')).rules.length, sets0 = (await J('/api/live')).sets.length, lay0 = await J('/api/layout')
  const plan = await J('/api/setup', { op: 'plan', answers: ans })
  ok(plan.items.some(i => i.id === 'flow.battle-win') && plan.items.some(i => i.id === 'zones') && (await J('/api/setup', { op: 'questions', answers: ans })).questions.length >= 4, 'founder: Guided Setup answers with questions and a plan')
  const r = await J('/api/setup', { op: 'apply', answers: ans })
  const rules1 = (await J('/api/flow')).rules, sets1 = (await J('/api/live')).sets, lay1 = await J('/api/layout')
  ok(r.ok && r.done.includes('flow.battle-win') && r.done.includes('set.battle') && r.done.includes('zones') && r.done.includes('layout.mode'), 'founder: apply runs through the real owners', r.skipped)
  ok(rules1.length > rules0 && rules1.some(x => x.trigger.type === 'battle') && sets1.length === sets0 + 2 && sets1.some(x => x.name === 'Battle') && lay1.mode === 'compact' && lay1.profiles.regular.some(z => z.id === 'input') && lay1.calibrated === true, 'founder: the flows, the two layout sets, the layout mode and the marked zones are really there')
  const again = await J('/api/setup', { op: 'apply', answers: ans })
  ok(again.ok && (await J('/api/flow')).rules.length === rules1.length && (await J('/api/live')).sets.length === sets1.length, 'founder: running setup a second time adds nothing twice')
  await J('/api/setup', { op: 'undo' }); const u = await J('/api/setup', { op: 'undo' })
  const lay2 = await J('/api/layout')
  ok(u.ok && (await J('/api/flow')).rules.length === rules0 && (await J('/api/live')).sets.length === sets0 && lay2.mode === lay0.mode && !lay2.profiles.regular.some(z => z.id === 'input'), 'founder: Undo takes it all back (flows, sets, mode, zones)', u) }
ok(await code('/api/moments') === 200 && await code('/api/live/census') === 200 && (await (await fetch(B + '/api/act/list')).json()).actions.some(a => a.id === 'es.flash'), 'founder: Moments, the census and actions answer')
{ const al = (await (await fetch(B + '/api/act/list')).json()).actions, pl = await (await fetch(B + '/api/act', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify({ id: 'moment.play', args: { id: 'no-such-clip' } }) })).json()
  ok(al.some(x => x.id === 'moment.play') && al.some(x => x.id === 'moment.stop') && pl.ok === false && pl.why === 'nothing to do', 'founder: a saved moment can be sent to the stream by an action; an unknown clip does nothing') }
{ const al = (await (await fetch(B + '/api/act/list')).json()).actions.map(x => x.id), act = (id, args) => fetch(B + '/api/act', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify({ id, args: args || {} }) }).then(r => r.json())
  const want = ['es.timer.start', 'es.timer.pause', 'es.timer.reset', 'es.intermission', 'es.announce.next', 'es.slides.next', 'es.slides.prev', 'es.sound.play', 'es.sound.stop']
  ok(want.every(id => al.includes(id)) && (await act('es.timer.start', { id: 'Timer 1' })).ok === true && (await act('es.intermission', { on: true })).ok === true && (await act('es.sound.play')).ok === false, 'founder: the newer Essentials tools have their actions (timer, intermission, announcements, slides, sound); a sound needs a name') }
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
// a restart while LiveLobbi cannot be asked: the playback recording stays off, but the chosen source is not forgotten
{ const CFG = path.join(HOME, '.livelobbi', 'moments', 'moments.json'), was = fs.readFileSync(CFG, 'utf8'), j = JSON.parse(was)
  bridge.kill('SIGKILL'); await until(async () => !(await fetch(B + '/api/state').then(r => r.ok, () => false)), 5000, 100)
  fs.writeFileSync(CFG, JSON.stringify({ ...j, cfg: { ...j.cfg, src: 'tiktok', exp: true } })); api.down = true; bridge = start()
  await until(async () => { try { return (await fetch(B + '/api/state')).ok } catch { return false } }, 12000, 250); s = await settle()
  const kept = () => JSON.parse(fs.readFileSync(CFG, 'utf8')).cfg
  ok(s.features.capture === false && kept().src === 'tiktok' && kept().exp === true, 'restarted while LiveLobbi cannot be asked: playback recording off, the chosen source is kept (' + kept().src + ')')
  api.down = null; await until(async () => (await state()).features.capture === true, 12000, 200); s = await settle()
  ok(s.features.capture === true && kept().src === 'tiktok', 'back online: allowed again, and the source is still the playback recording')
  bridge.kill('SIGKILL'); await until(async () => !(await fetch(B + '/api/state').then(r => r.ok, () => false)), 5000, 100)
  fs.writeFileSync(CFG, was); bridge = start(); await until(async () => { try { return (await state()).features.moments === true } catch { return false } }, 12000, 200) }
// ---- one shared answer, no bad attempts, immediate revocation, and the stricter rule for the playback recording ----
// The Bridge is started again with a 10 minute grace and a 10 minute follow tick. Anything that happens within seconds
// below can therefore only come from the fresh server answer being applied the moment it arrives.
bridge.kill('SIGKILL'); await until(async () => !(await fetch(B + '/api/state').then(r => r.ok, () => false)), 5000, 100)
bridge = start({ LL_FEATURE_TICK: '600000', LL_TEAM_GRACE: '600000' })
await until(async () => { try { return Object.values((await state()).features).every(v => v === true) } catch { return false } }, 12000, 200); s = await state()
ok(Object.values(s.features).every(v => v === true) && s.active.moments === true, 'restarted, still linked: the first server answer turns everything on and Moments resumes without waiting for a tick')
await x.q(`delete from public.ll_rate`); const n0 = api.calls.length
// forty pages opening at once, five times over, each asking what it may show and reading the state (twelve feature checks each)
for (let i = 0; i < 5; i++) { await Promise.all(Array.from({ length: 40 }, (_, j) => fetch(B + (j % 2 ? '/api/access' : '/api/state')).then(r => r.json()))); await sleep(700) }
const asked = api.calls.slice(n0).filter(c => c.fn === 'bridge_access').length, rate = await x.q(`select bucket, n from public.ll_rate`)
ok(asked >= 1 && asked <= 5, 'two hundred page requests in four seconds are answered from the one shared answer: LiveLobbi was asked ' + asked + ' times')
ok(!rate.some(r => /^bad:/.test(r.bucket)) && rate.every(r => r.n < 30), 'nothing in a normal page load counts as a bad attempt, and the per-computer limit is nowhere near ' + JSON.stringify(rate.map(r => r.bucket.slice(0, 4) + r.n)))
ok((await (await fetch(B + '/api/access')).json()).ok === true && !api.calls.slice(n0).some(c => c.fn === 'bridge_access' && !c.body.p_device), 'and every page got the linked account\'s answer')
// a genuinely wrong key is still counted and still locked out
{ const c = await x.api(); await x.as(c, 'anon'); const bad = '00000000-0000-4000-8000-000000000000'; let last; for (let i = 0; i < 22; i++) last = await x.rpc(c, 'bridge_access', { p_device: bad, p_secret: 'nope' })
  const b = (await x.q(`select n from public.ll_rate where bucket like 'bad:%'`))[0]
  ok(!!b && b.n >= 20 && last && last.ok === false && last.error === 'slow', 'a wrong computer key is still counted as a bad attempt and turned away after twenty'); await x.q(`delete from public.ll_rate`) }
// the playback recording: only on a fresh answer
ok((await state()).features.capture === true, 'founder, fresh answer: the experimental playback recording is allowed')
ok(await code('/capture') === 200 && (await (await fetch(B + '/api/capture')).json()).on !== false, 'founder: the live recorder page and status are there')
{ const r = await fetch(B + '/api/capture'); ok(r.status === 200, 'founder: the recorder answers its status') }
api.down = true; const tDown = Date.now()
const capOff = await until(async () => (await state()).features.capture === false, 6000, 100); s = await state()
ok(capOff && s.features.capture === false && s.features.moments === true && s.features.voice === true && s.active.moments === true, 'LiveLobbi cannot be asked: the playback recording is off at once (' + (Date.now() - tDown) + ' ms, no grace), while Moments and LobbiVoice keep running on the 15 minute grace')
const cf2 = await (await post('/api/moments/config', { src: 'tiktok', exp: true })).json()
ok(cf2.cfg.src !== 'tiktok' && cf2.cfg.exp === false, 'and it cannot be switched on while LiveLobbi cannot be asked')
api.down = null; ok(await until(async () => (await state()).features.capture === true, 8000, 150), 'LiveLobbi answers again: the playback recording is allowed again')
// a running playback recording stops when its permission goes (the recorder itself, with a stand-in for ffmpeg)
{ const { makeMoments } = await import('../moments.mjs'); const MH = fs.mkdtempSync(path.join(os.tmpdir(), 'llcap-')), fake = path.join(MH, 'ffmpeg.sh'); fs.writeFileSync(fake, '#!/bin/sh\nsleep 30\n', { mode: 0o755 })
  fs.mkdirSync(path.join(MH, 'moments'), { recursive: true }); fs.writeFileSync(path.join(MH, 'moments', 'moments.json'), JSON.stringify({ cfg: { on: true, exp: true, src: 'tiktok' }, items: [] }))
  let allow = true; const M = makeMoments({ HOME: MH, ffmpeg: fake, canExp: () => allow, desk: () => null }), room = { stream_url: { flv_pull_url: { FULL_HD1: 'http://127.0.0.1:9/x.flv' }, hls_pull_url: 'http://127.0.0.1:9/x.m3u8' } }
  const began = M.live(room), was = M.recording(); allow = false; M.stop(); const after = M.recording(), again = M.live(room)
  ok(began === true && was === true && after === false && again === false && M.recording() === false, 'a running playback recording stops when its permission goes, and cannot start again without it')
  // what it had buffered: pieces on disk must not outlive the permission, and nothing can be cut from them
  allow = true; M.live(room); const ring = path.join(MH, 'moments', '.ring'); fs.mkdirSync(ring, { recursive: true }); for (const n of ['r000.mkv', 'r001.mkv', 'r002.mkv']) fs.writeFileSync(path.join(ring, n), 'x'.repeat(4000))
  allow = false; const was2 = M.capOff(), left = fs.readdirSync(ring).filter(f => f.endsWith('.mkv')).length, clipped = await M.clip('After')
  ok(was2 === true && left === 0 && clipped === null && M.recording() === false, 'when the permission goes, the buffered playback pieces are deleted at once and no clip can be cut (' + left + ' pieces left, clip ' + clipped + ')')
  const cfg = JSON.parse(fs.readFileSync(path.join(MH, 'moments', 'moments.json'), 'utf8')).cfg; ok(cfg.src !== 'tiktok' && cfg.exp === false, 'and the source no longer points at the playback recording (' + cfg.src + ')'); M.close() }
// LiveLobbi only cannot be asked: the recording pauses, the choice stays, and the same LIVE is recorded again afterwards
{ const { makeMoments } = await import('../moments.mjs'); const MH = fs.mkdtempSync(path.join(os.tmpdir(), 'llcap2-')), fake = path.join(MH, 'ffmpeg.sh'); fs.writeFileSync(fake, '#!/bin/sh\nsleep 30\n', { mode: 0o755 })
  fs.mkdirSync(path.join(MH, 'moments'), { recursive: true }); fs.writeFileSync(path.join(MH, 'moments', 'moments.json'), JSON.stringify({ cfg: { on: true, exp: true, src: 'tiktok' }, items: [] }))
  let allow = true; const M = makeMoments({ HOME: MH, ffmpeg: fake, canExp: () => allow, desk: () => null }), room = { stream_url: { flv_pull_url: { FULL_HD1: 'http://127.0.0.1:9/x.flv' }, hls_pull_url: 'http://127.0.0.1:9/x.m3u8' } }
  M.live(room); allow = false; M.capOff(false); const paused = M.recording() === false && M.cfg().src === 'tiktok'; allow = true; M.capOn(); const resumed = M.recording() === true
  ok(paused && resumed, 'a pause (LiveLobbi cannot be asked) keeps the source and records the same LIVE again afterwards')
  M.ended(); M.capOn(); ok(M.recording() === false, 'after the LIVE ends nothing restarts'); M.close() }
// a fresh "no" beats the grace, and is applied when it arrives
await until(async () => (await state()).features.moments === true && (await state()).active.moments === true, 6000, 150)
await x.q(`update public.entitlements set revoked_at = now() where profile_id = $1 and kind = 'founder'`, [Founder]); const tRev = Date.now()
const gone = await until(async () => { const z = await state(); return Object.values(z.features).every(v => v === false) && z.active.moments === false }, 8000, 100); s = await state()
ok(gone && Date.now() - tRev < 4500, 'revoked: features go off and Moments stops ' + (Date.now() - tRev) + ' ms later, on the next server answer, with a 10 minute grace and tick configured (a fresh no beats the grace)')
ok(Object.values(s.features).every(v => v === false), 'the founder entitlement is revoked: every team-only feature goes off within the re-check time')
ok(s.active.moments === false && s.active.voice === false, 'and what was running stops by itself: no folder watching and no recording (listening is checked in test/voice.mjs)')
ok(await code('/api/moments') === 404 && (await post('/api/moments/clip', {})).status === 404 && (await post('/api/act', { id: 'es.flash', args: {} })).status === 404 && (await post('/api/voice/command', {})).status === 404, 'restricted actions are refused after the revocation')
ok((await fetch(B + '/api/live')).status === liveBefore && (await fetch(B + '/api/state')).ok && (await fetch(B + '/api/access')).ok, 'tools that are open to everyone keep answering exactly as before')
const { fail } = T.done(); bridge.kill('SIGKILL'); await api.close().catch(() => {}); process.exit(fail ? 1 : 0)
