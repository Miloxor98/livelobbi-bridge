// Lobbi Moments sources beyond OBS: a watched recording folder (TikTok LIVE Studio or any recorder), importing a
// recording after the LIVE, the session log that remembers every moment even with no video, long OBS moments saved in
// parts, and what a clip reports about itself. Recordings here are made by ffmpeg in real time, standing in for a recorder.
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'; import crypto from 'crypto'; import { spawn, execFileSync } from 'child_process'
import { WebSocketServer } from 'ws'
import { makeMoments } from '../moments.mjs'
import { tally } from './tally.mjs'
import { createRequire } from 'module'
const FF = createRequire(import.meta.url)('ffmpeg-static')
const T = tally('moments-sources'), ok = T.ok, wait = ms => new Promise(r => setTimeout(r, ms))
const tmp = n => fs.mkdtempSync(path.join(os.tmpdir(), n))
const dur = f => { try { execFileSync(FF, ['-i', f], { stdio: 'pipe' }) } catch (e) { const m = String(e.stderr).match(/Duration: (\d+):(\d+):([\d.]+)/); if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3] } return 0 }
const rec = (out, secs, extra = []) => spawn(FF, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100', '-t', String(secs), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...extra, out], { stdio: 'ignore' })
const serve = async MO => { const srv = http.createServer((q, s) => { if (!MO.route(new URL(q.url, 'http://x'), q, s, {})) { s.writeHead(404); s.end() } }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); const B = 'http://127.0.0.1:' + srv.address().port; return { srv, post: (p, j) => fetch(B + p, { method: 'POST', body: JSON.stringify(j) }).then(r => r.json()), get: (q = '') => fetch(B + '/api/moments' + q).then(r => r.json()) } }
const gift = (MO, id, name, coins, g = 'Galaxy') => MO.onEvent({ type: 'gift', user: { id, name }, gift: g, coins, count: 1, image: 'https://example.test/' + g + '.png' })
const clipFile = (HOME, it) => path.join(HOME, 'moments', Buffer.from(it.id, 'base64url').toString())

// ---------- 1. nothing recording at all: the moments are still remembered ----------
{
  const HOME = tmp('ms1-'), MO = makeMoments({ HOME, segSec: 1, pollMs: 500 }), A = await serve(MO)
  MO.cfg().pre = 2; MO.cfg().post = 2
  MO.live({ data: { create_time: Math.floor(Date.now() / 1000) } })
  gift(MO, 'a', 'Nando', 1000); await wait(700); gift(MO, 'b', 'Linda', 29999, 'Lion'); gift(MO, 'c', 'Small', 5, 'Rose')
  await wait(4200)
  let g = await A.get()
  ok(g.items.length === 0 && g.pending.length === 1 && g.pending[0].who.length === 2, 'Moments off and no video: the gift moment is remembered with both supporters')
  ok(g.pending[0].to - g.pending[0].from >= 4500 && g.pending[0].to - g.pending[0].from <= 6500, 'its window is 2s before the first gift to 2s after the last (' + ((g.pending[0].to - g.pending[0].from) / 1000).toFixed(1) + 's)')
  ok(g.mvps[0].id === 'b' && g.mvps[0].coins === 29999 && g.mvps[0].gifts.Lion.n === 1 && g.mvps[0].gifts.Lion.img.includes('Lion') && g.mvps[0].moments.length === 0 && g.mvps[0].waiting === 1, 'MVP ranking has the real totals and gift pictures, and says there is no footage yet')
  ok(g.mvps.length === 3 && g.mvps[2].id === 'c', 'top three comes from everything gifted, not only from clips')
  // the creator imports a recording afterwards. This one "started" 20 s before the first gift.
  const S = Object.values(MO.sessions())[0], start = S.marks[0].from - 20000
  const full = path.join(HOME, 'replay-download.mp4'); execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330', '-t', '40', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', full])
  ok((await A.post('/api/moments/import', { path: path.join(HOME, 'nope.mp4') })).ok === false, 'a missing file is refused')
  ok((await A.post('/api/moments/import', { path: path.join(HOME, 'moments', 'sessions.json') })).ok === false, 'a file that is not a video is refused')
  const r = await A.post('/api/moments/import', { path: full, start })
  g = await A.get()
  const d1 = g.items[0] ? dur(clipFile(HOME, g.items[0])) : 0
  ok(r.ok && r.made === 1 && g.items.length === 1 && g.pending.length === 0, 'importing the recording cuts the remembered moment')
  ok(d1 >= 4.5 && d1 <= 8 && g.items[0].src === 'import' && g.items[0].late === true, 'the clip is the window, marked as cut afterwards (' + d1.toFixed(1) + 's)')
  ok(g.items[0].w === 360 && g.items[0].h === 640 && g.items[0].fps === 30 && Math.abs(g.items[0].dur - d1) < 0.3, 'a clip reports its real length, size and frame rate (' + g.items[0].w + 'x' + g.items[0].h + ' ' + g.items[0].fps + 'fps ' + g.items[0].dur + 's)')
  ok(g.items[0].who.length === 2 && g.mvps[0].moments.length === 1 && g.mvps[1].moments[0] === g.mvps[0].moments[0] && g.mvps[0].waiting === 0, 'one clip belongs to both supporters without being copied')
  // nudging the timing replaces the imported clip instead of adding another
  const r2 = await A.post('/api/moments/import', { path: full, start, offset: -3 }); g = await A.get()
  ok(r2.ok && g.items.length === 1 && fs.readdirSync(path.join(HOME, 'moments')).filter(f => f.endsWith('.mp4')).length === 1, 'importing again with a timing nudge replaces the clip')
  // gallery
  const id = g.items[0].id
  await A.post('/api/moments/rename', { id, label: 'Linda went crazy' }); await A.post('/api/moments/fav', { id, on: true }); g = await A.get()
  ok(g.items[0].label === 'Linda went crazy' && g.items[0].fav === true && fs.existsSync(clipFile(HOME, g.items[0])), 'rename and favourite (the file itself is not renamed)')
  const rv = await A.post('/api/moments/reveal', { id }); ok(rv.ok === false && rv.path.endsWith('.mp4'), 'outside the app, show in folder answers with the path')
  // a manual save with no video is remembered too
  await A.post('/api/moments/config', { on: true, src: 'import' })
  const mm = await A.post('/api/moments/clip', { label: 'Funny bit', sec: 10 }); g = await A.get()
  ok(mm.ok && mm.pending === true && g.pending.length === 1 && g.pending[0].why === 'button', 'Save a moment with no live source is remembered for the import')
  await A.post('/api/moments/forget', { id: g.pending[0].id }); ok((await A.get()).pending.length === 0, 'a remembered moment can be dropped')
  // a test gift never makes a moment
  MO.onEvent({ type: 'gift', user: { id: 't' }, gift: 'Lion', coins: 29999, test: true }); await wait(300)
  ok(!MO.sessions()[Object.keys(MO.sessions())[0]].marks.some(m => (m.who || []).some(w => w.id === 't')), 'practice gifts never create moments')
  MO.close(); A.srv.close()
}

