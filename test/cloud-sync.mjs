// Settings between a creator's linked computers (cloudsync.mjs, track.mjs, sync.mjs and the site's
// supabase/migrations/2026-12-settings-sync.sql), against the test database behind the stand-in server.
// Each "computer" here is the real link module, the real settings store and the real sync module with a data folder of
// its own, linked to an account with a real pairing code: everything a Bridge uses except its web server (only one
// Bridge can hold port 8787). The last part starts one real Bridge as a third computer of the same account.
//   a change on one computer appears on the other; both changing things while offline merge per key and lose nothing;
//   device-only values never leave; another account sees nothing; an account without settings sync is refused; a wrong
//   or removed key is refused; the per-computer limit holds; a removed key stays removed everywhere.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/cloud-sync.mjs
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally, SITE } from './pg.mjs'
import { makeApi, sleep, until } from './api.mjs'
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
const T = tally('cloud-sync'), ok = T.ok
if (await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(800) }).then(() => true, () => false)) { console.log('  FAIL port 8787 is free for this test (another Bridge is running: run under flock /tmp/ll-8787.lock)'); T.done(); process.exit(1) }
const api = await makeApi({ port: 8968, security: true }), x = api.x
const MIG = SITE + 'supabase/migrations/2026-12-settings-sync.sql'
// before the migration is run (production today): the Bridge says so plainly, keeps everything, and asks again rarely
process.env.LL_SB_URL = api.url
{ const { makeTrack } = await import('../track.mjs'), { makeSync } = await import('../sync.mjs'), { makeCloudSync } = await import('../cloudsync.mjs')
  const H0 = fs.mkdtempSync(path.join(os.tmpdir(), 'llcs0-')), tr = makeTrack({ HOME: H0, VERSION: 'test', isTest: () => false }), sy = makeSync({ HOME: H0, version: '3.4.0' }), cl = makeCloudSync({ HOME: H0, sync: sy, track: tr, can: () => true, timers: false })
  const acct = await api.acct('zulu'); await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [acct]); await tr.link(await api.code(acct))
  sy.put('lldc_zulu:opts', { theme: 'gold' }, Date.now() - 5000); const r0 = await cl.cycle()
  ok(r0.error === 'offline' && /not switched on at LiveLobbi yet/.test(cl.status().error) && cl.status().waiting === 1 && sy.get('lldc_zulu:opts').v.theme === 'gold', 'before the migration is run on the server: nothing breaks, the change waits, and the reason is said plainly'); tr.stop() }
await x.run(MIG); let twice = true; try { await x.run(MIG) } catch (e) { twice = String(e.message) }
ok(twice === true, 'the migration runs, and runs a second time without complaint' + (twice === true ? '' : ': ' + twice))
const { makeTrack } = await import('../track.mjs'), { makeSync, canon } = await import('../sync.mjs'), { makeCloudSync } = await import('../cloudsync.mjs')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'llcs-'))
const tracks = []
function computer(name, HOME = tmp()) {
  const track = makeTrack({ HOME, VERSION: 'test', isTest: () => false }); tracks.push(track)
  const sync = makeSync({ HOME, version: '3.4.0', deviceName: name }), c = { name, HOME, track, sync, on: true }
  c.cloud = makeCloudSync({ HOME, sync, track, can: () => c.on, timers: false })
  // (what a restart does: the same data folder, everything else new)
  c.restart = () => { sync.flush(); c.sync = makeSync({ HOME, version: '3.4.0', deviceName: name }); c.cloud = makeCloudSync({ HOME, sync: c.sync, track, can: () => c.on, timers: false }); return c }
  return c
}
const Founder = await api.acct('miloxor'), Other = await api.acct('bravo'), Plain = await api.acct('charlie')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder'), ($2, 'early:sync')`, [Founder, Other])
const A = computer('Studio PC'), B = computer('Laptop'), C = computer('Someone else'), D = computer('No sync')
ok((await A.track.link(await api.code(Founder))).ok && (await B.track.link(await api.code(Founder))).ok && (await C.track.link(await api.code(Other))).ok && (await D.track.link(await api.code(Plain))).ok, 'two computers are linked to one account, one to another account, one to an account without settings sync')
const rows = (who = Founder) => x.q(`select k, v, at, sc, deleted, rev, device_id from public.settings_sync where profile_id = $1 order by k`, [who])
const NOW = Date.now(), t = n => NOW - 600000 + n * 1000   // times a few minutes ago, in order

