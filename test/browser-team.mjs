// Browser QA (local): team-only features in a real browser, both ways. A computer linked to the account that holds the
// founder entitlement opens and uses Essentials, LobbiView, Moments, LobbiVoice's page, Playground, the Learning Center,
// LobbiArcade and settings sync; the same pages are refused before the link and again after the entitlement is revoked,
// while an ordinary game keeps working throughout. Real Bridge, real migrations, headless Chrome.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-team.mjs
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, probe, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-team'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8948 }), site = startSite({ port: 8947, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', 'miloxor', 'free')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor', env: { LL_ACCESS_TTL: '2500', LL_ACCESS_GRACE: '6000', LL_FEATURE_TICK: '300' } })
ok(br.up, 'local: the Bridge starts (set to the team @, not linked yet)')
const state = async () => (await fetch(B + '/api/state')).json()
const browser = await launch(chromium), ctx = await localContext(browser, { viewport: { width: 1280, height: 860 } }), P = await probe(ctx, S)
// open a page and report where it ended up, whether it opened a socket, and any script errors
const visit = async (url, wait = 1800) => { const pg = await ctx.newPage(), errs = [], socks = []; pg.on('pageerror', e => errs.push(String(e).slice(0, 160))); pg.on('websocket', w => socks.push(w.url())); await pg.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(wait); return { pg, errs, socks, closed: /\/dev-only\.html/.test(pg.url()) } }
const TEAM = [['LobbiView', `${B}/lobbiview/?u=miloxor`], ['Essentials overlay', `${B}/play/essentials/?u=miloxor`], ['Essentials controls', `${S}/play/essentials/control.html?u=miloxor`], ['Lobbi Moments', `${S}/play/moments/control.html?u=miloxor`], ['LobbiVoice', `${S}/play/voice/control.html?u=miloxor`], ['Playground', `${S}/playground/?u=miloxor`], ['Learning Center', `${S}/learn/?u=miloxor`]]
const closedAll = async when => { for (const [name, url] of TEAM) { const v = await visit(url, 1200); ok(v.closed && !v.errs.length, `local: ${when}: ${name} is refused` + (v.closed ? '' : ' (stayed on ' + v.pg.url().slice(0, 80) + ')') + (v.errs[0] ? ': ' + v.errs[0] : '')); await v.pg.close() }
  const a = await visit(`${S}/arcade/?u=miloxor`, 1200); ok(await a.pg.evaluate(() => getComputedStyle(document.getElementById('gate')).display !== 'none'), `local: ${when}: LobbiArcade shows its closed notice`); await a.pg.close() }
const gameWorks = async when => { const v = await visit(`${B}/play/trivia/?u=miloxor&theme=onyx`, 1500), m = await P.mark(); await P.send({ type: 'tq', cmd: 'start' })
  ok(!v.closed && !!(await P.wait(f => f.type === 'tqstate' && f.state && f.state.phase === 'ask', 5000, m)) && !v.errs.length, `local: ${when}: an ordinary game (Trivia) works as always`); await P.send({ type: 'tq', cmd: 'stop' }).catch(() => {}); await v.pg.close() }