// ---------- 2. a recorder writing MKV into a folder: real time ----------
{
  const HOME = tmp('ms2-'), REC = tmp('rec-'), MO = makeMoments({ HOME, segSec: 1, pollMs: 500 }), A = await serve(MO)
  MO.cfg().pre = 3; MO.cfg().post = 2
  let g = await A.post('/api/moments/config', { on: true, src: 'folder', folder: path.join(REC, 'missing') }); await wait(700)
  ok((await A.get()).source.state === 'nofolder', 'a folder that does not exist is said plainly')
  await A.post('/api/moments/config', { folder: REC }); await wait(800)
  ok((await A.get()).source.state === 'waiting' && (await A.get()).recording === false, 'an empty folder: waiting for a recording')
  const p = rec(path.join(REC, 'live-studio.mkv'), 22); await wait(6000)
  g = await A.get(); ok(g.source.state === 'recording' && g.recording === true && g.source.file === 'live-studio.mkv', 'a growing MKV is picked up as a live recording')
  gift(MO, 'a', 'Nando', 5000); await wait(5200)
  g = await A.get(); const it = g.items[0], d = it ? dur(clipFile(HOME, it)) : 0
  ok(it && it.src === 'folder' && !it.late && d >= 4.5 && d <= 8.5 && g.pending.length === 0, 'the gift moment is cut while the recording is still running (' + d.toFixed(1) + 's)')
  const b = await A.post('/api/moments/clip', { label: 'Button', sec: 5 }); ok(b.ok && b.item.src === 'folder' && b.item.dur >= 4 && b.item.dur <= 8, 'Save a moment cuts the last seconds from the same file (' + (b.item && b.item.dur) + 's)')
  await new Promise(r => p.on('close', r)); MO.close(); A.srv.close()
}

