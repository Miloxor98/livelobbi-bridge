// Lobbi Moments v1: clips of your own LIVE, cut from the stream exactly as your viewers receive it (TikTok's own
// playback stream for your room, no app buttons or chat on top), kept on this computer.
// While Moments is on and you are LIVE, the last few minutes are held in short Matroska pieces on disk (MPEG-TS pieces
// crashed the bundled ffmpeg when read back) (a ring that overwrites
// itself). A moment saves the last N seconds as an MP4: from a button, a hotkey, a big gift, an MVP gift, or a battle win.
// Off by default: recording uses some CPU and disk, and the creator should choose it.
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
let FFMPEG = null
try { FFMPEG = require('ffmpeg-static'); if (FFMPEG) FFMPEG = FFMPEG.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep) } catch {}

// the best playback address in TikTok's room info (FLV first: lowest delay, copies cleanly)
export function streamUrlOf(roomInfo) {
  const r = roomInfo?.data || roomInfo || {}, s = r.stream_url || r.streamUrl || {}
  const flv = s.flv_pull_url || s.flvPullUrl || {}
  for (const k of ['FULL_HD1', 'HD1', 'SD1', 'SD2']) if (typeof flv[k] === 'string' && /^https?:\/\//.test(flv[k])) return flv[k]
  const any = Object.values(flv).find(v => typeof v === 'string' && /^https?:\/\//.test(v))
  if (any) return any
  const hls = s.hls_pull_url || s.hlsPullUrl
  return typeof hls === 'string' && /^https?:\/\//.test(hls) ? hls : ''
}

export function makeMoments({ HOME, send = () => {}, ffmpeg = FFMPEG, segSec = 5 }) {
  const DIR = path.join(HOME, 'moments'), RING = path.join(HOME, 'moments', '.ring'), CFG = path.join(DIR, 'moments.json')
  try { fs.mkdirSync(RING, { recursive: true }) } catch {}
  let C = { on: false, sec: 30, big: 1000, mvp: true, win: true, keep: 200 }, items = []
  try { const j = JSON.parse(fs.readFileSync(CFG, 'utf8')); Object.assign(C, j.cfg || {}); items = (j.items || []).filter(i => fs.existsSync(path.join(DIR, i.file))) } catch {}
  const save = () => { try { fs.writeFileSync(CFG, JSON.stringify({ cfg: C, items })) } catch {} }
  let proc = null, input = null, startedAt = 0, lastClip = 0
  const slots = () => Math.ceil(Math.max(C.sec, 60) / segSec) + 3
  function clean() { for (const f of fs.readdirSync(RING)) try { fs.unlinkSync(path.join(RING, f)) } catch {} }
  // input: a playback URL, or ffmpeg input arguments (tests)
  function start(inp, enc) {
    if (!ffmpeg || proc) return false
    input = inp; clean(); startedAt = Date.now()
    const args = ['-hide_banner', '-loglevel', 'error', ...(Array.isArray(inp) ? inp : ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', inp]),
      ...(enc || ['-c', 'copy']), '-f', 'segment', '-segment_time', String(segSec), '-segment_wrap', String(slots()), '-segment_format', 'matroska', '-reset_timestamps', '1', path.join(RING, 'r%03d.mkv')]
    proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''; proc.stderr.on('data', d => { err = (err + d).slice(-2000) })
    proc.on('close', () => { proc = null; if (err) send({ type: 'momentsState', on: false, error: err.split('\n').filter(Boolean).pop() }) })
    send({ type: 'momentsState', on: true }); return true
  }
  function stop() { if (proc) { try { proc.kill('SIGTERM') } catch {} proc = null } input = null }
  // the finished pieces, oldest first (the newest one may still be written, so it is left out)
  function pieces() {
    const fsx = fs.readdirSync(RING).filter(f => f.endsWith('.mkv')).map(f => ({ f, t: fs.statSync(path.join(RING, f)).mtimeMs, s: fs.statSync(path.join(RING, f)).size })).filter(x => x.s > 0).sort((a, b) => a.t - b.t)
    return proc ? fsx.slice(0, -1) : fsx
  }
  // save the last `sec` seconds; resolves with the new item, or null when there is nothing recorded yet
  function clip(label = 'Moment', sec = C.sec, why = 'button') {
    return new Promise(resolve => {
      if (!ffmpeg) return resolve(null)
      if (Date.now() - lastClip < 3000) return resolve(null)   // two triggers at once make one clip
      const ps = pieces(); if (!ps.length) return resolve(null)
      const need = Math.max(1, Math.ceil(sec / segSec)), use = ps.slice(-need)
      lastClip = Date.now()
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19), safe = String(label).replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 40) || 'Moment'
      const file = stamp + ' ' + safe + '.mp4', list = path.join(RING, 'list-' + Date.now() + '.txt')
      fs.writeFileSync(list, use.map(p => `file '${path.join(RING, p.f).replace(/'/g, "'\\''")}'`).join('\n'))
      const q = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', path.join(DIR, file)])
      q.on('close', code => {
        try { fs.unlinkSync(list) } catch {}
        if (code !== 0 || !fs.existsSync(path.join(DIR, file))) return resolve(null)
        const it = { id: Buffer.from(file).toString('base64url'), file, label: safe, why, at: Date.now(), sec: use.length * segSec, size: fs.statSync(path.join(DIR, file)).size }
        items.unshift(it); while (items.length > C.keep) { const o = items.pop(); try { fs.unlinkSync(path.join(DIR, o.file)) } catch {} }
        save(); send({ type: 'moment', item: pub(it) }); resolve(pub(it))
      })
      q.on('error', () => resolve(null))
    })
  }
  const pub = i => ({ id: i.id, label: i.label, why: i.why, at: i.at, sec: i.sec, size: i.size, url: '/mo/' + i.id + '.mp4' })
  // automatic moments from LIVE events
  let mvp = { id: '', c: 0 }, coins = {}
  function onEvent(ev) {
    if (!proc) return
    if (ev.type === 'gift') {
      const u = ev.user || {}, id = String(u.id || u.handle || ''), c = Number(ev.coins || 0)
      coins[id] = (coins[id] || 0) + c
      const isMvp = C.mvp && id && id === mvp.id
      if (coins[id] > mvp.c) mvp = { id, c: coins[id] }
      if (C.big && c >= C.big) clip((u.name || 'Gift') + ' ' + (ev.gift || 'gift'), C.sec, 'big gift')
      else if (isMvp && c >= Math.max(100, C.big / 10)) clip('MVP ' + (u.name || ''), C.sec, 'mvp')
    } else if (ev.type === 'battleEnd' && C.win && (ev.results || []).some(r => r.me && r.result === 'win')) setTimeout(() => clip('Battle win', C.sec, 'battle win'), 4000)
    else if (ev.type === 'liveReset') { mvp = { id: '', c: 0 }; coins = {} }
  }
  function serve(id, req, res) {
    const it = items.find(i => i.id === id); if (!it) { res.writeHead(404); return res.end() }
    const f = path.join(DIR, it.file); let st; try { st = fs.statSync(f) } catch { res.writeHead(404); return res.end() }
    const h = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true', 'X-Content-Type-Options': 'nosniff' }
    const m = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/)
    if (m) { const a = m[1] ? +m[1] : 0, b = m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1; res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Content-Length': b - a + 1 }); return fs.createReadStream(f, { start: a, end: b }).pipe(res) }
    res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(f).pipe(res)
  }
  // GET /api/moments, POST /api/moments/clip {label, sec}, POST /api/moments/config {...}, POST /api/moments/delete {id}, GET /mo/<id>.mp4
  function route(url, req, res, cors) {
    const p = url.pathname
    const m = p.match(/^\/mo\/([A-Za-z0-9_-]{8,400})\.mp4$/); if (m) { serve(m[1], req, res); return true }
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (p === '/api/moments' && req.method === 'GET') { json({ cfg: C, recording: !!proc, can: !!ffmpeg, folder: DIR, items: items.map(pub) }); return true }
    if (!p.startsWith('/api/moments/') || req.method !== 'POST') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 4000) req.destroy() })
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      if (p === '/api/moments/clip') { const it = await clip(j.label || 'Moment', Math.max(5, Math.min(120, +j.sec || C.sec)), 'button'); return json({ ok: !!it, item: it, why: it ? '' : proc ? 'Not enough recorded yet. Try again in a few seconds.' : 'Moments is off or you are not LIVE.' }) }
      if (p === '/api/moments/config') {
        if ('on' in j) C.on = !!j.on
        if ('sec' in j) C.sec = Math.max(10, Math.min(120, +j.sec || 30))
        if ('big' in j) C.big = Math.max(0, Math.min(100000, +j.big || 0))
        for (const k of ['mvp', 'win']) if (k in j) C[k] = !!j[k]
        save(); if (!C.on) stop(); return json({ ok: true, cfg: C })
      }
      if (p === '/api/moments/delete') { const i = items.findIndex(x => x.id === j.id); if (i >= 0) { const [o] = items.splice(i, 1); try { fs.unlinkSync(path.join(DIR, o.file)) } catch {} save() } return json({ ok: i >= 0 }) }
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  // called by the Bridge when the room connects (with TikTok's room info) and when the LIVE ends
  function live(roomInfo) { if (!C.on) return false; const u = streamUrlOf(roomInfo); if (!u) return false; stop(); return start(u) }
  return { route, onEvent, live, start, stop, clip, recording: () => !!proc, cfg: () => C, list: () => items.map(pub) }
}
