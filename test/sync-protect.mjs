// LobbiSync settings protection (QA-070 to QA-082): creators never lose their customization after a Bridge update, a browser
// source refresh, cleared browser storage, a restart, a dropped connection or a computer change. Realistic, populated
// settings throughout (a streamer's wheel, scoreboard, voices, themes), never an empty account.
//   part 1  the store and its routes (no database): refresh and cleared storage, restart, update with a settings upgrade,
//           restore points and undo, export and import round trip, switching computers by file, factory reset and
//           reset one tool (confirmed, undoable), a store from a newer Bridge that an older Bridge will not touch, an
//           older shape that never overwrites a newer one, a save that is cut off halfway
//   part 2  two linked computers against the test database: the same setting changed on both (the later change wins and
//           the other is kept as a version), offline changes survive a restart and a dropped connection, sign out and in,
//           and an outdated computer cannot push settings over an updated one
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/sync-protect.mjs
process.env.LL_TIKTOK_OFF = '1'
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'
import { tally } from './tally.mjs'
import { makeSync, canon, STORE_FORMAT } from '../sync.mjs'
const T = tally('sync-protect'), ok = T.ok
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sp-')), sleep = ms => new Promise(r => setTimeout(r, ms))
const NOW = Date.now(), t = n => NOW - 3600000 + n * 1000

// a streamer's settings, filled in like a real account that has been used for a few weeks
const WHEEL = Array.from({ length: 24 }, (_, i) => ({ id: 'w' + i, text: ['Dance', 'Sing', 'Truth', 'Dare', 'Speed round', 'Freestyle'][i % 6] + ' ' + (i + 1), weight: 1 + (i % 3), color: ['#ff4d8d', '#ffc94d', '#4dd2ff'][i % 3] }))
const FILL = () => ({
  'lldc_miloxor:opts': { theme: 'gold', vol: 40, people: 'Ana\nBo\nCy', sounds: { win: '/m/winsound01.webp'.replace('.webp', '.mp4'), lose: 'lose.mp3' }, labels: { heads: 'Heads', tails: 'Tails' } },
  'lldc_miloxor:layout': { w: { x: 123, y: 456, s: 0.8 }, coin: { x: 40, y: 600, s: 1.2 } },
  'llwh_miloxor:opts': { entries: WHEEL, spin: 6, theme: 'neon', tick: true },
  'llsb_miloxor:data': { llsb: JSON.stringify({ players: [{ name: 'ZED', score: 41 }, { name: 'MAYA', score: 38 }, { name: 'KJ', score: 12 }], round: 7 }), 'llsb.skin': '"glass"' },
  'lles_miloxor:opts': { v: 3, items: Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['i' + i, { text: 'Goal ' + i, font: 'Poppins', color: '#fff7e0', at: { x: 100 + i * 20, y: 50 } }])), theme: 'sakura' },
  'lltts_miloxor:opts': { voice: 'amy', rate: 1.1, banned: ['spam1', 'spam2', 'spam3'], names: { Ana: 'Ah-nah' } },
  'llvoice_local:data': { on: true, mic: 'usb-1234', micName: 'Studio mic', wake: 'hey lobby', commands: [{ id: 'c1', say: 'spin the wheel', do: 'wheel.spin' }, { id: 'c2', say: 'new round', do: 'sb.next' }] },
  'llwin_miloxor:ui': { x: 3000, y: 50, w: 1100, h: 700 },
  'llbui_miloxor:data': { 'llbui:miloxor:opts': '{"font":2}', 'llbui:miloxor:layout-h': '{"chat":{"x":1900}}', 'llbui:miloxor:ws': '{"Wide":{"chat":1}}' }
})
const ALL = Object.keys(FILL())
function fill(Y, base = t(0)) { let i = 0; for (const [k, v] of Object.entries(FILL())) Y.put(k, v, base + (i++) * 10) }
const GO = JSON.stringify
// the Bridge's routes on a tiny server of their own (the real Bridge cannot run twice on one port)
async function serve(Y) {
  const srv = http.createServer((req, res) => { if (!Y.route(new URL(req.url, 'http://x'), req, res, {})) { res.writeHead(404); res.end() } })
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const B = 'http://127.0.0.1:' + srv.address().port
  return { B, get: p => fetch(B + p).then(r => r.json()), post: (p, j) => fetch(B + p, { method: 'POST', body: GO(j || {}) }).then(async r => ({ status: r.status, ...(await r.json()) })), close: () => srv.close() }
}
const dbg = (...a) => process.env.SPDBG && console.log(...a)
const same = (Y, k, v) => canon(Y.get(k) && Y.get(k).v) === canon(v)
const whole = Y => Y.entries().every(e => same(Y, e.k, FILL()[e.k]))

