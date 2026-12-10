// LobbiSync, the store itself (no Bridge process, no browser): an older copy never overwrites a newer one, each key keeps
// past versions with the reason, old shapes are upgraded once in place, a restore point is made before an update and is
// named for the version being left, the last good state can be gone back to, one tool can be restored on its own,
// settings travel in one checked file, device-only things stay on their computer, two computers that both changed things
// keep the newest change of each key and lose nothing, and missing pictures and themes are listed.
import fs from 'fs'; import os from 'os'; import path from 'path'; import { createRequire } from 'module'
import vm from 'vm'
import { makeSync, DEVICE_ONLY, stripDevice, keepDevice, safeBounds, looksReset, groupOf, CTL_ID } from '../sync.mjs'
import { SITE } from './pg.mjs'
import { tally } from './tally.mjs'
const T = tally('sync'), ok = T.ok
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sy-')), wait = ms => new Promise(r => setTimeout(r, ms))
const HOME = tmp(), got = []
let Y = makeSync({ HOME, version: '3.3.5', send: e => got.push(e) })
ok(Y.put('lldc_milo:opts', { theme: 'gold', vol: 40 }, 1000).ok && Y.get('lldc_milo:opts').v.theme === 'gold', 'a setting is saved')
const st = Y.put('lldc_milo:opts', { theme: 'onyx' }, 500)
ok(st.stale && Y.get('lldc_milo:opts').v.theme === 'gold', 'an older copy (a fresh page with defaults) cannot overwrite a newer one')
Y.put('lldc_milo:opts', { theme: 'red', vol: 40 }, 2000)
ok(got.some(e => e.type === 'llsync' && e.k === 'lldc_milo:opts'), 'every open copy is told there is a newer one')
ok(Y.undo('lldc_milo:opts').ok && Y.get('lldc_milo:opts').v.theme === 'gold', 'one tool can go back to its previous settings')
ok(Y.put('bad key', 1).error && Y.put('lldc_milo:opts', 'x'.repeat(300000), 9e12).error, 'odd keys and values over 256 KB are refused')
Y.put('llbt_milo:layout', { w: { x: 1 } }, 3000); Y.flush()

// ---------- (b) a restore point before an update, named for the version being left ----------
Y = makeSync({ HOME, version: '3.4.0' })
const pts = Y.pointList(), before = pts.find(p => /before update from 3\.3\.5 to 3\.4\.0/.test(p.why))
ok(!!before && /3-3-5|3\.3\.5/.test(before.file) && before.version === '3.3.5' && before.n === 2, 'a restore point is made before a new Bridge version runs, named for the version being left (' + (before && before.file) + ')')
ok(Y.info().updatedFrom === '3.3.5', 'the store knows which version it was updated from')
Y.put('lldc_milo:opts', { theme: 'blue' }, 9e12); Y.put('llbt_milo:layout', { w: { x: 99 } }, 9e12)
ok(Y.restore(before.file, ['lldc_milo:opts']).restored === 1 && Y.get('lldc_milo:opts').v.theme === 'gold' && Y.get('llbt_milo:layout').v.w.x === 99, 'a restore can bring back one tool and leave the rest')
Y.flush()
{ const n = Y.pointList().length; const Y2 = makeSync({ HOME, version: '3.4.0' }); ok(Y2.pointList().length === n, 'starting the same version again makes no new restore point') }
fs.writeFileSync(path.join(HOME, 'sync', 'store.json'), '{ broken')
Y = makeSync({ HOME, version: '3.4.0' })
ok(Y.keys().length >= 2, 'a damaged store comes back from the newest restore point, not empty')