// ---------- 1. a change on one computer appears on the other; device-only values never leave ----------
A.sync.put('lldc_miloxor:opts', { theme: 'gold', people: 'Ana\nBo' }, t(1)); A.sync.put('lldc_miloxor:layout', { w: { x: 123, y: 456, s: 0.8 } }, t(1))
A.sync.put('llvoice_local:data', { on: true, mic: 'usb-123', micName: 'Studio mic', wake: 'hey lobby', commands: [{ id: 'c1' }] }, t(2))
A.sync.put('llbui_miloxor:data', { 'llbui:miloxor:opts': '{"font":2}', 'llbui:miloxor:layout-h': '{"chat":{"x":1900}}', 'llbui:miloxor:ws': '{"Wide":{}}' }, t(2))
A.sync.put('llwin_miloxor:ui', { x: 3000, y: 50 }, t(2))
A.sync.patch('lldc_miloxor:ui', { 'llpresets:dc:miloxor': '{"Battle night":{"at":1}}', 'llv2:dice:tab': '"look"', 'es.zoom': '1.5' }, t(3))
B.sync.put('llvoice_local:data', { on: false, mic: 'laptop-mic', micName: 'Laptop mic', wake: 'old', commands: [] }, t(0)); B.sync.put('llwh_miloxor:opts', { custom: 'One\nTwo' }, t(0))
let r = await A.cloud.cycle()
ok(r.pushed.sort().join() === 'llbui_miloxor:data,lldc_miloxor:layout,lldc_miloxor:opts,lldc_miloxor:ui,llvoice_local:data' && !r.error, 'the first computer sends its account-wide settings: ' + r.pushed.join(' ') + (r.error ? ' ' + r.error : ''))
let db = await rows(), txt = JSON.stringify(db)
ok(db.length === 5 && !/usb-123|Studio mic|layout-h|llbui:miloxor:ws|llwin_|llv2:dice:tab|es\.zoom|3000/.test(txt) && /hey lobby/.test(txt) && /Battle night/.test(txt) && /font/.test(txt), 'what reached the server holds no window position, workspace layout, microphone or interface state')
ok(db.every(d => d.device_id && d.rev > 0 && !d.deleted) && Number(db.find(d => d.k === 'lldc_miloxor:opts').at) === t(1), 'each row carries the computer that sent it, a change counter, and the time the creator changed it')
r = await B.cloud.cycle()
ok(r.took.sort().join() === 'llbui_miloxor:data,lldc_miloxor:layout,lldc_miloxor:opts,lldc_miloxor:ui,llvoice_local:data' && r.pushed.join() === 'llwh_miloxor:opts', 'the second computer takes them and sends what only it had: took ' + r.took.length + ', sent ' + r.pushed.join(' '))
const bv = B.sync.get('llvoice_local:data').v
ok(B.sync.get('lldc_miloxor:opts').v.people === 'Ana\nBo' && B.sync.get('lldc_miloxor:opts').at === t(1) && B.sync.get('lldc_miloxor:layout').v.w.x === 123 && bv.wake === 'hey lobby' && bv.commands.length === 1, 'settings, layout and voice commands arrived, with the time they were made')
ok(bv.mic === 'laptop-mic' && bv.micName === 'Laptop mic' && !B.sync.get('llwin_miloxor:ui') && !('llbui:miloxor:layout-h' in B.sync.get('llbui_miloxor:data').v) && !('llv2:dice:tab' in B.sync.get('lldc_miloxor:ui').v), 'the microphone stays that computer\'s own; no window position, workspace layout or open tab arrived')
ok(B.sync.pointList().some(p => /before settings from your other computer/.test(p.why)) && B.sync.history('llvoice_local:data').some(h => h.v.wake === 'old' && /newer change from/.test(h.why)), 'a restore point was made before another computer\'s settings changed anything, and what was replaced is kept as a version')
const rev1 = (await rows()).reduce((m, d) => Math.max(m, Number(d.rev)), 0)
r = await A.cloud.cycle(); const r2 = await B.cloud.cycle(), r3 = await A.cloud.cycle()
ok(r.took.join() === 'llwh_miloxor:opts' && !r.pushed.length && !r2.pushed.length && !r2.took.length && !r3.pushed.length && !r3.took.length && (await rows()).reduce((m, d) => Math.max(m, Number(d.rev)), 0) === rev1 + 0, 'then both are the same and nothing goes back and forth')
ok(A.sync.get('llvoice_local:data').v.mic === 'usb-123' && A.sync.history('llvoice_local:data').length === 0, 'the sending computer\'s own copy was not touched by its settings coming back')
// only interface state or a device-only value changes: nothing is sent
A.sync.patch('lldc_miloxor:ui', { 'llv2:dice:tab': '"help"' }, Date.now()); A.sync.put('llvoice_local:data', { ...A.sync.get('llvoice_local:data').v, mic: 'new-usb' }, Date.now())
r = await A.cloud.cycle(); ok(!r.pushed.length, 'changing only the open tab or the microphone sends nothing')

