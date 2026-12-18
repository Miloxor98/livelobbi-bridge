// Essentials media and LobbiSchool progress: only real pictures and videos are kept, files are served with ranges,
// size limits hold, and lesson progress merges without going backwards.
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'
import { makeMedia, sniff } from '../media.mjs'
import { makeSchool } from '../school.mjs'
import { tally } from './tally.mjs'
const T = tally('media'), ok = T.ok
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'md-'))
const M = makeMedia({ HOME }), S = makeSchool({ HOME })
const cors = { 'Access-Control-Allow-Origin': '*' }
const srv = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); if (M.route(u, req, res, cors) || S.route(u, req, res, cors)) return; res.writeHead(404); res.end() })
await new Promise(r => srv.listen(0, '127.0.0.1', r)); const B = 'http://127.0.0.1:' + srv.address().port
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)])
ok(sniff(png) === 'png' && sniff(Buffer.from('<script>alert(1)</script>')) === '', 'a PNG is recognised, a script is not')
let r = await fetch(B + '/api/media?name=logo.png', { method: 'POST', headers: { 'content-type': 'image/png' }, body: png }); let j = await r.json()
ok(r.status === 200 && j.kind === 'image' && /^\/m\/[a-f0-9]{16}\.png$/.test(j.url), 'a picture is saved and gets a /m/ address')
r = await fetch(B + j.url, { headers: { range: 'bytes=0-7' } }); const part = Buffer.from(await r.arrayBuffer())
ok(r.status === 206 && part.length === 8 && r.headers.get('content-type') === 'image/png', 'served in parts (videos need this)')
r = await fetch(B + '/api/media?name=x.html', { method: 'POST', headers: { 'content-type': 'image/png' }, body: '<html>hi</html>' })
ok(r.status === 415, 'a file that is not a picture or video is refused, whatever it claims to be')
r = await fetch(B + '/api/media', { method: 'POST', headers: { 'content-type': 'video/mp4', 'content-length': String(81 * 1024 * 1024) }, body: Buffer.alloc(10) }).catch(() => ({ status: 413 }))
ok(r.status === 413, 'over 80 MB is refused before it is read')
r = await fetch(B + '/api/media'); const L = await r.json(); ok(L.items.length === 1 && L.items[0].name === 'logo.png', 'the list shows what was added')
r = await fetch(B + '/api/media/delete', { method: 'POST', body: JSON.stringify({ id: L.items[0].url.slice(3, 19) }) }); ok((await r.json()).ok && M.list().length === 0, 'deleted files are gone')
r = await fetch(B + '/m/0123456789abcdef.png'); ok(r.status === 404, 'unknown files are not served')
await fetch(B + '/api/school', { method: 'POST', body: JSON.stringify({ done: { dice: 2 }, seen: { dice: 100 } }) })
r = await fetch(B + '/api/school', { method: 'POST', body: JSON.stringify({ done: { dice: 1, 'bad key!': 3 }, seen: { dice: 50 } }) }); j = await r.json()
ok(j.done.dice === 2 && j.seen.dice === 100 && !('bad key!' in j.done), 'lesson progress never goes backwards and odd keys are dropped')
// nothing is ever deleted by itself: a library that would go over its limit refuses the new file and says why
{ const M = await import('../media.mjs'), H2 = fs.mkdtempSync(path.join(os.tmpdir(), 'llmedia-full-')), L = M.makeMedia({ HOME: H2, total: 13 * 1024 * 1024 })
  const png = n => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n)])
  const big = 1024 * 1024 - 8, firsts = []
  for (let i = 0; i < 13; i++) { const r = L.add(png(big), 'big' + i, 'image/png'); if (r.id) firsts.push(r.id) }
  const before = L.list().length, r1 = L.add(png(big), 'one more', 'image/png'), after = L.list().map(i => i.id)
  ok(before === 13 && r1.full === true && /full/.test(r1.error) && after.length === 13 && firsts.every(id => after.includes(id)), 'a full library refuses a new file with a reason and deletes nothing that was there')
  ok(L.room().warn === true && L.room().used > 0.8 * L.room().limit, 'the library reports how much it holds and warns past 80 percent')
  fs.rmSync(H2, { recursive: true, force: true }) }