// ---------- (a) versioned upgrades ----------
{ const H = tmp(), raw = JSON.stringify({ theme: 'gold', people: 'Ana\nBo' })
  fs.mkdirSync(path.join(H, 'sync'), { recursive: true })
  // a store written before shape numbers existed, holding one value in an old shape the test table knows how to upgrade
  fs.writeFileSync(path.join(H, 'sync', 'store.json'), JSON.stringify({ meta: { version: '3.3.9' }, store: { 'llzz_milo:opts': { v: { items: { t1: { text: 'HELLO' } }, theme: 'neon' }, at: 5000, sc: 1, hist: [] }, 'llqq_milo:opts': { v: { a: 1 }, at: 6000, hist: [] } } }))
  const table = [{ id: 'items-to-els', match: /^llzz_.*:opts$/, from: 1, to: 2, up: v => ({ ...v, els: Object.entries(v.items || {}).map(([id, it]) => ({ id, ...it })), items: undefined }) },
    { id: 'els-named', match: /^llzz_.*:opts$/, from: 2, to: 3, up: v => ({ ...v, els: v.els.map(e => ({ name: 'Text', ...e })) }) },
    { id: 'broken', match: /^llbad_.*:opts$/, from: 1, to: 2, up: () => { throw new Error('cannot read') } }]
  let Z = makeSync({ HOME: H, version: '3.4.0', migrations: table }), o = Z.get('llzz_milo:opts'), h = Z.history('llzz_milo:opts')
  ok(o.schema === 3 && o.v.els[0].text === 'HELLO' && o.v.els[0].name === 'Text' && o.v.theme === 'neon', 'an old shape is upgraded through every step when the Bridge starts')
  ok(o.at === 5000, 'the upgrade keeps the time the creator last changed it')
  ok(h.length === 2 && h[1].v.items.t1.text === 'HELLO' && h[1].schema === 1 && /before the upgrade/.test(h[0].why), 'the value from before each upgrade step is kept as a version, with the reason')
  ok(Z.get('llqq_milo:opts').schema === 1 && Z.history('llqq_milo:opts').length === 0, 'a key with nothing to upgrade is left alone')
  Z.flush(); Z = makeSync({ HOME: H, version: '3.4.0', migrations: table })
  ok(Z.history('llzz_milo:opts').length === 2 && Z.get('llzz_milo:opts').schema === 3, 'the upgrade runs once: starting again changes nothing')
  // a page that upgraded its own settings saves them with keep: same time stamp, old value kept
  Z.put('llpg_milo:opts', { v: 2, els: [1, 2], presets: ['a'] }, 7000, { schema: 2 })
  const r = Z.put('llpg_milo:opts', { v: 3, els: [1, 2], presets: ['a'], fx: [] }, 7000, { schema: 3, keep: true })
  ok(r.ok && r.upgraded && Z.get('llpg_milo:opts').at === 7000 && Z.get('llpg_milo:opts').schema === 3 && Z.history('llpg_milo:opts')[0].v.v === 2 && /upgrade/.test(Z.history('llpg_milo:opts')[0].why), 'a page\'s own upgrade is saved in place: same time stamp, shape 3, and the shape 2 value kept as a version')
  ok(Z.put('llpg_milo:opts', { v: 2, els: [1, 2], presets: ['a'] }, 7000, { schema: 2 }).stale && Z.get('llpg_milo:opts').schema === 3, 'another open copy still in the old shape cannot put the old shape back')
  ok(Z.put('llpg_milo:opts', { v: 3, els: [1, 2, 3], presets: ['a'], fx: [] }, 8000, { schema: 3 }).at === 8000, 'a real change after the upgrade gets its own time')
  Z.put('llbad_milo:opts', { keep: 'me' }, 100, { schema: 1 })
  ok(Z.get('llbad_milo:opts').v.keep === 'me' && Z.get('llbad_milo:opts').schema === 1, 'an upgrade that cannot read a value leaves it exactly as it is')
  // the Bridge's real table: the raw text the old settings backup kept becomes the settings themselves
  const H2 = tmp(); fs.mkdirSync(path.join(H2, 'backup'), { recursive: true })
  fs.writeFileSync(path.join(H2, 'backup', 'milo.json'), JSON.stringify({ lldc_miloopts: { v: raw, at: 4000 }, lldc_milolayout2: { v: '{"coin":{"x":10,"y":20,"s":1}}', at: 4100 }, lldc_miloseen: { v: '["a","b"]', at: 4200 }, llsb: { v: '{"players":[{"name":"ZED","score":9}]}', at: 4300 }, llbk_at: { v: '{}', at: 1 }, 'llAcc:b:milo': { v: 'x', at: 1 } }))
  const B = makeSync({ HOME: H2, version: '3.4.0' })
  ok(B.get('lldc_milo:opts').v.people === 'Ana\nBo' && B.get('lldc_milo:opts').at === 4000 && B.get('lldc_milo:opts').schema === 1 && B.history('lldc_milo:opts')[0].v === raw, 'the old backup\'s settings are taken into the store, upgraded from raw text, with their own time and the raw text kept')
  ok(B.get('lldc_milo:layout').v.coin.x === 10 && B.get('lldc_milo:data').v.lldc_miloseen === '["a","b"]' && /ZED/.test(B.get('llsb_milo:data').v.llsb) && B.keys().length === 4, 'layout, game data and a page with its own storage come along; private bookkeeping does not')
  B.put('lldc_milo:opts', { theme: 'frost', people: 'Cy' }, 9000)
  ok(B.adoptBackup('milo', { lldc_miloopts: { v: raw, at: 9999 } }) === 0 && B.get('lldc_milo:opts').v.theme === 'frost', 'once a page has saved a key, the old backup can never replace it, even with a later time')
  const ov = B.overlayBackup('milo', { lldc_miloopts: { v: raw, at: 4000 }, llother: { v: 'keep', at: 5 } })
  ok(JSON.parse(ov.lldc_miloopts.v).theme === 'frost' && ov.lldc_miloopts.at === 9000 && ov.lldc_milooptsAt.v === '9000' && ov.llother.v === 'keep' && /ZED/.test(ov.llsb.v), 'what the old backup hands to a page is the store\'s newer copy, with the store\'s time stamp') }