// ---------- 2. both change things while offline ----------
api.down = true
A.sync.put('lldc_miloxor:opts', { theme: 'neon', people: 'Ana\nBo\nCy' }, t(100)); A.sync.put('llwh_miloxor:opts', { custom: 'One\nTwo\nThree' }, t(101))
B.sync.put('lldc_miloxor:opts', { theme: 'frost', people: 'Ana\nBo' }, t(200)); B.sync.put('lldc_miloxor:layout', { w: { x: 640, y: 80, s: 1 } }, t(201)); B.sync.put('llsb_miloxor:data', { llsb: '{"players":[{"name":"ZED","score":4}]}' }, t(202))
r = await A.cloud.cycle(); const off2 = await B.cloud.cycle()
ok(r.error === 'offline' && off2.error === 'offline' && A.cloud.status().waiting === 2 && B.cloud.status().waiting === 3 && /./.test(A.cloud.status().error), 'offline: nothing is lost, the changes wait (' + A.cloud.status().waiting + ' and ' + B.cloud.status().waiting + ' keys)')
A.restart(); ok(A.cloud.status().waiting === 2, 'and they are still waiting after the Bridge is restarted')
api.down = null
r = await A.cloud.cycle(); const b2 = await B.cloud.cycle(), a2 = await A.cloud.cycle(), b3 = await B.cloud.cycle()
const same = k => canon(A.sync.get(k) && A.sync.get(k).v) === canon(B.sync.get(k) && B.sync.get(k).v) && A.sync.get(k).at === B.sync.get(k).at
ok(['lldc_miloxor:opts', 'lldc_miloxor:layout', 'llwh_miloxor:opts', 'llsb_miloxor:data'].every(same), 'back online: both computers end up with the same settings')
ok(A.sync.get('lldc_miloxor:opts').v.theme === 'frost' && A.sync.get('lldc_miloxor:opts').at === t(200) && B.sync.get('llwh_miloxor:opts').v.custom === 'One\nTwo\nThree' && A.sync.get('lldc_miloxor:layout').v.w.x === 640 && /ZED/.test(A.sync.get('llsb_miloxor:data').v.llsb), 'the newest change of each KEY won, whichever computer made it')
ok(A.sync.history('lldc_miloxor:opts').some(h => h.v.theme === 'neon' && /newer change from/.test(h.why)) && B.sync.history('lldc_miloxor:opts').some(h => h.v.theme === 'neon' && /older change from/.test(h.why)), 'the change that lost is kept as a version on both computers')
ok(b2.kept.includes('lldc_miloxor:opts') && b2.pushed.includes('lldc_miloxor:opts') && a2.took.includes('lldc_miloxor:opts') && !b3.pushed.length && !b3.took.length, 'each computer was told what it took and kept, and they settle')
// a computer that comes up empty never empties the account
const E = computer('Fresh install'); await E.track.link(await api.code(Founder)); E.sync.put('lldc_miloxor:opts', {}, Date.now())
r = await E.cloud.cycle(); const a3 = await A.cloud.cycle()
ok(E.sync.get('lldc_miloxor:opts').v.theme === 'frost' && A.sync.get('lldc_miloxor:opts').v.theme === 'frost' && !a3.took.length, 'a fresh install with empty settings takes the account\'s and cannot empty them, even though its empty copy is newer')
ok(E.sync.keys().length >= 6, 'a newly linked computer gets everything the account has (' + E.sync.keys().length + ' keys)')