// ---------- 1. refresh a source and clear browser storage: the Bridge's copy comes back whole ----------
{ const H = tmp(); let Y = makeSync({ HOME: H, version: '3.4.3-test.2' }); fill(Y)
  const S = await serve(Y)
  // a browser source that was wiped (OBS cache refresh): the page asks first and gets everything it had saved
  const back = await S.get('/api/sync?k=llwh_miloxor:opts')
  ok(back.v.entries.length === 24 && back.v.theme === 'neon' && back.schema === 1 && back.at === t(0) + 20, 'a wiped browser source reads its whole wheel back (24 entries, theme and spin), with the time and shape it was saved in')
  // a page that came up with its defaults and saves them before it read anything: the empty copy never beats the saved one
  const bad = await S.post('/api/sync', { k: 'llwh_miloxor:opts', v: { entries: [], spin: 5, theme: 'pearl' }, at: t(0) + 5 })
  ok(bad.stale && same(Y, 'llwh_miloxor:opts', FILL()['llwh_miloxor:opts']), 'a fresh page saving defaults with an older time changes nothing')
  // the same page with a CLOCK that is ahead: accepted, but it looks like a reset, so the real settings are kept as a version first
  const bad2 = await S.post('/api/sync', { k: 'llwh_miloxor:opts', v: { entries: [], spin: 5, theme: '' }, at: NOW })
  const h = Y.history('llwh_miloxor:opts')
  ok(bad2.ok && h.length === 1 && /emptied/.test(h[0].why) && h[0].v.entries.length === 24, 'defaults that look like a reset are saved, but the real settings stay as a version marked "most of it was emptied"')
  ok(Y.undo('llwh_miloxor:opts').ok && same(Y, 'llwh_miloxor:opts', FILL()['llwh_miloxor:opts']), 'and one tap brings the wheel back exactly')
  // the browser's own storage cleared while a source stays open: the page re-reads, nothing else was touched
  ok(ALL.every(k => Y.get(k)), 'every other tool still holds its settings (' + ALL.length + ' keys)')
  S.close(); Y.close() }

// ---------- 2. restart the Bridge: nothing changes; the last good copy is kept ----------
{ const H = tmp(); let Y = makeSync({ HOME: H, version: '3.4.3-test.2' }); fill(Y); Y.get('lldc_miloxor:opts'); Y.flush(); Y.close()
  Y = makeSync({ HOME: H, version: '3.4.3-test.2' })
  ok(whole(Y) && Y.entries().length === ALL.length, 'after a restart every key is as it was (' + Y.entries().length + ' keys)')
  ok(!Y.info().updatedFrom && !Y.pointList().some(p => /before update/.test(p.why)), 'a restart on the same version makes no update restore point')
  const S = await serve(Y); await S.get('/api/sync?k=lldc_miloxor:opts'); Y.flush(); Y.close(); S.close()
  Y = makeSync({ HOME: H, version: '3.4.3-test.2' })
  ok(Y.good() && Y.good().n === ALL.length, 'a run in which settings were read and nothing had to be put back becomes the last known good copy')
  Y.close() }