// ---------- (c) last known good ----------
{ const H = tmp(); let G = makeSync({ HOME: H, version: '3.4.0' })
  G.put('lles_milo:opts', { theme: 'gold', els: ['a', 'b'], presets: ['p1'], fx: ['f'] }, 1000); G.put('lles_milo:layout', { a: { x: 5 } }, 1000)
  ok(G.good() === null && G.goBack().error, 'nothing is called good before a run has finished')
  const read = k => G.route(new URL('http://x/api/sync?k=' + k), { method: 'GET' }, { writeHead() {}, end() {} }, {})
  read('lles_milo:opts'); G.flush()
  G = makeSync({ HOME: H, version: '3.4.0' })
  ok(G.good() && G.good().n === 2 && G.good().differs === 0, 'after a run in which settings were read and nothing was put back, that state is marked good')
  // this run: a page comes up with defaults and saves them over everything (a reset)
  G.put('lles_milo:opts', { theme: 'onyx', els: [], presets: [], fx: [] }, 2000); read('lles_milo:opts'); G.flush()
  ok(G.info().session.resets === 1 && /emptied/.test(G.history('lles_milo:opts')[0].why), 'a save that empties most of a tool is noticed and the version before it is labelled')
  G = makeSync({ HOME: H, version: '3.4.0' })
  ok(G.good().differs === 1 && G.get('lles_milo:opts').v.els.length === 0, 'a run with a reset is not marked good: the good state is still the one from before')
  const n = G.pointList().length, r = G.goBack()
  ok(r.ok && r.restored === 1 && G.get('lles_milo:opts').v.presets[0] === 'p1' && G.get('lles_milo:layout').v.a.x === 5 && G.good().differs === 0, 'one action goes back to the last good settings')
  ok(G.pointList().length === n + 1 && /last good/.test(G.pointList()[0].why) && G.history('lles_milo:opts')[0].v.theme === 'onyx', 'and the state it replaced is kept (a restore point and a version), so going back can itself be undone')
  ok(looksReset({ a: [1], b: [2], c: 'text' }, { a: [1], b: [2], c: '' }) === false && looksReset({ a: [1], b: [2] }, { a: [], b: [] }) === true, 'removing one thing is an ordinary change; losing most of it is a reset') }

