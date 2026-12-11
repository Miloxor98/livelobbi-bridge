// Browser QA (local): pages that keep values of their own in the browser (saved arrangements on a control page, the
// arcade hub and its stream page, the Control Center, Essentials' and LobbiVoice's page state), with the real Bridge.
//   - the reported bug: two pages in one browser, one changes a setting twice and is reloaded straight away, the other
//     saves its own value in between. The first page must come back with its LATEST change. Checked for an ordinary
//     account (the old settings backup is in use) and for an account with settings sync (LobbiSync is in use).
//   - with settings sync: every value has its own time, so a page never puts back another page's older value; what a
//     second browser held from before is carried over without replacing anything and without being lost; interface
//     state stays on its own computer; the old backup is a read-only fallback and its file is no longer written.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-sync-pages.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { chromium } from 'playwright-core'
import fs from 'fs'; import path from 'path'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-sync-pages'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const U = 'miloxor', x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8966 }), site = startSite({ port: 8967, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', U, 'free'); await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: U, env: { LL_ACCESS_TTL: '2500', LL_FEATURE_TICK: '300' } })
ok(br.up, 'local: the Bridge starts')
const bkFile = path.join(br.HOME, '.livelobbi', 'backup', U + '.json'), bk = () => { try { return JSON.parse(fs.readFileSync(bkFile, 'utf8')) } catch { return {} } }
const H = { 'Content-Type': 'application/json', Origin: B }
const getJ = p => fetch(B + p, { headers: { Origin: B } }).then(r => r.json()), postJ = (p, b) => fetch(B + p, { method: 'POST', headers: H, body: JSON.stringify(b || {}) }).then(r => r.json().catch(() => null))
const browser = await launch(chromium)
const open = async (ctx, url, wait = 3300) => { const pg = await ctx.newPage(); pg.errs = []; pg.on('pageerror', e => pg.errs.push(String(e).slice(0, 140))); await pg.goto(url + (url.includes('?') ? '&' : '?') + 'u=' + U + '&relay=local', { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(wait); return pg }
const setJ = (k, field, v) => `(() => { const s = JSON.parse(localStorage.getItem(${JSON.stringify(k)}) || '{}'); s[${JSON.stringify(field)}] = ${JSON.stringify(v)}; localStorage.setItem(${JSON.stringify(k)}, JSON.stringify(s)) })()`
const getF = (k, field) => `(() => (JSON.parse(localStorage.getItem(${JSON.stringify(k)}) || '{}'))[${JSON.stringify(field)}])()`
// page A changes its value twice, page B saves its own after each, A is reloaded straight after the second change
async function twoPages(ctx, urlA, keyA, urlB, keyB, tag) {
  const a = await open(ctx, urlA), b = await open(ctx, urlB)
  await a.evaluate(setJ(keyA, 'qa', tag + '-first')); await sleep(200); await b.evaluate(setJ(keyB, 'qa', tag + '-b1')); await sleep(2100)
  await a.evaluate(setJ(keyA, 'qa', tag + '-second')); await sleep(150); await b.evaluate(setJ(keyB, 'qa', tag + '-b2')); await sleep(150)
  await a.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(3300)
  const got = await a.evaluate(getF(keyA, 'qa')), errs = [...a.errs, ...b.errs]; await a.close(); await b.close(); return { got, errs }
}
const PRE = 'llpresets:dc:' + U, HUB = 'llarcadectl:' + U, LIVE = 'llarcade:' + U
try {
  // ---------- 1. an ordinary account: the old settings backup is what keeps these values ----------
  ok((await getJ('/api/state')).features.sync === false, 'local: not linked: settings sync is closed, the old backup is in use')
  const c1 = await localContext(browser)
  // (the arcade is team-only, so for an ordinary account the same thing is done with two pages everyone has: a tool's controls and its overlay)
  let r = await twoPages(c1, `${S}/play/dice/control.html`, PRE, `${S}/play/wheel/control.html`, 'llpresets:wh:' + U, 'plain')
  ok(r.got === 'plain-second' && !r.errs.length, 'ordinary account: a page reloaded straight after its second change comes back with that change, with another page saving in the same browser (' + r.got + ')' + (r.errs[0] ? ': ' + r.errs[0] : ''))
  ok(JSON.parse(bk()[PRE].v).qa === 'plain-second' && JSON.parse(bk()['llpresets:wh:' + U].v).qa === 'plain-b2', 'ordinary account: both pages\' latest values reached the old backup, the one made just before the reload included')
  { const st = await c1.newPage(); await st.goto(`${S}/play/dice/control.html?u=${U}&relay=local`, { waitUntil: 'domcontentloaded' }); await sleep(600)
    const map = await st.evaluate(`JSON.parse(localStorage.getItem('llbk_at') || '{}')`); await st.close()
    ok(map[PRE] > 0 && map['llpresets:wh:' + U] > 0 && Math.abs(map[PRE] - map['llpresets:wh:' + U]) < 2000, 'ordinary account: the shared list of change times holds both pages\' latest times (neither page wiped out the other\'s)') }
  const w1 = await localContext(browser), pw = await open(w1, `${S}/play/dice/control.html`, 1500)
  ok(await pw.evaluate(getF(PRE, 'qa')) === 'plain-second', 'ordinary account: a browser whose storage was wiped gets the latest value back from the old backup'); await w1.close()
  ok((await getJ('/api/sync?k=lldc_' + U + ':ui')) === null, 'ordinary account: nothing was offered to settings sync')

  // ---------- 2. linked to the founder account: LobbiSync keeps them, the old backup is a read-only fallback ----------
  await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  ok((await postJ('/api/account/link', { code })).ok !== false && await until(async () => { const z = await getJ('/api/state'); return z.features.sync === true && z.features.arcade === true }, 15000, 300), 'local: linked to the founder account: settings sync and the arcade open')
  const before = fs.readFileSync(bkFile, 'utf8')
  // carry-over: the browser from part 1 still holds its values; opening the page hands them to LobbiSync with their times
  { const pg = await open(c1, `${S}/play/dice/control.html`, 2500); await pg.close() }
  let ui = await getJ('/api/sync?k=lldc_' + U + ':ui')
  ok(ui.v && JSON.parse(ui.v[PRE]).qa === 'plain-second' && ui.items[PRE] > 0 && ui.items[PRE] < Date.now() - 2000, 'sync on: what the page had already saved is carried over once, with the time it was really made')
  // a second browser that held something different from before: nothing is replaced in the store, and its value is not lost
  const c2 = await localContext(browser)
  await c2.addInitScript(`try { if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); localStorage.setItem(${JSON.stringify(PRE)}, JSON.stringify({ qa: 'from the other browser', 'Big camera': { at: 5 } })) } } catch {}`)
  { const pg = await open(c2, `${S}/play/dice/control.html`, 3500); ok(await pg.evaluate(getF(PRE, 'qa')) === 'plain-second', 'sync on: a second browser with an older, never synced value takes the store\'s'); await pg.close() }
  const hist = (await getJ('/api/sync/history?k=lldc_' + U + ':ui')).items
  ok(JSON.parse((await getJ('/api/sync?k=lldc_' + U + ':ui')).v[PRE]).qa === 'plain-second' && hist.some(h => /before it joined/.test(h.why)), 'and what that browser held is kept as a version in the store (nothing lost): ' + hist.map(h => h.why).join(' | ').slice(0, 120))
  // the reported bug, with the arcade hub and its stream page, driven through the hub's own controls: the hub tells
  // the stream page about each change, and the stream page saves its own value right after it
  { const hub = await open(c1, `${S}/arcade/`), live = await open(c1, `${S}/arcade/live/`)
    const hubNow = () => hub.evaluate(`(() => { const s = JSON.parse(localStorage.getItem(${JSON.stringify(HUB)}) || '{}'); return s.strip + ' ' + s.vol })()`)
    await hub.evaluate(`document.querySelector('#strip [data-s="top"]').click()`); await sleep(2100)
    const heard = await live.evaluate(getF(LIVE, 'strip'))
    await hub.evaluate(`(() => { const v = document.querySelector('#vol'); v.value = 40; v.oninput() })()`); await sleep(350)
    await hub.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(3300)
    const got = await hubNow()
    ok(heard === 'top' && got === 'top 0.4' && !hub.errs.length && !live.errs.length, 'sync on: the arcade hub, reloaded straight after its second change with the stream page open in the same browser, keeps both changes (' + got + ', stream page heard ' + heard + ')' + (hub.errs[0] || live.errs[0] ? ': ' + (hub.errs[0] || live.errs[0]) : ''))
    await hub.close(); await live.close() }
  const arc = await until(async () => { const a = await getJ('/api/sync?k=llarcade_' + U + ':data'); const h = a.v && JSON.parse(a.v[HUB] || '{}'), l = a.v && JSON.parse(a.v[LIVE] || '{}'); return h && h.strip === 'top' && h.vol === 0.4 && l.strip === 'top' && l.vol === 0.4 ? a : null }, 4000, 200)
  ok(!!arc && arc.items[HUB] > 0 && arc.items[LIVE] > 0, 'sync on: the store holds the hub\'s latest settings and the stream page\'s latest value, each with its own time')
  // a stream page that has been open for a while sends its own change together with an old copy of the hub's settings
  const stale = await postJ('/api/sync', { k: 'llarcade_' + U + ':data', patch: { [LIVE]: JSON.stringify({ ...JSON.parse(arc ? arc.v[LIVE] : '{}'), qa: 'late' }), [HUB]: '{"strip":"bottom","vol":1}' }, at: Date.now(), stamps: { [HUB]: 1000 } })
  ok(stale.took.join() === LIVE && JSON.parse((await getJ('/api/sync?k=llarcade_' + U + ':data')).v[HUB]).vol === 0.4, 'sync on: another page\'s older copy of the hub\'s settings cannot replace the newer ones')
  { const w = await localContext(browser), pg = await open(w, `${S}/arcade/`, 3600), s = await pg.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(HUB)}) || '{}')`); ok(s.strip === 'top' && s.vol === 0.4 && await pg.evaluate(`document.querySelector('#vol').value`) === '40' && !pg.errs.length, 'sync on: a wiped browser opens the hub with the latest settings, and the hub shows them' + (pg.errs[0] ? ': ' + pg.errs[0] : '')); await w.close() }
  // the old backup: told to be read-only, takes nothing, its file is untouched
  const served = await getJ('/api/backup?u=' + U), ro = await postJ('/api/backup?u=' + U, { items: { [PRE]: { v: '{"qa":"written to the old backup"}', at: Date.now() + 60000 } } })
  ok(served['llbk:ro'] && JSON.parse(served[PRE].v).qa === 'plain-second' && JSON.parse(served[HUB].v).vol === 0.4 && !Object.keys(served).some(n => n.startsWith('llsync')) && ro.ro === true && fs.readFileSync(bkFile, 'utf8') === before, 'sync on: the old backup is a read-only fallback (pages are told, nothing is taken, the file on disk is unchanged) and hands out the store\'s values')
  // the Control Center, Essentials and LobbiVoice pages
  { const c = await localContext(browser), pg = await c.newPage(); await pg.goto(B + '/control', { waitUntil: 'load' }); await sleep(2600)
    await pg.evaluate(`localStorage.setItem('llcc.pins', '["dice","wheel"]'); localStorage.setItem('llcc.zoom', '1.15')`); await sleep(1300); await c.close()
    const cc = await getJ('/api/sync?k=llcc_local:ui'); ok(cc.v && cc.v['llcc.pins'] === '["dice","wheel"]' && cc.v['llcc.zoom'] === '1.15', 'sync on: the Control Center\'s pins and size are kept by the Bridge')
    const c3 = await localContext(browser), p3 = await c3.newPage(); await p3.goto(B + '/control', { waitUntil: 'load' }); await sleep(3600)
    ok(await p3.evaluate(`localStorage.getItem('llcc.pins')`) === '["dice","wheel"]', 'and come back in a browser whose storage was wiped'); await c3.close()
    const e = await localContext(browser), pe = await open(e, `${S}/play/essentials/control.html`, 3000); await pe.evaluate(`localStorage.setItem('es.zoom', '1.5'); localStorage.setItem('es.tab', 'fx')`); await sleep(1200)
    const pv = await open(e, `${S}/play/voice/control.html`, 3000); await pv.evaluate(`localStorage.setItem('lv.tab', 'voices')`); await sleep(1200)
    const pk = await open(e, `${S}/play/wheel/control.html`, 3000); await pk.evaluate(`localStorage.setItem('llv2:wheel:keys', '{"spin":"KeyS"}'); localStorage.setItem('llv2:wheel:tab', '"look"')`); await sleep(1200); await e.close()
    const es = await getJ('/api/sync?k=lles_' + U + ':ui'), lv = await getJ('/api/sync?k=llvoice_' + U + ':ui'), wh = await getJ('/api/sync?k=llwh_' + U + ':ui')
    ok(es.v && es.v['es.zoom'] === '1.5' && lv.v && lv.v['lv.tab'] === 'voices' && wh.v && wh.v['llv2:wheel:keys'] === '{"spin":"KeyS"}', 'sync on: Essentials\' and LobbiVoice\'s page state and a control page\'s keyboard shortcuts are kept by the Bridge')
    const acct = JSON.stringify((await getJ('/api/sync/export?scope=account')).store)
    ok(!/es\.zoom|lv\.tab|llv2:wheel:tab|llcc\.zoom/.test(acct) && /llv2:wheel:keys/.test(acct) && /llcc\.pins/.test(acct) && /llpresets:dc/.test(acct), 'sync on: interface state (zoom, open tab) stays on this computer; shortcuts, pins and saved arrangements go with the account')
    // interface state: a wiped browser opens as it was left; a browser that has its own keeps it, and is not reloaded for it
    const e3 = await localContext(browser), p5 = await open(e3, `${S}/play/essentials/control.html`, 3200)
    ok(await p5.evaluate(`localStorage.getItem('es.zoom')`) === '1.5' && await p5.evaluate(`localStorage.getItem('es.tab')`) === 'fx', 'sync on: a wiped browser opens Essentials\' controls as they were left (zoom, tab)'); await e3.close()
    const e2 = await localContext(browser); await e2.addInitScript(`try { if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); localStorage.setItem('es.tab', 'help') } } catch {}`)
    const p4 = await open(e2, `${S}/play/essentials/control.html`, 3200)
    ok(await p4.evaluate(`localStorage.getItem('es.tab')`) === 'help' && await p4.evaluate(`sessionStorage.getItem('llsyncR:lles_${U}:ui')`) === null && (await getJ('/api/sync?k=lles_' + U + ':ui')).v['es.tab'] === 'fx', 'sync on: a browser with its own open tab keeps it, the store keeps the other, and the page is not reloaded for it'); await e2.close() }
  ok(fs.readFileSync(bkFile, 'utf8') === before, 'sync on: at the end the old backup file is still exactly as it was when sync opened')
} catch (e) { ok(false, 'the run finished without an exception: ' + String(e && e.stack || e).slice(0, 500)) }
ok(!cloud.calls.some(c => /towipxebbouslkhygfvb/.test(c.path)), 'local: nothing tried to reach the production server')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