// ---------- 3. update the Bridge with a settings upgrade (version bump + migration) ----------
{ const H = tmp(); let Y = makeSync({ HOME: H, version: '3.4.2' }); fill(Y); Y.flush(); Y.close()
  const MIG = [
    { id: 'wheel-weights', match: /^llwh_[^:]*:opts$/, from: 1, to: 2, up: v => ({ ...v, entries: v.entries.map(e => ({ ...e, w: e.weight })), shape: 2 }) },
    { id: 'will-throw', match: /^lltts_[^:]*:opts$/, from: 1, to: 2, up: () => { throw new Error('cannot read it') } }
  ]
  Y = makeSync({ HOME: H, version: '3.4.3-test.2', migrations: MIG })
  const up = Y.pointList().find(p => /^before update from 3\.4\.2 to 3\.4\.3-test\.2/.test(p.why))
  ok(!!up && up.n === ALL.length && up.version === '3.4.2', 'a restore point holding every key is made before the new Bridge runs for the first time, named for the version being left')
  const wh = Y.get('llwh_miloxor:opts')
  ok(wh.schema === 2 && wh.v.shape === 2 && wh.v.entries.length === 24 && wh.v.entries[3].w === wh.v.entries[3].weight && wh.at === t(0) + 20, 'the wheel is upgraded in place: nothing dropped, the creator\'s change time kept')
  ok(Y.history('llwh_miloxor:opts')[0].schema === 1 && /before the upgrade/.test(Y.history('llwh_miloxor:opts')[0].why), 'the wheel as it was before the upgrade stays as a version')
  ok(Y.get('lltts_miloxor:opts').schema === 1 && same(Y, 'lltts_miloxor:opts', FILL()['lltts_miloxor:opts']), 'an upgrade that cannot read a value leaves it exactly as it is')
  const r = Y.restore(up.file, ['llwh_miloxor:opts'])
  ok(r.ok && Y.get('llwh_miloxor:opts').schema === 2 && Y.get('llwh_miloxor:opts').v.entries.length === 24, 'restoring the pre-update copy brings the old shape back and the upgrade is applied to it again')
  Y.close()
  // a new upgrade with no version change (same Bridge, new settings shape): a restore point is made before it
  const H2 = tmp(); let Z = makeSync({ HOME: H2, version: '3.4.3-test.2' }); fill(Z); Z.flush(); Z.close()
  Z = makeSync({ HOME: H2, version: '3.4.3-test.2', migrations: MIG })
  ok(Z.pointList().some(p => /before the settings upgrade/.test(p.why) && p.n === ALL.length), 'an upgrade without an update also gets a restore point first')
  Z.close()
  // an update does not make a second point on the next start
  Z = makeSync({ HOME: H2, version: '3.4.3-test.2', migrations: MIG }); const n = Z.pointList().filter(p => /before the settings upgrade/.test(p.why)).length
  ok(n === 1, 'and not again on the next start (' + n + ')'); Z.close() }

// ---------- 4. restore points and undo; the history is small and capped ----------
{ const H = tmp(); const Y = makeSync({ HOME: H, version: '3.4.3-test.2' }); fill(Y)
  const S = await serve(Y)
  const p0 = await S.post('/api/sync/point', { why: 'by hand' })
  ok(p0.ok && Y.pointList()[0].why === 'by hand' && Y.pointList()[0].n === ALL.length, 'Save a restore point: a full copy is kept')
  Y.put('llwh_miloxor:opts', { entries: WHEEL.slice(0, 3), spin: 2, theme: 'onyx' }, t(500)); Y.put('lldc_miloxor:opts', { theme: 'red', vol: 90 }, t(500))
  const pv = await S.post('/api/sync/preview', { file: p0.file })
  ok(pv.ok && pv.changes === 2 && pv.same === ALL.length - 2 && pv.items.length === 2 && pv.items.every(x => x.state === 'changes'), 'Restore explains first: 2 things would change, the rest are already the same')
  const rs = await S.post('/api/sync/restore', { file: p0.file })
  ok(rs.ok && rs.restored === 2 && whole(Y) && !!rs.point, 'Restore puts everything back and makes a restore point of how it was a moment ago')
  const un = await S.post('/api/sync/restore', { file: rs.point })
  ok(un.ok && Y.get('lldc_miloxor:opts').v.theme === 'red' && Y.get('llwh_miloxor:opts').v.entries.length === 3, 'and the restore can be undone from that point')
  // history is capped
  for (let i = 0; i < 40; i++) Y.put('lldc_miloxor:opts', { theme: 'gold', vol: i, people: 'Ana\nBo\nCy' }, t(1000 + i))
  ok(Y.history('lldc_miloxor:opts').length <= 20, 'each key keeps at most 20 earlier versions (' + Y.history('lldc_miloxor:opts').length + ')')
  for (let i = 0; i < 40; i++) Y.point('by hand ' + i)
  ok(Y.pointList().length <= 30, 'restore points are capped (' + Y.pointList().length + ')')
  S.close(); Y.close() }