// ---------- (d) one tool, one version; one file out and in ----------
{ const H = tmp(), D = makeSync({ HOME: H, version: '3.4.0', deviceName: 'Studio PC' })
  D.put('lldc_milo:opts', { theme: 'gold' }, 1000); D.put('lldc_milo:layout', { c: { x: 1 } }, 1000); D.put('llwh_milo:opts', { custom: 'A\nB' }, 1000)
  const p1 = D.point('by hand'); await wait(1100)
  D.put('lldc_milo:opts', { theme: 'red' }, 2000); D.put('lldc_milo:layout', { c: { x: 2 } }, 2000); D.put('llwh_milo:opts', { custom: 'C' }, 2000)
  ok(D.tools().map(t => t.tool).join() === 'lldc_milo,llwh_milo' && D.tools()[0].keys.length === 2, 'saved settings are listed by tool')
  const vs = D.versions('lldc_milo')
  ok(vs.some(v => v.from === 'point' && v.file === p1 && v.differs === 2) && vs.filter(v => v.from === 'version').length === 2 && !vs.some(v => (v.keys || [v.k]).some(k => /llwh/.test(k))), 'one tool shows its own earlier versions: its restore points and the versions of each of its keys')
  const r = D.restore(p1, null, 'lldc_milo')
  ok(r.ok && r.restored === 2 && D.get('lldc_milo:opts').v.theme === 'gold' && D.get('lldc_milo:layout').v.c.x === 1 && D.get('llwh_milo:opts').v.custom === 'C', 'restoring one tool from one restore point leaves every other tool as it is')
  ok(D.restore(p1, null, 'llnope_milo').error && D.restore('nope.json').error, 'a tool the restore point does not hold, or a restore point that does not exist, is refused')
  const file = JSON.parse(JSON.stringify(D.exportFile()))
  ok(file.app === 'livelobbi-settings' && file.format === 1 && Object.keys(file.store).length === 3 && file.device.name === 'Studio PC' && !JSON.stringify(file).includes('"hist"'), 'export is one file with the current settings')
  ok(Object.keys(D.exportFile({ tool: 'llwh_milo' }).store).join() === 'llwh_milo:opts', 'one tool can be exported on its own')
  D.put('llwh_milo:opts', { custom: 'changed later' }, 3000)
  const n = D.pointList().length, im = D.importFile(file, { mode: 'replace' })
  ok(im.ok && im.took.join() === 'llwh_milo:opts' && D.get('llwh_milo:opts').v.custom === 'C' && D.pointList().length === n + 1 && /bringing in/.test(D.pointList()[0].why), 'import (replace) brings the file\'s settings back and makes a restore point first')
  ok(D.history('llwh_milo:opts')[0].v.custom === 'changed later', 'what the import replaced is kept as a version')
  const bad = [[null, 'not an object'], [{ app: 'other', format: 1, store: {} }, 'another app\'s file'], [{ app: 'livelobbi-settings', format: 99, store: { 'a:opts': { v: 1, at: 1 } } }, 'a newer format'], [{ app: 'livelobbi-settings', format: 1, store: {} }, 'an empty file'], [{ app: 'livelobbi-settings', format: 1, store: Object.fromEntries(Array.from({ length: 2001 }, (_, i) => ['k' + i + ':opts', { v: 1, at: 1 }])) }, 'too many items'], [{ app: 'livelobbi-settings', format: 1, store: { '../../etc/passwd': { v: 1, at: 1 }, 'x:exec': { v: 1, at: 1 } } }, 'only odd keys']]
  for (const [f, what] of bad) { const before = JSON.stringify(D.exportFile().store), r = D.importFile(f); ok(!!r.error && JSON.stringify(D.exportFile().store) === before, 'import refuses ' + what + ' and changes nothing: ' + r.error) }
  const evil = JSON.parse('{"app":"livelobbi-settings","format":1,"store":{"llev_milo:opts":{"v":{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"run":"<script>alert(1)</script>","cmd":"rm -rf /","ok":true},"at":99999999999999},"bad key":{"v":1,"at":1},"llbig_milo:opts":{"v":"' + 'x'.repeat(300000) + '","at":5}}}')
  const ev = D.importFile(evil), got = D.get('llev_milo:opts')
  ok(ev.ok && ({}).polluted === undefined && !Object.prototype.hasOwnProperty.call(got.v, '__proto__') && !Object.keys(got.v).includes('constructor') && got.v.run === '<script>alert(1)</script>' && got.v.ok === true, 'a file is only ever data: names that reach into the program are dropped and text stays text')
  ok(got.at <= Date.now() && ev.skipped.includes('bad key') && ev.skipped.includes('llbig_milo:opts') && !D.get('llbig_milo:opts'), 'a time in the future is pulled back to now; odd keys and oversized values are skipped and named')
  // through the Bridge's own route: a body over the limit is refused before it is read as a file
  const call = (p, body) => new Promise(res => { const req = { method: 'POST', on(ev, fn) { if (ev === 'data') { for (let i = 0; i < body.length; i += 65536) fn(body.slice(i, i + 65536)) } else if (ev === 'end') setTimeout(fn, 0) } }; let code = 0; D.route(new URL('http://x' + p), req, { writeHead(c) { code = c }, end(t) { res({ code, j: JSON.parse(t) }) } }, {}) })
  const huge = await call('/api/sync/import', JSON.stringify({ file: { app: 'livelobbi-settings', format: 1, store: { 'a:opts': { v: 'y'.repeat(9 * 1024 * 1024), at: 1 } } } }))
  ok(huge.code === 413 && /too large/.test(huge.j.error), 'a file over 8 MB is refused')
  const chk = await call('/api/sync/check', JSON.stringify({ file }))
  ok(chk.code === 200 && chk.j.n === 3 && chk.j.sameDevice === true && chk.j.tools.length === 2, 'a file can be checked first: what it holds and where it came from, without changing anything')
  ok((await call('/api/sync/import', '{ not json')).code === 400, 'something that is not a settings file at all is refused') }

