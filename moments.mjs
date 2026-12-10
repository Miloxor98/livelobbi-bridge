// Lobbi Moments v1: clips of your own LIVE, cut from the stream exactly as your viewers receive it (TikTok's own
// playback stream for your room, no app buttons or chat on top), kept on this computer.
// While Moments is on and you are LIVE, the last few minutes are held in short Matroska pieces on disk (MPEG-TS pieces
// crashed the bundled ffmpeg when read back) (a ring that overwrites
// itself). A moment saves the last N seconds as an MP4: from a button, a hotkey, a big gift, an MVP gift, or a battle win.
// Off by default: recording uses some CPU and disk, and the creator should choose it.
// Two sources. 'obs' (the public one): OBS keeps its own replay buffer and the Bridge asks it to save, then cuts the
// moment out of that file; nothing is recorded by the Bridge itself. 'tiktok': the direct playback recording above,
// experimental and only for the dev controls.
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { createRequire } from 'module'
import { makeObsReplay } from './obs-replay.mjs'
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
  // exp: the direct TikTok playback recording is experimental and only switched on from the dev controls, until TikTok's
  // permission for it is confirmed (see the PR). pre and post: seconds kept before the first and after the last qualifying gift.
  let C = { on: false, exp: false, src: 'obs', sec: 30, big: 1000, mvp: true, win: true, keep: 200, pre: 15, post: 15, max: 300 }, items = []
  try { const j = JSON.parse(fs.readFileSync(CFG, 'utf8')); Object.assign(C, j.cfg || {}); if (j.cfg && !j.cfg.src && j.cfg.exp) C.src = 'tiktok'; items = (j.items || []).filter(i => fs.existsSync(path.join(DIR, i.file))) } catch {}
  const save = () => { try { fs.writeFileSync(CFG, JSON.stringify({ cfg: C, items })) } catch {} }
  let proc = null, input = null, startedAt = 0, lastClip = 0
  // OBS: the address and password stay in their own file on this computer (never synced, never sent to a page)
  const OBSF = path.join(DIR, 'obs.json')
  const OBS = makeObsReplay({ onState: st => send({ type: 'momentsState', on: st.state === 'ready', obs: st }) })
  try { OBS.configure(JSON.parse(fs.readFileSync(OBSF, 'utf8'))) } catch {}
  const saveObs = o => { try { let cur = {}; try { cur = JSON.parse(fs.readFileSync(OBSF, 'utf8')) } catch {} const nx = { ...cur, ...o }; fs.writeFileSync(OBSF, JSON.stringify(nx), { mode: 0o600 }); try { fs.chmodSync(OBSF, 0o600) } catch {} } catch {} }
  const obsWanted = () => C.on && C.src === 'obs'
  const syncObs = () => { if (obsWanted()) OBS.start(); else OBS.stop() }
  const active = () => !!proc || (obsWanted() && OBS.ready())
  const slots = () => Math.ceil((Math.max(C.sec, 60) + (C.max || 300) + (C.pre || 15)) / segSec) + 3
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
    const fsx = fs.readdirSync(RING).filter(f => f.endsWith('.mkv')).map(f => { const st = fs.statSync(path.join(RING, f)); return { f, t: st.mtimeMs, s: st.size } }).filter(x => x.s > 0).sort((a, b) => a.t - b.t)
    return proc ? fsx.slice(0, -1) : fsx
  }
  // save the last `sec` seconds; resolves with the new item, or null when there is nothing recorded yet
  // range: { from, to } in ms (an event window); otherwise the last `sec` seconds. who: the supporters in it.
  function clip(label = 'Moment', sec = C.sec, why = 'button', range = null, who = null) {
    if (!proc && obsWanted()) return clipObs(label, sec, why, range, who)
    return new Promise(resolve => {
      if (!ffmpeg) return resolve(null)
      if (!range && Date.now() - lastClip < 3000) return resolve(null)   // two button presses at once make one clip
      const ps = pieces(); if (!ps.length) return resolve(null)
      // a piece's file time is when it finished: it covers [t - segSec, t]
      const use = range ? ps.filter(p => p.t >= range.from && p.t - segSec * 1000 <= range.to) : ps.slice(-Math.max(1, Math.ceil(sec / segSec)))
      if (!use.length) return resolve(null)
      lastClip = Date.now()
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19), safe = String(label).replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 40) || 'Moment'
      const file = stamp + ' ' + safe + '.mp4', list = path.join(RING, 'list-' + Date.now() + '.txt')
      fs.writeFileSync(list, use.map(p => `file '${path.join(RING, p.f).replace(/'/g, "'\\''")}'`).join('\n'))
      const q = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', path.join(DIR, file)])
      q.on('close', code => {
        try { fs.unlinkSync(list) } catch {}
        if (code !== 0 || !fs.existsSync(path.join(DIR, file))) return resolve(null)
        const it = { id: Buffer.from(file).toString('base64url'), file, label: safe, why, at: Date.now(), sec: use.length * segSec, size: fs.statSync(path.join(DIR, file)).size, who: who || [], live: sid }
        items.unshift(it); while (items.length > C.keep) { const o = items.pop(); try { fs.unlinkSync(path.join(DIR, o.file)) } catch {} }
        save(); send({ type: 'moment', item: pub(it) }); resolve(pub(it))
      })
      q.on('error', () => resolve(null))
    })
  }
  // a moment from OBS: save the replay buffer, then cut the wanted seconds out of the end of that file. OBS's own replay
  // file is left where OBS put it; it belongs to the creator.
  let lastWhy = ''
  async function clipObs(label, sec, why, range, who) {
    lastWhy = ''
    if (!ffmpeg) { lastWhy = 'This computer cannot cut clips.'; return null }
    if (!range && Date.now() - lastClip < 3000) return null
    if (!OBS.ready()) { lastWhy = OBS.state().msg || 'OBS is not connected.'; return null }
    lastClip = Date.now()
    let rp; try { rp = await OBS.save() } catch (e) { lastWhy = 'OBS could not save the replay: ' + String(e.message || e).slice(0, 120); return null }
    // OBS has finished the file when it reports it, but give a slow disk a moment
    let src = rp.path; for (let i = 0; i < 10 && !fs.existsSync(src); i++) await new Promise(r => setTimeout(r, 300))
    if (!fs.existsSync(src)) { lastWhy = 'OBS saved the replay, but not on this computer. Moments needs OBS and the Bridge on the same computer.'; return null }
    const back = range ? Math.max(1, (rp.at - range.from) / 1000) : sec, dur = range ? Math.max(1, (Math.min(range.to, rp.at) - range.from) / 1000) : sec
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19), safe = String(label).replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 40) || 'Moment'
    const file = stamp + ' ' + safe + '.mp4', out = path.join(DIR, file)
    const run = args => new Promise(res => { const q = spawn(ffmpeg, args); q.on('close', res); q.on('error', () => res(1)) })
    const code = await run(['-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-' + back.toFixed(2), '-i', src, '-t', dur.toFixed(2), '-c', 'copy', '-movflags', '+faststart', out])
    if (code !== 0 || !fs.existsSync(out) || !fs.statSync(out).size) { try { fs.unlinkSync(out) } catch {} lastWhy = 'The replay file could not be cut.'; return null }
    const it = { id: Buffer.from(file).toString('base64url'), file, label: safe, why, at: Date.now(), sec: Math.round(dur), size: fs.statSync(out).size, who: who || [], live: sid, src: 'obs' }
    items.unshift(it); while (items.length > C.keep) { const o = items.pop(); try { fs.unlinkSync(path.join(DIR, o.file)) } catch {} }
    save(); send({ type: 'moment', item: pub(it) }); return pub(it)
  }
  const pub = i => ({ id: i.id, label: i.label, why: i.why, at: i.at, sec: i.sec, size: i.size, who: i.who || [], live: i.live || '', url: '/mo/' + i.id + '.mp4' })
  // automatic moments from LIVE events. A qualifying gift (a big gift, or a gift from this LIVE's MVP) opens a moment that
  // starts `pre` seconds before it; every further qualifying gift keeps it open until `post` seconds after the last one;
  // then it is saved as one clip with every supporter and gift in it.
  let mvp = { id: '', c: 0 }, coins = {}, W = null, sid = String(Date.now())
  function qualifies(id, c) { return (C.big && c >= C.big) || (C.mvp && id && id === mvp.id && c >= Math.max(100, (C.big || 1000) / 10)) }
  function closeWindow() {
    const w = W; W = null; if (!w) return
    const who = Object.values(w.who).sort((a, b) => b.coins - a.coins)
    const top = who[0], label = who.length > 1 ? (top.name || 'Gifts') + ' and ' + (who.length - 1) + ' more' : (top ? (top.name || 'Gift') + ' ' + (top.gifts[0] || 'gift') : 'Moment')
    clip(label, 0, w.mvp ? 'mvp' : 'big gift', { from: w.from, to: w.to }, who)
  }
  function onEvent(ev) {
    if (ev.type === 'liveReset') { mvp = { id: '', c: 0 }; coins = {}; sid = String(Date.now()); if (W) { clearTimeout(W.t); closeWindow() } return }
    if (!active()) return
    if (ev.type === 'gift') {
      const u = ev.user || {}, id = String(u.id || u.handle || ''), c = Number(ev.coins || 0)
      coins[id] = (coins[id] || 0) + c
      const wasMvp = id && id === mvp.id
      if (coins[id] > mvp.c) mvp = { id, c: coins[id] }
      if (!qualifies(id, c)) { if (W && W.who[id]) { W.who[id].coins += c; W.who[id].gifts.push(ev.gift || 'gift') } return }
      const now = Date.now()
      if (!W) W = { from: now - (C.pre || 15) * 1000, to: 0, who: {}, mvp: false, t: null }
      const w = W.who[id] || (W.who[id] = { id, name: u.name || u.handle || '', avatar: u.avatar || '', coins: 0, gifts: [] })
      w.coins += c; w.gifts.push(ev.gift || 'gift'); if (wasMvp) W.mvp = true
      // keep it open until `post` seconds after this gift (never longer than `max` in all)
      W.to = Math.min(now + (C.post || 15) * 1000, W.from + (C.max || 300) * 1000)
      clearTimeout(W.t); W.t = setTimeout(closeWindow, Math.max(0, W.to - now) + segSec * 1000 + 500)
    } else if (ev.type === 'battleEnd' && C.win && (ev.results || []).some(r => r.me && r.result === 'win')) setTimeout(() => clip('Battle win', C.sec, 'battle win'), 4000)
  }
  // MVP highlights: the top supporters of a LIVE and every moment they are in; one supporter's moments as one video
  function mvps(live) {
    const its = items.filter(i => !live || i.live === live), by = {}
    for (const i of its) for (const w of i.who || []) { const b = by[w.id] || (by[w.id] = { id: w.id, name: w.name, avatar: w.avatar, coins: 0, moments: [] }); b.coins += w.coins; b.moments.push(i.id) }
    return Object.values(by).sort((a, b) => b.coins - a.coins).slice(0, 3)
  }
  function compile(supporter, live) {
    return new Promise(resolve => {
      const its = items.filter(i => (!live || i.live === live) && (i.who || []).some(w => w.id === supporter)).sort((a, b) => a.at - b.at)
      if (!ffmpeg || !its.length) return resolve(null)
      const name = (its[0].who.find(w => w.id === supporter) || {}).name || 'Supporter'
      const file = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + ' ' + String(name).replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 30) + ' highlights.mp4'
      const list = path.join(RING, 'mvp-' + Date.now() + '.txt')
      fs.writeFileSync(list, its.map(i => `file '${path.join(DIR, i.file).replace(/'/g, "'\\''")}'`).join('\n'))
      const q = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', path.join(DIR, file)])
      q.on('close', code => {
        try { fs.unlinkSync(list) } catch {}
        if (code !== 0) return resolve(null)
        const it = { id: Buffer.from(file).toString('base64url'), file, label: name + ' highlights', why: 'mvp highlights', at: Date.now(), sec: its.reduce((a, i) => a + i.sec, 0), size: fs.statSync(path.join(DIR, file)).size, who: [{ id: supporter, name, coins: 0, gifts: [] }], live: live || '' }
        items.unshift(it); save(); resolve(pub(it))
      })
    })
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
    if (p === '/api/moments' && req.method === 'GET') { json({ cfg: C, recording: active(), can: !!ffmpeg, obs: { ...OBS.info(), ...OBS.state() }, folder: DIR, live: sid, open: W ? { from: W.from, to: W.to, who: Object.values(W.who) } : null, mvps: mvps(url.searchParams.get('live') || sid), items: items.map(pub) }); return true }
    if (!p.startsWith('/api/moments/') || req.method !== 'POST') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 4000) req.destroy() })
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      if (p === '/api/moments/clip') { const it = await clip(j.label || 'Moment', Math.max(5, Math.min(120, +j.sec || C.sec)), 'button'); return json({ ok: !!it, item: it, why: it ? '' : lastWhy || (proc ? 'Not enough recorded yet. Try again in a few seconds.' : obsWanted() ? (OBS.state().msg || 'OBS is not ready yet.') : 'Moments is off or you are not LIVE.') }) }
      if (p === '/api/moments/mvp') { const it = await compile(String(j.id || ''), j.live ? String(j.live) : ''); return json({ ok: !!it, item: it }) }
      if (p === '/api/moments/config') {
        if ('on' in j) C.on = !!j.on
        if ('exp' in j) C.exp = !!j.exp
        if (j.src === 'obs' || j.src === 'tiktok') C.src = j.src
        if (j.obs && typeof j.obs === 'object') { const o = {}; if (typeof j.obs.host === 'string') o.host = j.obs.host.trim(); if ('port' in j.obs) o.port = +j.obs.port; if (typeof j.obs.password === 'string') o.password = j.obs.password; OBS.configure(o); const inf = OBS.info(); saveObs({ host: inf.host, port: inf.port, ...(typeof o.password === 'string' ? { password: o.password.slice(0, 200) } : {}) }) }
        for (const k of ['pre', 'post']) if (k in j) C[k] = Math.max(5, Math.min(60, +j[k] || 15))
        if ('sec' in j) C.sec = Math.max(10, Math.min(120, +j.sec || 30))
        if ('big' in j) C.big = Math.max(0, Math.min(100000, +j.big || 0))
        for (const k of ['mvp', 'win']) if (k in j) C[k] = !!j[k]
        save(); if (!C.on || C.src !== 'tiktok') stop(); syncObs(); return json({ ok: true, cfg: C, obs: { ...OBS.info(), ...OBS.state() } })
      }
      if (p === '/api/moments/obs') {   // the creator's own buttons: try again, or turn the replay buffer on in OBS
        if (j.do === 'retry') { OBS.retry(); return json({ ok: true }) }
        if (j.do === 'startBuffer') { try { await OBS.startBuffer(); return json({ ok: true }) } catch (e) { return json({ ok: false, why: String(e.message || e).slice(0, 120) }) } }
        return json({ error: 'unknown' }, 404)
      }
      if (p === '/api/moments/delete') { const i = items.findIndex(x => x.id === j.id); if (i >= 0) { const [o] = items.splice(i, 1); try { fs.unlinkSync(path.join(DIR, o.file)) } catch {} save() } return json({ ok: i >= 0 }) }
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  // called by the Bridge when the room connects (with TikTok's room info) and when the LIVE ends
  function live(roomInfo) { syncObs(); if (!C.on || !C.exp || C.src !== 'tiktok') return false; const u = streamUrlOf(roomInfo); if (!u) return false; stop(); return start(u) }
  syncObs()
  return { route, onEvent, live, start, stop, clip, mvps, compile, obs: OBS, syncObs, close: () => { stop(); OBS.stop() }, recording: () => active(), cfg: () => C, list: () => items.map(pub) }
}
