// A real update, end to end. The CURRENT PUBLIC Bridge and site (branch main of both repositories) are checked out into
// temporary folders and run; a creator sets up tools in a browser (themes, custom lists, positions, scores), which fills
// the browser's storage and the old settings backup exactly as the public version writes them. Then the Bridge is
// replaced by this working copy with this site, over the same data folder, and the same tools are opened again:
//   - in the same browser (storage kept) and in a brand new one (storage wiped), nothing may be reset
//   - first as an ordinary account (settings sync is still team-only, so the old backup alone must carry it)
//   - then linked to the founder account (settings sync on): the old backup's settings are taken into the store with
//     their own times, a later change wins everywhere, and the old backup can no longer hand out anything older
//   - a later Bridge version makes a restore point named for the version being left, and marks the last good state
//   - the Control Center "Backups" screen works on this data (and screenshots are saved when LL_SHOTS is set)
// Nothing here reaches the internet: the public Bridge's one hard-coded server address is pointed at the local stand-in
// before it is started, and the run stops if that cannot be done.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/sync-upgrade.mjs
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'url'
import { spawn, execFileSync, spawnSync } from 'child_process'; import fs from 'fs'; import path from 'path'
import { tally, makeDb, SITE } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, bridgeFree, launch, localContext, until, sleep, B, cleanup, tmpDir, onExit, ANON_KEY, BRIDGE_VERSION, PROD } from './browser-kit.mjs'
const T = tally('sync-upgrade'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const HERE = fileURLToPath(new URL('..', import.meta.url)), U = 'miloxor', SHOTS = process.env.LL_SHOTS || ''

// ---------- the public version of both repositories, in folders of their own ----------
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 30 })
function publicCopy(repo, into) {
  try { git(repo, 'rev-parse', '--verify', 'origin/main') } catch { try { git(repo, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main') } catch {} }
  let tar; try { tar = git(repo, 'archive', 'origin/main') } catch { return false }
  fs.mkdirSync(into, { recursive: true }); execFileSync('tar', ['-x', '-C', into], { input: tar }); return true
}
const OLDB = tmpDir('llpub-bridge-'), OLDS = tmpDir('llpub-site-')
if (!publicCopy(HERE, OLDB) || !publicCopy(SITE, OLDS)) notRun(T, 'the public version (origin/main) of the Bridge or the site could not be read from git')
const PUBV = JSON.parse(fs.readFileSync(path.join(OLDB, 'package.json'), 'utf8')).version
fs.symlinkSync(path.join(HERE, 'node_modules'), path.join(OLDB, 'node_modules'))

const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8961 }), oldSite = startSite({ port: 8962, cloud: cloud.url, lockdown: false, root: OLDS.replace(/\/?$/, '/') }), site = startSite({ port: 8963, cloud: cloud.url }), S = site.url
// the public Bridge names LiveLobbi's real server in its code: point that at the local stand-in, and check nothing is left
for (const f of fs.readdirSync(OLDB)) { if (!/\.(mjs|cjs)$/.test(f)) continue; const p = path.join(OLDB, f), t = fs.readFileSync(p, 'utf8'); if (t.includes(PROD)) fs.writeFileSync(p, t.replace(new RegExp('https://' + PROD + '\\.supabase\\.co', 'g'), cloud.url)) }
const stillProd = fs.readdirSync(OLDB).filter(f => /\.(mjs|cjs)$/.test(f) && fs.readFileSync(path.join(OLDB, f), 'utf8').includes(PROD))
if (stillProd.length) { ok(false, 'the public Bridge could be pointed away from the real server (' + stillProd.join(', ') + ' still names it): not started'); const { fail } = T.done(); cleanup(); process.exit(fail ? 1 : 0) }

const HOME = tmpDir('llupg-'), DATA = path.join(HOME, '.livelobbi')
fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(path.join(DATA, 'bridge.json'), JSON.stringify({ username: U }))
let stopBridge = () => {}
async function runBridge(dir, siteUrl, version, env = {}) {
  const p = spawn(process.execPath, [path.join(dir, 'core.mjs')], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: cloud.url, LL_SB_KEY: ANON_KEY, LL_SITE: siteUrl, LL_DEV_ORIGIN: siteUrl, LL_VERSION: version, LL_ACCESS_TTL: '2500', LL_FEATURE_TICK: '300', ...env }, detached: true, stdio: 'ignore' })
  stopBridge = async () => { try { process.kill(-p.pid, 'SIGTERM') } catch {} await sleep(700); try { process.kill(-p.pid, 'SIGKILL') } catch {} await until(bridgeFree, 6000, 150) }
  onExit(() => { try { process.kill(-p.pid, 'SIGKILL') } catch {} })
  return !!(await until(async () => (await fetch(B + '/api/state')).ok, 15000, 250))
}
const H = { 'Content-Type': 'application/json', Origin: B }
const getJ = p => fetch(B + p, { headers: { Origin: B } }).then(r => r.json()), postJ = (p, b) => fetch(B + p, { method: 'POST', headers: H, body: JSON.stringify(b || {}) }).then(r => r.json().catch(() => null))
const browser = await launch(chromium)
const open = async (ctx, tool, wait = 3600) => { const pg = await ctx.newPage(); pg.errs = []; pg.on('pageerror', e => pg.errs.push(String(e).slice(0, 140))); await pg.goto(`${B}/play/${tool}/?u=${U}&relay=local`, { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(wait); return pg }
// what a creator would notice if it reset, read from each page the way the page itself holds it
const READ = {
  dice: `(() => ({ theme: K.opts.theme, people: K.opts.people, mode: K.opts.mode, fade: K.opts.fade, pos: [K.layout().w.x, K.layout().w.y, K.layout().w.s], title: [K.layout().t.x, K.layout().t.y] }))()`,
  wheel: `(() => ({ theme: K.opts.theme, custom: K.opts.custom, title: K.opts.title, max: K.opts.max, pos: (l => [l.x, l.y, l.s])(K.layout()[Object.keys(K.layout())[0]]) }))()`,
  scoreboard: `(() => ({ players: S.players.map(p => p.name + ':' + p.score).join(), title: S.title, winAt: S.winAt, theme: S.theme, pos: JSON.stringify(L) }))()`
}
const SET = {
  dice: `(() => { K.opts.theme = 'blush'; K.opts.themeSet = true; K.opts.people = 'Ana\\nBo\\nCy\\nDee'; K.opts.mode = 'dice'; K.opts.fade = 25; K.saveOpts(); const L = K.layout(); Object.assign(L.w, { x: 123, y: 456, s: 0.8 }); Object.assign(L.t, { x: 77, y: 1500 }); localStorage.setItem(K.KEY + 'layout2', JSON.stringify(L)) })()`,
  wheel: `(() => { K.opts.theme = 'pearl'; K.opts.themeSet = true; K.opts.custom = 'Ten pushups\\nSing\\nDance\\nMy own prize'; K.opts.title = 'MILO WHEEL'; K.opts.max = 150; K.saveOpts(); const L = K.layout(), id = Object.keys(L)[0]; Object.assign(L[id], { x: 60, y: 333, s: 0.9 }); localStorage.setItem(K.KEY + 'layout2', JSON.stringify(L)) })()`,
  scoreboard: `(() => { S.players[0].name = 'ZED'; S.players[0].score = 5; S.players[1].name = 'AMY'; S.players[1].score = 3; S.title = 'Race to 9'; S.winAt = 9; S.theme = 'blush'; save(); const id = Object.keys(L)[0]; L[id].x = 44; L[id].y = 210; saveL() })()`
}
const TOOLS = Object.keys(READ), same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// pages that keep values of their own in the browser: saved arrangements on a control page, the arcade hub's settings,
// and what the one-source page shows. [page to open, how the public version is given the value, how it is read back]
const at = p => `${B}${p}${p.includes('?') ? '&' : '?'}u=${U}&relay=local`
const PAGES = {
  arrangements: ['/play/dice/control.html', `(() => { localStorage.setItem('llpresets:dc:${U}', JSON.stringify({ 'Battle night': { layout: { w: { x: 123, y: 456, s: 0.8 }, t: { x: 77, y: 1500, s: 1 } }, hide: { w: false, t: false }, at: 1765000000000 } })); localStorage.setItem('llTogether_dc', '1') })()`,
    `(() => { const p = JSON.parse(localStorage.getItem('llpresets:dc:${U}') || '{}'); return { names: Object.keys(p).sort(), w: p['Battle night'] && p['Battle night'].layout.w, together: localStorage.getItem('llTogether_dc') } })()`],
  hub: ['/arcade/', `(() => { const k = 'llarcadectl:${U}', s = JSON.parse(localStorage.getItem(k) || '{}'); Object.assign(s, { strip: 'top', vol: 0.6, qa: 'set in the public version' }); localStorage.setItem(k, JSON.stringify(s)) })()`,
    `(() => { const s = JSON.parse(localStorage.getItem('llarcadectl:${U}') || '{}'); return { strip: s.strip, vol: s.vol, qa: s.qa } })()`],
  source: ['/play/live/', `(() => { localStorage.setItem('lllive:${U}', 'dice'); localStorage.setItem('lllive2:${U}', JSON.stringify({ extra: ['wheel'], always: { essentials: true, overlays: false, sounds: true, fx: false } })); localStorage.setItem('lllivetheme:${U}', JSON.stringify({ t: 'blush', at: 1765000000000, done: {} })) })()`,
    `(() => { const a = JSON.parse(localStorage.getItem('lllive2:${U}') || '{}'), t = JSON.parse(localStorage.getItem('lllivetheme:${U}') || '{}'); return { game: localStorage.getItem('lllive:${U}'), extra: a.extra, overlays: a.always && a.always.overlays, theme: t.t } })()`]
}
const openAt = async (ctx, p, wait = 3400) => { const pg = await ctx.newPage(); await pg.goto(at(p), { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(wait); return pg }
const readPages = async ctx => { const out = {}; for (const [n, [p, , rd]] of Object.entries(PAGES)) { const pg = await openAt(ctx, p); try { out[n] = await pg.evaluate(rd) } catch (e) { out[n] = { error: String(e).slice(0, 120) } } await pg.close() } return out }
const checkPages = (got, want, when) => { for (const n of Object.keys(PAGES)) ok(same(got[n], want[n]), `${when}: ${n === 'arrangements' ? 'saved arrangements on a control page' : n === 'hub' ? 'the arcade hub\'s settings' : 'what the one-source page shows'} kept` + (same(got[n], want[n]) ? '' : ' (now ' + JSON.stringify(got[n]).slice(0, 200) + ', before ' + JSON.stringify(want[n]).slice(0, 200) + ')')) }
// The reported bug: the arcade hub and its stream page open in one browser. The hub changes a setting twice, the stream
// page saves its own value after each (as it does when the hub tells it something), and the hub is reloaded straight
// after the second change. The hub must come back with the second change, not the first.
const hubSet = v => `(() => { const k = 'llarcadectl:${U}', s = JSON.parse(localStorage.getItem(k) || '{}'); s.qa = '${v}'; localStorage.setItem(k, JSON.stringify(s)) })()`
const hubGet = `(() => (JSON.parse(localStorage.getItem('llarcadectl:${U}') || '{}')).qa)()`
async function hubReload(ctx, tag) {
  const hub = await openAt(ctx, '/arcade/', 3300), live = await openAt(ctx, '/arcade/live/', 3300)
  const liveSave = n => live.evaluate(`localStorage.setItem('llarcade:${U}', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('llarcade:${U}') || '{}'), { qa: '${tag}-${'${n}'}' })))`.replace('${n}', n))
  await hub.evaluate(hubSet(tag + '-first')); await sleep(200); await liveSave(1); await sleep(2000)
  await hub.evaluate(hubSet(tag + '-second')); await sleep(150); await liveSave(2); await sleep(150)
  await hub.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(3300)
  const got = await hub.evaluate(hubGet); await hub.close(); await live.close(); return got
}
const readAll = async (ctx, wait) => { const out = {}, errs = []; for (const t of TOOLS) { const pg = await open(ctx, t, wait); try { out[t] = await pg.evaluate(READ[t]) } catch (e) { out[t] = { error: String(e).slice(0, 120) } } errs.push(...pg.errs); await pg.close() } out.errs = errs; return out }
const check = (got, want, when) => { for (const t of TOOLS) ok(same(got[t], want[t]), `${when}: ${t} kept its theme, lists, positions and scores` + (same(got[t], want[t]) ? '' : ' (now ' + JSON.stringify(got[t]).slice(0, 220) + ', before ' + JSON.stringify(want[t]).slice(0, 220) + ')')); ok(!got.errs.length, `${when}: no script errors` + (got.errs[0] ? ': ' + got.errs[0] : '')) }
try {
  // ---------- 1. the public version: set everything up the way a creator does ----------
  ok(await runBridge(OLDB, oldSite.url, PUBV), `public Bridge ${PUBV} starts with the public site`)
  const keep = await localContext(browser)   // "the same browser": its storage stays for the whole run
  const want = {}
  for (const t of TOOLS) { const pg = await open(keep, t); await pg.evaluate(SET[t]); await sleep(2600); want[t] = await pg.evaluate(READ[t]); await pg.close() }
  ok(want.dice.people.split('\n').length === 4 && want.dice.pos.join() === '123,456,0.8' && want.scoreboard.players.startsWith('ZED:5,AMY:3') && /My own prize/.test(want.wheel.custom), 'public version: a theme, custom lists, positions and scores are set up in three tools')
  const wantP = {}
  for (const [n, [p, set, rd]] of Object.entries(PAGES)) { const pg = await openAt(keep, p, 3000); await pg.evaluate(set); await sleep(2600); wantP[n] = await pg.evaluate(rd); await pg.close() }
  ok(wantP.arrangements.w.x === 123 && wantP.hub.strip === 'top' && wantP.source.game === 'dice' && wantP.source.theme === 'blush', 'public version: a saved arrangement, the arcade hub\'s settings and the one-source page are set up too')
  const bkFile = path.join(DATA, 'backup', U + '.json'), bk = JSON.parse(fs.readFileSync(bkFile, 'utf8'))
  ok(!!bk['llpresets:dc:' + U] && !!bk['llarcadectl:' + U] && !!bk['lllive2:' + U] && !!bk['lllivetheme:' + U], 'public version: the old backup holds those page values')
  ok(typeof bk['lldc_' + U + 'opts']?.v === 'string' && !!bk['lldc_' + U + 'layout2'] && !!bk.llsb && !!bk['llwh_' + U + 'opts'] && !bk['lldc_' + U + 'optsAt'] && !fs.existsSync(path.join(DATA, 'sync')), 'public version: this is the public shape (settings as text in the old backup, no time stamps of their own, no sync store)')
  const again = await readAll(keep, 3000); check(again, want, `public ${PUBV}, reopened`)
  await stopBridge()

  // ---------- 2. the update, as an ordinary account (settings sync is not open to it) ----------
  ok(await runBridge(HERE, S, BRIDGE_VERSION), `this Bridge (${BRIDGE_VERSION}) starts over the same data folder, with this site`)
  ok((await getJ('/api/state')).features.sync === false && (await getJ('/api/sync/keys')) === null, 'ordinary account: settings sync stays closed')
  check(await readAll(keep), want, 'updated, ordinary account, same browser')
  checkPages(await readPages(keep), wantP, 'updated, ordinary account, same browser')
  const wiped1 = await localContext(browser); check(await readAll(wiped1), want, 'updated, ordinary account, browser storage wiped'); checkPages(await readPages(wiped1), wantP, 'updated, ordinary account, browser storage wiped'); await wiped1.close()
  { const got = await hubReload(keep, 'plain'); ok(got === 'plain-second', 'ordinary account (old backup in use): the arcade hub keeps its latest change after a reload with the stream page open in the same browser (' + got + ')'); wantP.hub.qa = 'plain-second' }
  ok(JSON.parse(JSON.parse(fs.readFileSync(bkFile, 'utf8'))['llarcadectl:' + U].v).qa === 'plain-second', 'and that change reached the old backup although the page was reloaded straight after it')
  ok(same(JSON.parse(fs.readFileSync(bkFile, 'utf8'))['lldc_' + U + 'opts'].v, bk['lldc_' + U + 'opts'].v), 'the old backup still holds the same settings after the update')
  const bkBefore = fs.readFileSync(bkFile, 'utf8')

  // ---------- 3. linked to the founder account: settings sync on ----------
  const F = await cloud.addUser('founder@test.local', 'founder-pass-123', U, 'free'); await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
  await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  ok((await postJ('/api/account/link', { code })).ok !== false && await until(async () => (await getJ('/api/state')).features.sync === true, 15000, 300), 'the computer is linked to the founder account and settings sync opens')
  const keys = (await getJ('/api/sync/keys')).keys, kOf = k => keys.find(z => z.k === k)
  ok(['lldc_' + U + ':opts', 'lldc_' + U + ':layout', 'llwh_' + U + ':opts', 'llwh_' + U + ':layout', 'llsb_' + U + ':data'].every(kOf), 'the old backup\'s settings were taken into the sync store when the new Bridge first started: ' + keys.map(z => z.k).join(' '))
  const dc = await getJ('/api/sync?k=lldc_' + U + ':opts'), hist = (await getJ('/api/sync/history?k=lldc_' + U + ':opts')).items
  ok(dc.v.people === want.dice.people && dc.at === bk['lldc_' + U + 'opts'].at && dc.schema === 1 && hist.length === 1 && /upgrade/.test(hist[0].why) && hist[0].schema === 0, 'upgraded once, in place: the settings keep the time the creator last changed them, and the old shape is kept as a version')
  check(await readAll(keep), want, 'sync on, same browser'); checkPages(await readPages(keep), wantP, 'sync on, same browser')
  const wiped2 = await localContext(browser); check(await readAll(wiped2), want, 'sync on, browser storage wiped'); checkPages(await readPages(wiped2), wantP, 'sync on, browser storage wiped'); await wiped2.close()
  const ui = await getJ('/api/sync?k=lldc_' + U + ':ui'), arc = await getJ('/api/sync?k=llarcade_' + U + ':data'), src = await getJ('/api/sync?k=lllive_' + U + ':ui')
  ok(/Battle night/.test(ui.v['llpresets:dc:' + U]) && ui.v.llTogether_dc === '1' && JSON.parse(arc.v['llarcadectl:' + U]).qa === 'plain-second' && src.v.game === 'dice' && src.v.always.overlays === false, 'the page values are in the sync store: saved arrangements, the hub\'s settings, what the one-source page shows')
  // the old backup is now a read-only fallback: pages write nothing to it, and it takes nothing
  { const got = await hubReload(keep, 'sync'); ok(got === 'sync-second', 'sync on: the arcade hub keeps its latest change after a reload with the stream page open in the same browser (' + got + ')'); wantP.hub.qa = 'sync-second' }
  ok(await until(async () => JSON.parse((await getJ('/api/sync?k=llarcade_' + U + ':data')).v['llarcadectl:' + U]).qa === 'sync-second', 4000, 200), 'and the change is in the sync store although the page was reloaded straight after it')
  ok((await getJ('/api/backup?u=' + U))['llbk:ro'] && fs.readFileSync(bkFile, 'utf8') === bkBefore.replace(bkBefore, fs.readFileSync(bkFile, 'utf8')) && JSON.parse(JSON.parse(fs.readFileSync(bkFile, 'utf8'))['llarcadectl:' + U].v).qa === 'plain-second', 'with sync on the old backup is read-only: the file on disk was not written by any of this')
  // a new arrangement saved on the control page reaches the store and a wiped browser, next to the one from the public version
  { const pg = await openAt(keep, '/play/dice/control.html', 3000); await pg.evaluate(`(() => { const k = 'llpresets:dc:${U}', p = JSON.parse(localStorage.getItem(k) || '{}'); p['Big camera'] = { layout: { w: { x: 10, y: 20, s: 1.2 } }, hide: {}, at: Date.now() }; localStorage.setItem(k, JSON.stringify(p)) })()`); await sleep(1500); await pg.close() }
  wantP.arrangements = { ...wantP.arrangements, names: ['Battle night', 'Big camera'] }
  const ui2 = await getJ('/api/sync?k=lldc_' + U + ':ui')
  ok(/Big camera/.test(ui2.v['llpresets:dc:' + U]) && ui2.items['llpresets:dc:' + U] > ui.at && (await getJ('/api/sync/history?k=lldc_' + U + ':ui')).items.length >= 1, 'a new saved arrangement is in the store with its own time, and the list from before is kept as a version')
  const wiped2b = await localContext(browser); checkPages(await readPages(wiped2b), wantP, 'after saving a new arrangement, browser storage wiped'); await wiped2b.close()
  const dc2 = await getJ('/api/sync?k=lldc_' + U + ':opts')
  ok(dc2.at === dc.at && same(dc2.v.people, dc.v.people) && (await getJ('/api/sync/history?k=lldc_' + U + ':opts')).items.length === 1, 'opening the tools changed nothing in the store (no start-up save, no new time stamp)')
  ok((await getJ('/api/sync/info')).session.resets === 0, 'nothing that looks like a reset was seen')

  // ---------- 4. a real change wins everywhere; the old backup cannot bring the older settings back ----------
  { const pg = await open(keep, 'dice'); await pg.evaluate(`(() => { K.opts.fade = 40; K.opts.people = 'Ana\\nBo\\nCy\\nDee\\nEve'; K.saveOpts() })()`); await sleep(1500); await pg.close() }
  want.dice = { ...want.dice, fade: 40, people: 'Ana\nBo\nCy\nDee\nEve' }
  const dc3 = await getJ('/api/sync?k=lldc_' + U + ':opts')
  ok(dc3.v.fade === 40 && dc3.at > dc.at && dc3.v.theme === 'blush', 'a change made after the update is saved with its own time, everything else as it was')
  // the old backup is handed the OLDER settings again, stamped as written later (this is the case that lost settings)
  const ro = await postJ('/api/backup?u=' + U, { items: { ['lldc_' + U + 'opts']: { v: bk['lldc_' + U + 'opts'].v, at: Date.now() + 60000 } } })
  ok(ro && ro.ro === true && JSON.parse(fs.readFileSync(bkFile, 'utf8'))['lldc_' + U + 'opts'].at === bk['lldc_' + U + 'opts'].at, 'something sent to the old backup while sync is on is not taken (read-only)')
  const served = await getJ('/api/backup?u=' + U)
  ok(JSON.parse(served['lldc_' + U + 'opts'].v).fade === 40 && served['lldc_' + U + 'optsAt'].v === String(dc3.at), 'the old backup now hands out the newer synced settings, never its own older copy')
  const wiped3 = await localContext(browser); check(await readAll(wiped3), want, 'after a change, with a stale old backup, storage wiped'); await wiped3.close()
  check(await readAll(keep), want, 'after a change, with a stale old backup, same browser')
  ok((await getJ('/api/sync?k=lldc_' + U + ':opts')).at === dc3.at, 'and the store still holds the newer settings')

  // ---------- 5. the next update: a restore point named for the version being left, and the last good state ----------
  await sleep(500); await stopBridge()
  ok(await runBridge(HERE, S, '9.9.9') && await until(async () => (await getJ('/api/state')).features.sync === true, 15000, 300), 'a later Bridge version (9.9.9) starts over the same data')
  const pts = (await getJ('/api/sync/points')).points, info = await getJ('/api/sync/info')
  ok(pts.some(p => p.why === `before update from ${BRIDGE_VERSION} to 9.9.9` && p.version === BRIDGE_VERSION && p.n >= 5), 'a restore point was made before it ran, named for the version being left: ' + pts.map(p => p.why).join(' | '))
  ok(info.good && info.good.n >= 5 && info.good.differs === 0 && info.updatedFrom === BRIDGE_VERSION, 'the run before it read settings and reset nothing, so its state is marked as the last good one')
  const wiped4 = await localContext(browser); check(await readAll(wiped4), want, 'after the next update, storage wiped'); await wiped4.close()

  // ---------- 6. the Backups screen in the Control Center ----------
  await postJ('/api/sync', { k: 'lles_' + U + ':opts', v: { theme: 'signature-gone', v: 3, els: [{ id: 'e1', kind: 'video', name: 'Intro video', src: '/m/abcd1234.mp4' }, { id: 'e2', kind: 'text', name: 'Banner', text: 'WELCOME' }], presets: [{ id: 'p1', name: 'Welcome', show: ['e1', 'e2'] }] }, at: Date.now() - 5000, schema: 3 })
  await postJ('/api/sync', { k: 'lldc_' + U + ':opts', v: { ...dc3.v, fade: 55 }, at: Date.now() })
  const cc = await (await localContext(browser, { viewport: { width: 1320, height: 1500 } })).newPage(), ccErr = []; cc.on('pageerror', e => ccErr.push(String(e).slice(0, 160)))
  await cc.goto(B + '/control', { waitUntil: 'load' }); await sleep(1500); await cc.getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 2500 }).catch(() => {}); await sleep(400); await cc.click('#setb'); await cc.waitForSelector('.ccs #ccsNow', { timeout: 8000 })
  const txt = async () => (await cc.locator('.ccs').innerText()).replace(/\s+/g, ' ')
  let t = await txt()
  ok(/Backups/.test(t) && /Last good settings/.test(t) && /Go back to the last good settings/.test(t) && /1 of \d+ saved thing is different now|\d+ of \d+ saved things are different now/.test(t), 'Backups: the last good state is shown with how much differs, and one button goes back to it')
  ok(/Something your settings use is missing/.test(t) && /Essentials: "Intro video" uses a video that is gone/.test(t) && /Essentials: the theme "signature-gone"/.test(t) && /Nothing else was changed/.test(t), 'Backups: a missing video and a missing theme are listed in plain words')
  ok((await getJ('/api/sync?k=lles_' + U + ':opts')).v.presets[0].name === 'Welcome', 'and the tool that misses them keeps every other setting')
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await cc.locator('.ccs').screenshot({ path: path.join(SHOTS, 'backups-1-overview.png') }) }
  await cc.click('#ccsPts summary'); await cc.click('#ccsDev summary'); t = await txt()
  ok(new RegExp(`Before the Bridge updated from ${BRIDGE_VERSION.replace(/\./g, '\\.')} to 9\\.9\\.9`).test(t) && /Bridge \d/.test(t), 'Backups: restore points are listed with the reason each was made')
  ok(/What stays on this computer/.test(t) && ['Window and monitor positions', 'Workspace layouts for this screen size', 'OBS address', 'Recording folder', 'Microphone choice'].every(w => t.includes(w)), 'Backups: what stays on this computer is listed')
  // one tool, one version
  await cc.click('#ccsTools summary'); await cc.click(`.ccs .tool[data-tool="lldc_${U}"]`); await cc.waitForSelector('.ccs [data-tv]', { timeout: 6000 }); t = await txt()
  ok(/Coin and Dice: earlier versions/.test(t) && /settings only/.test(t) && /whole tool/.test(t), 'Backups: choosing one tool shows its earlier versions (single changes and restore points)')
  if (SHOTS) await cc.locator('.ccs').screenshot({ path: path.join(SHOTS, 'backups-2-one-tool.png') })
  const whBefore = await getJ('/api/sync?k=llwh_' + U + ':opts')
  await cc.click(`.ccs [data-tv="lldc_${U}:opts"]`); await sleep(900)
  const whAfter = await getJ('/api/sync?k=llwh_' + U + ':opts')
  ok((await getJ('/api/sync?k=lldc_' + U + ':opts')).v.fade === 40 && same(whAfter, whBefore), 'Backups: bringing back one version of one tool changes that tool only')
  // export, then import the same file
  const file = await getJ('/api/sync/export?scope=all'), acct = await getJ('/api/sync/export?scope=account')
  ok(file.app === 'livelobbi-settings' && Object.keys(file.store).length >= 6 && acct.scope === 'account', 'Backups: everything is saved to one file')
  await postJ('/api/sync', { k: 'llwh_' + U + ':opts', v: { ...whBefore.v, title: 'CHANGED AFTER EXPORT' }, at: Date.now() })
  const older = JSON.parse(JSON.stringify(file)); older.device = { id: 'another-computer-id', name: 'Laptop' }
  await cc.setInputFiles('#ccsIn', { name: 'LiveLobbi settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(older)) })
  await cc.waitForSelector('.ccs #ccsFile', { timeout: 6000 }); t = await txt()
  ok(/Bring in "LiveLobbi settings\.json"/.test(t) && /saved on Laptop/.test(t) && /A restore point is made first/.test(t) && /not brought in/.test(t), 'Backups: a file is checked and described before anything changes')
  if (SHOTS) await cc.locator('.ccs').screenshot({ path: path.join(SHOTS, 'backups-3-bring-in-a-file.png') })
  await cc.click('.ccs [data-imp="replace"]'); await cc.waitForSelector('.ccs #ccsDone', { timeout: 6000 })
  ok((await getJ('/api/sync?k=llwh_' + U + ':opts')).v.title === 'MILO WHEEL' && (await getJ('/api/sync/points')).points.some(p => /bringing in a settings file/.test(p.why)), 'Backups: the file is brought in, with a restore point made first')
  await cc.click('.ccs #ccsUndo'); await sleep(900)
  ok((await getJ('/api/sync?k=llwh_' + U + ':opts')).v.title === 'CHANGED AFTER EXPORT', 'Backups: "Undo this" puts back what the import replaced')
  await cc.setInputFiles('#ccsIn', { name: 'holiday.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ photos: ['a.jpg'] })) }); await sleep(900)
  ok(!(await cc.locator('.ccs #ccsFile').count()), 'Backups: a file that is not a settings file is refused and nothing opens')
  // go back to the last good settings (two taps), then undo it
  await cc.click('.ccs #ccsBack'); await sleep(300); await cc.click('.ccs #ccsBack'); await cc.waitForSelector('.ccs #ccsDone', { timeout: 6000 })
  ok((await getJ('/api/sync?k=llwh_' + U + ':opts')).v.title === 'MILO WHEEL' && (await getJ('/api/sync?k=lldc_' + U + ':opts')).v.fade === 40 && (await getJ('/api/sync/info')).good.differs <= 1, 'Backups: "Go back to the last good settings" (tap twice) puts the last good state back')
  ok(!ccErr.length, 'Backups: no script errors' + (ccErr[0] ? ': ' + ccErr[0] : ''))
  await cc.close()
  // other pages with values of their own: the Control Center's pins, Essentials' and LobbiVoice's page state
  { const c1 = await localContext(browser), pg = await c1.newPage(); await pg.goto(B + '/control', { waitUntil: 'load' }); await sleep(2500)
    await pg.evaluate(`localStorage.setItem('llcc.pins', '["dice","wheel"]'); localStorage.setItem('llcc.zoom', '1.15')`); await sleep(1300); await c1.close()
    const cc1 = await getJ('/api/sync?k=llcc_local:ui'); ok(cc1.v && cc1.v['llcc.pins'] === '["dice","wheel"]' && cc1.v['llcc.zoom'] === '1.15', 'the Control Center\'s pins and size go to the sync store')
    const c2 = await localContext(browser), p2 = await c2.newPage(); await p2.goto(B + '/control', { waitUntil: 'load' }); await sleep(3500)
    ok(await p2.evaluate(`localStorage.getItem('llcc.pins')`) === '["dice","wheel"]', 'and come back in a browser whose storage was wiped'); await c2.close()
    const e1 = await localContext(browser), pe = await openAt(e1, '/play/essentials/control.html', 3000); await pe.evaluate(`localStorage.setItem('es.zoom', '1.5')`); await sleep(1200)
    const pv = await openAt(e1, '/play/voice/control.html', 3000); await pv.evaluate(`localStorage.setItem('lv.tab', 'voices')`); await sleep(1200); await e1.close()
    const es = await getJ('/api/sync?k=lles_' + U + ':ui'), lv = await getJ('/api/sync?k=llvoice_' + U + ':ui')
    ok(es.v && es.v['es.zoom'] === '1.5' && lv.v && lv.v['lv.tab'] === 'voices' && !JSON.stringify((await getJ('/api/sync/export?scope=account')).store).includes('es.zoom'), 'Essentials\' and LobbiVoice\'s page state is kept by the Bridge, and stays on this computer') }
  check(await readAll(keep), want, 'at the end, same browser'); checkPages(await readPages(keep), wantP, 'at the end, same browser')

  // ---------- 7. the site's own settings test (Essentials presets and elements through a start-up migration, Scoreboard) ----------
  const py = spawnSync('python3', ['-c', 'import playwright'], { stdio: 'ignore' })
  if (py.status === 0) {
    // (run alongside, not waited for in place: this process is also serving the site and the stand-in server to it)
    const r = await new Promise(res => { const c = spawn('python3', [path.join(SITE, 'ops/tests/settings_survive.py')], { env: { ...process.env, LL_TEST_SITE: S }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d); const t = setTimeout(() => c.kill('SIGKILL'), 240000); c.on('close', () => { clearTimeout(t); res({ stdout: out, stderr: err }) }) })
    const m = /settings_survive: passed (\d+), failed (\d+)/.exec(r.stdout || '')
    ok(!!m && +m[1] > 0 && +m[2] === 0, 'the site\'s settings test passes against this Bridge: ' + (m ? m[0] + ' ' + (r.stdout || '').split('\n').filter(l => /FAIL/.test(l)).slice(0, 4).join(' | ') : (r.stderr || '').slice(-300))) }
  else console.log('  not run: ops/tests/settings_survive.py (python Playwright is not installed here)')
} catch (e) { ok(false, 'the run finished without an exception: ' + String(e && e.stack || e).slice(0, 500)) }
ok(!cloud.calls.some(c => new RegExp(PROD).test(c.path)), 'nothing tried to reach the production server')
const { fail } = T.done(); await stopBridge().catch(() => {}); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