// ---------- (e) this computer only ----------
{ ok(['windows', 'workspaces', 'obs', 'folder', 'mic'].every(id => DEVICE_ONLY.some(r => r.id === id && r.what && r.where)), 'the device-only list names window and monitor positions, workspace layouts, the OBS address, the recording folder and the microphone')
  const lv = { 'llbui:milo:opts': '{"font":2}', 'llbui:milo:vip': '["ana"]', 'llbui:milo:layout-h': '{"chat":{"x":1900}}', 'llbui:milo:ws': '{"Wide":{}}', 'llbui:milo:tab': '"chat"' }
  const voice = { on: true, mic: 'usb-123', micName: 'Studio mic', wake: 'hey lobby', commands: [{ id: 'c1' }] }
  ok(Object.keys(stripDevice('llbui_milo:data', lv)).join() === 'llbui:milo:opts,llbui:milo:vip' && stripDevice('llvoice_local:data', voice).mic === undefined && stripDevice('llvoice_local:data', voice).wake === 'hey lobby' && stripDevice('llwin_milo:ui', { x: 1 }) === undefined && stripDevice('lldc_milo:opts', { theme: 'gold' }).theme === 'gold', 'device-only parts are taken out; everything else is account-wide')
  ok(keepDevice('llvoice_local:data', voice, { on: false, mic: 'other-pc-mic', micName: 'Laptop mic', wake: 'hey lobbi', commands: [] }).mic === 'usb-123', 'another computer\'s copy never changes this computer\'s microphone')
  const A = makeSync({ HOME: tmp(), version: '3.4.0', deviceName: 'Studio PC' }), Bc = makeSync({ HOME: tmp(), version: '3.4.0', deviceName: 'Laptop' })
  A.put('llbui_milo:data', lv, 1000); A.put('llvoice_local:data', voice, 1000); A.put('lldc_milo:opts', { theme: 'gold' }, 1000); A.put('llwin_milo:ui', { x: 3000, y: 50 }, 1000)
  Bc.put('llbui_milo:data', { 'llbui:milo:opts': '{"font":1}', 'llbui:milo:layout-h': '{"chat":{"x":40}}' }, 500); Bc.put('llvoice_local:data', { on: false, mic: 'laptop-mic', micName: 'Laptop mic', wake: 'old', commands: [] }, 500)
  const acct = A.exportFile({ scope: 'account' }), txt = JSON.stringify(acct)
  ok(!/usb-123|Studio mic|layout-h|llbui:milo:ws|llwin_milo/.test(txt) && /hey lobby/.test(txt) && /gold/.test(txt), 'the file for another computer holds no window position, workspace layout or microphone')
  ok(/usb-123/.test(JSON.stringify(A.exportFile())) && /layout-h/.test(JSON.stringify(A.exportFile())), 'the full backup of this computer does hold them')
  const r = Bc.importFile(JSON.parse(JSON.stringify(A.exportFile())))   // even the FULL backup of another computer
  const bv = Bc.get('llvoice_local:data').v, bl = Bc.get('llbui_milo:data').v
  ok(r.ok && r.sameDevice === false && bv.mic === 'laptop-mic' && bv.micName === 'Laptop mic' && bv.wake === 'hey lobby' && bv.commands.length === 1, 'brought in on another computer: commands and wake word arrive, the microphone stays that computer\'s own')
  ok(bl['llbui:milo:layout-h'] === '{"chat":{"x":40}}' && bl['llbui:milo:opts'] === '{"font":2}' && bl['llbui:milo:vip'] === '["ana"]' && !('llbui:milo:ws' in bl), 'LobbiView options and VIP list arrive, the panel layout for that screen stays')
  ok(!Bc.get('llwin_milo:ui') && r.deviceOnly.includes('llwin_milo:ui') && Bc.get('lldc_milo:opts').v.theme === 'gold', 'a window position is never brought in from another computer; ordinary settings are')
  // a saved window position that is not on any screen of this computer
  const one = [{ workArea: { x: 0, y: 25, width: 1440, height: 875 } }], two = [...one, { workArea: { x: 1440, y: 0, width: 2560, height: 1440 } }], def = { width: 1280, height: 760 }
  const { safeBounds: sb2 } = createRequire(import.meta.url)('../winsafe.cjs')
  for (const f of [safeBounds, sb2]) {
    ok(f({ x: 2000, y: 200, width: 1200, height: 800 }, two, def).x === 2000 && f({ x: 2000, y: 200, width: 1200, height: 800 }, one, def).x === undefined && f({ x: 2000, y: 200, width: 1200, height: 800 }, one, def).width === 1280, 'a window saved on a monitor that is gone opens at its usual place and size instead')
    ok(f({ x: -5000, y: -5000, width: 900, height: 700 }, two, def).x === undefined && f({ x: 100, y: 100, width: 50, height: 20 }, one, def).width === 1280 && f(null, one, def).width === 1280 && f({ x: 'a', y: {} }, one, def).x === undefined && f({ x: 100, y: 100, width: 900, height: 700 }, one, def).y === 100, 'far off-screen, too small, missing or damaged positions fall back safely; a good one is kept') } }