// ---------- 5. export and import round trip, and switching computers by file ----------
{ const HA = tmp(), HB = tmp(); const A = makeSync({ HOME: HA, version: '3.4.3-test.2', deviceName: 'Studio PC' }), B = makeSync({ HOME: HB, version: '3.4.3-test.2', deviceName: 'Laptop' })
  fill(A); const SA = await serve(A), SB = await serve(B)
  const exp = await fetch(SA.B + '/api/sync/export?scope=all').then(r => r.json())
  ok(exp.app === 'livelobbi-settings' && Object.keys(exp.store).length === ALL.length, 'Export all settings: one file holding every key (' + Object.keys(exp.store).length + ')')
  // round trip on the same computer: reset everything, bring the file back, get the same settings
  const fa = await SA.post('/api/sync/factory', { confirm: 'reset everything' })
  ok(fa.ok && A.entries().length === 0, 'Factory reset removed everything')
  const chk = await SA.post('/api/sync/check', { file: exp })
  ok(chk.ok && chk.would.added === ALL.length && chk.would.changes === 0 && chk.would.tools.length >= 8, 'Import shows what will change before anything does (' + chk.would.added + ' to add, ' + chk.would.tools.length + ' tools)')
  const imp = await SA.post('/api/sync/import', { file: exp, mode: 'replace' })
  dbg('IMP', GO(imp).slice(0,300), A.entries().filter(e => !same(A, e.k, FILL()[e.k])).map(e => e.k))
  ok(imp.ok && whole(A), 'Import "use everything from the file" brings every key back exactly after a factory reset')
  // another computer: account-wide things come, this computer's own things stay
  B.put('llvoice_local:data', { on: false, mic: 'laptop-mic', micName: 'Laptop mic', wake: 'old', commands: [] }, t(5)); B.put('llwh_miloxor:opts', { entries: WHEEL.slice(0, 2), spin: 1, theme: 'pearl' }, t(5))
  const acct = await fetch(SA.B + '/api/sync/export?scope=account').then(r => r.json())
  ok(!/usb-1234|Studio mic|layout-h|3000/.test(GO(acct)), 'the file for another computer holds no microphone, window or workspace positions')
  const chk2 = await SB.post('/api/sync/check', { file: acct })
  ok(chk2.ok && chk2.from === 'Studio PC' && !chk2.sameDevice && chk2.would.changes >= 1, 'on the other computer the preview names the computer the file came from and what changes')
  const imp2 = await SB.post('/api/sync/import', { file: acct, mode: 'merge' })
  ok(imp2.ok && B.get('llwh_miloxor:opts').v.entries.length === 24 && B.get('llvoice_local:data').v.mic === 'laptop-mic' && B.get('llvoice_local:data').v.micName === 'Laptop mic', 'import keeps this computer\'s microphone and brings the wheel')
  ok(B.history('llwh_miloxor:opts').some(h => h.v.entries.length === 2), 'and the laptop\'s own older wheel is kept as a version')
  // a file with newer settings on this computer: yours stay
  B.put('llwh_miloxor:opts', { entries: WHEEL.slice(0, 5), spin: 9, theme: 'gold' }, Date.now() + 50)
  const imp3 = await SB.post('/api/sync/import', { file: acct, mode: 'merge' })
  dbg('IMP3', GO(imp3).slice(0,400), B.get('llwh_miloxor:opts').v.entries.length)
  ok(imp3.ok && B.get('llwh_miloxor:opts').v.entries.length === 5 && imp3.kept.includes('llwh_miloxor:opts'), 'a change made here after the file was saved stays (the file\'s copy is kept as a version)')
  const bad = await SB.post('/api/sync/import', { file: { app: 'other', store: {} } })
  ok(bad.status === 400 && /not a LiveLobbi settings file/.test(bad.error), 'a file that is not a settings file is refused in plain words')
  SA.close(); SB.close(); A.close(); B.close() }

// ---------- 6. reset one tool, factory reset: confirmed, recoverable ----------
{ const H = tmp(); const Y = makeSync({ HOME: H, version: '3.4.3-test.2' }); fill(Y); const S = await serve(Y)
  const no = await S.post('/api/sync/factory', {})
  ok(no.status === 400 && no.error === 'not confirmed' && Y.entries().length === ALL.length, 'factory reset without the confirmation does nothing')
  const one = await S.post('/api/sync/remove', { tool: 'llwh_miloxor' })
  ok(one.ok && !Y.get('llwh_miloxor:opts') && Y.get('llsb_miloxor:data') && !!one.point, 'Reset one tool removes only that tool and makes a restore point first')
  ok(Y.restore(one.point, null, 'llwh_miloxor').ok && Y.get('llwh_miloxor:opts').v.entries.length === 24, 'and that tool can be brought back from the restore point')
  const fr = await S.post('/api/sync/factory', { confirm: 'reset everything' })
  ok(fr.ok && fr.removed === ALL.length && Y.entries().length === 0 && !!fr.point, 'factory reset removes every saved setting after making a restore point')
  ok(Y.gone()['llwh_miloxor:opts'] > 0, 'each removal is a marker, so other computers remove it too and an old page cannot put it back')
  const old = Y.put('llwh_miloxor:opts', FILL()['llwh_miloxor:opts'], t(0))
  ok(old.stale && old.gone && !Y.get('llwh_miloxor:opts'), 'an open page that still holds the old settings cannot bring them back by accident')
  const rr = await S.post('/api/sync/restore', { file: fr.point })
  ok(rr.ok && rr.restored === ALL.length && whole(Y), 'one restore from that point puts everything back, undoing the factory reset')
  ok((await S.post('/api/sync/factory', { confirm: 'reset everything' })).ok && (await S.post('/api/sync/factory', { confirm: 'reset everything' })).error === 'nothing saved yet', 'a factory reset with nothing saved says so')
  S.close(); Y.close() }

