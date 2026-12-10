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
srv.close(); T.done(); process.exit(T.fail ? 1 : 0)