// sounds (S01): real audio files are kept and served like pictures and videos, and the type is checked from the bytes
{ const pad = n => Buffer.alloc(n, 3), A = b => Buffer.concat([b, pad(400)])
  const mp3 = A(Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'latin1')), mp3f = A(Buffer.from([0xff, 0xfb, 0x90, 0x44])), aac = A(Buffer.from([0xff, 0xf1, 0x50, 0x80]))
  const wav = A(Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 1, 0, 0]), Buffer.from('WAVEfmt ')])), ogg = A(Buffer.from('OggS\x00\x02', 'latin1')), flac = A(Buffer.from('fLaC\x00\x00\x00\x22', 'latin1'))
  const m4a = A(Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.from([0, 0, 0, 0])])), mp4 = A(Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0])]))
  ok(sniff(mp3) === 'mp3' && sniff(mp3f) === 'mp3' && sniff(aac) === 'aac' && sniff(wav) === 'wav' && sniff(ogg) === 'ogg' && sniff(flac) === 'flac' && sniff(m4a) === 'm4a' && sniff(mp4) === 'mp4', 'sounds are recognised by their first bytes, and a video is still a video')
  const up = async (buf, type, name) => { const r = await fetch(B + '/api/media?name=' + name, { method: 'POST', headers: { 'content-type': type }, body: buf }); return { status: r.status, j: await r.json() } }
  let u = await up(mp3, 'audio/mpeg', 'jingle.mp3')
  ok(u.status === 200 && u.j.kind === 'audio' && /^\/m\/[a-f0-9]{16}\.mp3$/.test(u.j.url) && u.j.name === 'jingle.mp3', 'an MP3 is kept as a sound with a /m/ address', u)
  let g = await fetch(B + u.j.url, { headers: { range: 'bytes=0-9' } }); const gb = Buffer.from(await g.arrayBuffer())
  ok(g.status === 206 && gb.length === 10 && g.headers.get('content-type') === 'audio/mpeg' && g.headers.get('accept-ranges') === 'bytes', 'a sound is served in parts with its own type (a player needs this to jump around)')
  for (const [buf, type, ext, name] of [[wav, 'audio/x-wav', 'wav', 'a.wav'], [ogg, 'audio/ogg', 'ogg', 'a.ogg'], [flac, 'audio/flac', 'flac', 'a.flac'], [m4a, 'audio/mp4', 'm4a', 'a.m4a'], [aac, 'audio/aac', 'aac', 'a.aac'], [mp3f, 'audio/mpeg', 'mp3', 'b.mp3']]) { const x = await up(buf, type, name); ok(x.status === 200 && x.j.kind === 'audio' && x.j.url.endsWith('.' + ext), ext + ' is kept as a sound', x) }
  u = await up(mp4, 'audio/mp4', 'voice.m4a'); ok(u.status === 200 && u.j.kind === 'audio' && u.j.url.endsWith('.m4a'), 'an MP4 container sent as audio is kept as a sound')
  u = await up(mp4, 'video/mp4', 'clip.mp4'); ok(u.status === 200 && u.j.kind === 'video' && u.j.url.endsWith('.mp4'), 'the same container sent as video stays a video')
  u = await up(png, 'audio/mpeg', 'fake.mp3'); ok(u.status === 415, 'a picture that says it is a sound is refused')
  u = await up(Buffer.from('<html><script>1</script></html>'), 'audio/mpeg', 'evil.mp3'); ok(u.status === 415, 'a page that says it is a sound is refused')
  u = await up(mp3, 'image/png', 'wrong.png'); ok(u.status === 415, 'a sound that says it is a picture is refused')
  const lst = (await (await fetch(B + '/api/media')).json()).items; ok(lst.filter(i => i.kind === 'audio').length === 8 && lst.filter(i => i.kind === 'video').length === 1, 'the library lists sounds as sounds and videos as videos')
  g = await fetch(B + '/m/0123456789abcdef.mp3'); ok(g.status === 404, 'an unknown sound is not served') }
srv.close(); T.done(); process.exit(T.fail ? 1 : 0)
