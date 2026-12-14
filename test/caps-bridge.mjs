// Capabilities in the Bridge (caps.mjs, features.mjs 'paid'): the rule itself, then the real Bridge against the test database
// behind the API stand-in (makeDb( in pg.mjs), before and after the site's 2026-12-capabilities.sql has run. Local only: the Bridge's server
// address is the stand-in, and every process this starts refuses connections to anything but this computer.
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally, SITE } from './pg.mjs'
import { makeApi, sleep, until } from './api.mjs'
import { makeFeatures, FEATURES, NEEDS } from '../features.mjs'
import { capsOf, FREE, PREMIUM_BEFORE } from '../caps.mjs'
process.env.LL_TIKTOK_OFF = '1'
const T = tally('caps-bridge'), ok = T.ok

// ---- the rule ----
ok(Object.values(FEATURES).every(v => ['dev', 'paid', 'public'].includes(v)), 'every feature is dev, paid or public')
ok(Object.values(FEATURES).every(v => v === 'dev'), 'nothing is paid yet: every feature stays team-only exactly as before')
ok(Object.keys(NEEDS).every(f => f in FEATURES) && !('capture' in NEEDS) && !('census' in NEEDS) && !('diag' in NEEDS), 'each sellable feature names its capability; recording experiments, census and diagnostics are never sold')
const paid = { lobbiview: 'paid', fx: 'paid', diag: 'paid', moments: 'dev' }
const F = (isDev, caps) => makeFeatures({ table: paid, isDev, hasCap: c => caps.includes(c) })
ok(F(() => false, ['lobbiview']).can('lobbiview') === true && F(() => false, ['lobbiview']).can('fx') === false, 'a paid feature opens with its capability and only that one')
ok(F(() => false, ['moments']).can('moments') === false, 'a capability never opens a team-only (dev) feature')
ok(F(f => f === 'fx', []).can('fx') === true && F(() => false, []).can('fx') === false, 'team accounts (founder, early access) still reach paid features')
ok(F(() => false, ['diag', 'lobbiview', 'fx']).can('diag') === false, 'a paid feature without a capability in the list stays closed')
ok(makeFeatures({ isDev: () => true }).can('nope') === false && makeFeatures({ table: { x: 'paid' }, hasCap: () => true, needs: {} }).can('x') === false, 'unknown features are never allowed')
ok(makeFeatures({ isDev: f => f === 'moments' }).map().moments === true && makeFeatures({ isDev: f => f === 'moments' }).map().voice === false, 'the dev gate answers as before')
ok(JSON.stringify(capsOf(null)) === JSON.stringify(FREE) && JSON.stringify(capsOf({ ok: false })) === JSON.stringify(FREE), 'no answer: free only')
ok(JSON.stringify(capsOf({ ok: true, premium: true })) === JSON.stringify([...PREMIUM_BEFORE].sort()), 'older server, Premium account: everything Premium gives today')
ok(capsOf({ ok: true, premium: true, theme: true, voices: true }).includes('addon.signature_themes') && capsOf({ ok: true, premium: false, theme: true }).every(c => c !== 'addon.signature_themes'), 'older server: the theme add-on needs Premium, as today')
ok(JSON.stringify(capsOf({ ok: true, premium: true, capabilities: ['zz', 'game.hangon', 7, 'Bad Name'] })) === '["game.hangon","zz"]', 'a server list wins over the old fields, and odd entries are dropped')

// ---- the real Bridge ----
if (await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { console.log('  FAIL port 8787 is free for this test (another Bridge is running: close it and run again)'); T.done(); process.exit(1) }
const api = await makeApi({ port: 8895, security: true }), x = api.x
const Plain = await api.acct('capplain'), Prem = await api.acct('capprem'), Founder = await api.acct('capfounder')
await x.q(`update public.profiles set plan = 'pro' where id = $1`, [Prem])
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [Founder])
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llcap-')), B = 'http://localhost:8787'
fs.mkdirSync(path.join(HOME, '.livelobbi'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username: 'capprem' }))
const nonet = '--import=' + new URL('./no-net.mjs', import.meta.url).href
const bridge = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' ' + nonet).trim(), HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: api.url, LL_SITE: 'http://127.0.0.1:9', LL_ACCESS_TTL: '1500', LL_ACCESS_GRACE: '6000', LL_FEATURE_TICK: '300', LL_TEAM_GRACE: '1500' }, stdio: 'ignore' })
process.on('exit', () => bridge.kill('SIGKILL'))
const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
const acc = async () => (await fetch(B + '/api/access')).json()
const fresh = async (want, ms = 8000) => until(async () => { const a = await acc(); return want(a) ? a : null }, ms, 250)
await until(async () => { try { return (await fetch(B + '/api/state')).ok } catch { return false } }, 12000, 250)
let a = await acc()
ok(a.ok === false && !('capabilities' in a), 'not linked: no answer (pages fall back to free), even with a Premium @ typed into the app')

await (await post('/api/account/link', { code: await api.code(Prem) })).json()
a = await fresh(v => v.ok)
ok(a && a.premium === true && JSON.stringify(a.capabilities) === JSON.stringify([...PREMIUM_BEFORE].sort()) && a.plan === 'premium', 'before the migration: a Premium account gets exactly what Premium gives today')
await x.run(SITE + 'supabase/migrations/2026-12-capabilities.sql')
a = await fresh(v => v.ok && v.capabilities.includes('lobbiview'))
ok(!!a && PREMIUM_BEFORE.every(c => a.capabilities.includes(c)) && a.plan === 'premium', 'after the migration: the server\'s list arrives and still includes everything from before')
const s1 = await (await fetch(B + '/api/state')).json()
ok(Object.values(s1.features).every(v => v === false), 'a Premium account still gets no team-only feature (capabilities do not open dev features)')

await (await post('/api/account/link', { code: await api.code(Plain) })).json()
a = await fresh(v => v.ok && v.handle === 'capplain')
ok(!!a && JSON.stringify(a.capabilities) === JSON.stringify(FREE) && a.plan === 'free', 'an ordinary account: the free list only (never the previous account\'s)')
await x.q(`insert into public.capability_grants (profile_id, plan_id, source, ends_at) values ($1, 'elite', 'promo', now() + interval '1 hour')`, [Plain])
a = await fresh(v => v.ok && v.capabilities.includes('arcade'))
ok(!!a && a.plan === 'elite', 'a grant made on the server reaches the Bridge without a restart')
await x.q(`update public.capability_grants set revoked_at = now() where profile_id = $1`, [Plain])
a = await fresh(v => v.ok && !v.capabilities.includes('arcade'))
ok(!!a && a.plan === 'free', 'a revoke reaches the Bridge within the re-check time')

await (await post('/api/account/link', { code: await api.code(Founder) })).json()
await fresh(v => v.ok && v.handle === 'capfounder')
const s2 = await until(async () => { const s = await (await fetch(B + '/api/state')).json(); return Object.values(s.features).every(v => v === true) ? s : null }, 8000, 300)
a = await acc()
ok(!!s2 && JSON.stringify(a.capabilities) === JSON.stringify(FREE), 'founder: every team-only feature on as before, and no plan capabilities from founder status alone')

const { fail } = T.done(); bridge.kill('SIGKILL'); await api.close().catch(() => {}); try { fs.rmSync(HOME, { recursive: true, force: true }) } catch {}
process.exit(fail ? 1 : 0)
