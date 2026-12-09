// Lobbi Moments: the stream address is found in TikTok's room info, the ring keeps recording, a moment becomes an MP4
// of about the asked length, two triggers at once make one clip, and nothing records while Moments is off.
import fs from 'fs'; import os from 'os'; import path from 'path'; import { execFileSync } from 'child_process'
import { makeMoments, streamUrlOf } from '../moments.mjs'
import { tally } from './tally.mjs'
import { createRequire } from 'module'
const FF = createRequire(import.meta.url)('ffmpeg-static')
const T = tally('moments'), ok = T.ok
ok(streamUrlOf({ data: { stream_url: { flv_pull_url: { SD1: 'https://a/sd.flv', HD1: 'https://a/hd.flv' } } } }) === 'https://a/hd.flv', 'the best FLV address is picked')
ok(streamUrlOf({ stream_url: { hls_pull_url: 'https://a/x.m3u8' } }) === 'https://a/x.m3u8' && streamUrlOf({}) === '', 'HLS when there is no FLV; nothing when there is no stream')
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mo-')), got = []
const M = makeMoments({ HOME, send: e => got.push(e), segSec: 2 })
ok(M.live({ stream_url: { flv_pull_url: { HD1: 'https://a/hd.flv' } } }) === false && !M.recording(), 'off by default: going LIVE does not record')
M.cfg().on = true; ok(M.live({ stream_url: { flv_pull_url: { HD1: 'https://a/hd.flv' } } }) === false && !M.recording(), 'turned on but not the experimental TikTok recording: still does not record'); M.cfg().on = false
M.start(['-re', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15', '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'], ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-c:a', 'aac'])
await new Promise(r => setTimeout(r, 9000))
const it = await M.clip('Test moment', 4, 'button'), again = await M.clip('Again', 4, 'button')
ok(it && it.url.startsWith('/mo/') && fs.existsSync(path.join(HOME, 'moments', Buffer.from(it.id, 'base64url').toString())), 'a moment is saved as an MP4')
let dur = 0; try { execFileSync(FF, ['-i', path.join(HOME, 'moments', Buffer.from(it.id, 'base64url').toString())], { stdio: 'pipe' }) } catch (e) { const m = String(e.stderr).match(/Duration: (\d+):(\d+):([\d.]+)/); if (m) dur = +m[1] * 3600 + +m[2] * 60 + +m[3] }
ok(dur >= 3 && dur <= 7, 'about the asked length (' + dur.toFixed(1) + 's for 4s)')
ok(again === null, 'two triggers at once make one clip')
ok(got.some(e => e.type === 'moment'), 'the app is told about the new moment')
// an event window: 15s before the first qualifying gift, open until 15s after the last, every supporter in one clip
M.cfg().pre = 2; M.cfg().post = 3; M.cfg().big = 1000
M.onEvent({ type: 'gift', user: { id: 'a', name: 'Nando' }, gift: 'Galaxy', coins: 1000 })
await new Promise(r => setTimeout(r, 2000))
M.onEvent({ type: 'gift', user: { id: 'b', name: 'Linda' }, gift: 'Lion', coins: 29999 })
M.onEvent({ type: 'gift', user: { id: 'a', name: 'Nando' }, gift: 'Rose', coins: 1 })
const n0 = M.list().length
await new Promise(r => setTimeout(r, 2500)); ok(M.list().length === n0, 'still open 2.5s after the last big gift (the countdown restarted)')
await new Promise(r => setTimeout(r, 4500))
const w = M.list()[0]
ok(M.list().length === n0 + 1 && w.who.length === 2 && w.who.find(x => x.id === 'a').gifts.length === 2, 'one clip with both supporters and all their gifts (' + (w && w.label) + ')')
let wd = 0; try { execFileSync(FF, ['-i', path.join(HOME, 'moments', Buffer.from(w.id, 'base64url').toString())], { stdio: 'pipe' }) } catch (e) { const m = String(e.stderr).match(/Duration: (\d+):(\d+):([\d.]+)/); if (m) wd = +m[1] * 3600 + +m[2] * 60 + +m[3] }
ok(wd >= 5 && wd <= 12, 'it runs from before the first gift to after the last (' + wd.toFixed(1) + 's for about 7s)')
const top = M.mvps(); ok(top[0].id === 'b' && top[0].moments.length === 1, 'MVP highlights: top supporters with their moments')
const comp = await M.compile('a'); ok(comp && comp.label === 'Nando highlights', "one supporter's moments as one video")
M.stop(); T.done(); process.exit(T.fail ? 1 : 0)