// ---------- 3. a recorder writing MP4 (LIVE Studio's default): not readable until it stops ----------
{
  const HOME = tmp('ms3-'), REC = tmp('rec-'), MO = makeMoments({ HOME, segSec: 1, pollMs: 500 }), A = await serve(MO)
  MO.cfg().pre = 2; MO.cfg().post = 2
  await A.post('/api/moments/config', { on: true, src: 'folder', folder: REC })
  const p = rec(path.join(REC, 'live-studio.mp4'), 12); await wait(4000)
  let g = await A.get(); ok(g.source.state === 'later' && g.recording === false && /MKV/.test(g.source.msg), 'a growing MP4 cannot be read yet, and the creator is told why and what to change')
  gift(MO, 'a', 'Nando', 5000); await wait(4800)
  g = await A.get(); ok(g.items.length === 0 && g.pending.length === 1, 'the moment waits, it is not lost')
  const bb = await A.post('/api/moments/clip', { label: 'Button', sec: 4 }); ok(bb.ok && bb.pending === true, 'Save a moment is remembered too')
  await new Promise(r => p.on('close', r)); await wait(24000)
  g = await A.get(); const its = g.items.filter(i => i.late)
  ok(its.length === 2 && g.pending.length === 0 && its.every(i => i.src === 'folder'), 'when the recording stops, both waiting moments are cut by themselves (' + its.map(i => i.dur + 's').join(', ') + ')')
  MO.close(); A.srv.close()
}

// ---------- 4. OBS: a gift run longer than the replay buffer is saved in parts ----------
{
  const HOME = tmp('ms4-'), PASS = 'pw', BUF = 12, files = []
  // the pretend OBS records all the time and hands back only the last 12 seconds, like a real replay buffer
  const all = path.join(HOME, 'obs-all.mkv'), recp = rec(all, 60), t0 = Date.now(); await wait(1500)
  const wss = new WebSocketServer({ port: 0 })
  wss.on('connection', ws => { const salt = 's', ch = 'c'; const tx = (op, d) => ws.send(JSON.stringify({ op, d })); tx(0, { rpcVersion: 1, authentication: { salt, challenge: ch } })
    ws.on('message', raw => { const m = JSON.parse(raw), d = m.d || {}; if (m.op === 1) return tx(2, {}); if (m.op !== 6) return
      const res = (data) => tx(7, { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: true, code: 100 }, ...(data ? { responseData: data } : {}) })
      if (d.requestType === 'GetReplayBufferStatus') return res({ outputActive: true })
      if (d.requestType === 'SaveReplayBuffer') { res(); const now = (Date.now() - t0) / 1000 - 0.4, f = path.join(HOME, 'Replay ' + files.length + '.mkv'); try { execFileSync(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', Math.max(0, now - BUF).toFixed(2), '-i', all, '-t', String(BUF), '-c', 'copy', f]) } catch {} files.push(f); return tx(5, { eventType: 'ReplayBufferSaved', eventData: { savedReplayPath: f } }) }
      res({}) }) })
  const MO = makeMoments({ HOME, segSec: 1, pollMs: 500 }), A = await serve(MO)
  Object.assign(MO.cfg(), { pre: 3, post: 2, obsLen: BUF, max: 120 })
  await A.post('/api/moments/config', { on: true, src: 'obs', obs: { host: '127.0.0.1', port: wss.address().port, password: PASS } }); await wait(900)
  ok((await A.get()).obs.state === 'ready', 'pretend OBS ready, replay buffer 12 s')
  // gifts every 2 s for 20 s: the moment is about 25 s, twice what the buffer holds
  for (let i = 0; i < 10; i++) { gift(MO, i % 2 ? 'a' : 'b', i % 2 ? 'Nando' : 'Linda', 2000); await wait(2000) }
  await wait(4500)
  const g = await A.get(), it = g.items[0], d = it ? dur(clipFile(HOME, it)) : 0
  ok(files.length >= 3, 'the buffer was saved ' + files.length + ' times while the gifts kept coming')
  ok(it && g.items.length === 1 && it.who.length === 2, 'still one moment with both supporters, not one per gift')
  ok(d >= 21 && d <= 30 && !it.note, 'the whole run is in the clip, start included (' + d.toFixed(1) + 's from a 12s buffer)')
  ok(g.cfg.obsLen >= 10 && g.cfg.obsLen <= 14, 'the buffer length is measured from OBS\'s own file (' + g.cfg.obsLen + 's)')
  MO.close(); A.srv.close(); wss.close(); for (const c of wss.clients) c.terminate(); recp.kill()
}
T.done(); process.exit(T.fail ? 1 : 0)