// ---------- 3. who may do what ----------
r = await C.cloud.cycle()
ok(!r.error && r.pulled === 0 && C.sync.keys().length === 0 && (await rows(Other)).length === 0, 'a computer linked to another account sees none of it')
C.sync.put('lldc_bravo:opts', { theme: 'blue' }, t(5)); await C.cloud.cycle()
ok((await rows(Other)).length === 1 && (await rows()).every(d => !/bravo/.test(d.k)) && !(await A.cloud.cycle()).took.length, 'and what it sends stays in its own account')
r = await D.cloud.cycle(); D.sync.put('lldc_charlie:opts', { a: 1 }, t(5)); const d2 = await D.cloud.cycle()
ok(r.error === 'off' && d2.error === 'off' && (await rows(Plain)).length === 0 && /not open/.test(D.cloud.status().error), 'an account without settings sync is refused by the server and nothing of it is stored')
D.on = false; ok((await D.cloud.cycle()).off === true, 'and with the feature off the Bridge does not even ask')
const devA = (await x.q(`select id from public.devices where profile_id = $1 order by created_at limit 1`, [Founder]))[0].id
const anon = await x.api(); await x.as(anon, 'anon')
const wrong = await x.rpc(anon, 'bridge_settings_pull', { p_device: devA, p_secret: 'not-the-key', p_since: 0 }), none = await x.rpc(anon, 'bridge_settings_push', { p_device: '00000000-0000-4000-8000-000000000000', p_secret: 'x', p_rows: [] })
ok(wrong.ok === false && wrong.error === 'auth' && !wrong.rows && none.ok === false && none.error === 'auth', 'a wrong key or an unknown computer is refused and learns nothing')
let denied = 0; for (const q of ['select * from public.settings_sync', `insert into public.settings_sync (profile_id, k, at) values ('${Founder}', 'x:opts', 1)`, `select public.ll_sync_allowed('${Founder}')`, `select nextval('public.settings_sync_rev')`]) { try { await anon.query(q) } catch { denied++ } }
const authd = await x.api(); await x.as(authd, 'authenticated', Founder); try { await authd.query('select * from public.settings_sync'); } catch { denied++ }
ok(denied === 5, 'the table cannot be read or written directly: not with the public key, not by the signed-in account itself (' + denied + ' of 5 refused)')
for (let i = 0; i < 22; i++) r = await x.rpc(anon, 'bridge_settings_pull', { p_device: devA, p_secret: 'guess' + i, p_since: 0 })
ok(r.error === 'slow', 'guessing keys is cut off after twenty bad attempts'); await x.q(`delete from public.ll_rate`)
// the per-computer limit
let slowAt = 0; for (let i = 1; i <= 24 && !slowAt; i++) { const z = await A.cloud.cycle(); if (z.error === 'slow') slowAt = i }
ok(slowAt >= 19 && slowAt <= 22 && /slow down/.test(A.cloud.status().error), 'a computer asking more than about twenty times a minute is told to slow down (at request ' + slowAt + ')')
await x.q(`delete from public.ll_rate`)
// what the server itself refuses, whatever a Bridge sends
const sec = JSON.parse(fs.readFileSync(path.join(A.HOME, 'device.json'), 'utf8'))
const raw = await x.rpc(anon, 'bridge_settings_push', { p_device: sec.device_id, p_secret: sec.secret, p_rows: [{ k: 'llwin_miloxor:ui', v: { x: 1 }, at: 5 }, { k: '../../etc:opts', v: 1, at: 5 }, { k: 'llbig_miloxor:opts', v: 'x'.repeat(270000), at: 5 }, { k: 'llfut_miloxor:opts', v: { a: 1 }, at: Date.now() + 3600000 }, { k: 'lldc_miloxor:opts', v: { theme: 'old' }, at: 5 }] })
const fut = (await rows()).find(d => d.k === 'llfut_miloxor:opts')
ok(raw.ok && raw.taken.join() === 'llfut_miloxor:opts' && raw.refused.map(z => z.why).join() === 'key,key,big' && raw.stale[0].k === 'lldc_miloxor:opts' && Number(fut.at) <= Date.now() + 2000, 'the server refuses device-only keys, odd keys and oversized values, never lets an older copy replace a newer one, and pulls a time in the future back to now')
ok((await x.rpc(anon, 'bridge_settings_push', { p_device: sec.device_id, p_secret: sec.secret, p_rows: Array.from({ length: 21 }, (_, i) => ({ k: 'k' + i + ':opts', v: 1, at: 5 })) })).error === 'bad', 'and more than twenty keys in one request')