try {
  // ---------- 1. the team @ alone ----------
  let s = await state(); ok(Object.values(s.features).every(v => v === false), 'local: before linking, no team-only feature is on')
  await closedAll('team @ typed, not linked'); await gameWorks('not linked')

  // ---------- 2. linked to the founder account ----------
  await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  const link = await (await fetch(B + '/api/account/link', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify({ code }) })).json()
  ok(link.ok !== false, 'local: the computer is linked to the founder account')
  ok(await until(async () => Object.values((await state()).features).every(v => v === true), 15000, 500), 'local: linked: every team-only feature turns on')
  // LobbiView: opens, connects, shows a chat line
  { const v = await visit(`${B}/lobbiview/?u=miloxor`, 2500), text = 'hello team ' + Date.now(); await P.send({ type: 'chat', user: { id: 'u2', handle: 'viewer2', name: 'Viewer Two' }, text, mid: 'bt1' })
    ok(!v.closed && await until(async () => (await v.pg.evaluate(() => document.body.innerText)).includes(text), 5000) && !v.errs.length, 'local: founder: LobbiView opens and shows a chat line' + (v.errs[0] ? ': ' + v.errs[0] : ''))
    await P.send({ type: 'chat', user: { id: 'u9', handle: 'riser', name: 'Riser', lvl: 24 }, text: 'one', mid: 'bt2' }); await P.send({ type: 'levelup', kind: 'gifter', user: { id: 'u9', handle: 'riser', name: 'Riser', lvl: 25 }, level: 25 })
    ok(await until(async () => /Riser[\s\S]*25/.test(await v.pg.evaluate(() => (document.querySelector('#bnr .bn') || {}).textContent || '')), 5000), 'local: founder: a level-up shows a recognition banner'); await v.pg.close() }
  // Essentials: the overlay answers and shows a flash sent as a shared action
  { const v = await visit(`${B}/play/essentials/?u=miloxor`, 2200), m = await P.mark(); await P.send({ type: 'es', cmd: 'hello' })
    ok(!v.closed && !!(await P.wait(f => f.type === 'esstate', 5000, m)) && !v.errs.length, 'local: founder: the Essentials overlay opens and answers' + (v.errs[0] ? ': ' + v.errs[0] : ''))
    const r = await (await fetch(B + '/api/act', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify({ id: 'es.flash', args: { text: 'X2', sec: 3 } }) })).json()
    const shown = await until(async () => v.pg.evaluate(() => /X2/i.test(document.body.textContent) || !!document.querySelector('[class*=flash], .fxp, .fl')), 4000)
    ok(r.ok === true && !!shown, 'local: founder: a shared action (x2 flash) runs and shows on the overlay ' + JSON.stringify(r).slice(0, 120)); await v.pg.close() }
  for (const [name, url, sel] of [['Essentials controls', `${S}/play/essentials/control.html?u=miloxor`, 'button'], ['Lobbi Moments', `${S}/play/moments/control.html?u=miloxor`, '.ccm .tabs [data-tab=library]'], ['LobbiVoice', `${S}/play/voice/control.html?u=miloxor`, 'button'], ['Playground', `${S}/playground/?u=miloxor`, '#tool option'], ['Learning Center', `${S}/learn/?u=miloxor`, 'button, a']]) {
    const v = await visit(url, 2500); const n = await v.pg.locator(sel).count(); ok(!v.closed && n > 0 && !v.errs.length, `local: founder: ${name} opens` + (v.errs[0] ? ': ' + v.errs[0] : n ? '' : ': ' + (await v.pg.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 160))); await v.pg.close() }
  { const a = await visit(`${S}/arcade/?u=miloxor`, 1500); ok(await a.pg.evaluate(() => getComputedStyle(document.getElementById('gate')).display === 'none') && !a.errs.length, 'local: founder: LobbiArcade opens'); await a.pg.close() }
  // Moments: a setting saves; settings sync: a value written is read back; lessons: progress saves
  const jpost = (p, b) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify(b) }).then(r => r.json().catch(() => null))
  ok((await jpost('/api/moments/config', { on: true, src: 'import', pre: 20 })).cfg.pre === 20 && (await state()).active.moments === true, 'local: founder: Moments turns on and keeps a setting')
  await jpost('/api/sync', { k: 'qa_team:opts', v: { a: 1 }, at: Date.now() }); const back = await (await fetch(B + '/api/sync?k=qa_team:opts')).json()
  ok(back && back.v && back.v.a === 1, 'local: founder: settings sync stores and returns a value')
  await gameWorks('founder linked')

  // ---------- 3. the entitlement is revoked while everything is on ----------
  // (every page and every feature check shares the Bridge's one answer, so the server never asks this computer to slow
  // down and the revocation is learned at the next re-check: about 2.5 s in this run)
  await x.q(`update public.entitlements set revoked_at = now() where profile_id = $1 and kind = 'founder'`, [F]); const tRev = Date.now()
  const off = await until(async () => { const z = await state(); return Object.values(z.features).every(v => v === false) && z.active.moments === false }, 10000, 250)
  ok(off, 'local: revoked: every team-only feature goes off and Moments stops by itself within 10 s (' + (Date.now() - tRev) + ' ms)')
  const rate = await x.q(`select bucket, n from public.ll_rate`)
  ok(!rate.some(r => /^bad:/.test(r.bucket)) && rate.every(r => r.n <= 60), 'local: the whole run registered no bad attempt and never reached the per-computer limit ' + JSON.stringify(rate.map(r => r.bucket.slice(0, 4) + r.n)))
  ok((await fetch(B + '/api/moments')).status === 404 && (await fetch(B + '/api/act', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify({ id: 'es.flash', args: { text: 'NO' } }) })).status === 404 && (await (await fetch(B + '/api/sync?k=qa_team:opts')).json()) === null, 'local: revoked: Moments, shared actions and settings sync no longer answer')
  await closedAll('revoked'); await gameWorks('revoked')
} catch (e) { ok(false, 'the run finished without an exception: ' + String(e && e.stack || e).slice(0, 400)) }
ok(!cloud.calls.some(c => /towipxebbouslkhygfvb/.test(c.path)) && !ctx.blocked.some(u => /towipxebbouslkhygfvb/.test(u)), 'local: nothing tried to reach the production server')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
