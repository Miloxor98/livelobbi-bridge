// Settings the Bridge keeps in files of its own (layout sets, Song Requests options, Lobbi Moments preferences, Float's
// pins) are part of LobbiSync: restore points, the settings file and what travels between computers. The real owners of
// those files run here (live.mjs, songs.mjs, moments.mjs, float.mjs, unchanged), each answering the Bridge's own requests
// in this process; syncfiles.mjs sits between them and the real settings store.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { makeSync, stripDevice, DEVICE_ONLY } from '../sync.mjs'
import { makeSyncFiles, FILE_KEYS } from '../syncfiles.mjs'
import { makeLive } from '../live.mjs'; import { makeSongs } from '../songs.mjs'; import { makeMoments } from '../moments.mjs'; import { makeFloat } from '../float.mjs'
import { tally } from './tally.mjs'
const T = tally('sync-files'), ok = T.ok, wait = ms => new Promise(r => setTimeout(r, ms))
function computer(name) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llsf-'))
  let songs = null; const live = makeLive({ HOME, send: () => {}, isTest: () => false, songs: () => songs }); songs = makeSongs({ HOME, send: () => {}, live: () => live })
  const moments = makeMoments({ HOME, send: () => {}, ffmpeg: '', desk: () => null }), float = makeFloat({ HOME })
  const owners = [float, songs, live, moments]
  // a request to "this Bridge": handed to whichever part answers that address, the way the Bridge's web server does
  const call = (method, p, body) => new Promise(res => {
    const text = body ? JSON.stringify(body) : '', req = { method, headers: {}, on(ev, fn) { if (ev === 'data' && text) fn(text); if (ev === 'end') setTimeout(fn, 0); return req }, resume() {}, destroy() {} }
    let code = 200; const out = { writeHead(c) { code = c }, end(t) { try { res(code === 200 ? JSON.parse(t || 'null') : null) } catch { res(null) } } }
    const url = new URL('http://127.0.0.1:8787' + p); for (const o of owners) { try { if (o.route(url, req, out, {}, {})) return } catch {} } res(null) })
  const sync = makeSync({ HOME, version: '3.4.0', deviceName: name }), c = { name, HOME, sync, call, on: true, moments }
  c.files = makeSyncFiles({ HOME, sync, call, can: () => c.on, timers: false })
  return c
}
const A = computer('Studio PC')
// the creator sets things up through the Bridge's ordinary requests
const SET = { name: 'Battle night', onAir: 'dice', extra: ['wheel'], always: { essentials: true, overlays: false }, lay: { dc: { w: { x: 123, y: 456, s: 0.8, hide: false } } } }
await A.call('POST', '/api/live/sets/save', SET); await A.call('POST', '/api/live/sets/save', { ...SET, name: 'Chill', onAir: 'wheel' })
await A.call('POST', '/api/songs/config', { opts: { cmd: '!song', perUser: 3, blocked: 'baby shark', approve: true } })
await A.call('POST', '/api/moments/config', { on: true, src: 'folder', folder: '/Users/milo/Movies/LIVE', pre: 20, post: 25, big: 500 })
await A.call('POST', '/api/float/prefs', { pins: ['cc', 'moment', 'test'], mode: 'expanded', esBar: false, top: false })
A.on = false; ok((await A.files.tick()).off === true && A.sync.keys().length === 0, 'while settings sync is closed nothing is copied')
A.on = true; let r = await A.files.tick()
ok(r.up.sort().join() === Object.values(FILE_KEYS).sort().join() && A.sync.keys().length === 4, 'layout sets, Song Requests options, Moments preferences and Float\'s pins are copied into the settings store: ' + r.up.join(' '))
const sets = A.sync.get(FILE_KEYS.sets).v, so = A.sync.get(FILE_KEYS.songs).v, mo = A.sync.get(FILE_KEYS.moments).v, fl = A.sync.get(FILE_KEYS.float).v
ok(sets.list.length === 2 && sets.list[0].name === 'Battle night' && sets.list[0].lay.dc.w.x === 123 && so.cmd === '!song' && so.perUser === 3 && mo.pre === 20 && mo.folder === '/Users/milo/Movies/LIVE' && fl.pins.join() === 'cc,moment,test', 'with what the creator set up')
const all = JSON.stringify(A.sync.exportFile()), raw = fs.readFileSync(path.join(A.HOME, 'sets.json'), 'utf8')
ok(/"token"/.test(raw) && !all.includes(JSON.parse(raw).token) && !/"token"|refresh|clientId|password|"items"|"coins"/.test(all), 'the Stream Deck key, the Spotify sign-in, the OBS password, the song line and saved clips are never copied')
r = await A.files.tick(); ok(!r.up.length && !r.down.length && A.sync.history(FILE_KEYS.songs).length === 0, 'looking again changes nothing')
// a restore point holds them; a later change is a version; a restore gives the value back to its owner
const pt = A.sync.point('by hand')
await A.call('POST', '/api/songs/config', { opts: { cmd: '!play', perUser: 1 } }); await A.call('POST', '/api/float/prefs', { pins: ['cc'] }); await A.call('POST', '/api/live/sets/delete', { id: JSON.parse(fs.readFileSync(path.join(A.HOME, 'sets.json'), 'utf8')).list[0].id })
r = await A.files.tick()
ok(r.up.length === 3 && A.sync.get(FILE_KEYS.songs).v.cmd === '!play' && A.sync.history(FILE_KEYS.songs)[0].v.cmd === '!song' && A.sync.get(FILE_KEYS.sets).v.list.length === 1, 'a change in Song Requests, Float or the layout sets reaches the store, and the value before it is kept as a version')
ok(A.sync.restore(pt).ok && A.sync.get(FILE_KEYS.songs).v.cmd === '!song', 'a restore point brings the earlier values back into the store')
r = await A.files.tick()
const songsNow = (await A.call('GET', '/api/songs')).opts, floatNow = await A.call('GET', '/api/float/prefs'), setsNow = JSON.parse(fs.readFileSync(path.join(A.HOME, 'sets.json'), 'utf8'))
ok(r.down.length === 3 && songsNow.cmd === '!song' && songsNow.perUser === 3 && songsNow.blocked === 'baby shark' && floatNow.pins.join() === 'cc,moment,test' && setsNow.list.map(s => s.name).join() === 'Battle night,Chill' && setsNow.list[0].lay.dc.w.x === 123, 'and each owner takes them back: Song Requests, Float and both layout sets are as they were')
ok(!!setsNow.token && setsNow.token === JSON.parse(raw).token, 'the Stream Deck key is untouched by that')
r = await A.files.tick(); const r5 = await A.files.tick(); ok(!r5.up.length && !r5.down.length, 'then everything is settled (no back and forth)')
// another computer of the account: account-level values arrive, device-only ones stay
const B = computer('Laptop')
await B.call('POST', '/api/moments/config', { on: false, src: 'obs', folder: 'D:\\Recordings', pre: 10 }); await B.call('POST', '/api/float/prefs', { pins: ['test'], mode: 'compact', top: true })
await B.files.tick()
const acct = JSON.parse(JSON.stringify(A.sync.exportFile({ scope: 'account' }))), txt = JSON.stringify(acct)
ok(!!acct.store[FILE_KEYS.float] && !/Movies\/LIVE|"folder"|"src"|"mode"|"top"/.test(JSON.stringify([acct.store[FILE_KEYS.moments], acct.store[FILE_KEYS.float]])) && /Battle night/.test(txt) && /baby shark/.test(txt) && /"pre":20/.test(txt), 'what may travel holds the sets, the song options, the Moments timings and Float\'s pins, without the recording folder, the recording source or Float\'s window settings')
ok(['folder', 'floatwin'].every(id => DEVICE_ONLY.some(d => d.id === id)) && stripDevice(FILE_KEYS.moments, mo).folder === undefined && stripDevice(FILE_KEYS.moments, mo).pre === 20, 'both are on the device-only list')
await wait(20); const im = B.sync.applyRemote(Object.entries(acct.store).map(([k, o]) => ({ k, v: o.v, at: Date.now(), sc: 1, from: 'Studio PC' })))
r = await B.files.tick()
const bm = (await B.call('GET', '/api/moments')).cfg, bf = await B.call('GET', '/api/float/prefs'), bs = (await B.call('GET', '/api/songs')).opts, bsets = JSON.parse(fs.readFileSync(path.join(B.HOME, 'sets.json'), 'utf8'))
ok(im.took.length === 4 && r.down.length === 4 && bm.pre === 20 && bm.post === 25 && bm.big === 500 && bm.on === true && bs.cmd === '!song' && bf.pins.join() === 'cc,moment,test' && bf.esBar === false && bsets.list.length === 2 && bsets.list[1].name === 'Chill', 'on the other computer the Moments timings, song options, Float pins and layout sets arrive')
ok(bm.folder === 'D:\\Recordings' && bm.src === 'obs' && bf.mode === 'compact' && bf.top === true, 'its own recording folder, recording source and Float window settings are untouched')
ok(B.sync.get(FILE_KEYS.moments).v.folder === 'D:\\Recordings' && B.sync.pointList().length >= 0 && B.sync.history(FILE_KEYS.float).some(h => h.v.pins.join() === 'test'), 'its store holds the full local value (so its own restore points include the folder) and what was replaced is a version')
const r6 = await B.files.tick(), r7 = await B.files.tick(); ok(!r7.up.length && !r7.down.length, 'and it settles there too')
// a fresh computer with nothing set up never sends its emptiness
const C = computer('Fresh install'); r = await C.files.tick()
ok(!C.sync.get(FILE_KEYS.sets) && !C.sync.get(FILE_KEYS.float), 'a computer where nothing was set up has nothing to copy (no empty lists that could replace real ones)')
// an owner that refuses a value: nothing loops, the store keeps what it has
C.sync.put(FILE_KEYS.sets, { list: Array.from({ length: 3 }, (_, i) => ({ name: 'Set ' + i, onAir: 'dice', extra: [], always: {}, lay: {} })) }, Date.now())
const cut = C.call; let calls = 0; C.files = makeSyncFiles({ HOME: C.HOME, sync: C.sync, can: () => true, timers: false, call: (m, p, b) => { calls++; return /sets\/save/.test(p) && calls > 2 ? Promise.resolve(null) : cut(m, p, b) } })
await C.files.tick(); const n1 = calls; await C.files.tick(); await C.files.tick()
ok(C.sync.get(FILE_KEYS.sets).v.list.length === 3 && calls === n1, 'if an owner takes only part of a list, the store keeps the whole list and the owner is not asked again in a loop')
A.moments.close(); B.moments.close(); C.moments.close()
T.done(); process.exit(T.fail ? 1 : 0)
