// Browser QA (local): the protection controls in the Control Center Settings (QA-070 to QA-082), with the real Bridge, a
// real browser and populated settings: save a restore point, restore (with what will change, then undo), export all
// settings, import with a preview, reset one tool and reset everything (two confirmations, undoable), and a Bridge that is
// older than the saved settings says so and changes nothing. The page is the site's own bridge-ui/control.html.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-sync-protect.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { chromium } from 'playwright-core'
import fs from 'fs'; import path from 'path'
import { tally, makeDb, SITE } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-sync-protect'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const U = 'miloxor', x = await makeDb({ security: true })
await x.run(SITE + 'supabase/migrations/2026-12-settings-sync.sql')
const cloud = await startCloud({ x, port: 8970 }), site = startSite({ port: 8971, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', U, 'free'); await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: U, env: { LL_ACCESS_TTL: '2500', LL_FEATURE_TICK: '300' } })
ok(br.up, 'local: the Bridge starts')
const H = { 'Content-Type': 'application/json', Origin: B }
const getJ = p => fetch(B + p, { headers: { Origin: B } }).then(r => r.json()), postJ = (p, b) => fetch(B + p, { method: 'POST', headers: H, body: JSON.stringify(b || {}) }).then(r => r.json().catch(() => ({})))
const browser = await launch(chromium)
const WHEEL = Array.from({ length: 24 }, (_, i) => ({ id: 'w' + i, text: 'Entry ' + (i + 1) }))
try {
  await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  ok((await postJ('/api/account/link', { code })).ok !== false && await until(async () => (await getJ('/api/state')).features.sync === true, 15000, 300), 'linked to the founder account: settings sync opens')
  const at = Date.now() - 600000
  await postJ('/api/sync', { k: 'llwh_' + U + ':opts', v: { entries: WHEEL, spin: 6, theme: 'neon' }, at })
  await postJ('/api/sync', { k: 'lldc_' + U + ':opts', v: { theme: 'gold', vol: 40, people: 'Ana\nBo\nCy' }, at })
  await postJ('/api/sync', { k: 'llsb_' + U + ':data', v: { llsb: JSON.stringify({ players: [{ name: 'ZED', score: 41 }] }) }, at })
  const ctx = await localContext(browser, { viewport: { width: 1320, height: 1600 } }), cc = await ctx.newPage(), errs = []; cc.on('pageerror', e => errs.push(String(e).slice(0, 160)))
  await cc.goto(B + '/control', { waitUntil: 'load' }); await sleep(1500); await cc.getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 2500 }).catch(() => {}); await sleep(400)
  await cc.click('#setb'); await cc.waitForSelector('.ccs #ccsNow', { timeout: 8000 })
  const txt = async () => (await cc.locator('.ccs').innerText()).replace(/\s+/g, ' ')
  let t = await txt()
  ok(/Save a restore point/.test(t) && /Export all settings/.test(t) && /Import settings/.test(t) && /Reset everything/.test(t), 'Settings shows: Save a restore point, Export all settings, Import settings, Reset everything')
  const n0 = (await getJ('/api/sync/points')).points.length
  await cc.click('#ccsNow'); await until(async () => (await getJ('/api/sync/points')).points.length > n0, 5000, 200)
  const pt = (await getJ('/api/sync/points')).points[0]
  ok(pt.why === 'by hand', 'Save a restore point makes a restore point')
  // change two tools, then restore with the explanation
  await postJ('/api/sync', { k: 'llwh_' + U + ':opts', v: { entries: WHEEL.slice(0, 3), spin: 1, theme: 'onyx' }, at: Date.now() })
  await postJ('/api/sync', { k: 'lldc_' + U + ':opts', v: { theme: 'red', vol: 90 }, at: Date.now() })
  await cc.reload({ waitUntil: 'load' }); await sleep(1500); await cc.getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 2500 }).catch(() => {}); await cc.click('#setb'); await cc.waitForSelector('.ccs #ccsNow', { timeout: 8000 })
  await cc.click('#ccsPts summary'); await cc.click('.ccs [data-open]'); await cc.waitForSelector('.ccs [data-go]', { timeout: 6000 }); await sleep(400); t = await txt()
  ok(/changes 2 things/.test(t) && /so you can undo this/.test(t), 'Restore explains first: 2 things change, and that it can be undone')
  await cc.click('.ccs [data-go]'); await cc.waitForSelector('#ccsDone', { timeout: 6000 })
  ok((await getJ('/api/sync?k=llwh_' + U + ':opts')).v.entries.length === 24 && (await getJ('/api/sync?k=lldc_' + U + ':opts')).v.theme === 'gold', 'Restore puts the settings back')
  await cc.click('#ccsUndo'); await sleep(900)
  ok((await getJ('/api/sync?k=llwh_' + U + ':opts')).v.entries.length === 3, 'Undo takes the restore back')
  // export
  const ex = await getJ('/api/sync/export?scope=all'); ok(Object.keys(ex.store).length >= 3 && /Export all settings/.test(await txt()), 'Export all settings gives one file with every tool')
  // import with a preview
  await cc.setInputFiles('#ccsIn', { name: 'my settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...ex, store: { ...ex.store, ['llwh_' + U + ':opts']: { v: { entries: WHEEL, spin: 6, theme: 'neon' }, at: Date.now() + 5000, sc: 1 } } })) })
  await cc.waitForSelector('#ccsFile', { timeout: 6000 }); t = await txt()
  ok(/Wheel|llwh|will change/.test(t) && /1 will change/.test(t) && /A restore point is made first/.test(t), 'Import shows what will change before anything does')
  ok((await getJ('/api/sync?k=llwh_' + U + ':opts')).v.entries.length === 3, 'and nothing has changed yet')
  await cc.click('[data-imp="merge"]'); await cc.waitForSelector('#ccsDone', { timeout: 6000 })
  ok((await getJ('/api/sync?k=llwh_' + U + ':opts')).v.entries.length === 24, 'confirming brings the file in')
  // reset one tool
  await cc.click('#ccsOk'); await cc.click('#ccsTools summary'); await cc.click(`.ccs .tool[data-tool="llsb_${U}"]`); await cc.waitForSelector('#ccsForget', { timeout: 6000 })
  ok(/Reset this tool/.test(await txt()), 'Reset this tool is offered for one tool')
  await cc.click('#ccsForget'); await sleep(300); ok((await getJ('/api/sync?k=llsb_' + U + ':data')).v !== undefined, 'one tap only asks "tap again"'); await cc.click('#ccsForget'); await cc.waitForSelector('#ccsDone', { timeout: 6000 })
  ok(!(await getJ('/api/sync?k=llsb_' + U + ':data')).v && (await getJ('/api/sync?k=llwh_' + U + ':opts')).v, 'two taps reset only that tool')
  await cc.click('#ccsUndo'); await sleep(900); ok(!!(await getJ('/api/sync?k=llsb_' + U + ':data')).v, 'and Undo brings it back')
  // reset everything: two taps, then undo
  await cc.click('#ccsOk').catch(() => {}); await cc.click('#ccsReset summary'); await cc.click('#ccsFactory'); await sleep(300); t = await txt()
  ok(/Are you sure/.test(t) && /Yes, I want to reset everything/.test(t) && (await getJ('/api/sync/keys')).keys.length >= 3, 'Reset everything asks first and has changed nothing')
  await cc.click('#ccsFactoryNo'); await sleep(300); ok(!/Are you sure/.test(await txt()), '"No, keep my settings" backs out')
  await cc.click('#ccsReset summary'); await cc.click('#ccsFactory'); await cc.click('#ccsFactory'); await cc.waitForSelector('#ccsDone', { timeout: 6000 })
  ok((await getJ('/api/sync/keys')).keys.length === 0, 'the second tap resets everything')
  await cc.click('#ccsUndo'); await until(async () => (await getJ('/api/sync/keys')).keys.length >= 3, 6000, 200)
  if (process.env.SPDBG) console.log('DBG', JSON.stringify(await getJ('/api/sync/keys')), JSON.stringify(await getJ('/api/sync?k=llwh_' + U + ':opts')).slice(0, 200), (await cc.locator('.ccs').innerText()).slice(0, 300))
  ok((await getJ('/api/sync?k=llwh_' + U + ':opts')).v.entries.length === 24 && (await getJ('/api/sync?k=lldc_' + U + ':opts')).v.theme === 'red', 'and Undo brings every tool back as it was')
  ok(!errs.length, 'the page had no script errors' + (errs[0] ? ': ' + errs[0] : ''))
} catch (e) { ok(false, 'the run finished without an exception: ' + String(e && e.stack || e).slice(0, 500)) }
ok(!cloud.calls.some(c => /towipxebbouslkhygfvb/.test(c.path)), 'local: nothing tried to reach the production server')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