// ---------- 4. a key removed on purpose stays removed everywhere ----------
await A.cloud.cycle(); await B.cloud.cycle()
ok(A.sync.remove('llfut_miloxor:opts').ok && !A.sync.get('llfut_miloxor:opts') && B.sync.get('llfut_miloxor:opts'), 'a key is removed on one computer')
r = await A.cloud.cycle(); const delRow = (await rows()).find(d => d.k === 'llfut_miloxor:opts')
ok(r.pushed.includes('llfut_miloxor:opts') && delRow.deleted === true && delRow.v === null, 'the removal travels as a marker')
r = await B.cloud.cycle()
ok(r.removed.join() === 'llfut_miloxor:opts' && !B.sync.get('llfut_miloxor:opts') && !r.pushed.length && !(await A.cloud.cycle()).took.length, 'the other computer removes it too, and does not send it back')
ok(B.sync.put('llfut_miloxor:opts', { a: 1 }, Date.now() - 86400000).gone === true && !B.sync.get('llfut_miloxor:opts'), 'an older copy (a page that was open, the old backup) cannot bring it back')
B.sync.put('llfut_miloxor:opts', { a: 2 }, Date.now()); await B.cloud.cycle(); await A.cloud.cycle()
ok(A.sync.get('llfut_miloxor:opts').v.a === 2 && (await rows()).find(d => d.k === 'llfut_miloxor:opts').deleted === false, 'setting it up again later brings it back everywhere')

// ---------- 5. the link ----------
await x.q(`update public.devices set revoked_at = now() where id = $1`, [(JSON.parse(fs.readFileSync(path.join(E.HOME, 'device.json'), 'utf8'))).device_id])
E.sync.put('lldc_miloxor:opts', { theme: 'stolen laptop' }, Date.now()); r = await E.cloud.cycle()
ok(r.error === 'revoked' && (await rows()).find(d => d.k === 'lldc_miloxor:opts').v.theme === 'frost', 'a computer removed from the account can no longer read or change the account\'s settings')
await B.track.unlink(); r = await B.cloud.cycle(); ok(r.unlinked === true, 'an unlinked computer does nothing')
await B.track.link(await api.code(Other)); B.cloud.relinked(); r = await B.cloud.cycle()
ok((await rows()).every(d => !/bravo/.test(d.k)) && B.sync.get('lldc_bravo:opts') && B.sync.get('lldc_bravo:opts').v.theme === 'blue', 'linked to another account instead, it works with that account from then on')