// ---------- 7. an older Bridge refuses to overwrite settings saved by a newer one ----------
{ const H = tmp(); let Y = makeSync({ HOME: H, version: '3.4.3-test.2' }); fill(Y); Y.flush(); Y.close()
  const F = path.join(H, 'sync', 'store.json'), j = JSON.parse(fs.readFileSync(F, 'utf8'))
  ok(j.meta.fmt === STORE_FORMAT, 'the store file says which shape it is saved in')
  j.meta.fmt = STORE_FORMAT + 5; j.meta.version = '9.0.0'; j.store['lldc_miloxor:opts'].v.futureField = { added: 'by a Bridge from the future' }
  fs.writeFileSync(F, GO(j)); const bytes = fs.readFileSync(F)
  const O = makeSync({ HOME: H, version: '3.4.1' }), S = await serve(O)
  ok(O.info().locked === true && O.get('lldc_miloxor:opts').v.futureField.added === 'by a Bridge from the future', 'an older Bridge still reads settings saved by a newer one')
  const w = await S.post('/api/sync', { k: 'lldc_miloxor:opts', v: { theme: 'pearl' }, at: NOW + 1000 })
  ok(w.locked && /older than your saved settings/.test(w.error) && O.get('lldc_miloxor:opts').v.theme === 'gold', 'but it refuses to save over them, saying why in plain words')
  ok([(await S.post('/api/sync/factory', { confirm: 'reset everything' })).locked, (await S.post('/api/sync/remove', { tool: 'llwh_miloxor' })).locked, (await S.post('/api/sync/good')).locked, O.merge({ 'lldc_miloxor:opts': { v: { a: 1 }, at: NOW + 5 } }).locked, O.applyRemote([{ k: 'llwh_miloxor:opts', v: { a: 1 }, at: NOW }]).locked].every(Boolean) && O.entries().length === ALL.length, 'factory reset, reset one tool, going back, a merge and another computer\'s change are all refused too')
  const pt = await S.post('/api/sync/point', { why: 'by hand' }); const ex = await fetch(S.B + '/api/sync/export?scope=all').then(r => r.json())
  ok(pt.ok && Object.keys(ex.store).length === ALL.length, 'it can still save a restore point and an export of what it can read')
  O.flush(); await sleep(450); O.flush()
  ok(Buffer.compare(fs.readFileSync(F), bytes) === 0, 'the settings file on disk is byte for byte what the newer Bridge wrote')
  S.close(); O.close() }

