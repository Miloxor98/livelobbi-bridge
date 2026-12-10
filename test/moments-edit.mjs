// Lobbi Moments editing and housekeeping, with real files made by the bundled ffmpeg: trimming a clip (quick cut,
// exact cut, replace with confirm and undo), one LIVE recorded as several files (import and the watched folder, with a
// gap in the middle and a late start), a gift run several times longer than the OBS replay buffer joined without a
// repeated or dropped frame, storage limits that never delete by themselves, and per-supporter compilations.
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'; import { spawn, execFileSync, spawnSync } from 'child_process'
import { WebSocketServer } from 'ws'
import { makeMoments } from '../moments.mjs'
import { tally } from './tally.mjs'
import { createRequire } from 'module'
const FF = createRequire(import.meta.url)('ffmpeg-static')
const T = tally('moments-edit'), ok = T.ok, wait = ms => new Promise(r => setTimeout(r, ms))
const tmp = n => fs.mkdtempSync(path.join(os.tmpdir(), n))
const dur = f => { try { execFileSync(FF, ['-i', f], { stdio: 'pipe' }) } catch (e) { const m = String(e.stderr).match(/Duration: (\d+):(\d+):([\d.]+)/); if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3] } return 0 }
// a finished recording of one flat colour (so a frame says which file it came from), made at once
const make = (out, secs, colour = 'red', size = '360x640') => execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=${size}:r=30`, '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100', '-t', String(secs), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
const pattern = (out, secs) => execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100', '-t', String(secs), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out])
// a recorder writing in real time
const rec = (out, secs, colour) => spawn(FF, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', colour ? `color=c=${colour}:s=360x640:r=30,noise=alls=50:allf=t+u` : 'testsrc2=size=360x640:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100', '-t', String(secs), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out], { stdio: 'ignore' })
// the colour of a clip's frame at `at` seconds (from the end when negative): 'red', 'blue' or the numbers
const colourAt = (f, at) => { const r = spawnSync(FF, ['-hide_banner', '-loglevel', 'error', ...(at < 0 ? ['-sseof', String(at)] : ['-ss', String(at)]), '-i', f, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']); const b = r.stdout || []; return b.length < 3 ? 'none' : b[0] > 150 && b[2] < 90 ? 'red' : b[2] > 150 && b[0] < 90 ? 'blue' : [...b].join(',') }
// every picture of a video, decoded, as a list of fingerprints
const frames = f => String(spawnSync(FF, ['-hide_banner', '-loglevel', 'error', '-i', f, '-map', '0:v:0', '-f', 'framecrc', '-'], { maxBuffer: 1 << 28 }).stdout).split('\n').filter(l => l && l[0] !== '#').map(l => l.split(',').pop().trim())
const serve = async MO => { const srv = http.createServer((q, s) => { if (!MO.route(new URL(q.url, 'http://x'), q, s, {})) { s.writeHead(404); s.end() } }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); const B = 'http://127.0.0.1:' + srv.address().port; return { B, srv, post: (p, j) => fetch(B + p, { method: 'POST', body: JSON.stringify(j) }).then(r => r.json()), get: (q = '') => fetch(B + '/api/moments' + q).then(r => r.json()) } }
const gift = (MO, id, name, coins, g = 'Galaxy') => MO.onEvent({ type: 'gift', user: { id, name }, gift: g, coins, count: 1 })
const clipFile = (HOME, it) => path.join(HOME, 'moments', Buffer.from(it.id, 'base64url').toString())
const mp4s = HOME => fs.readdirSync(path.join(HOME, 'moments')).filter(f => f.endsWith('.mp4') && f[0] !== '.')
let mk = 0
const remember = (S, from, to, label, who = []) => { const m = { id: 'kt' + (++mk), from, to, why: 'big gift', label, who, clip: '' }; S.marks.push(m); return m }
const N = { id: 'a', name: 'Nando', coins: 5000, gifts: ['Galaxy'] }, L = { id: 'b', name: 'Linda', coins: 29999, gifts: ['Lion'] }

// ---------- 1. one LIVE imported as several files: before the LIVE, a gap in the middle, after ----------
const HOME = tmp('me1-'), MO = makeMoments({ HOME, segSec: 1, pollMs: 500 }), A = await serve(MO)
const T0 = Date.now() - 300000
MO.live({ data: { create_time: Math.floor(T0 / 1000) } })
const S = Object.values(MO.sessions())[0]
{
  // file A covers T0-10 .. T0+20 (it started before the LIVE), file B covers T0+30 .. T0+60 (the recorder was restarted)
  const fa = path.join(HOME, 'part one.mp4'), fb = path.join(HOME, 'part two.mp4'); make(fa, 30, 'red'); make(fb, 30, 'blue')
  fs.utimesSync(fa, new Date(T0 + 20000), new Date(T0 + 20000)); fs.utimesSync(fb, new Date(T0 + 60000), new Date(T0 + 60000))
  const s = n => T0 + n * 1000
  const mA = remember(S, s(5), s(12), 'In the first file', [N]), mB = remember(S, s(35), s(42), 'In the second file', [L]), mG = remember(S, s(16), s(34), 'Across the gap', [N, L])
  const mO = remember(S, s(22), s(28), 'While nothing recorded', [N]), mE = remember(S, s(55), s(66), 'Runs past the end', [L])
  const lk = await A.post('/api/moments/look', { paths: [fb, fa] })
  ok(lk.ok && lk.files.length === 2 && lk.files[0].name === 'part one.mp4' && lk.files[1].name === 'part two.mp4', 'two files for one LIVE are read and put in recording order')
  ok(lk.files.every(f => f.by === 'file') && Math.abs(lk.files[0].t0 - s(-10)) < 600 && Math.abs(lk.files[1].t0 - s(30)) < 600, 'each file is placed by its own time: one starts 10s before the LIVE, the other 30s in (' + lk.files.map(f => ((f.t0 - T0) / 1000).toFixed(1)).join(', ') + ')')
  ok((await A.post('/api/moments/look', { paths: [fa, path.join(HOME, 'nope.mp4')] })).ok === false, 'one missing file out of several is refused by name')
  const r = await A.post('/api/moments/import', { paths: [fa, fb] }), g = await A.get()
  const by = l => g.items.find(i => i.label === l), fA = by('In the first file'), fB = by('In the second file'), fG = by('Across the gap'), fE = by('Runs past the end')
  ok(r.ok && r.made === 4 && r.outside === 1 && r.files === 2 && g.pending.length === 1 && g.pending[0].label === 'While nothing recorded', 'four moments are cut, the one that fell entirely in the gap keeps waiting')
  ok(fA && colourAt(clipFile(HOME, fA), 1) === 'red' && !fA.note && fA.dur >= 6.5 && fA.dur <= 8.5, 'a moment in the first file is cut from the first file (' + (fA && fA.dur) + 's)')
  ok(fB && colourAt(clipFile(HOME, fB), 1) === 'blue' && !fB.note && fB.dur >= 6.5 && fB.dur <= 8.5, 'a moment in the second file is cut from the second file (' + (fB && fB.dur) + 's)')
  ok(fG && colourAt(clipFile(HOME, fG), 0.5) === 'red' && colourAt(clipFile(HOME, fG), -0.5) === 'blue' && fG.dur >= 7 && fG.dur <= 10, 'a moment across the gap is cut from both parts that exist: 4s of each (' + (fG && fG.dur) + 's of an 18s moment)')
  ok(fG && /10 seconds in the middle/.test(fG.note) && /stopped and started/.test(fG.note), 'and the clip says what is missing: ' + (fG && fG.note))
  ok(fE && /last 6 seconds/.test(fE.note) && fE.dur >= 4.5 && fE.dur <= 6.5, 'a moment that runs past the end of the recording keeps what exists and says so (' + (fE && fE.dur) + 's)')
  const ses = g.sessions.find(x => x.sid === S.sid)
  ok(ses.recs.length === 2 && ses.recs.every(x => x.done && x.dur > 29) && ses.spans.length === 5, 'the LIVE now lists both files and every moment for the time line')
  // the creator moves one file by hand: only that file's clips change, and nothing is doubled
  const r2 = await A.post('/api/moments/import', { paths: [fa, fb], starts: { [fb]: s(20) } }), g2 = await A.get()
  ok(r2.ok && g2.items.length === 4 && mp4s(HOME).length === 4 && !g2.items.find(i => i.label === 'Across the gap').note && g2.items.some(i => i.label === 'While nothing recorded'), 'moving the second file to start where the first ends closes the gap: the clips are made again, none doubled, no missing note')
  ok(g2.pending.length === 1 && g2.pending[0].label === 'Runs past the end', 'a clip cut from the moved file that it no longer holds goes back to waiting, it is not left showing the wrong seconds')
  // a clip the creator starred and named keeps both when it is cut again
  { const g3 = await A.get(), x = g3.items.find(i => i.label === 'In the first file'); await A.post('/api/moments/fav', { id: x.id, on: true }); await A.post('/api/moments/rename', { id: x.id, label: 'My best one' })
    await A.post('/api/moments/import', { paths: [fa, fb], starts: { [fb]: s(20) }, offset: 1 }); const g4 = await A.get(), y = g4.items.find(i => i.label === 'My best one')
    ok(y && y.fav === true && g4.items.length === 4, 'cutting again with a nudge keeps the star and the name the creator gave a clip (' + g4.items.map(i => i.label).join(', ') + ')') ; await A.post('/api/moments/rename', { id: y.id, label: 'In the first file' }); await A.post('/api/moments/fav', { id: y.id, on: false }) }
  // files laid end to end when they do not carry their own time (a replay downloaded in two parts)
  const later = new Date(T0 + 7200000); fs.utimesSync(fa, later, later); fs.utimesSync(fb, later, later)
  const lk2 = await A.post('/api/moments/look', { paths: [fa, fb] })
  if (!(lk2.ok && lk2.files[1].by === 'order')) console.log(JSON.stringify(lk2.files), T0)
  ok(lk2.ok && lk2.files[0].by === 'live' && lk2.files[1].by === 'order' && lk2.files[0].t0 === lk2.liveStart && Math.abs(lk2.files[1].t0 - (lk2.liveStart + 30000)) < 300, 'downloaded parts are laid end to end from the start of the LIVE')
}

// ---------- 2. trimming ----------
{
  const pf = path.join(HOME, 'pattern.mp4'); pattern(pf, 30)
  const m = remember(S, T0 + 100000, T0 + 112000, 'Trim me', [N])
  const before = (await A.get()).items.length, ri = await A.post('/api/moments/import', { paths: [pf], start: T0 + 95000 })
  let g = await A.get(); const it = g.items.find(i => i.label === 'Trim me'), f0 = clipFile(HOME, it), size0 = fs.statSync(f0).size, d0 = it.dur, n0 = g.items.length
  ok(ri.made === 1 && g.items.length === before + 1 && g.sessions.find(x => x.sid === S.sid).recs.length === 3, 'handing over one more file for the same LIVE adds its clip and keeps the clips of the files before it')
  ok(it && d0 >= 11.5 && d0 <= 13.5, 'a 12s clip to trim (' + d0 + 's)')
  ok((await A.post('/api/moments/trim', { id: it.id, from: 5, to: 5.2 })).ok === false && (await A.post('/api/moments/trim', { id: 'nope', from: 1, to: 4 })).ok === false, 'an empty range or an unknown clip is refused')
  const t1 = await A.post('/api/moments/trim', { id: it.id, from: 3.4, to: 7.4 })
  ok(t1.ok && t1.item.id !== it.id && t1.item.trimOf === it.id && t1.item.dur >= 3.9 && t1.item.dur <= 5.2 && t1.item.who.length === 1, 'Save as new clip, quick cut: starts on the keyframe before, so nothing asked for is lost (' + (t1.item && t1.item.dur) + 's for 4s)')
  const t2 = await A.post('/api/moments/trim', { id: it.id, from: 3.4, to: 7.4, exact: true })
  ok(t2.ok && Math.abs(t2.item.dur - 4) <= 0.15 && t2.item.w === 320 && t2.item.fps === 30, 'exact cut: that one clip is encoded again to the very frames (' + (t2.item && t2.item.dur) + 's)')
  g = await A.get()
  ok(g.items.length === n0 + 2 && fs.statSync(f0).size === size0 && g.items.find(i => i.id === it.id).dur === d0, 'the original is untouched by either')
  // replace: a draft first
  const t3 = await A.post('/api/moments/trim', { id: it.id, from: 2, to: 6, exact: true, replace: true })
  ok(t3.ok && t3.draft && Math.abs(t3.draft.dur - 4) <= 0.15 && fs.statSync(f0).size === size0 && (await A.get()).items.find(i => i.id === it.id).dur === d0, 'Replace makes the shorter version as a draft: the original is still the clip')
  const dr = await fetch(A.B + t3.draft.url); ok(dr.status === 200 && dr.headers.get('content-type') === 'video/mp4', 'the draft can be watched before deciding')
  await dr.arrayBuffer()
  await A.post('/api/moments/trim/cancel', { id: it.id }); g = await A.get()
  ok(!g.items.find(i => i.id === it.id).draft && fs.readdirSync(path.join(HOME, 'moments')).filter(f => f.startsWith('.draft')).length === 0 && fs.statSync(f0).size === size0, 'Keep original throws the draft away')
  ok((await A.post('/api/moments/trim/confirm', { id: it.id })).ok === false, 'nothing to confirm without a draft')
  await A.post('/api/moments/trim', { id: it.id, from: 2, to: 6, exact: true, replace: true })
  const c = await A.post('/api/moments/trim/confirm', { id: it.id }); g = await A.get()
  ok(c.ok && c.item.id === it.id && Math.abs(c.item.dur - 4) <= 0.15 && c.item.undo === true && c.item.trimmed === true && Math.abs(dur(f0) - 4) <= 0.15, 'confirming swaps it in under the same clip (' + (c.item && c.item.dur) + 's)')
  ok(fs.readdirSync(path.join(HOME, 'moments', '.undo')).length === 1 && g.storage.kept >= size0, 'the original is kept aside, and counted in the space used')
  const u = await A.post('/api/moments/trim/undo', { id: it.id })
  ok(u.ok && u.item.dur === d0 && fs.statSync(f0).size === size0 && u.item.undo === false && fs.readdirSync(path.join(HOME, 'moments', '.undo')).length === 0, 'Undo replace puts the original back exactly')
}

// ---------- 3. compilations ----------
{
  let g = await A.get(); const files0 = mp4s(HOME).length, nando = g.items.filter(i => i.why !== 'mvp highlights' && i.who.some(w => w.id === 'a'))
  const mv = g.mvps
  ok(nando.length >= 4 && g.items.filter(i => i.label === 'Across the gap').length === 1, 'a clip with two supporters exists once on disk and is listed for both (' + nando.length + ' clips for Nando)')
  const none = await A.post('/api/moments/mvp', { id: 'zz', live: S.sid })
  ok(none.ok === false && none.nofootage === true && /No footage/.test(none.why), 'a supporter with no clips: a plain "no footage" answer, nothing made')
  remember(S, T0 + 200000, T0 + 205000, 'Waiting one', [{ id: 'w', name: 'Wes', coins: 9 }])
  const wt = await A.post('/api/moments/mvp', { id: 'w', live: S.sid }); ok(wt.ok === false && /waiting for video/.test(wt.why), 'a supporter whose moments still wait for video is told so')
  ok(mp4s(HOME).length === files0, 'nothing was written by asking')
  const c1 = await A.post('/api/moments/mvp', { id: 'a', live: S.sid }), sum = nando.reduce((n, i) => n + i.dur, 0)
  ok(c1.ok && c1.clips === nando.length && c1.card === false && Math.abs(c1.item.dur - sum) < 2.5 && c1.item.label === 'Nando highlights' && c1.item.w === 360, 'one video of every Nando clip, the two picture sizes brought to one (' + (c1.item && c1.item.dur) + 's from ' + sum.toFixed(1) + 's of clips)')
  ok(mp4s(HOME).length === files0 + 1, 'the clips themselves were not copied: one new file')
  // a title card: only when this ffmpeg can draw words and a font exists; otherwise the video is made without it
  const c2 = await A.post('/api/moments/mvp', { id: 'b', live: S.sid, title: true }), can = /\bdrawtext\b/.test(String(spawnSync(FF, ['-hide_banner', '-filters']).stdout))
  if (can) ok(c2.ok && (c2.card === true || /font/.test(c2.cardWhy)), 'title card asked for with a tool that can draw: made, or skipped for want of a font')
  else ok(c2.ok && c2.card === false && /cannot draw words/.test(c2.cardWhy) && c2.item.dur > 5, 'title card asked for, but this ffmpeg cannot draw words: the video is still made, without the card, and says why')
  // the same with an ffmpeg that can draw, when this machine has one
  const sys = ['/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg'].find(f => fs.existsSync(f) && /\bdrawtext\b/.test(String(spawnSync(f, ['-hide_banner', '-filters']).stdout)) && /libx264/.test(String(spawnSync(f, ['-hide_banner', '-encoders']).stdout)))
  const font = ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', 'C:\\Windows\\Fonts\\arialbd.ttf'].find(f => fs.existsSync(f))
  if (sys && font) {
    MO.close(); A.srv.close()
    const M2 = makeMoments({ HOME, segSec: 1, pollMs: 500, ffmpeg: sys, fonts: [font] })
    const lins = M2.list().filter(i => i.why !== 'mvp highlights' && i.who.some(w => w.id === 'b')), s2 = lins.reduce((n, i) => n + i.dur, 0)
    const c3 = await M2.compileX('b', S.sid, { title: true })
    ok(c3.ok && c3.card === true && Math.abs(c3.item.dur - (s2 + 2.5)) < 2.5, 'with a tool that can draw and a font: a 2.5s title card, then the clips (' + (c3.item && c3.item.dur) + 's from ' + s2.toFixed(1) + 's of clips)')
    const dark = colourAt(clipFile(HOME, c3.item), 1.2).split(',').map(Number)
    ok(dark.length === 3 && dark[0] < 90 && dark[2] < 140 && colourAt(clipFile(HOME, c3.item), 4) !== colourAt(clipFile(HOME, c3.item), 1.2), 'the card is the dark title frame, the clips follow it (' + dark.join(',') + ')')
    const c4 = await makeMoments({ HOME, segSec: 1, ffmpeg: sys, fonts: [path.join(HOME, 'no-font.ttf')] }).compileX('b', S.sid, { title: true })
    ok(c4.ok && c4.card === false && /no font/.test(c4.cardWhy), 'no font on the computer: made without the card')
    M2.close()
  } else { console.log('  note: no system ffmpeg with drawtext here, the drawn title card was not exercised'); MO.close(); A.srv.close() }
}

// ---------- 4. storage: limits warn, nothing is deleted until the creator says so ----------
{
  const MO = makeMoments({ HOME, segSec: 1, pollMs: 500 }), A = await serve(MO)
  let g = await A.get(); const n = g.items.length, files = mp4s(HOME).length, oldest = g.items.slice().sort((a, b) => a.at - b.at)
  ok(n >= 8 && g.storage.clips === n && g.storage.bytes > 100000 && g.storage.over === false, n + ' clips, ' + (g.storage.bytes / 1048576).toFixed(1) + ' MB counted, under the limits')
  await A.post('/api/moments/fav', { id: oldest[0].id, on: true })
  const c = await A.post('/api/moments/config', { keep: 3 }); g = await A.get()
  ok(c.storage.over === true && g.items.length === n && mp4s(HOME).length === files, 'over the clip limit: it is said, and nothing is deleted')
  const p = await A.post('/api/moments/storage/plan', {})
  ok(p.ok && p.list.length === n - 1 - 3 && !p.list.some(x => x.id === oldest[0].id) && p.list[0].id === oldest[1].id && p.list.every((x, i) => !i || x.at >= p.list[i - 1].at) && p.enough, 'the plan lists the oldest clips first, exactly enough of them, and never the favourite')
  ok((await A.get()).items.length === n, 'asking for the plan deletes nothing')
  // a clip a compilation is still being made from is not cleared
  const sup = g.items.find(i => i.why !== 'mvp highlights' && i.who.some(w => w.id === 'a')), job = MO.compileX('a', S.sid, { title: true })
  await wait(30)
  const part = p.list.filter(x => g.items.find(i => i.id === x.id && i.who.some(w => w.id === 'a') && i.why !== 'mvp highlights'))
  const f1 = await A.post('/api/moments/storage/free', { ids: p.list.map(x => x.id).concat(oldest[0].id) })
  ok(part.length > 0 && part.every(x => f1.left.includes(x.id)) && f1.left.includes(oldest[0].id), 'Free up space leaves the favourite and the ' + part.length + ' clips an unfinished compilation is using')
  ok(f1.deleted === p.list.length - part.length && f1.freed > 0, 'and clears exactly the rest of what was confirmed (' + f1.deleted + ' clips, ' + (f1.freed / 1048576).toFixed(1) + ' MB)')
  const one = await A.post('/api/moments/delete', { id: sup.id }); ok(one.ok === false && /being made/.test(one.why), 'deleting a clip a video is being made from is refused for now')
  const made = await job; ok(made.ok, 'the compilation finished with all its clips')
  g = await A.get(); ok(g.items.some(i => i.id === oldest[0].id) && fs.existsSync(clipFile(HOME, oldest[0])), 'the favourite is still there')
  // multi select: export copies under the clips' names
  const out = tmp('exp-'), ids = g.items.map(i => i.id)
  const ex = await A.post('/api/moments/export', { ids: ids.slice(0, 2), to: out })
  ok(ex.ok && ex.n === 2 && fs.readdirSync(out).length === 2 && fs.readdirSync(out).every(f => f.endsWith('.mp4')), 'export copies the chosen clips into a folder (' + fs.readdirSync(out).join(', ') + ')')
  ok((await A.post('/api/moments/export', { ids, to: path.join(out, 'missing') })).ok === false && (await A.post('/api/moments/export', { ids })).pick === true, 'a folder that does not exist is refused; with no folder the page is asked to choose one')
  // a size limit
  const mb = g.storage.bytes / 1048576
  await A.post('/api/moments/config', { keep: 0, maxMb: Math.max(1, Math.floor(mb / 2)) }); g = await A.get()
  const p2 = await A.post('/api/moments/storage/plan', {})
  ok(g.storage.over === true && p2.list.length > 0 && p2.freed >= g.storage.bytes - g.storage.limitMb * 1048576 && !p2.list.some(x => x.id === oldest[0].id), 'a size limit of ' + g.storage.limitMb + ' MB with ' + mb.toFixed(1) + ' MB used: the plan frees enough, oldest first, favourite kept')
  const f2 = await A.post('/api/moments/storage/free', { ids: p2.list.map(x => x.id) }); g = await A.get()
  ok(f2.ok && f2.storage.over === false && g.storage.bytes <= g.storage.limitMb * 1048576, 'after the creator confirms, the clips fit the limit again (' + (g.storage.bytes / 1048576).toFixed(1) + ' MB)')
  const left = g.items.map(i => i.id), bd = await A.post('/api/moments/delete', { ids: left }); g = await A.get()
  ok(bd.deleted === left.length - 1 && bd.kept === 1 && g.items.length === 1 && g.items[0].id === oldest[0].id, 'deleting a whole selection leaves the favourite')
  MO.close(); A.srv.close()
}

// ---------- 5. the watched folder: a late start, then the recorder stops and starts again ----------
{
  const HOME = tmp('me5-'), REC = tmp('rec-'), MO = makeMoments({ HOME, segSec: 1, pollMs: 400 }), A = await serve(MO)
  Object.assign(MO.cfg(), { pre: 3, post: 6 })
  MO.live({ data: { create_time: Math.floor(Date.now() / 1000) } })
  await A.post('/api/moments/config', { on: true, src: 'folder', folder: REC }); await wait(600)
  const t = Date.now(), at = async s => { const d = t + s * 1000 - Date.now(); if (d > 0) await wait(d) }
  gift(MO, 'a', 'Nando', 5000)                                  // 0s: a gift before any recording runs
  await at(2); const pa = rec(path.join(REC, 'live 1.mkv'), 10, 'red')   // 2s: recording starts late, runs to about 12s
  await at(9.2)
  let g = await A.get(); const c1 = g.items[0]
  ok(c1 && c1.src === 'folder' && c1.dur >= 2 && c1.dur <= 5.5 && /first [3-7] seconds/.test(c1.note), 'the recording started after the moment began: the part that exists is cut (' + (c1 && c1.dur) + 's) and the clip says so: ' + (c1 && c1.note))
  await at(10); gift(MO, 'a', 'Nando', 5000)                    // 10s: in the first file
  ok(!!(await A.get()).open, 'while the gifts keep a moment open, the Bridge says a highlight window is open')
  await new Promise(r => pa.on('close', r))
  await at(15); const pb = rec(path.join(REC, 'live 2.mkv'), 13, 'blue')   // 15s: the recorder is started again
  await at(15.9); gift(MO, 'b', 'Linda', 9000)                  // keeps the moment open into the second file
  await at(26)
  g = await A.get(); const c2 = g.items.find(i => i.who.length === 2), f2 = c2 && clipFile(HOME, c2)
  ok(c2 && colourAt(f2, 0.4) === 'red' && colourAt(f2, -0.4) === 'blue', 'a moment across a stop and start is cut from both files')
  ok(c2 && /seconds in the middle/.test(c2.note) && c2.dur >= 9 && c2.dur <= 14.5, 'with the gap named on the clip (' + (c2 && c2.dur) + 's of a 15s moment): ' + (c2 && c2.note))
  const ses = g.sessions[0]; ok(ses.recs.length === 2 && ses.recs[0].name === 'live 1.mkv' && ses.recs[0].done && ses.recs[0].dur > 9 && ses.recs[1].name === 'live 2.mkv', 'the LIVE lists both recording files with their times')
  await new Promise(r => pb.on('close', r)); MO.close(); A.srv.close()
}
// a recording that finished while the Bridge was not looking is found by itself
{
  const HOME = tmp('me6-'), REC = tmp('rec-'), MO = makeMoments({ HOME, segSec: 1, pollMs: 400 }), A = await serve(MO), now = Date.now()
  MO.live({ data: { create_time: Math.floor((now - 60000) / 1000) } })
  const S = Object.values(MO.sessions())[0]; remember(S, now - 40000, now - 33000, 'Found later', [N])
  const f = path.join(REC, 'finished.mp4'); make(f, 25, 'blue'); fs.utimesSync(f, new Date(now - 25000), new Date(now - 25000))   // covers now-50s .. now-25s
  await A.post('/api/moments/config', { on: true, src: 'folder', folder: REC }); await wait(2500)
  const g = await A.get(), it = g.items[0]
  ok(it && it.late && it.src === 'folder' && it.dur >= 6.5 && it.dur <= 8.5 && g.pending.length === 0, 'a finished recording already in the folder gives a waiting moment its clip (' + (it && it.dur) + 's)')
  MO.close(); A.srv.close()
}

// ---------- 6. OBS: a gift run five times longer than the replay buffer, with no repeated or dropped frame ----------
{
  const HOME = tmp('me7-'), BUF = 10, files = []
  const all = path.join(HOME, 'obs-all.mkv'), recp = rec(all, 90), t0 = Date.now(); await wait(1500)
  const wss = new WebSocketServer({ port: 0 })
  wss.on('connection', ws => { const tx = (op, d) => ws.send(JSON.stringify({ op, d })); tx(0, { rpcVersion: 1 })
    ws.on('message', raw => { const m = JSON.parse(raw), d = m.d || {}; if (m.op === 1) return tx(2, {}); if (m.op !== 6) return
      const res = data => tx(7, { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: true, code: 100 }, ...(data ? { responseData: data } : {}) })
      if (d.requestType === 'GetReplayBufferStatus') return res({ outputActive: true })
      if (d.requestType === 'SaveReplayBuffer') { res(); const now = (Date.now() - t0) / 1000 - 0.4, f = path.join(HOME, 'Replay ' + files.length + '.mkv'); try { execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', Math.max(0, now - BUF).toFixed(2), '-i', all, '-t', String(BUF), '-c', 'copy', f]) } catch {} files.push(f); return tx(5, { eventType: 'ReplayBufferSaved', eventData: { savedReplayPath: f } }) }
      res({}) }) })
  const MO = makeMoments({ HOME, segSec: 1, pollMs: 500 }), A = await serve(MO)
  Object.assign(MO.cfg(), { pre: 3, post: 2, obsLen: BUF, max: 300 })
  await A.post('/api/moments/config', { on: true, src: 'obs', obs: { host: '127.0.0.1', port: wss.address().port } }); await wait(900)
  ok((await A.get()).obs.state === 'ready', 'pretend OBS ready with a ' + BUF + 's replay buffer')
  for (let i = 0; i < 25; i++) { gift(MO, i % 2 ? 'a' : 'b', i % 2 ? 'Nando' : 'Linda', 2000); await wait(2000) }   // gifts for 50s
  await wait(5000)
  const g = await A.get(), it = g.items[0], f = it && clipFile(HOME, it), d = it ? dur(f) : 0
  recp.kill('SIGTERM'); await new Promise(r => recp.on('close', r))
  ok(files.length >= 6 && it && g.items.length === 1, 'one moment, saved from OBS in ' + files.length + ' parts')
  ok(d >= 51.5 && d <= 57 && !it.note, 'the whole run is kept: ' + d.toFixed(1) + 's from a ' + BUF + 's buffer (asked for about 53s)')
  ok(it.joins && it.joins.n >= 5 && it.joins.loose === 0, 'every join was matched frame for frame (' + (it.joins && it.joins.n) + ' joins)')
  const cf = frames(f), sf = frames(all), k = sf.indexOf(cf[0])
  let same = k >= 0, bad = -1; for (let i = 0; same && i < cf.length; i++) if (cf[i] !== sf[k + i]) { same = false; bad = i }
  ok(same && cf.length > 1500, 'frame for frame the clip is one unbroken stretch of what OBS recorded: nothing repeated, nothing dropped (' + cf.length + ' frames' + (bad >= 0 ? ', first difference at frame ' + bad : '') + ')')
  MO.close(); A.srv.close(); wss.close(); for (const c of wss.clients) c.terminate()
}
T.done(); process.exit(T.fail ? 1 : 0)