// ---------- 6. a real Bridge as another computer of the account ----------
const HOME = tmp(), BR = 'http://localhost:8787'
fs.mkdirSync(path.join(HOME, '.livelobbi'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username: 'miloxor' }))
const bridge = spawn(process.execPath, [fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: api.url, LL_SITE: 'http://127.0.0.1:9', LL_ACCESS_TTL: '2500', LL_FEATURE_TICK: '300', LL_CLOUD_EVERY: '2500', LL_CLOUD_QUIET: '400', LL_CLOUD_GAP: '500', LL_SYNCFILES_EVERY: '1500' }, stdio: 'ignore' }); process.on('exit', () => bridge.kill('SIGKILL'))
const getJ = p => fetch(BR + p).then(z => z.json()), postJ = (p, b) => fetch(BR + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }).then(z => z.json())
await until(async () => { try { return (await fetch(BR + '/api/state')).ok } catch { return false } }, 12000, 250)
ok((await getJ('/api/sync/cloud')) === null, 'real Bridge, not linked: settings sync between computers is closed')
await postJ('/api/account/link', { code: await api.code(Founder) })
ok(await until(async () => { const z = await getJ('/api/sync?k=lldc_miloxor:opts'); return z && z.v && z.v.theme === 'frost' }, 15000, 300), 'real Bridge, linked: it fetches the account\'s settings by itself')
const st = await getJ('/api/sync/cloud'); ok(st.on && st.linked && st.lastOk > 0 && st.waiting === 0 && !st.error, 'and reports where it stands: ' + JSON.stringify(st).slice(0, 140))
await postJ('/api/sync', { k: 'lldc_miloxor:opts', v: { theme: 'candy', people: 'Ana' }, at: Date.now() })
ok(await until(async () => (await rows()).find(d => d.k === 'lldc_miloxor:opts').v.theme === 'candy', 8000, 200), 'a change made through the Bridge reaches the server a moment later, without anyone asking')
r = await A.cloud.cycle(); ok(r.took.includes('lldc_miloxor:opts') && A.sync.get('lldc_miloxor:opts').v.theme === 'candy', 'and the other computer gets it')
A.sync.put('llwh_miloxor:opts', { custom: 'From the studio' }, Date.now()); await A.cloud.cycle()
ok(await until(async () => { const z = await getJ('/api/sync?k=llwh_miloxor:opts'); return z && z.v && z.v.custom === 'From the studio' }, 9000, 300), 'a change on the other computer arrives at the Bridge on its next look (every few seconds here, five minutes normally)')
ok((await getJ('/api/sync/points')).points.some(p => /before settings from your other computer/.test(p.why)), 'the Bridge made a restore point before taking it')
// settings the Bridge keeps in its own files travel too: Float's pins set on the Bridge reach the other computer, Song
// Requests options changed on the other computer reach the Bridge's Song Requests
await postJ('/api/float/prefs', { pins: ['cc', 'test', 'moment'], mode: 'expanded' })
ok(await until(async () => { const d = (await rows()).find(z => z.k === 'llfloat_local:opts'); return d && d.v.pins.join() === 'cc,test,moment' && !('mode' in d.v) }, 12000, 300), 'real Bridge: Float\'s pins reach the server (without the window size)')
r = await A.cloud.cycle(); ok(A.sync.get('llfloat_local:opts') && A.sync.get('llfloat_local:opts').v.pins.join() === 'cc,test,moment', 'and the other computer\'s store')
A.sync.put('llsongs_local:opts', { cmd: '!tune', perUser: 4 }, Date.now()); await A.cloud.cycle()
ok(await until(async () => { const z = await getJ('/api/songs'); return z && z.opts && z.opts.cmd === '!tune' && z.opts.perUser === 4 }, 12000, 300), 'real Bridge: Song Requests options changed on the other computer are in use by the Bridge\'s Song Requests a few seconds later')
const extra = [...new Set(api.calls.map(c => c.fn))].filter(f => f && !['bridge_hello', 'bridge_pair', 'bridge_sync', 'bridge_access', 'bridge_unlink', 'relay_token_device', 'bridge_settings_pull', 'bridge_settings_push', 'create_pair_code', 'feature_stages_public'].includes(f))
ok(!extra.length, 'only the existing link calls and the two new ones were used' + (extra.length ? ': also ' + extra.join(' ') : ''))
const { fail } = T.done(); bridge.kill('SIGKILL'); for (const tr of tracks) try { tr.stop() } catch {} await api.close().catch(() => {}); process.exit(fail ? 1 : 0)
