// MOM-3, MOM-4: the playback recording keeps trying for the whole LIVE, says when it is not recording, and a LIVE keeps its real start.
// A stand-in stream on this computer (ffmpeg's test picture as FLV over http); nothing reaches TikTok.
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'; import { spawn } from 'child_process'; import { createRequire } from 'module'
import { makeMoments } from '../moments.mjs'
import { tally } from './tally.mjs'
const T = tally('moments-retry'), ok = T.ok, wait = ms => new Promise(r => setTimeout(r, ms))
let FF = null; try { FF = createRequire(import.meta.url)('ffmpeg-static') } catch {} if (!FF || !fs.existsSync(FF)) FF = '/usr/bin/ffmpeg'
if (!fs.existsSync(FF)) { console.log('SKIP moments-retry: no ffmpeg'); process.exit(0) }
const procs = new Set(); let refuse = 0, hits = 0
const srv = http.createServer((q, r) => { hits++; if (refuse > 0) { refuse--; r.writeHead(404); return r.end() }
  r.writeHead(200, { 'content-type': 'video/x-flv' }); const p = spawn(FF, ['-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=180x320:rate=10', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-f', 'flv', '-'], { stdio: ['ignore', 'pipe', 'ignore'] }); procs.add(p); p.stdout.pipe(r); q.on('close', () => p.kill('SIGKILL')); p.on('close', () => { procs.delete(p); r.end() }) })
await new Promise(r => srv.listen(0, '127.0.0.1', r)); const URL_ = 'http://127.0.0.1:' + srv.address().port + '/live.flv', good = { data: { create_time: 1798860775, stream_url: { flv_pull_url: { HD1: URL_ } } } }
const make = (o = {}) => { const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mor-')); fs.mkdirSync(HOME + '/moments'); fs.writeFileSync(HOME + '/moments/moments.json', JSON.stringify({ cfg: { on: true, exp: true, src: 'tiktok', big: 1000, mvp: false, pre: 5, post: 5, sec: 10 }, items: [] })); const out = []; return { out, M: makeMoments({ HOME, ffmpeg: FF, segSec: 1, playMs: 400, send: e => out.push(e), ...o }) } }
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await wait(100) } return false }
{ let asked = 0; const { M, out } = make({ fresh: async () => { asked++; return asked < 3 ? { data: {} } : good } })
  M.live({ data: { create_time: 1798860775 } }); await wait(300)
  ok(!M.recording() && out.some(e => e.type === 'momentsState' && e.on === false && /not being recorded/.test(e.error || '')), 'no address when the LIVE connects: it says so')
  ok(await until(() => M.recording(), 20000), 'and it records as soon as TikTok gives an address (asked ' + asked + ' times)')
  ok(out.some(e => e.type === 'momentsState' && e.on === true), 'the page hears that it is recording')
  M.onEvent({ type: 'gift', user: { id: 'b', name: 'B' }, gift: 'Galaxy', coins: 1000 })
  ok(await until(() => M.list().length === 1, 20000), 'a big gift becomes a real clip')
  for (const p of procs) p.kill('SIGKILL'); await wait(300); const was = hits
  ok(await until(() => hits > was && M.recording(), 20000), 'the stream drops during the LIVE: it connects again by itself')
  M.ended(); await wait(900); const h = hits; await wait(1500); ok(!M.recording() && hits === h, 'the LIVE ends: it stops and does not try again'); M.close() }
{ refuse = 2; const { M } = make({ fresh: async () => good }); M.live(good); ok(await until(() => M.recording(), 25000), 'an address that fails at first is tried again'); M.live(good); await wait(1500); ok(await until(() => M.recording(), 8000) && procs.size === 1, 'connecting again leaves one recorder, not two (' + procs.size + ')'); M.ended(); M.close() }
{ let may = false; const { M } = make({ fresh: async () => good, canExp: () => may }); M.live(good); await wait(600); ok(!M.recording(), 'no permission: nothing is recorded'); may = true; M.capOn(); ok(await until(() => M.recording(), 8000), 'permission that arrives late starts it'); may = false; M.capOff(false); await wait(900); ok(!M.recording(), 'permission taken away stops it'); M.close() }
{ const { M } = make({ fresh: async () => good }); M.live(good); await wait(30); M.onEvent({ type: 'liveReset', sid: 'x' }); await wait(60); const S = Object.values(M.sessions()).find(s => s.rs === 'x'); ok(S && S.liveStart === 1798860775000, 'the new LIVE keeps the real start time, so an imported replay lines up (' + (S && S.liveStart) + ')'); M.ended(); M.close() }
for (const p of procs) p.kill('SIGKILL'); srv.close(); const { fail } = T.done(); process.exit(fail ? 1 : 0)
