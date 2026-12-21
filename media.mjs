// Essentials media: pictures, videos and sounds the creator puts on stream from Control Center (Image, Video and Sound).
// Files live in ~/.livelobbi/media under random names and are served to the overlay at /m/<id>.<ext>.
// Any page can reach the Bridge on this computer, so uploads are limited: picture, video and sound types only, 80 MB each,
// 1 GB in all, and nothing is ever run or opened. Nothing is ever deleted by itself: a file that would go over 1 GB is
// refused with a clear reason, and the library says when it is getting full (80 percent) so the creator chooses what goes.
import fs from 'fs'
import { writeAtomic } from './safefile.mjs'
import path from 'path'
import crypto from 'crypto'

export const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav', 'audio/ogg': 'ogg', 'application/ogg': 'ogg', 'audio/opus': 'ogg',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/x-aac': 'aac', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/webm': 'weba' }
export const AUDIO = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'weba'], VIDEO = ['mp4', 'webm', 'mov']
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', weba: 'audio/webm' }
const EXTS = Object.keys(MIME).join('|')
export const MAX = 80 * 1024 * 1024, TOTAL = 1024 * 1024 * 1024

// the first bytes must match the type the page says it is sending
export function sniff(buf) {
  const h = buf.subarray(0, 16)
  if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return 'png'
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return 'jpg'
  if (h.toString('ascii', 0, 4) === 'RIFF' && h.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (h.toString('ascii', 0, 3) === 'GIF') return 'gif'
  if (h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3) return 'webm'
  if (h.toString('ascii', 4, 8) === 'ftyp') { const b = h.toString('ascii', 8, 12); return b.startsWith('qt') ? 'mov' : b === 'M4A ' || b === 'M4B ' ? 'm4a' : 'mp4' }
  if (h.toString('ascii', 0, 3) === 'ID3') return 'mp3'
  if (h[0] === 0xff && (h[1] & 0xe0) === 0xe0) return (h[1] & 0x06) === 0 ? 'aac' : 'mp3'   // a frame header: layer bits 00 are AAC, anything else MPEG audio
  if (h.toString('ascii', 0, 4) === 'RIFF' && h.toString('ascii', 8, 12) === 'WAVE') return 'wav'
  if (h.toString('ascii', 0, 4) === 'OggS') return 'ogg'
  if (h.toString('ascii', 0, 4) === 'fLaC') return 'flac'
  return ''
}

export function makeMedia({ HOME, total = TOTAL }) {
  const DIR = path.join(HOME, 'media'), LIST = path.join(DIR, 'list.json')
  try { fs.mkdirSync(DIR, { recursive: true }) } catch {}
  let items = []; try { items = JSON.parse(fs.readFileSync(LIST, 'utf8')) || [] } catch {}
  items = items.filter(i => fs.existsSync(path.join(DIR, i.id + '.' + i.ext)))
  const save = () => { try { writeAtomic(LIST, JSON.stringify(items)) } catch {} }
  const pub = i => ({ id: i.id, name: i.name, ext: i.ext, kind: AUDIO.includes(i.ext) ? 'audio' : VIDEO.includes(i.ext) ? 'video' : 'image', size: i.size, at: i.at, url: '/m/' + i.id + '.' + i.ext })
  const used = () => items.reduce((a, i) => a + i.size, 0)
  const mb = n => Math.round(n / 1048576)
  const room = () => ({ used: used(), limit: total, warn: used() >= total * 0.8, full: used() >= total })
  function add(buf, name, type) {
    let ext = sniff(buf)
    // the same container can hold a video or only a sound: the type the page names says which one it is meant as
    if (ext === 'mp4' && type && TYPES[type] === 'm4a') ext = 'm4a'
    if (ext === 'webm' && type && TYPES[type] === 'weba') ext = 'weba'
    const same = TYPES[type] === ext || (ext === 'mp4' && TYPES[type] === 'mov') || (ext === 'm4a' && TYPES[type] === 'mp4') || (ext === 'aac' && TYPES[type] === 'mp3') || (ext === 'mp3' && TYPES[type] === 'aac') || (ext === 'ogg' && TYPES[type] === 'weba')
    if (!ext || (type && TYPES[type] && !same)) return { error: 'That file is not a picture, video or sound this can show (PNG, JPG, WebP, GIF, MP4, WebM, MOV, MP3, WAV, OGG, M4A, AAC or FLAC).' }
    if (used() + buf.length > total) return { error: 'Your media library is full (' + mb(used()) + ' MB of ' + mb(total) + ' MB). Delete files you no longer use to make room for this one (' + mb(buf.length) + ' MB). Nothing is deleted for you.', full: true }
    const id = crypto.randomBytes(8).toString('hex')
    fs.writeFileSync(path.join(DIR, id + '.' + ext), buf)
    const it = { id, ext, size: buf.length, at: Date.now(), name: String(name || 'file').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60) || 'file' }
    items.push(it); save(); return { ...pub(it), ...room() }
  }
  function del(id) { const i = items.findIndex(x => x.id === id); if (i < 0) return false; const [o] = items.splice(i, 1); try { fs.unlinkSync(path.join(DIR, o.id + '.' + o.ext)) } catch {} save(); return true }
  function serve(id, ext, req, res, cors) {
    const it = items.find(i => i.id === id && i.ext === ext); if (!it) { res.writeHead(404); return res.end() }
    const f = path.join(DIR, id + '.' + ext); let st; try { st = fs.statSync(f) } catch { res.writeHead(404); return res.end() }
    const h = { 'Content-Type': MIME[ext], 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': (cors && cors['Access-Control-Allow-Origin']) || 'https://livelobbi.com', 'Vary': 'Origin', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff' }
    const m = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/)
    if (m) {
      const a = m[1] ? +m[1] : 0, b = m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1
      if (a > b || a >= st.size) { res.writeHead(416, { ...h, 'Content-Range': `bytes */${st.size}` }); return res.end() }
      res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Content-Length': b - a + 1 })
      return fs.createReadStream(f, { start: a, end: b }).pipe(res)
    }
    res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(f).pipe(res)
  }
  // GET /m/<id>.<ext>, GET /api/media, POST /api/media (raw body, ?name=), POST /api/media/delete {id}
  function route(url, req, res, cors) {
    const p = url.pathname
    const m = p.match(new RegExp('^/m/([a-f0-9]{16})\\.(' + EXTS + ')$')); if (m) { serve(m[1], m[2], req, res, cors); return true }
    if (p === '/api/media' && req.method === 'GET') { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify({ items: items.map(pub).reverse(), ...room() })); return true }
    if (p === '/api/media' && req.method === 'POST') {
      const len = +req.headers['content-length'] || 0
      const fail = (code, error) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error })) }
      if (len > MAX) { fail(413, 'That file is over 80 MB.'); req.resume(); return true }
      const parts = []; let n = 0, big = false
      req.on('data', d => { n += d.length; if (n > MAX) { big = true; req.destroy() } else parts.push(d) })
      req.on('end', () => {
        if (big) return fail(413, 'That file is over 80 MB.')
        const out = add(Buffer.concat(parts), url.searchParams.get('name'), String(req.headers['content-type'] || '').split(';')[0])
        if (out.error) return fail(out.full ? 507 : 415, out.error)
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(out))
      })
      return true
    }
    if (p === '/api/media/delete' && req.method === 'POST') {
      let body = ''; req.on('data', d => { body += d; if (body.length > 2000) req.destroy() })
      req.on('end', () => { let j = {}; try { j = JSON.parse(body) } catch {} const ok = del(String(j.id || '')); res.writeHead(ok ? 200 : 404, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok })) })
      return true
    }
    return false
  }
  return { route, add, del, room, list: () => items.map(pub) }
}