// ---------- 8. an older shape never overwrites a newer one; a page that is out of date is told ----------
{ const H = tmp(); const Y = makeSync({ HOME: H, version: '3.4.3-test.2' }); const S = await serve(Y)
  await S.post('/api/sync', { k: 'lles_miloxor:opts', v: FILL()['lles_miloxor:opts'], at: t(1), schema: 3 })
  const old = await S.post('/api/sync', { k: 'lles_miloxor:opts', v: { v: 1, items: { a: { text: 'old page' } } }, at: t(900), schema: 1 })
  ok(old.stale && old.outdated && old.schema === 3 && Y.get('lles_miloxor:opts').v.v === 3, 'a source still saving in shape 1 cannot overwrite shape 3, even with a later time')
  const ok3 = await S.post('/api/sync', { k: 'lles_miloxor:opts', v: { ...FILL()['lles_miloxor:opts'], theme: 'frost' }, at: t(901), schema: 3 })
  ok(ok3.ok && !ok3.stale && Y.get('lles_miloxor:opts').v.theme === 'frost', 'a page in the current shape saves normally')
  // a change from another computer or a file saved by an older Bridge
  const m = Y.merge({ 'lles_miloxor:opts': { v: { v: 1, items: { z: { text: 'older shape' } } }, at: NOW, sc: 1 } }, { from: 'Old laptop' })
  ok(m.kept.includes('lles_miloxor:opts') && Y.get('lles_miloxor:opts').v.theme === 'frost' && Y.history('lles_miloxor:opts').some(h => /older version/.test(h.why)), 'another computer\'s older-shape copy is kept as a version, not applied, even when it is later')
  const m2 = Y.merge({ 'lles_miloxor:opts': { v: { ...FILL()['lles_miloxor:opts'], theme: 'cosmic', v: 4 }, at: t(5), sc: 4 } }, { from: 'Updated laptop' })
  ok(m2.took.includes('lles_miloxor:opts') && Y.get('lles_miloxor:opts').v.theme === 'cosmic' && Y.get('lles_miloxor:opts').schema === 4 && Y.history('lles_miloxor:opts')[0].v.theme === 'frost', 'a newer shape wins even with an earlier time, and what it replaced is kept')
  S.close(); Y.close() }

// ---------- 9. a save that is cut off halfway, and a broken or missing settings file ----------
{ const H = tmp(); let Y = makeSync({ HOME: H, version: '3.4.3-test.2' }); fill(Y); Y.flush()
  const F = path.join(H, 'sync', 'store.json'), TMP = F + '.tmp', good = fs.readFileSync(F, 'utf8')
  // the disk refuses the temp file (full, unplugged, antivirus holding it): the old file stays whole and the change stays in memory
  fs.mkdirSync(TMP); Y.put('lldc_miloxor:opts', { theme: 'red', vol: 77 }, NOW); Y.flush()
  ok(fs.readFileSync(F, 'utf8') === good && Y.get('lldc_miloxor:opts').v.theme === 'red', 'when the disk refuses a save, the old file is untouched and the change is kept in memory')
  fs.rmSync(TMP, { recursive: true }); Y.put('lldc_miloxor:opts', { theme: 'red', vol: 78 }, NOW + 1); Y.flush()
  ok(JSON.parse(fs.readFileSync(F, 'utf8')).store['lldc_miloxor:opts'].v.vol === 78 && !fs.existsSync(TMP), 'the next save goes through and no temp file is left behind')
  Y.close()
  // the Bridge was killed while writing: a half-written temp file next to a whole settings file
  fs.writeFileSync(TMP, good.slice(0, Math.floor(good.length / 2)))
  Y = makeSync({ HOME: H, version: '3.4.3-test.2' })
  ok(Y.get('lldc_miloxor:opts').v.vol === 78 && Y.entries().length === ALL.length, 'a half-written temp file is ignored: the whole file is used')
  Y.flush(); Y.close()
  // the settings file is gone but the temp file is whole (killed between writing and renaming)
  const whole2 = fs.readFileSync(F, 'utf8'); fs.writeFileSync(TMP, whole2); fs.unlinkSync(F)
  Y = makeSync({ HOME: H, version: '3.4.3-test.2' })
  ok(Y.entries().length === ALL.length && Y.get('lldc_miloxor:opts').v.vol === 78 && !Y.info().session.resets, 'a whole temp file with no settings file is used, with nothing lost'); Y.flush(); Y.close()
  // both broken: the newest restore point is used and the creator is told through a reset mark
  fs.writeFileSync(F, '{ broken'); try { fs.unlinkSync(TMP) } catch {}
  Y = makeSync({ HOME: H, version: '3.4.3-test.2' })
  ok(Y.entries().length === ALL.length && Y.info().session.resets >= 1, 'a broken settings file starts from the newest restore point, not from nothing'); Y.close() }

// ---------- 10. more than one of the same page: the later change of each key wins, the other is kept ----------
{ const H = tmp(); const Y = makeSync({ HOME: H, version: '3.4.3-test.2' }); fill(Y)
  const a = Y.put('lldc_miloxor:opts', { theme: 'neon', vol: 10, people: 'Ana' }, NOW - 5000), b = Y.put('lldc_miloxor:opts', { theme: 'frost', vol: 20, people: 'Bo' }, NOW - 9000)
  ok(a.ok && b.stale && Y.get('lldc_miloxor:opts').v.theme === 'neon' && Y.history('lldc_miloxor:opts')[0].v.theme === 'gold', 'two sources saving the same key: the later change wins and the replaced value is in the history')
  Y.close() }

