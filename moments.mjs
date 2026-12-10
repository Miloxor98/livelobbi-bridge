// Lobbi Moments v1: clips of your own LIVE, cut from the stream exactly as your viewers receive it (TikTok's own
// playback stream for your room, no app buttons or chat on top), kept on this computer.
// While Moments is on and you are LIVE, the last few minutes are held in short Matroska pieces on disk (MPEG-TS pieces
// crashed the bundled ffmpeg when read back) (a ring that overwrites
// itself). A moment saves the last N seconds as an MP4: from a button, a hotkey, a big gift, an MVP gift, or a battle win.
// Off by default: recording uses some CPU and disk, and the creator should choose it.
// Two sources. 'obs' (the public one): OBS keeps its own replay buffer and the Bridge asks it to save, then cuts the
// moment out of that file; nothing is recorded by the Bridge itself. 'tiktok': the direct playback recording above,
// experimental and only for the dev controls.
// Sources (one shared shape: a moment is a time window, and a source turns a window into a clip):
//   obs     OBS replay buffer, real time.
//   folder  a folder a recorder writes into: TikTok LIVE Studio's local recording, or any other recorder. Real time when
//           the file can be read while it grows (MKV, FLV, TS); otherwise the clips are cut as soon as the file is finished.
//   import  nothing is recorded during the LIVE. The windows are remembered, and afterwards the creator hands over a
//           recording (their downloaded TikTok LIVE replay, a phone screen recording) and the clips are cut from it.
//   tiktok  the direct playback recording: experimental, team only.
// Whatever the source, every window is written to the session log, so a moment is never lost because video was missing.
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