// ---------- (f) two computers that both changed things while apart ----------
{ const A = makeSync({ HOME: tmp(), version: '3.4.0', deviceName: 'Studio PC' }), B = makeSync({ HOME: tmp(), version: '3.4.0', deviceName: 'Laptop' })
  const base = { 'lles_milo:opts': { theme: 'gold', els: ['banner'], presets: ['Welcome'] }, 'lles_milo:layout': { banner: { x: 100, y: 200 } }, 'lltq_milo:data': { lltqLists: '["capitals"]' }, 'llwh_milo:opts': { custom: 'A\nB' } }
  for (const [k, v] of Object.entries(base)) { A.put(k, v, 1000); B.put(k, v, 1000) }
  // offline: A edits Essentials settings (later) and the wheel; B edits Essentials settings (earlier), its layout, trivia lists, and adds a tool
  A.put('lles_milo:opts', { theme: 'neon', els: ['banner', 'follow'], presets: ['Welcome', 'Battle'] }, 5000); A.put('llwh_milo:opts', { custom: 'A\nB\nC' }, 4000)
  B.put('lles_milo:opts', { theme: 'frost', els: ['banner'], presets: ['Welcome', 'Chill'] }, 3000); B.put('lles_milo:layout', { banner: { x: 640, y: 80 } }, 6000); B.put('lltq_milo:data', { lltqLists: '["capitals","movies"]' }, 2000); B.put('llsb_milo:data', { llsb: '{"players":[{"name":"ZED","score":4}]}' }, 2500)
  const fa = JSON.parse(JSON.stringify(A.exportFile({ scope: 'account' }))), fb = JSON.parse(JSON.stringify(B.exportFile({ scope: 'account' })))
  const ra = A.importFile(fb), rb = B.importFile(fa)
  const same = k => JSON.stringify(A.get(k)) === JSON.stringify(B.get(k))
  ok(ra.ok && rb.ok && Object.keys(base).concat('llsb_milo:data').every(same), 'after both bring in the other\'s file, both computers hold the same settings')
  ok(A.get('lles_milo:opts').v.theme === 'neon' && A.get('lles_milo:opts').at === 5000 && A.get('lles_milo:layout').v.banner.x === 640 && A.get('llwh_milo:opts').v.custom === 'A\nB\nC' && /movies/.test(A.get('lltq_milo:data').v.lltqLists) && /ZED/.test(A.get('llsb_milo:data').v.llsb), 'the newest change of each KEY won, whichever computer made it (settings from one, layout from the other)')
  const la = A.history('lles_milo:opts'), lb = B.history('lles_milo:opts')
  ok(la.some(h => h.v.theme === 'frost' && /older change from Laptop/.test(h.why)) && lb.some(h => h.v.theme === 'frost' && /newer change from Studio PC/.test(h.why)), 'the change that lost is kept as a version on both computers, with where it came from')
  ok(ra.took.sort().join() === 'lles_milo:layout,llsb_milo:data,lltq_milo:data' && ra.kept.sort().join() === 'lles_milo:opts,llwh_milo:opts' && A.history('llwh_milo:opts').length === 1 && rb.took.sort().join() === 'lles_milo:opts,llwh_milo:opts', 'each side is told what it took and what it kept')
  // a computer whose tool came up empty must never wipe the other's
  const C = makeSync({ HOME: tmp(), version: '3.4.0', deviceName: 'Fresh install' })
  C.put('lles_milo:opts', {}, 9000); C.put('lles_milo:layout', {}, 9000)
  const rc = A.importFile(JSON.parse(JSON.stringify(C.exportFile({ scope: 'account' }))))
  ok(rc.ok && rc.took.length === 0 && A.get('lles_milo:opts').v.presets.length === 2 && A.get('lles_milo:layout').v.banner.x === 640, 'an empty copy from a fresh install, even with a later time, never empties a tool')
  ok(A.importFile(JSON.parse(JSON.stringify(A.exportFile()))).same >= 4, 'bringing in the same thing twice changes nothing') }

// ---------- (g) pictures, videos and themes that are gone ----------
{ const H = tmp(), M = makeSync({ HOME: H, version: '3.4.0' }); fs.mkdirSync(path.join(H, 'media'), { recursive: true }); fs.writeFileSync(path.join(H, 'media', 'aaaa1111.png'), 'x')
  M.put('lles_milo:opts', { theme: 'signature-old', els: [{ id: 'e1', name: 'Logo', src: 'http://127.0.0.1:8787/m/aaaa1111.png' }, { id: 'e2', name: 'Intro video', src: '/m/bbbb2222.mp4' }, { id: 'e3', name: 'Banner', text: 'HI' }] }, 1000)
  let m = M.missing()
  ok(m.missing.length === 1 && m.missing[0].ref === '/m/bbbb2222.mp4' && m.missing[0].item === 'Intro video' && m.missing[0].tool === 'lles_milo', 'a video that is no longer in the media folder is listed, with the tool and the name of the thing that used it')
  ok(m.themes.some(t => t.k === 'lles_milo:opts' && t.theme === 'signature-old'), 'the themes in use are listed so the backups screen can check them')
  ok(M.reportMissing({ k: 'lles_milo:opts', kind: 'theme', ref: 'signature-old' }).ok && M.missing().missing.some(x => x.kind === 'theme' && x.ref === 'signature-old'), 'a page that could not show a theme reports it, and it is listed')
  ok(M.reportMissing({ k: 'lles_milo:opts', kind: 'theme', ref: 'never-used' }).ok === false && M.reportMissing({ k: 'nope:opts', kind: 'theme', ref: 'x' }).ok === false, 'a report about something the settings do not use is ignored')
  ok(M.get('lles_milo:opts').v.els.length === 3 && M.get('lles_milo:opts').v.els[1].src === '/m/bbbb2222.mp4', 'listing what is missing changes no setting')
  fs.writeFileSync(path.join(H, 'media', 'bbbb2222.mp4'), 'x'); M.put('lles_milo:opts', { ...M.get('lles_milo:opts').v, theme: 'gold' }, 2000); m = M.missing()
  ok(m.missing.length === 0, 'once the file is back and the theme is changed, nothing is listed any more') }

