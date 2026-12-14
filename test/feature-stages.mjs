// Feature stages from Headquarters (A4-2, site supabase/migrations/2026-12-hq-plus.sql, stages.mjs, features.mjs): the rule
// itself, the stage reader with a pretend clock, then the real Bridge against the test database behind the API stand-in.
// Checks: a stage set in Headquarters reaches a running Bridge without a release, the Bridge's own routes follow it (not just
// a button), capture, census and diag never open past testers even when the server answer says so, a broken answer is
// ignored, an unreachable server keeps the last answer only for a short while and then the built-in table applies, "turned
// off" closes a feature even for the founder, and Undo brings the built-in stage back. Local only: every process this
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
ok(Object.keys(FEATURES).every(f => ruleOf(f, null) === 'testers'), 'no stage from the server: every feature follows the built-in table (team and testers, as today)')
ok(ruleOf('moments', 'public') === 'plans' && ruleOf('capture', 'public') === 'testers' && ruleOf('diag', 'beta') === 'testers' && ruleOf('census', 'disabled') === 'off', 'released: plans for a sold feature; team-only features never past testers (but they can be turned off)')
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
const bridge = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' ' + nonet).trim(), HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: api.url, LL_SITE: 'http://127.0.0.1:9',
  LL_ACCESS_TTL: '1500', LL_ACCESS_GRACE: '6000', LL_FEATURE_TICK: '300', LL_TEAM_GRACE: '1500', LL_STAGE_EVERY: '700', LL_STAGE_KEEP: '3500' }, stdio: 'ignore' })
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
await setStage('moments', r.was)
s = await waitState(v => v.features.moments === true)
ok(!!s && (await x.q(`select count(*)::int n from public.capability_audit where action = 'stage_set'`))[0].n === 3, 'Undo puts the earlier stage back; every change is in the audit history')
await setStage('moments', null)
s = await waitState(v => !('moments' in v.stages.stages))
ok(!!s && s.features.moments === true, 'back to the built-in stage: the founder keeps it (team only), as before any stage was set')
} catch (e) { ok(false, 'the test stopped: ' + String(e && e.message || e).split('\n')[0].slice(0, 240)) }
const { fail } = T.done(); bridge.kill('SIGKILL'); await api.close().catch(() => {}); try { fs.rmSync(HOME, { recursive: true, force: true }) } catch {}
process.exit(fail ? 1 : 0)
