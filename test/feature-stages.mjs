// Feature stages from Headquarters (A4-2, site supabase/migrations/2026-12-hq-plus.sql, stages.mjs, features.mjs): the rule
// itself, the stage reader with a pretend clock, then the real Bridge against the test database behind the API stand-in.
// Checks: a stage set in Headquarters reaches a running Bridge without a release, the Bridge's own routes follow it (not just
// a button), capture, census and diag never open past the team even when the server answer says so or an account has early
// access to them (A4-3, H2), a broken answer is ignored, an unreachable server keeps the last answer only for a short while
// and then the built-in table applies, "turned off" closes a feature even for the founder and stays off offline and across an
// offline restart until a fresh answer says otherwise (A4-3, H1), and Undo brings the built-in stage back. Local only: every process this
// starts refuses connections to anything but this computer.
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally, SITE } from './pg.mjs'
import { makeApi, sleep, until } from './api.mjs'
import { makeFeatures, ruleOf, FEATURES, NEEDS, TEAM_ONLY, STAGES } from '../features.mjs'
import { makeStages } from '../stages.mjs'
process.env.LL_TIKTOK_OFF = '1'
const T = tally('feature-stages'), ok = T.ok

// ---- the rule ----
ok(JSON.stringify(TEAM_ONLY) === '["capture","census","diag"]' && TEAM_ONLY.every(f => FEATURES[f] === 'dev' && !(f in NEEDS)), 'capture, census and diag are team only for good and never sold')
{ // the Control Center's own line, run as it is in the site
  const SITE = (process.env.LL_SITE_REPO || '/home/claude/livelobbi').replace(/\/*$/, '/'), fs = await import('node:fs'), html = fs.readFileSync(SITE + 'bridge-ui/control.html', 'utf8'), line = (/^const gateOf=.*$/m.exec(html) || [''])[0]
  const gate = (S, g) => new Function('S', 'g', line + ';return gateOf(g)')(S, g), cat = JSON.parse(fs.readFileSync(SITE + 'assets/games.json', 'utf8')).games, songs = cat.find(g => g.id === 'songs')
  ok(gate({ features: { fx: true } }, songs) === 'fx' && gate({ features: { fx: true, songs: false } }, songs) === 'songs' && gate({}, songs) === 'fx' && gate({ features: { songs: true } }, cat.find(g => g.id === 'connect4')) === 'gamenight',
    'STAGE-2 Control Center: Song Requests follows its own switch, and with an older Bridge that has none, Overlay FX as before')
  ok(cat.filter(g => g.dev).every(g => (g.feat || g.own) in FEATURES), 'every developer-only game and tool names a switch the Bridge has') }
for (const f of ['songs', 'texthooks', 'tts', 'battlegames']) { const F = makeFeatures({ isBeta: () => true, stageOf: g => g === f ? 'beta' : null }), on = Object.keys(FEATURES).filter(g => F.can(g)); ok(on.join() === f, 'STAGE-2 ' + f + ' opened for beta creators opens nothing else: ' + on) }
ok(Object.keys(FEATURES).every(f => ruleOf(f, null) === (TEAM_ONLY.includes(f) ? 'dev' : 'testers')), 'no stage from the server: every feature follows the built-in table (team and testers; capture, census and diag the team only)')
ok(ruleOf('moments', 'public') === 'plans' && ruleOf('capture', 'public') === 'dev' && ruleOf('diag', 'beta') === 'dev' && ruleOf('census', 'testers') === 'dev' && ruleOf('capture', 'ready') === 'dev' && ruleOf('census', 'disabled') === 'off' && ruleOf('diag', 'founder') === 'founder', 'released: plans for a sold feature; team-only features never past the team, not even "testers" (but they can be turned off or kept to the founder)')
ok(ruleOf('voice', 'nonsense') === 'testers' && ruleOf('nope', 'public') === 'off' && ruleOf('voice', 'ready') === 'testers', 'an unknown stage is ignored, an unknown feature is never open, ready waits with the testers')
const who = { founder: false, core: false, dev: false, beta: false, caps: [] }
const F = (stage, w) => makeFeatures({ stageOf: () => stage, isFounder: () => w.founder, isCore: () => w.core, isDev: () => w.dev, isBeta: () => w.beta, hasCap: c => w.caps.includes(c) })
const table = [
  ['disabled', { ...who, founder: true, core: true, dev: true }, false, 'turned off: not even the founder'],
  ['founder', { ...who, founder: true }, true, 'founder stage: the founder'], ['founder', { ...who, core: true, dev: true }, false, 'founder stage: not the rest of the team'],
  ['dev', { ...who, core: true }, true, 'dev stage: the team'], ['dev', { ...who, dev: true }, false, 'dev stage: not a feature tester'],
  ['testers', { ...who, dev: true }, true, 'testers: early access to the feature'], ['beta', { ...who, beta: true }, true, 'beta: a beta creator'], ['beta', { ...who }, false, 'beta: not everyone'],
  ['public', { ...who, caps: ['moments'] }, true, 'released: the plan\'s capability'], ['public', { ...who }, false, 'released: not without the capability']]
for (const [st, w, want, label] of table) ok(F(st, w).can('moments') === want, label)
ok(F('public', { ...who, caps: ['moments'] }).can('capture') === false && F('public', { ...who, beta: true }).can('diag') === false, 'a server stage can never open capture or diag to a creator')
// H2 (A4-3): early access to capture, census or diag alone (isDev true for that feature, isCore false) opens none of them, whatever the stage
{ const tester = f => makeFeatures({ stageOf: () => null, isDev: g => g === f, isCore: () => false }), staged = (st, f) => makeFeatures({ stageOf: () => st, isDev: g => g === f, isCore: () => false })
  const leaks = []; for (const f of TEAM_ONLY) for (const st of [null, 'testers', 'ready', 'beta', 'public']) if ((st ? staged(st, f) : tester(f)).can(f)) leaks.push(f + '/' + (st || 'built-in'))
  ok(!leaks.length, 'a per-feature early access grant (early:capture, early:census, early:diag) opens none of them, built in or at any stage' + (leaks.length ? ': ' + leaks.join(', ') : ''))
  ok(TEAM_ONLY.every(f => makeFeatures({ stageOf: () => 'testers', isCore: () => true }).can(f)) && makeFeatures({ stageOf: () => null, isDev: () => true, isCore: () => false }).can('voice'), 'the team (founder or early:dev) still has them; early access to an ordinary feature still works') }
let throwing = makeFeatures({ stageOf: () => { throw new Error('x') }, isDev: () => true }); ok(throwing.can('voice') === true && throwing.can('nope') === false, 'a broken stage reader falls back to the built-in table')
ok(['dev', 'founder', 'testers', 'beta', 'ready', 'public', 'disabled'].every(s => STAGES.includes(s)) && STAGES.length === 7, 'the seven stages Headquarters offers')

// ---- the stage reader (pretend clock) ----
{ let now = 1000, answer = { ok: true, stages: { moments: 'public', voice: 'everyone', 'Bad Name': 'public', capture: 'public' } }, fail = false
  const S = makeStages({ ask: async () => { if (fail) throw new Error('down'); return answer }, keep: 5000, now: () => now })
  ok(S.of('moments') === null && S.status().source === 'built-in', 'before the first answer: built-in')
  await S.refresh()
  ok(S.of('moments') === 'public' && S.of('voice') === null && !('Bad Name' in S.status().stages) && S.of('capture') === 'public' && S.status().source === 'server', 'an answer: known stages kept, odd names and unknown stages dropped (the floor is applied by the rule, not here)')
  fail = true; now += 4000; await S.refresh()
  ok(S.of('moments') === 'public' && S.status().error === 'server not reached', 'server not reached: the last answer still counts for a short while')
  now += 2000; ok(S.of('moments') === null && S.status().source === 'built-in', 'and after that the built-in table again')
  fail = false; answer = { stages: { moments: 'public' } }; await S.refresh()
  ok(S.of('moments') === null && S.status().error === 'answer not understood', 'an answer that is not a clear yes from the server is ignored')
  answer = { ok: true, stages: {} }; await S.refresh(); ok(S.of('moments') === null && S.status().source === 'server', 'nothing set on the server: every feature follows the built-in table') }

// ---- turned off stays off (A4-3, H1): the last answer is saved in the Bridge's data folder (a temporary folder here) ----
{ const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'llstagefile-')), FILE = path.join(DIR, 'stages.json')
  let now = Date.UTC(2026, 11, 14, 20, 0), answer = { ok: true, stages: { moments: 'disabled', voice: 'public' } }, fail = false
  const mk = () => makeStages({ ask: async () => { if (fail) throw new Error('down'); return answer }, keep: 600000, now: () => now, file: FILE })
  let S = mk(); await S.refresh()
  const disk = JSON.parse(fs.readFileSync(FILE, 'utf8'))
  ok(disk.stages.moments === 'disabled' && disk.at === now && (fs.statSync(FILE).mode & 0o077) === 0, 'a good answer is saved in the Bridge\'s own data folder (only this user can read it)')
  ok(!FILE.startsWith(path.join(os.homedir(), '.livelobbi')) && !fs.existsSync(path.join(DIR, 'stages.json.tmp')), 'the test writes to a temporary folder, never the real Bridge\'s; no half-written file is left')
  fail = true; now += 11 * 60000; await S.refresh()
  ok(S.of('moments') === 'disabled' && S.of('voice') === null && S.status().source === 'built-in', '11 minutes without the server: the turned-off feature stays off, other stages go back to the built-in table')
  ok(/^turned off by LiveLobbi \(last answer Dec 14, \d{1,2}:00 [AP]M\)$/.test(S.status().turnedOff.moments || ''), 'status says "turned off by LiveLobbi (last answer <time>)": ' + S.status().turnedOff.moments)
  now += 30 * 86400000; ok(S.of('moments') === 'disabled', 'a month later still off: no time limit')
  // a restart while offline
  S = mk(); ok(S.of('moments') === 'disabled' && S.of('voice') === null && S.status().stages.moments === 'disabled' && /turned off by LiveLobbi/.test(S.status().turnedOff.moments), 'offline start with a saved "turned off": off from the first second; a saved "released" never counts after a restart')
  // a fresh answer reopens
  fail = false; answer = { ok: true, stages: { voice: 'public' } }; await S.refresh()
  ok(S.of('moments') === null && !('moments' in S.status().turnedOff) && !JSON.parse(fs.readFileSync(FILE, 'utf8')).stages.moments, 'a fresh answer without "turned off" reopens it (and the saved file follows)')
  S = mk(); fail = true; ok(S.of('moments') === null, 'and after another offline restart it stays open')
  // a corrupt file
  fail = false; answer = { ok: true, stages: { moments: 'disabled' } }; await mk().refresh(); answer = { ok: true, stages: { moments: 'disabled', fx: 'disabled' } }; await mk().refresh()
  fs.writeFileSync(FILE, '{"v":1,"at":12,"stages":{"moments":"disab')
  fail = true; S = mk(); ok(S.of('moments') === 'disabled' && S.of('fx') === null, 'a broken file is skipped without an error and the copy before it is used: still off')
  fs.writeFileSync(FILE + '.bak', 'not json at all'); S = mk(); ok(S.of('moments') === null && S.status().source === 'built-in', 'both copies broken: ignored safely, the built-in table')
  fs.writeFileSync(FILE, JSON.stringify({ v: 1, at: 'yesterday', stages: { moments: 'disabled', 'Bad Name': 'disabled', voice: 'everyone', fx: 7, arcade: 'disabled' } }))
  S = mk(); ok(S.of('moments') === 'disabled' && S.of('arcade') === 'disabled' && S.of('voice') === null && S.of('fx') === null && /unknown time/.test(S.status().turnedOff.moments), 'a file with odd entries: the readable "turned off" ones are kept, the rest dropped')
  fs.writeFileSync(FILE, '[]'); fs.rmSync(FILE + '.bak'); S = mk(); ok(S.of('moments') === null, 'a file of the wrong shape is ignored')
  fs.rmSync(DIR, { recursive: true, force: true }) }

// ---- the real Bridge ----
if (await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { console.log('  FAIL port 8787 is free for this test (another Bridge is running: close it and run again)'); T.done(); process.exit(1) }
const api = await makeApi({ port: 8897, security: true }), x = api.x
for (const f of ['2026-12-capabilities.sql', '2026-12-founder-hq.sql', '2026-12-beta.sql', '2026-12-hq-plus.sql']) await x.run(SITE + 'supabase/migrations/' + f)
const Plain = await api.acct('stageplain'), Boss = await api.acct('stageboss')
await x.q(`update public.profiles set is_admin = true where id = $1`, [Boss]); await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [Boss])
const setStage = async (f, s) => { await x.as(x.user, 'authenticated', Boss); return x.rpc(x.user, 'hq_set_feature_stage', { p_feature: f, p_stage: s, p_note: null }) }
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llstage-')), B = 'http://localhost:8787'
fs.mkdirSync(path.join(HOME, '.livelobbi'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username: 'stageplain' }))
const nonet = '--import=' + new URL('./no-net.mjs', import.meta.url).href
const startBridge = () => spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' ' + nonet).trim(), HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: api.url, LL_SITE: 'http://127.0.0.1:9',
  LL_ACCESS_TTL: '1500', LL_ACCESS_GRACE: '6000', LL_FEATURE_TICK: '300', LL_TEAM_GRACE: '1500', LL_STAGE_EVERY: '700', LL_STAGE_KEEP: '3500' }, stdio: 'ignore' })
let bridge = startBridge()
process.on('exit', () => bridge.kill('SIGKILL'))
const state = async () => (await fetch(B + '/api/state')).json(), code = async u => (await fetch(B + u)).status
const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
const waitState = (want, ms = 9000) => until(async () => { try { const s = await state(); return want(s) ? s : null } catch { return null } }, ms, 200)
try {
await until(async () => { try { return (await fetch(B + '/api/state')).ok } catch { return false } }, 12000, 250)
await (await post('/api/account/link', { code: await api.code(Plain) })).json()
let s = await waitState(v => v.account && v.account.linked && v.stages && v.stages.source === 'server')
ok(!!s && Object.values(s.features).every(v => v === false) && await code('/api/moments') === 404, 'linked to a creator, nothing set on the server: every team-only feature stays off')
ok(api.calls.some(c => c.fn === 'feature_stages_public' && !c.body.p_device && !c.body.p_secret), 'the Bridge asks for the stages without sending its key')
await x.q(`insert into public.capability_grants (profile_id, capability_id, source) values ($1, 'moments', 'individual')`, [Plain])
await setStage('moments', 'public')
s = await waitState(v => v.features.moments === true)
ok(!!s && s.stages.stages.moments === 'public' && await code('/api/moments') === 200 && s.features.voice === false, 'Moments released in Headquarters: a creator with the Moments capability gets it within seconds, the route answers, nothing else opens')
// a server answer that tries to open team-only features
api.after = (fn, body, v) => { if (fn === 'feature_stages_public' && v && v.stages) Object.assign(v.stages, { capture: 'public', census: 'public', diag: 'beta' }) }
await sleep(2000); s = await state()
ok(s.stages.stages.capture === 'public' && s.features.capture === false && s.features.census === false && s.features.diag === false && await code('/api/live/census') === 404, 'an answer claiming capture, census and diag are public opens none of them (the floor in the Bridge)')
api.after = null
// the server cannot be reached
api.down = (fn) => fn === 'feature_stages_public'
await sleep(1500); s = await state()
ok(s.features.moments === true, 'server not reached for a moment: the last answer still counts (no switch-off mid-LIVE)')
s = await waitState(v => v.features.moments === false, 9000)
ok(!!s && s.stages.source === 'built-in' && await code('/api/moments') === 404, 'not reached for longer: the built-in table again (team only), and the route closes')
api.down = null
s = await waitState(v => v.features.moments === true)
ok(!!s, 'reached again: the stage from Headquarters applies again')
// turned off, even for the founder; then Undo
await (await post('/api/account/link', { code: await api.code(Boss) })).json()
s = await waitState(v => v.account && v.account.handle === 'stageboss' && v.features.voice === true)
ok(!!s && s.features.moments === true, 'the founder: everything on')
const r = await setStage('moments', 'disabled')
s = await waitState(v => v.features.moments === false)
ok(!!s && s.features.voice === true && await code('/api/moments') === 404, 'turned off in Headquarters: Moments closes even for the founder, the rest stays on')
ok(/^turned off by LiveLobbi \(last answer /.test((s && s.stages.turnedOff || {}).moments || '') && JSON.parse(fs.readFileSync(path.join(HOME, '.livelobbi', 'stages.json'), 'utf8')).stages.moments === 'disabled', 'the Bridge shows "turned off by LiveLobbi (last answer ...)" and saved the answer in its data folder (a temporary one here)')
// H1: the server cannot be reached for longer than the 10 minute window (3.5 s here), then the Bridge restarts while still offline
api.down = (fn) => fn === 'feature_stages_public'
await sleep(5000); s = await state()
ok(s.features.moments === false && s.stages.source === 'built-in' && s.features.voice === true, 'server not reached past the window: Moments stays off (it does not fall back to the built-in "team" stage)')
bridge.kill('SIGKILL'); await until(async () => { try { await fetch(B + '/api/state', { signal: AbortSignal.timeout(400) }); return false } catch { return true } }, 6000, 200)
bridge = startBridge()
s = await waitState(v => v.account && v.account.handle === 'stageboss' && v.features.voice === true, 15000)
ok(!!s && s.features.moments === false && s.stages.source === 'built-in' && /turned off by LiveLobbi/.test(s.stages.turnedOff.moments || '') && await code('/api/moments') === 404, 'restarted while offline: Moments is still off from the saved answer, the route stays closed')
api.down = null
await setStage('moments', r.was)
s = await waitState(v => v.features.moments === true)
ok(!!s && (await x.q(`select count(*)::int n from public.capability_audit where action = 'stage_set'`))[0].n === 3, 'Undo puts the earlier stage back; every change is in the audit history')
await setStage('moments', null)
s = await waitState(v => !('moments' in v.stages.stages))
ok(!!s && s.features.moments === true, 'back to the built-in stage: the founder keeps it (team only), as before any stage was set')
} catch (e) { ok(false, 'the test stopped: ' + String(e && e.message || e).split('\n')[0].slice(0, 240)) }
const { fail } = T.done(); bridge.kill('SIGKILL'); await api.close().catch(() => {}); try { fs.rmSync(HOME, { recursive: true, force: true }) } catch {}
process.exit(fail ? 1 : 0)