// ---------- pages that keep several browser values: each value has its own time ----------
{ const P = makeSync({ HOME: tmp(), version: '3.4.0' }), K = 'llarcade_milo:data'
  // the hub saves its settings; the stream page saves its own value a moment later, knowing nothing newer about the hub
  P.patch(K, { 'llarcadectl:milo': '{"strip":"bottom","vol":1}', 'llarcade:milo': '{"game":""}' }, 1000)
  ok(P.patch(K, { 'llarcadectl:milo': '{"strip":"top","vol":0.6}' }, 5000).took.join() === 'llarcadectl:milo' && P.get(K).items['llarcadectl:milo'] === 5000, 'one value of a page\'s bundle changes on its own, with its own time')
  const r = P.patch(K, { 'llarcade:milo': '{"game":"chase"}', 'llarcadectl:milo': '{"strip":"bottom","vol":1}' }, 6000, { stamps: { 'llarcade:milo': 6000, 'llarcadectl:milo': 1000 } })
  ok(r.took.join() === 'llarcade:milo' && JSON.parse(P.get(K).v['llarcadectl:milo']).strip === 'top' && JSON.parse(P.get(K).v['llarcade:milo']).game === 'chase' && P.get(K).at === 6000, 'another page sending its own change together with an OLDER copy of the hub\'s settings cannot put the older settings back')
  ok(P.history(K).length === 2 && JSON.parse(P.history(K)[0].v['llarcadectl:milo']).strip === 'top', 'each real change keeps the bundle from before it as a version')
  // interface state
  const C = 'lldc_milo:ui'; P.patch(C, { 'llpresets:dc:milo': '{"Battle night":{"at":1}}', 'llv2:dice:tab': '"live"' }, 1000)
  P.patch(C, { 'llv2:dice:tab': '"look"' }, 2000); P.patch(C, { 'llv2:dice:tab': '"help"', 'llfold:dice': '["Look"]' }, 3000)
  ok(P.get(C).v['llv2:dice:tab'] === '"help"' && P.history(C).length === 0, 'which tab was open is kept, but changing it does not use up a version')
  ok(Object.keys(stripDevice(C, P.get(C).v)).join() === 'llpresets:dc:milo' && DEVICE_ONLY.some(d => d.id === 'interface'), 'interface state is on the device-only list: saved arrangements travel, the open tab does not')
  // a browser that held things from before it joined
  const c1 = P.patch(C, { 'llpresets:dc:milo': '{"Big camera":{"at":2}}', 'llv2:dice:keys': '{"roll":"KeyR"}', 'llv2:dice:tab': '"live"' }, 9000, { carry: true, stamps: { 'llv2:dice:keys': 500 } })
  ok(c1.took.join() === 'llv2:dice:keys' && c1.kept.join() === 'llpresets:dc:milo' && /Battle night/.test(P.get(C).v['llpresets:dc:milo']) && P.get(C).items['llv2:dice:keys'] === 500, 'carry-over fills what the Bridge does not have and never replaces what it has')
  ok(P.history(C).some(h => /Big camera/.test(h.v['llpresets:dc:milo']) && /before it joined/.test(h.why)), 'and the value that was not taken is kept as a version, so nothing a browser held is lost')
  ok(P.patch(C, { '__proto__': 'x', ok: 5, 'llv2:dice:keys': null }, 9500).took.join() === 'llv2:dice:keys' && !('llv2:dice:keys' in P.get(C).v) && P.patch('bad key', { a: 'b' }, 1).error && P.patch(C, { big: 'x'.repeat(300000) }, 9600).error, 'only text values are taken, a value can be removed, odd keys and oversized bundles are refused')
  P.put('lldc_milo:opts', { theme: 'gold' }, 1000); ok(P.patch('lldc_milo:opts', { a: 'b' }, 2000).ok && P.get('lldc_milo:opts').v.theme === 'gold' && P.get('lldc_milo:opts').v.a === 'b', 'a patch only ever adds text entries to an object')
  // the page table: the Bridge and the site agree on which browser value belongs to which key
  const src = fs.readFileSync(path.join(SITE, 'assets/lsync.js'), 'utf8'), win = {}, ctx = vm.createContext({ window: win, location: { pathname: '/', search: '' }, URLSearchParams, Storage: { prototype: {} }, localStorage: {}, sessionStorage: {}, fetch: () => Promise.reject(), addEventListener() {}, setTimeout, clearTimeout })
  vm.runInContext(src, ctx)
  const names = ['llpresets:dc:milo', 'llpresets:dc:other', 'llpresets:DC:milo', 'llTogether_wh', 'llv2:wheel:keys', 'llv2:dice:tab', 'llfold:battle', 'llfold:songs', 'es.sel', 'es.zoom', 'llgs.fold', 'lv.tab', 'llarcadectl:milo', 'llarcadectl:other', 'llarcade:milo', 'llarcadevol', 'lllivetheme:milo', 'llcc.pins', 'llcc.zoom', 'llrecap.opts', 'llalltheme:milo', 'llgifts.recent', 'llSnap', 'llfx.fold', 'llsb', 'lldc_miloopts', 'llKeys', 'llbk_at', 'random']
  ok(win.LLSync && win.LLSync.v === 3 && names.every(n => win.LLSync.groupOf('milo', n) === groupOf('milo', n)) && JSON.stringify(win.LLSync.CTL_ID) === JSON.stringify(CTL_ID), 'the site (assets/lsync.js) and the Bridge place every browser value under the same key')
  ok(groupOf('milo', 'llpresets:dc:milo') === 'lldc_milo:ui' && groupOf('milo', 'llv2:wheel:keys') === 'llwh_milo:ui' && groupOf('milo', 'llarcadectl:milo') === 'llarcade_milo:data' && groupOf('milo', 'llpresets:dc:other') === '' && groupOf('milo', 'llKeys') === '' && groupOf('milo', 'lldc_miloopts') === '', 'saved arrangements, shortcuts and the arcade hub each have their key; another creator\'s values and private links have none')
  const iface = DEVICE_ONLY.find(d => d.id === 'interface').item
  ok(names.every(n => iface.test(n) === win.LLSync.SOFT.test(n)), 'and they agree on what is interface state')
  // the old backup: page values come in entry by entry, and are served back from the store
  const H = tmp(); fs.mkdirSync(path.join(H, 'backup'), { recursive: true })
  const bk = { 'llpresets:dc:milo': { v: '{"Battle night":{"layout":{"w":{"x":1,"y":2,"s":1}},"hide":{},"at":7}}', at: 4000 }, 'llTogether_dc': { v: '1', at: 4100 }, 'llarcadectl:milo': { v: '{"strip":"top"}', at: 4200 }, 'llarcadevol': { v: '0.5', at: 4300 }, 'lllive:milo': { v: 'dice', at: 4400 }, 'lllive2:milo': { v: '{"extra":["wheel"],"always":{"essentials":true,"overlays":false}}', at: 4500 }, 'lllivetheme:milo': { v: '{"t":"blush","at":9,"done":{}}', at: 4600 }, 'llpresets:dc:other': { v: '{}', at: 1 }, llKeys: { v: 'secret', at: 1 } }
  fs.writeFileSync(path.join(H, 'backup', 'milo.json'), JSON.stringify(bk))
  const Q = makeSync({ HOME: H, version: '3.4.0' })
  ok(/Battle night/.test(Q.get('lldc_milo:ui').v['llpresets:dc:milo']) && Q.get('lldc_milo:ui').items['llpresets:dc:milo'] === 4000 && Q.get('lldc_milo:ui').v.llTogether_dc === '1' && JSON.parse(Q.get('llarcade_milo:data').v['llarcadectl:milo']).strip === 'top' && Q.get('llarcade_milo:data').v.llarcadevol === '0.5', 'the old backup\'s saved arrangements and arcade hub settings are taken into the store, each with its own time')
  ok(Q.get('lllive_milo:ui').v.game === 'dice' && Q.get('lllive_milo:ui').v.extra.join() === 'wheel' && Q.get('lllive_milo:ui').v.always.overlays === false && Q.get('lllive_milo:ui').at === 4500 && /blush/.test(Q.get('lllive_milo:data').v['lllivetheme:milo']), 'and which game and layers the one-source page shows, and its theme')
  ok(!JSON.stringify(Q.exportFile()).includes('secret') && !Q.keys().some(k => /other/.test(k)), 'private links and another creator\'s values are never taken in')
  Q.patch('lldc_milo:ui', { 'llpresets:dc:milo': '{"Chill":{"at":8}}' }, 9000)
  ok(Q.adoptBackup('milo', bk) === 0 && /Chill/.test(Q.get('lldc_milo:ui').v['llpresets:dc:milo']), 'asking again brings nothing new, and never replaces what a page saved since')
  const ov = Q.overlayBackup('milo', bk)
  ok(/Chill/.test(ov['llpresets:dc:milo'].v) && ov['llpresets:dc:milo'].at === 9000 && ov['lllive:milo'].v === 'dice' && JSON.parse(ov['lllive2:milo'].v).at === 4500 && ov['llarcadectl:milo'].at === 4200 && !Object.keys(ov).some(n => n.startsWith('llsync')), 'what the old backup hands out for these is the store\'s copy, value by value') }
T.done(); process.exit(T.fail ? 1 : 0)