if (process.env.SP_NO_DB) { const { fail } = T.done(); process.exit(fail ? 1 : 0) }

// ---------- part 2: two linked computers, against the test database ----------
const { makeApi } = await import('./api.mjs')
const { SITE } = await import('./pg.mjs')
if (await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { ok(false, 'port 8787 is free for this test (another Bridge is running: run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const api = await makeApi({ port: 8969, security: true }), x = api.x
process.env.LL_SB_URL = api.url
await x.run(SITE + 'supabase/migrations/2026-12-settings-sync.sql')
const { makeTrack } = await import('../track.mjs'), { makeCloudSync } = await import('../cloudsync.mjs')
const tracks = []
function computer(name, VER = '3.4.3-test.2', HOME = tmp()) {
  const track = makeTrack({ HOME, VERSION: 'test', isTest: () => false }); tracks.push(track)
  const c = { name, HOME, track, on: true, VER, sync: makeSync({ HOME, version: VER, deviceName: name }) }
  c.cloud = makeCloudSync({ HOME, sync: c.sync, track, can: () => c.on, timers: false })
  c.restart = () => { c.sync.flush(); c.sync = makeSync({ HOME, version: c.VER, deviceName: name }); c.cloud = makeCloudSync({ HOME, sync: c.sync, track, can: () => c.on, timers: false }); return c }
  return c
}
const Acct = await api.acct('miloxor'); await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [Acct])
const A = computer('Studio PC'), B = computer('Laptop')
ok((await A.track.link(await api.code(Acct))).ok && (await B.track.link(await api.code(Acct))).ok, 'two computers are linked to one account')
fill(A.sync); await A.cloud.cycle(); await B.cloud.cycle()
ok(B.sync.entries().filter(e => !/llvoice|llwin|llbui/.test(e.k)).every(e => same(B.sync, e.k, FILL()[e.k])) && B.sync.get('llvoice_local:data').v.mic === undefined && B.sync.get('llvoice_local:data').v.wake === 'hey lobby' && !B.sync.get('llwin_miloxor:ui'), 'the second computer ends up with the same account-wide settings, and not the first one\'s microphone')

// the same setting changed on both computers while apart
api.down = true
A.sync.put('llwh_miloxor:opts', { entries: WHEEL.slice(0, 10), spin: 3, theme: 'gold' }, NOW - 8000)
B.sync.put('llwh_miloxor:opts', { entries: WHEEL.slice(0, 20), spin: 8, theme: 'frost' }, NOW - 4000)
await A.cloud.cycle(); await B.cloud.cycle(); api.down = null
ok(A.cloud.status().waiting >= 1 && B.cloud.status().waiting >= 1, 'offline, both computers keep their changes waiting')
A.restart(); B.restart()
ok(A.cloud.status().waiting >= 1 && A.sync.get('llwh_miloxor:opts').v.spin === 3, 'and a restart does not lose them')
for (let i = 0; i < 3; i++) { await A.cloud.cycle(); await B.cloud.cycle() }
const wa = A.sync.get('llwh_miloxor:opts').v, wb = B.sync.get('llwh_miloxor:opts').v
ok(wa.spin === 8 && wb.spin === 8 && wa.theme === 'frost' && wb.theme === 'frost', 'back online the later change wins on both computers')
ok(A.sync.history('llwh_miloxor:opts').some(h => h.v.spin === 3 && /newer change from/.test(h.why)), 'the first computer\'s overwritten wheel is in its history, with the reason')

// the connection drops in the middle of sending
B.sync.put('lles_miloxor:opts', { ...FILL()['lles_miloxor:opts'], theme: 'blue' }, NOW - 2000)
api.down = true; const dropped = await B.cloud.cycle(); api.down = null
ok(dropped.error === 'offline' && B.sync.get('lles_miloxor:opts').v.theme === 'blue' && B.cloud.status().waiting === 1, 'a dropped connection mid-send keeps the change here and still waiting')
await B.cloud.cycle(); await A.cloud.cycle()
ok(A.sync.get('lles_miloxor:opts').v.theme === 'blue' && B.cloud.status().waiting === 0, 'and when the connection is back it arrives on the other computer')

// sign out and in: the creator's settings on this computer are not touched
const before = canon(B.sync.entries().map(e => [e.k, e.v]).sort())
await B.track.unlink(); const un = await B.cloud.cycle()
ok(un.unlinked === true && canon(B.sync.entries().map(e => [e.k, e.v]).sort()) === before, 'signing out leaves every setting on the computer exactly as it was')
B.sync.put('lltts_miloxor:opts', { ...FILL()['lltts_miloxor:opts'], rate: 1.4 }, NOW - 1000)
ok((await B.track.link(await api.code(Acct))).ok, 'signing in again'); B.cloud.relinked(); let lc; for (let i = 0; i < 3; i++) lc = await B.cloud.cycle(); await A.cloud.cycle()
ok(!lc.error && A.sync.get('lltts_miloxor:opts').v.rate === 1.4 && B.sync.get('llwh_miloxor:opts').v.spin === 8 && B.sync.entries().length >= ALL.length - 2, 'after signing back in, changes made while signed out are sent and nothing was lost')

// an outdated computer (settings saved in an older shape) cannot overwrite an updated one
const MIG = [{ id: 'sb-up', match: /^llsb_[^:]*:data$/, from: 1, to: 2, up: v => ({ ...v, shape2: true }) }]
A.sync.close(); const A2 = computer('Studio PC', '3.4.3-test.2', A.HOME); A2.sync.close()
A2.sync = makeSync({ HOME: A.HOME, version: '3.4.3-test.2', deviceName: 'Studio PC', migrations: MIG }); A2.cloud = makeCloudSync({ HOME: A.HOME, sync: A2.sync, track: A2.track, can: () => true, timers: false })
ok(A2.sync.get('llsb_miloxor:data').schema === 2, 'the updated computer has upgraded the scoreboard to shape 2')
A2.sync.put('llsb_miloxor:data', { llsb: GO({ players: [{ name: 'ZED', score: 99 }], round: 8 }), shape2: true }, NOW - 500, { schema: 2 })
await A2.cloud.cycle()
B.sync.put('llsb_miloxor:data', { llsb: GO({ players: [{ name: 'OLD', score: 1 }], round: 1 }) }, NOW, { schema: 1 })
let ob; for (let i = 0; i < 3; i++) ob = await B.cloud.cycle()
const row = (await x.q(`select v, sc from public.settings_sync where profile_id = $1 and k = 'llsb_miloxor:data'`, [Acct]))[0]
ok(row.sc === 2 && /ZED/.test(GO(row.v)) && !/OLD/.test(GO(row.v)), 'the server keeps the updated computer\'s scoreboard: the outdated computer\'s later change is refused')
ok(B.sync.get('llsb_miloxor:data').schema === 2 && /ZED/.test(GO(B.sync.get('llsb_miloxor:data').v)) && B.sync.history('llsb_miloxor:data').some(h => /OLD/.test(GO(h.v))), 'the outdated computer takes the newer shape, and what it had typed is kept as a version')
ok(B.cloud.status().waiting === 0, 'and it stops trying to send it')

// QA-116: running the settings sync file again (how its edits reach a database that already has it) after 2026-12-hq-plus.sql
// keeps settings sync on its feature stage instead of putting the older team-only rule back. hq-plus is played by its two
// functions here; the whole chain is covered by the site's hqplus_sql and rollback_keep_sql suites.
{ await x.q(`create or replace function public.ll_feature_open(p uuid, f text) returns boolean language sql stable as $$ select f = 'sync' $$`)
  await x.q(`create or replace function public.ll_sync_allowed(p uuid) returns boolean language sql stable security definer set search_path = public, extensions, pg_temp as $$ select public.ll_feature_open(p, 'sync') $$`)
  await x.run(SITE + 'supabase/migrations/2026-12-settings-sync.sql')
  ok(/ll_feature_open/.test((await x.q(`select prosrc from pg_proc where oid = 'public.ll_sync_allowed(uuid)'::regprocedure`))[0].prosrc), 'running the settings sync file again after hq-plus keeps settings sync on its feature stage (QA-116)')
  await x.q(`drop function public.ll_feature_open(uuid, text)`); await x.run(SITE + 'supabase/migrations/2026-12-settings-sync.sql')
  ok(/founder/.test((await x.q(`select prosrc from pg_proc where oid = 'public.ll_sync_allowed(uuid)'::regprocedure`))[0].prosrc), 'without hq-plus the file sets the team-only rule, as before') }
for (const c of [A, B, A2]) { try { c.sync.close() } catch {}; try { c.cloud.stop() } catch {} }
for (const tr of tracks) try { tr.stop() } catch {}
const { fail } = T.done(); try { await api.close?.() } catch {}; process.exit(fail ? 1 : 0)