export function makeMoments({ HOME, send = () => {}, ffmpeg = FFMPEG, segSec = 5, desk = () => globalThis.LLD, pollMs = 5000, canExp = () => true }) {
  const DIR = path.join(HOME, 'moments'), RING = path.join(HOME, 'moments', '.ring'), CFG = path.join(DIR, 'moments.json')
  try { fs.mkdirSync(RING, { recursive: true }) } catch {}
  // exp: the direct TikTok playback recording is experimental and only switched on from the dev controls, until TikTok's
  // permission for it is confirmed (see the PR). pre and post: seconds kept before the first and after the last qualifying gift.
  let C = { on: false, exp: false, src: 'obs', folder: '', obsLen: 0, sec: 30, big: 1000, mvp: true, win: true, keep: 200, pre: 15, post: 15, max: 300 }, items = []
  try { const j = JSON.parse(fs.readFileSync(CFG, 'utf8')); Object.assign(C, j.cfg || {}); if (j.cfg && !j.cfg.src && j.cfg.exp) C.src = 'tiktok'; items = (j.items || []).filter(i => fs.existsSync(path.join(DIR, i.file))) } catch {}
  const save = () => { try { fs.writeFileSync(CFG, JSON.stringify({ cfg: C, items })) } catch {} }
  let proc = null, input = null, startedAt = 0, lastClip = 0
  // OBS: the address and password stay in their own file on this computer (never synced, never sent to a page)
  const OBSF = path.join(DIR, 'obs.json')
  const OBS = makeObsReplay({ onState: st => send({ type: 'momentsState', on: st.state === 'ready', obs: st }) })
  try { OBS.configure(JSON.parse(fs.readFileSync(OBSF, 'utf8'))) } catch {}
  const saveObs = o => { try { let cur = {}; try { cur = JSON.parse(fs.readFileSync(OBSF, 'utf8')) } catch {} const nx = { ...cur, ...o }; fs.writeFileSync(OBSF, JSON.stringify(nx), { mode: 0o600 }); try { fs.chmodSync(OBSF, 0o600) } catch {} } catch {} }
  let held = false   // access to Moments was taken away while running: everything stops until it is given back
  const obsWanted = () => !held && C.on && C.src === 'obs'
  const syncObs = () => { if (obsWanted()) OBS.start(); else OBS.stop() }
  const active = () => !!proc || (obsWanted() && OBS.ready()) || (!held && C.on && C.src === 'folder' && FOLD.state === 'recording')
  const VID = /\.(mkv|mp4|mov|flv|ts|m4v)$/i
  const run = args => new Promise(res => { let e = '', q; try { q = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] }) } catch { return res({ code: 1, err: '' }) } q.stderr.on('data', d => { e = (e + d).slice(-8000) }); q.on('close', c => res({ code: c, err: e })); q.on('error', () => res({ code: 1, err: e })) })
  // what a video file really is: length, picture size, frame rate (read from ffmpeg's own report)
  async function probe(f) {
    if (!ffmpeg) return null
    const r = await run(['-hide_banner', '-i', f]), d = r.err.match(/Duration: (\d+):(\d+):([\d.]+)/), v = r.err.match(/Video:[^\n]*?[ ,](\d{2,5})x(\d{2,5})/), fp = r.err.match(/([\d.]+) fps/)
    if (!d && !v) return null
    return { dur: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, w: v ? +v[1] : 0, h: v ? +v[2] : 0, fps: fp ? Math.round(+fp[1]) : 0 }
  }
  const safeName = l => String(l).replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 40) || 'Moment'
  let fileN = 0
  const newFile = (label, t) => { const stamp = new Date(t || Date.now()).toISOString().replace(/[:.]/g, '-').slice(0, 19); let f = stamp + ' ' + safeName(label) + '.mp4'; while (fs.existsSync(path.join(DIR, f)) || items.some(i => i.file === f)) f = stamp + ' ' + safeName(label) + ' ' + (++fileN) + '.mp4'; return f }
  const prune = () => { let n = items.filter(i => !i.fav).length; for (let k = items.length - 1; k >= 0 && n > C.keep; k--) if (!items[k].fav) { const [o] = items.splice(k, 1); n--; try { fs.unlinkSync(path.join(DIR, o.file)) } catch {} } }
  // a finished clip file becomes an item, with what it really is (not what was asked for)
  async function finish(file, label, why, who, src, x = {}) {
    const out = path.join(DIR, file); let st; try { st = fs.statSync(out) } catch { return null }
    if (!st.size) { try { fs.unlinkSync(out) } catch {} return null }
    const p = (await probe(out)) || {}
    const it = { id: Buffer.from(file).toString('base64url'), file, label: safeName(label), why, at: x.at || Date.now(), sec: Math.round(p.dur || x.sec || 0), dur: p.dur ? +p.dur.toFixed(1) : 0, w: p.w || 0, h: p.h || 0, fps: p.fps || 0, size: st.size, who: who || [], live: x.live || sid, src, ...(x.note ? { note: x.note } : {}), ...(x.mark ? { mark: x.mark } : {}), ...(x.late ? { late: true } : {}) }
    items.unshift(it); items.sort((a, b) => b.at - a.at); prune(); save(); send({ type: 'moment', item: pub(it) }); return pub(it)
  }
  // cut [ss, ss+dur] out of a file without re-encoding. The cut starts on the keyframe at or before ss, so nothing asked for is lost.
  let working = 0
  async function cut(src, ss, dur, file) { working++; try { return await cut0(src, ss, dur, file) } finally { working-- } }
  async function cut0(src, ss, dur, file) { const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-ss', Math.max(0, ss).toFixed(2), '-i', src, '-t', Math.max(1, dur).toFixed(2), '-c', 'copy', '-movflags', '+faststart', path.join(DIR, file)]); return r.code === 0 }

  // ---- the session log: every moment window of every LIVE, with or without video ----
  const SESF = path.join(DIR, 'sessions.json'); let SES = {}
  try { SES = JSON.parse(fs.readFileSync(SESF, 'utf8')) || {} } catch {}
  const saveSes = () => { try { const cur = SES[sid]; if (cur) cur.top = topNow(); const ks = Object.keys(SES).sort(); while (ks.length > 40) delete SES[ks.shift()]; fs.writeFileSync(SESF, JSON.stringify(SES)) } catch {} }
  const ses = () => SES[sid] || (SES[sid] = { sid, since: +sid, liveStart: 0, marks: [], top: [] })
  let markN = 0
  function mark(from, to, why, label, who) { const m = { id: 'k' + Date.now().toString(36) + (++markN), from, to, why, label: safeName(label), who: who || [], clip: '' }; ses().marks.push(m); if (ses().marks.length > 400) ses().marks.shift(); saveSes(); send({ type: 'momentMark', mark: { id: m.id, from, to, why, label: m.label } }); return m }
  const marked = (m, it) => { if (m && it) { m.clip = it.id; saveSes() } return it }
  const pendingOf = S => (S ? S.marks : []).filter(m => !m.clip || !items.some(i => i.id === m.clip))
  // cut every listed window out of one recording that started at t0 (ms). Returns how many clips were made.
  async function extractMarks(file, t0, marks, src, S) {
    const p = await probe(file); if (!p) return { made: 0, total: marks.length, why: 'That file could not be read as a video.' }
    let made = 0, outside = 0
    for (const m of marks) {
      let ss = (m.from - t0) / 1000, d = (m.to - m.from) / 1000
      if (ss < 0) { d += ss; ss = 0 }
      if (d < 1 || (p.dur && ss >= p.dur - 0.5)) { outside++; continue }
      if (p.dur) d = Math.min(d, p.dur - ss)
      const f = newFile(m.label, m.from)
      if (await cut(file, ss, d, f)) { const it = await finish(f, m.label, m.why, m.who, src, { at: m.to, live: S ? S.sid : sid, mark: m.id, late: true }); if (it) { m.clip = it.id; made++ } }
    }
    saveSes(); return { made, total: marks.length, outside, dur: p.dur, w: p.w, h: p.h, fps: p.fps }
  }

  // ---- folder source: LIVE Studio's local recording, or any recorder that writes into a folder ----
  let FOLD = { state: 'off', file: '', t0: 0, rt: null, checked: 0, msg: '' }, foldT = null, foldBusy = false
  const setFold = (state, msg = '') => { if (FOLD.state === state && FOLD.msg === msg) return; FOLD.state = state; FOLD.msg = msg; send({ type: 'momentsState', on: active(), source: { kind: 'folder', state, msg, file: FOLD.file ? path.basename(FOLD.file) : '' } }) }
  async function scanFolder() {
    if (foldBusy) return; foldBusy = true
    try {
      if (!(!held && C.on && C.src === 'folder')) { FOLD.file = ''; return setFold('off') }
      let names; try { names = fs.readdirSync(C.folder || path.sep + 'nope') } catch { return setFold('nofolder', C.folder ? 'That folder was not found.' : 'Choose the folder your recordings are saved in.') }
      const now = Date.now(), vids = names.filter(n => VID.test(n)).map(n => { try { const f = path.join(C.folder, n), st = fs.statSync(f); return st.isFile() ? { f, st } : null } catch { return null } }).filter(Boolean).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
      const top = vids[0], growing = top && now - top.st.mtimeMs < Math.max(20000, pollMs * 3)
      if (growing) {
        if (top.f !== FOLD.file) { if (FOLD.file) await fileDone(FOLD.file, FOLD.t0); FOLD.file = top.f; FOLD.rt = null; FOLD.checked = 0; FOLD.t0 = top.st.birthtimeMs > 0 && top.st.birthtimeMs <= top.st.mtimeMs ? top.st.birthtimeMs : now }
        if (FOLD.rt !== true && now - FOLD.checked > Math.min(15000, pollMs * 3)) { FOLD.checked = now; FOLD.rt = !!(await probe(top.f)) }
        setFold(FOLD.rt ? 'recording' : 'later', FOLD.rt ? '' : 'This recording can only be read once it is finished. Your moments are remembered and the clips are cut when the recording stops. Recording as MKV makes them instant.')
      } else {
        if (FOLD.file) { const f = FOLD.file, t0 = FOLD.t0; FOLD.file = ''; await fileDone(f, t0) }
        setFold('waiting', 'Waiting for a recording to start in that folder.')
      }
    } finally { foldBusy = false }
  }
  // a recording has stopped: cut every moment that is still waiting and falls inside it
  async function fileDone(f, t0) {
    const all = []; for (const S of Object.values(SES)) for (const m of pendingOf(S)) if (m.to > t0 - 5000) all.push([S, m])
    if (!all.length || !fs.existsSync(f)) return
    for (const S of new Set(all.map(x => x[0]))) await extractMarks(f, t0, all.filter(x => x[0] === S).map(x => x[1]), 'folder', S)
  }
  const syncFold = () => { clearInterval(foldT); foldT = null; if (!held && C.on && C.src === 'folder') { foldT = setInterval(scanFolder, pollMs); if (foldT.unref) foldT.unref() } scanFolder() }
  async function clipFolder(label, sec, why, range, who) {
    lastWhy = ''
    if (FOLD.state !== 'recording' || !FOLD.file) { lastWhy = FOLD.msg || 'No recording is running in that folder.'; return null }
    const now = Date.now(), from = range ? range.from : now - sec * 1000, to = range ? Math.min(range.to, now) : now
    const f = newFile(label), okk = await cut(FOLD.file, (from - FOLD.t0) / 1000, (to - from) / 1000, f)
    if (!okk) { lastWhy = 'The recording could not be cut yet.'; return null }
    return finish(f, label, why, who, 'folder', { at: to })
  }
  // ---- import: cut the remembered moments of one LIVE out of a recording the creator hands over ----
  // when did a recording start? A local recording ends when its file was last written; a downloaded replay does not,
  // so it is taken to start when the LIVE started.
  function guessStart(st, p, S, o = {}) {
    const ref = S.liveStart || S.since, byFile = st.mtimeMs - p.dur * 1000
    if (Number(o.start) > 0) return { t0: Number(o.start), by: 'you' }
    const useFile = !o.fromLive && Math.abs(byFile - ref) < 20 * 60000 && S.marks.length && byFile < (S.marks[0].from + 60000)
    return { t0: useFile ? byFile : ref, by: useFile ? 'file' : 'live' }
  }
  // what a chosen recording is and where the remembered moments fall in it (for the alignment timeline; cuts nothing)
  async function lookAt(file, sidX) {
    let st; try { st = fs.statSync(file) } catch { return { ok: false, why: 'That file was not found.' } }
    if (!st.isFile() || !VID.test(file)) return { ok: false, why: 'Choose a video file (MP4, MOV, MKV, FLV or TS).' }
    const S = SES[sidX || sid]; if (!S) return { ok: false, why: 'That LIVE was not found.' }
    const p = await probe(file); if (!p || !p.dur) return { ok: false, why: 'That file could not be read as a video.' }
    const g = guessStart(st, p, S)
    return { ok: true, name: path.basename(file), dur: p.dur, w: p.w, h: p.h, fps: p.fps, t0: g.t0, by: g.by, liveStart: S.liveStart || S.since, marks: S.marks.map(m => ({ id: m.id, from: m.from, to: m.to, label: m.label, why: m.why, has: !!(m.clip && items.some(i => i.id === m.clip)) })) }
  }
  // folders on this computer that already hold recent recordings (the usual video folders and LIVE Studio or OBS folders in them)
  function detectFolders() {
    const os = process.env.USERPROFILE || process.env.HOME || '', out = []
    const roots = ['Videos', 'Movies', 'Documents', 'Desktop'].map(d => path.join(os, d)), cand = []
    for (const r of roots) { cand.push(r); try { for (const d of fs.readdirSync(r, { withFileTypes: true })) if (d.isDirectory() && /tiktok|live ?studio|obs|record|capture|stream/i.test(d.name)) cand.push(path.join(r, d.name)) } catch {} }
    for (const d of cand) { try { const vids = fs.readdirSync(d).filter(n => VID.test(n)).map(n => { try { return fs.statSync(path.join(d, n)).mtimeMs } catch { return 0 } }).filter(t => Date.now() - t < 45 * 864e5); if (vids.length) out.push({ path: d, n: vids.length, last: Math.max(...vids) }) } catch {} }
    return out.sort((a, b) => b.last - a.last).slice(0, 6)
  }
  async function importFile(file, sidX, o = {}) {
    if (!ffmpeg) return { ok: false, why: 'This computer cannot cut clips.' }
    let st; try { st = fs.statSync(file) } catch { return { ok: false, why: 'That file was not found.' } }
    if (!st.isFile() || !VID.test(file)) return { ok: false, why: 'Choose a video file (MP4, MOV, MKV, FLV or TS).' }
    const S = SES[sidX || sid]; if (!S || !S.marks.length) return { ok: false, why: 'No moments were remembered for that LIVE.' }
    const p = await probe(file); if (!p || !p.dur) return { ok: false, why: 'That file could not be read as a video.' }
    // when did this recording start? A local recording ends when the file was last written; a downloaded replay does
    // not, so it is taken to start when the LIVE started. The creator can nudge it either way.
    const gs = guessStart(st, p, S, o), useFile = gs.by === 'file', t0 = gs.t0 + (Number(o.offset) || 0) * 1000
    // clips made from an earlier import of this LIVE are replaced; clips recorded live are kept
    const redo = S.marks.filter(m => { const it = m.clip && items.find(i => i.id === m.clip); if (it && it.src !== 'import') return false; if (it) { items.splice(items.indexOf(it), 1); try { fs.unlinkSync(path.join(DIR, it.file)) } catch {} m.clip = '' } return true })
    const r = await extractMarks(file, t0, redo, 'import', S); save()
    return { ok: r.made > 0, ...r, t0, by: Number(o.start) > 0 ? 'you' : useFile ? 'file' : 'live', why: r.made ? '' : r.why || 'None of the moments fall inside that recording. Try the timing nudge.' }
  }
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
  function clip(label = 'Moment', sec = C.sec, why = 'button', range = null, who = null, parts = null) {
    if (!proc && obsWanted()) return clipObs(label, sec, why, range, who, parts)
    if (!proc && !held && C.on && C.src === 'folder') return clipFolder(label, sec, why, range, who)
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
        finish(file, safe, why, who, 'tiktok', { sec: use.length * segSec }).then(resolve)
      })
      q.on('error', () => resolve(null))
    })
  }
  // a moment from OBS: save the replay buffer, then cut the wanted seconds out of the end of that file. OBS's own replay
  // file is left where OBS put it; it belongs to the creator.
  let lastWhy = ''
  async function clipObs(label, sec, why, range, who, parts) {
    lastWhy = ''
    if (!ffmpeg) { lastWhy = 'This computer cannot cut clips.'; return null }
    if (!range && Date.now() - lastClip < 3000) return null
    if (!OBS.ready() && !(parts && parts.length)) { lastWhy = OBS.state().msg || 'OBS is not connected.'; return null }
    lastClip = Date.now()
    const ps = (parts || []).slice(); let failed = ''
    try { ps.push(await OBS.save()) } catch (e) { failed = 'OBS could not save the replay: ' + String(e.message || e).slice(0, 120) }
    if (!ps.length) { lastWhy = failed; return null }
    for (const rp of ps) { for (let i = 0; i < 10 && !fs.existsSync(rp.path); i++) await new Promise(r => setTimeout(r, 300)) }
    if (!fs.existsSync(ps[ps.length - 1].path)) { lastWhy = 'OBS saved the replay, but not on this computer. Moments needs OBS and the Bridge on the same computer.'; return null }
    // how long the replay buffer really is, measured from OBS's own file (so long gift runs can be saved in parts)
    const lp = await probe(ps[ps.length - 1].path); if (lp && lp.dur > 5 && Math.abs((C.obsLen || 0) - lp.dur) > 2) { C.obsLen = Math.round(lp.dur); save() }
    const end = ps[ps.length - 1].at, from = range ? range.from : end - sec * 1000, to = range ? Math.min(range.to, end) : end
    const file = newFile(label); let okk = false
    if (ps.length === 1) okk = (await run(['-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-' + Math.max(1, (end - from) / 1000).toFixed(2), '-i', ps[0].path, '-t', Math.max(1, (to - from) / 1000).toFixed(2), '-c', 'copy', '-movflags', '+faststart', path.join(DIR, file)])).code === 0
    else {
      // a moment longer than the replay buffer: each saved part gives the stretch since the part before it, then they are joined
      const tmp = []; let a = from
      for (let i = 0; i < ps.length; i++) { const p = ps[i]; if (!fs.existsSync(p.path)) continue; const b = i === ps.length - 1 ? to : p.at; if (b - a < 500) continue; const t = path.join(RING, 'part-' + Date.now() + '-' + i + '.mkv'); const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-' + ((p.at - a) / 1000).toFixed(2), '-i', p.path, '-t', ((b - a) / 1000).toFixed(2), '-c', 'copy', t]); if (r.code === 0 && fs.existsSync(t)) tmp.push(t); a = b }
      if (tmp.length) { const list = path.join(RING, 'parts-' + Date.now() + '.txt'); fs.writeFileSync(list, tmp.map(t => `file '${t.replace(/'/g, "'\\''")}'`).join('\n')); okk = (await run(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', path.join(DIR, file)])).code === 0; try { fs.unlinkSync(list) } catch {} }
      for (const t of tmp) try { fs.unlinkSync(t) } catch {}
    }
    if (!okk) { try { fs.unlinkSync(path.join(DIR, file)) } catch {} lastWhy = 'The replay file could not be cut.'; return null }
    const it = await finish(file, label, why, who, 'obs', { at: to, sec: (to - from) / 1000 })
    // say so when the start could not be kept (the buffer was shorter than the moment and no earlier part was saved)
    if (it && range && it.dur && it.dur < (to - from) / 1000 - 4) { const x = items.find(i => i.id === it.id); if (x) { x.note = 'The start is missing: the OBS replay buffer is shorter than this moment. Make it longer in OBS (Settings, Output, Replay Buffer).'; save(); it.note = x.note } }
    return it
  }
  const pub = i => ({ id: i.id, label: i.label, why: i.why, at: i.at, sec: i.sec, dur: i.dur || i.sec, w: i.w || 0, h: i.h || 0, fps: i.fps || 0, size: i.size, who: i.who || [], live: i.live || '', src: i.src || 'tiktok', fav: !!i.fav, late: !!i.late, note: i.note || '', url: '/mo/' + i.id + '.mp4' })
  // automatic moments from LIVE events. A qualifying gift (a big gift, or a gift from this LIVE's MVP) opens a moment that
  // starts `pre` seconds before it; every further qualifying gift keeps it open until `post` seconds after the last one;
  // then it is saved as one clip with every supporter and gift in it.
  let mvp = { id: '', c: 0 }, coins = {}, W = null, sid = String(Date.now()), people = {}
  // this LIVE's top three supporters, with what each one sent (kept in the session log for the recap and MVP moments)
  const topNow = () => Object.keys(coins).filter(id => id && coins[id] > 0).sort((a, b) => coins[b] - coins[a]).slice(0, 3).map(id => ({ id, name: (people[id] || {}).name || '', avatar: (people[id] || {}).avatar || '', coins: coins[id], gifts: (people[id] || {}).g || {} }))
  // OBS: while a moment stays open longer than the replay buffer holds, save the buffer in parts so the start is kept
  function partTimer() {
    if (!W || !obsWanted()) return
    const len = C.obsLen > 5 ? C.obsLen : 60, due = W.cover + (len - Math.min(12, len / 3)) * 1000
    clearTimeout(W.pt); W.pt = setTimeout(async () => { const w = W; if (!w || !OBS.ready()) return; try { const rp = await OBS.save(); w.parts.push(rp); w.cover = rp.at } catch {} if (W === w) partTimer() }, Math.max(500, due - Date.now()))
  }
  function qualifies(id, c) { return (C.big && c >= C.big) || (C.mvp && id && id === mvp.id && c >= Math.max(100, (C.big || 1000) / 10)) }
  function closeWindow() {
    const w = W; W = null; if (!w) return
    const who = Object.values(w.who).sort((a, b) => b.coins - a.coins)
    const top = who[0], label = who.length > 1 ? (top.name || 'Gifts') + ' and ' + (who.length - 1) + ' more' : (top ? (top.name || 'Gift') + ' ' + (top.gifts[0] || 'gift') : 'Moment')
    clearTimeout(w.pt)
    const why = w.mvp ? 'mvp' : 'big gift', m = mark(w.from, w.to, why, label, who)
    if (active()) Promise.resolve(clip(label, 0, why, { from: w.from, to: w.to }, who, w.parts)).then(it => marked(m, it)).catch(() => {})
  }
  function onEvent(ev) {
    if (ev.type === 'liveReset') { if (W) { clearTimeout(W.t); closeWindow() } saveSes(); mvp = { id: '', c: 0 }; coins = {}; people = {}; sid = String(Date.now()); return }
    if (ev.test || ev.sim) return   // practice and simulated events never make moments
    if (ev.type === 'gift') {
      const u = ev.user || {}, id = String(u.id || u.handle || ''), c = Number(ev.coins || 0)
      coins[id] = (coins[id] || 0) + c
      if (id) { const P = people[id] || (people[id] = { name: '', avatar: '', g: {} }); P.name = u.name || u.handle || P.name; P.avatar = u.avatar || P.avatar; const gn = String(ev.gift || 'gift').slice(0, 40), G = P.g[gn] || (P.g[gn] = { n: 0, coins: 0, img: '' }); G.n += Number(ev.count) || 1; G.coins += c; if (ev.image) G.img = ev.image }
      const wasMvp = id && id === mvp.id
      if (coins[id] > mvp.c) mvp = { id, c: coins[id] }
      if (!qualifies(id, c)) { if (W && W.who[id]) { W.who[id].coins += c; W.who[id].gifts.push(ev.gift || 'gift') } return }
      const now = Date.now()
      if (!W) { W = { from: now - (C.pre || 15) * 1000, to: 0, who: {}, mvp: false, t: null, parts: [], cover: now - (C.pre || 15) * 1000, pt: null }; partTimer() }
      const w = W.who[id] || (W.who[id] = { id, name: u.name || u.handle || '', avatar: u.avatar || '', coins: 0, gifts: [], imgs: {} })
      w.coins += c; w.gifts.push(ev.gift || 'gift'); if (ev.image) w.imgs[ev.gift || 'gift'] = ev.image; if (wasMvp) W.mvp = true
      // keep it open until `post` seconds after this gift (never longer than `max` in all)
      W.to = Math.min(now + (C.post || 15) * 1000, W.from + (C.max || 300) * 1000)
      clearTimeout(W.t); W.t = setTimeout(closeWindow, Math.max(0, W.to - now) + segSec * 1000 + 500)
    } else if (ev.type === 'battleEnd' && C.win && (ev.results || []).some(r => r.me && r.result === 'win')) setTimeout(() => { const now = Date.now(), m = mark(now - C.sec * 1000, now, 'battle win', 'Battle win', []); if (active()) Promise.resolve(clip('Battle win', C.sec, 'battle win')).then(it => marked(m, it)).catch(() => {}) }, 4000)
  }
  // MVP highlights: the top supporters of a LIVE and every moment they are in; one supporter's moments as one video
  function mvps(live) {
    const its = items.filter(i => (!live || i.live === live) && i.why !== 'mvp highlights'), S = SES[live || sid], by = {}
    const base = (live || sid) === sid && Object.keys(coins).length ? topNow() : (S && S.top) || []
    for (const t of base) by[t.id] = { id: t.id, name: t.name, avatar: t.avatar, coins: t.coins, gifts: t.gifts || {}, moments: [], waiting: 0 }
    // without a tally (an older Bridge's LIVE) the ranking falls back to the clips themselves
    if (!base.length) for (const i of its) for (const w of i.who || []) { const b = by[w.id] || (by[w.id] = { id: w.id, name: w.name, avatar: w.avatar, coins: 0, gifts: {}, moments: [], waiting: 0 }); b.coins += w.coins }
    for (const i of its) for (const w of i.who || []) if (by[w.id]) by[w.id].moments.push(i.id)   // one clip can belong to several supporters; the file is not copied
    for (const m of pendingOf(S)) for (const w of m.who || []) if (by[w.id]) by[w.id].waiting++
    return Object.values(by).sort((a, b) => b.coins - a.coins).slice(0, 3)
  }
  function compile(supporter, live) {
    return new Promise(resolve => {
      const its = items.filter(i => (!live || i.live === live) && i.why !== 'mvp highlights' && (i.who || []).some(w => w.id === supporter)).sort((a, b) => a.at - b.at)
      if (!ffmpeg || !its.length) return resolve(null)
      const name = (its[0].who.find(w => w.id === supporter) || {}).name || 'Supporter'
      const file = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + ' ' + String(name).replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 30) + ' highlights.mp4'
      const list = path.join(RING, 'mvp-' + Date.now() + '.txt')
      fs.writeFileSync(list, its.map(i => `file '${path.join(DIR, i.file).replace(/'/g, "'\\''")}'`).join('\n'))
      const q = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', path.join(DIR, file)])
      q.on('close', code => {
        try { fs.unlinkSync(list) } catch {}
        if (code !== 0) return resolve(null)
        finish(file, name + ' highlights', 'mvp highlights', [{ id: supporter, name, coins: 0, gifts: [] }], 'made', { live: live || '', sec: its.reduce((a, i) => a + i.sec, 0) }).then(resolve)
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
    if (p === '/api/moments' && req.method === 'GET') { json({ cfg: C, recording: active(), can: !!ffmpeg, obs: { ...OBS.info(), ...OBS.state() }, source: C.src === 'folder' ? { kind: 'folder', state: FOLD.state, msg: FOLD.msg, file: FOLD.file ? path.basename(FOLD.file) : '' } : { kind: C.src }, canPick: !!(desk() && desk().pickRecording), working, lastClipAt: items[0] ? items[0].at : 0, sessions: Object.values(SES).sort((a, b) => b.since - a.since).slice(0, 15).map(S => ({ sid: S.sid, since: S.liveStart || S.since, marks: S.marks.length, pending: pendingOf(S).length, clips: items.filter(i => i.live === S.sid).length, top: (S.sid === sid && Object.keys(coins).length ? topNow() : S.top || []).slice(0, 3).map(t => ({ name: t.name, coins: t.coins })) })), pending: pendingOf(SES[url.searchParams.get('live') || sid]).map(m => ({ id: m.id, from: m.from, to: m.to, why: m.why, label: m.label, who: (m.who || []).map(w => ({ id: w.id, name: w.name, coins: w.coins })) })), folder: DIR, live: sid, open: W ? { from: W.from, to: W.to, who: Object.values(W.who) } : null, mvps: mvps(url.searchParams.get('live') || sid), items: items.map(pub) }); return true }
    if (!p.startsWith('/api/moments/') || req.method !== 'POST') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 4000) req.destroy() })
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      if (p === '/api/moments/clip') { const sec = Math.max(5, Math.min(120, +j.sec || C.sec))
        if (!active() && C.on && (C.src === 'import' || (C.src === 'folder' && FOLD.state === 'later'))) { const now = Date.now(); mark(now - sec * 1000, now, 'button', j.label || 'Moment', []); return json({ ok: true, pending: true, why: C.src === 'import' ? 'Remembered. Import your recording after the LIVE to get the clip.' : 'Remembered. The clip is cut when the recording stops.' }) }
        const it = await clip(j.label || 'Moment', sec, 'button'); return json({ ok: !!it, item: it, why: it ? '' : lastWhy || (proc ? 'Not enough recorded yet. Try again in a few seconds.' : obsWanted() ? (OBS.state().msg || 'OBS is not ready yet.') : 'Moments is off or you are not LIVE.') }) }
      if (p === '/api/moments/mvp') { const it = await compile(String(j.id || ''), j.live ? String(j.live) : ''); return json({ ok: !!it, item: it }) }
      if (p === '/api/moments/config') {
        if ('on' in j) C.on = !!j.on
        if ('exp' in j) C.exp = !!j.exp && canExp()
        if (['obs', 'folder', 'import'].includes(j.src) || (j.src === 'tiktok' && canExp())) C.src = j.src
        if (typeof j.folder === 'string') C.folder = j.folder.trim().slice(0, 600)
        if (j.obs && typeof j.obs === 'object') { const o = {}; if (typeof j.obs.host === 'string') o.host = j.obs.host.trim(); if ('port' in j.obs) o.port = +j.obs.port; if (typeof j.obs.password === 'string') o.password = j.obs.password; OBS.configure(o); const inf = OBS.info(); saveObs({ host: inf.host, port: inf.port, ...(typeof o.password === 'string' ? { password: o.password.slice(0, 200) } : {}) }) }
        for (const k of ['pre', 'post']) if (k in j) C[k] = Math.max(5, Math.min(60, +j[k] || 15))
        if ('sec' in j) C.sec = Math.max(10, Math.min(120, +j.sec || 30))
        if ('max' in j) C.max = Math.max(60, Math.min(900, +j.max || 300))
        if ('big' in j) C.big = Math.max(0, Math.min(100000, +j.big || 0))
        for (const k of ['mvp', 'win']) if (k in j) C[k] = !!j[k]
        save(); if (!C.on || C.src !== 'tiktok') stop(); syncObs(); syncFold(); return json({ ok: true, cfg: C, obs: { ...OBS.info(), ...OBS.state() } })
      }
      if (p === '/api/moments/obs') {   // the creator's own buttons: try again, or turn the replay buffer on in OBS
        if (j.do === 'retry') { OBS.retry(); return json({ ok: true }) }
        if (j.do === 'startBuffer') { try { await OBS.startBuffer(); return json({ ok: true }) } catch (e) { return json({ ok: false, why: String(e.message || e).slice(0, 120) }) } }
        return json({ error: 'unknown' }, 404)
      }
      if (p === '/api/moments/import') return json(await importFile(String(j.path || ''), j.live ? String(j.live) : '', { offset: j.offset, start: j.start, fromLive: !!j.fromLive }))
      if (p === '/api/moments/look') return json(await lookAt(String(j.path || ''), j.live ? String(j.live) : ''))
      if (p === '/api/moments/detect') return json({ ok: true, folders: detectFolders() })
      if (p === '/api/moments/pick') {   // the app's own file or folder chooser; in a browser the path is typed instead
        const d = desk(); try { if (j.what === 'folder' && d && d.pickFolder) return json({ ok: true, path: (await d.pickFolder()) || '' }); if (d && d.pickRecording) return json({ ok: true, path: (await d.pickRecording()) || '' }) } catch {}
        return json({ ok: false, why: 'Type or paste the path here.' })
      }
      if (p === '/api/moments/rename') { const it = items.find(x => x.id === j.id); if (it && typeof j.label === 'string' && j.label.trim()) { it.label = j.label.trim().slice(0, 60); save() } return json({ ok: !!it, item: it ? pub(it) : null }) }
      if (p === '/api/moments/fav') { const it = items.find(x => x.id === j.id); if (it) { it.fav = !!j.on; save() } return json({ ok: !!it }) }
      if (p === '/api/moments/reveal') { const it = items.find(x => x.id === j.id), d = desk(); const f = it ? path.join(DIR, it.file) : DIR; try { if (d && d.reveal) { d.reveal(f); return json({ ok: true }) } } catch {} return json({ ok: false, path: f }) }
      if (p === '/api/moments/forget') { const S = SES[j.live || sid]; if (S) { S.marks = S.marks.filter(m => m.id !== j.id); saveSes() } return json({ ok: !!S }) }
      if (p === '/api/moments/delete') { const i = items.findIndex(x => x.id === j.id); if (i >= 0) { const [o] = items.splice(i, 1); try { fs.unlinkSync(path.join(DIR, o.file)) } catch {} save() } return json({ ok: i >= 0 }) }
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  // called by the Bridge when the room connects (with TikTok's room info) and when the LIVE ends
  function live(roomInfo) { syncObs(); syncFold(); try { const ct = Number((roomInfo?.data || roomInfo || {}).create_time || 0); const S = ses(); if (!S.liveStart) { S.liveStart = ct > 1e9 ? ct * 1000 : Date.now(); saveSes() } } catch {} if (held || !C.on || !C.exp || C.src !== 'tiktok' || !canExp()) return false;   // the playback recording is experimental: only with that feature
    const u = streamUrlOf(roomInfo); if (!u) return false; stop(); return start(u) }
  syncObs(); syncFold()
  // stop every kind of recording and watching at once (used when the account loses access); resume puts back what the settings ask for
  const suspend = () => { held = true; if (W) { clearTimeout(W.t); clearTimeout(W.pt); W = null } stop(); syncObs(); syncFold(); saveSes() }
  const resume = () => { if (!held) return; held = false; syncObs(); syncFold() }
  return { suspend, resume, held: () => held, working: () => !held && !!C.on, route, onEvent, live, start, stop, clip, mvps, compile, obs: OBS, syncObs, importFile, scanFolder, sessions: () => SES, fold: () => FOLD, close: () => { stop(); OBS.stop(); clearInterval(foldT); saveSes() }, recording: () => active(), cfg: () => C, list: () => items.map(pub) }
}
