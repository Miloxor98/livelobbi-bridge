// Lobbi Moments v1: clips of your own LIVE, kept on this computer. Sources: OBS's replay buffer, a recording folder
// (LIVE Studio or any recorder), an imported recording, or (experimental, separately restricted) TikTok's playback stream
// for your room. The playback stream is the video and sound only: it is not known to include TikTok's gift animations.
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
import { writeAtomic } from './safefile.mjs'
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

export function makeMoments({ HOME, send = () => {}, ffmpeg = FFMPEG, segSec = 5, desk = () => globalThis.LLD, pollMs = 5000, canExp = () => true, liveSid = () => '', fonts = null, fresh = async () => null, playMs = 5000 }) {
  const DIR = path.join(HOME, 'moments'), RING = path.join(HOME, 'moments', '.ring'), CFG = path.join(DIR, 'moments.json')
  try { fs.mkdirSync(RING, { recursive: true }) } catch {}
  // exp: the direct TikTok playback recording is experimental and only switched on from the dev controls, until TikTok's
  // permission for it is confirmed (see the PR). pre and post: seconds kept before the first and after the last qualifying gift.
  let C = { on: false, exp: false, src: 'obs', folder: '', obsLen: 0, sec: 30, big: 1000, mvp: true, win: true, keep: 200, maxMb: 0, pre: 15, post: 15, max: 300 }, items = []
  try { const j = JSON.parse(fs.readFileSync(CFG, 'utf8')); Object.assign(C, j.cfg || {}); if (j.cfg && !j.cfg.src && j.cfg.exp) C.src = 'tiktok'; items = (j.items || []).filter(i => fs.existsSync(path.join(DIR, i.file))) } catch {}
  const save = () => { try { writeAtomic(CFG, JSON.stringify({ cfg: C, items })) } catch {} }
  let proc = null, input = null, startedAt = 0, lastClip = 0, room = null   // room: the LIVE this computer is connected to
  // OBS: the address and password stay in their own file on this computer (never synced, never sent to a page)
  const OBSF = path.join(DIR, 'obs.json')
  const OBS = makeObsReplay({ onState: st => send({ type: 'momentsState', on: st.state === 'ready', obs: st }) })
  try { OBS.configure(JSON.parse(fs.readFileSync(OBSF, 'utf8'))) } catch {}
  const saveObs = o => { try { let cur = {}; try { cur = JSON.parse(fs.readFileSync(OBSF, 'utf8')) } catch {} const nx = { ...cur, ...o }; writeAtomic(OBSF, JSON.stringify(nx), { mode: 0o600 }); try { fs.chmodSync(OBSF, 0o600) } catch {} } catch {} }
  let held = false   // access to Moments was taken away while running: everything stops until it is given back
  const obsWanted = () => !held && C.on && C.src === 'obs'
  const syncObs = () => { if (obsWanted()) OBS.start(); else OBS.stop() }
  const active = () => (!!proc && (!PLAY.t || PLAY.state === 'recording')) || (obsWanted() && OBS.ready()) || (!held && C.on && C.src === 'folder' && FOLD.state === 'recording')
  const VID = /\.(mkv|mp4|mov|flv|ts|m4v)$/i
  const run = args => new Promise(res => { let e = '', q; try { q = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] }) } catch { return res({ code: 1, err: '' }) } q.stderr.on('data', d => { e = (e + d).slice(-8000) }); q.on('close', c => res({ code: c, err: e })); q.on('error', () => res({ code: 1, err: e })) })
  const runOut = args => new Promise(res => { let o = '', q; try { q = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return res('') } q.stdout.on('data', d => { o += d }); q.on('close', () => res(o)); q.on('error', () => res('')) })
  // what a video file really is: length, picture size, frame rate (read from ffmpeg's own report)
  async function probe(f) {
    if (!ffmpeg) return null
    const r = await run(['-hide_banner', '-i', f]), d = r.err.match(/Duration: (\d+):(\d+):([\d.]+)/), v = r.err.match(/Video:[^\n]*?[ ,](\d{2,5})x(\d{2,5})/), fp = r.err.match(/([\d.]+) fps/)
    if (!d && !v) return null
    return { dur: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, w: v ? +v[1] : 0, h: v ? +v[2] : 0, fps: fp ? Math.round(+fp[1]) : 0, audio: /Audio:/.test(r.err) }
  }
  const safeName = l => String(l).replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 40) || 'Moment'
  let fileN = 0
  const newFile = (label, t) => { const stamp = new Date(t || Date.now()).toISOString().replace(/[:.]/g, '-').slice(0, 19); let f = stamp + ' ' + safeName(label) + '.mp4'; while (fs.existsSync(path.join(DIR, f)) || items.some(i => i.file === f)) f = stamp + ' ' + safeName(label) + ' ' + (++fileN) + '.mp4'; return f }
  // Storage. Nothing is ever deleted by itself. When the clips pass the limit the creator set, the workspace says so and
  // offers "Free up space", which lists exactly what would go (oldest first) and waits for a yes. Favourites, and clips
  // that a compilation or a trim is still reading, are never on that list.
  const busy = new Map()   // clip id -> how many unfinished jobs are reading it
  const hold = ids => { for (const id of ids) busy.set(id, (busy.get(id) || 0) + 1); let done = false; return () => { if (done) return; done = true; for (const id of ids) { const n = (busy.get(id) || 1) - 1; if (n > 0) busy.set(id, n); else busy.delete(id) } } }
  const UNDO = path.join(DIR, '.undo'), sizeOf = f => { try { return fs.statSync(f).size } catch { return 0 } }
  const prot = i => !!i.fav || busy.has(i.id)
  const sideBytes = i => (i.draft ? sizeOf(path.join(DIR, i.draft.file)) : 0) + (i.undo ? sizeOf(path.join(UNDO, i.undo.file)) : 0)
  function storage() {
    let bytes = 0, side = 0, favs = 0; for (const i of items) { bytes += i.size || 0; side += sideBytes(i); if (i.fav) favs++ }
    const limit = C.maxMb > 0 ? C.maxMb * 1048576 : 0
    return { bytes: bytes + side, clips: items.length, favs, kept: side, limitMb: C.maxMb || 0, keep: C.keep || 0, over: !!((limit && bytes + side > limit) || (C.keep > 0 && items.length - favs > C.keep)) }
  }
  // what "Free up space" would clear: enough to get back under the limits, or to free `want` bytes. The originals kept
  // for "Undo replace" go first (they are already out of the gallery), then the oldest clips.
  function plan(want = 0) {
    const st = storage(), limit = st.limitMb * 1048576; let needB = Math.max(+want || 0, limit ? st.bytes - limit : 0), needN = C.keep > 0 ? Math.max(0, st.clips - st.favs - C.keep) : 0, freed = 0, kept = 0
    const list = [], undo = needB > 0 ? st.kept : 0; freed += undo
    for (const i of items.slice().sort((a, b) => a.at - b.at)) { if (!(needB - freed > 0 || needN > 0)) break; if (prot(i)) { kept++; continue } list.push({ id: i.id, label: i.label, at: i.at, size: i.size || 0, dur: i.dur || i.sec || 0 }); freed += i.size || 0; needN-- }
    return { ...st, list, undo, freed, kept, enough: needB - freed <= 0 && needN <= 0, need: needB }
  }
  const dropSide = i => { if (i.draft) { try { fs.unlinkSync(path.join(DIR, i.draft.file)) } catch {} delete i.draft } if (i.undo) { try { fs.unlinkSync(path.join(UNDO, i.undo.file)) } catch {} delete i.undo } }
  const drop = i => { const k = items.indexOf(i); if (k < 0) return 0; items.splice(k, 1); const n = (i.size || 0) + sideBytes(i); dropSide(i); try { fs.unlinkSync(path.join(DIR, i.file)) } catch {} return n }
  // clear exactly the clips the creator confirmed (a favourite or a clip in use is left alone even if it is on the list)
  function free(ids, undoToo) {
    let freed = 0, n = 0; const left = []
    if (undoToo) for (const i of items) if (!busy.has(i.id) && (i.draft || i.undo)) { freed += sideBytes(i); dropSide(i) }
    for (const id of ids || []) { const i = items.find(x => x.id === id); if (!i) continue; if (prot(i)) { left.push(id); continue } freed += drop(i); n++ }
    save(); return { ok: true, deleted: n, freed, left, storage: storage() }
  }
  let warned = 0
  const watch = () => { const st = storage(); if (st.over && Date.now() - warned > 600000) { warned = Date.now(); send({ type: 'momentsStorage', storage: st }) } }
  // a finished clip file becomes an item, with what it really is (not what was asked for)
  async function finish(file, label, why, who, src, x = {}) {
    const out = path.join(DIR, file); let st; try { st = fs.statSync(out) } catch { return null }
    if (!st.size) { try { fs.unlinkSync(out) } catch {} return null }
    const p = (await probe(out)) || {}
    const it = { id: Buffer.from(file).toString('base64url'), file, label: safeName(label), why, at: x.at || Date.now(), sec: Math.round(p.dur || x.sec || 0), dur: p.dur ? +p.dur.toFixed(1) : 0, w: p.w || 0, h: p.h || 0, fps: p.fps || 0, size: st.size, who: who || [], live: x.live || sid, src, rs: (SES[x.live || sid] || {}).rs || '', ...(x.note ? { note: x.note } : {}), ...(x.mark ? { mark: x.mark } : {}), ...(x.late ? { late: true } : {}), ...(x.trimOf ? { trimOf: x.trimOf } : {}), ...(x.parts ? { parts: x.parts } : {}), ...(x.card ? { card: true } : {}), ...(x.of ? { of: x.of } : {}) }
    items.unshift(it); items.sort((a, b) => b.at - a.at); save(); send({ type: 'moment', item: pub(it) }); watch(); return pub(it)
  }
  // cut [ss, ss+dur] out of a file. Normally nothing is encoded again: the cut starts on the keyframe at or before ss, so
  // nothing asked for is lost. exact: only this one clip is encoded again, so it starts and ends on the very frames asked for.
  let working = 0
  const ENC = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k']
  const outOf = file => path.isAbsolute(file) ? file : path.join(DIR, file), fast = file => /\.(mp4|mov|m4v)$/i.test(file) ? ['-movflags', '+faststart'] : []
  async function cut(src, ss, dur, file, exact) { working++; try { return await cut0(src, ss, dur, file, exact) } finally { working-- } }
  async function cut0(src, ss, dur, file, exact) { const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-ss', Math.max(0, ss).toFixed(3), '-i', src, '-t', Math.max(exact ? .2 : 1, dur).toFixed(3), ...(exact ? ENC : ['-c', 'copy']), ...fast(file), outOf(file)]); return r.code === 0 }
  // several files of the same kind, one after the other, as one file (nothing is encoded again)
  async function join(list, file) { const l = path.join(RING, 'join-' + Date.now() + '-' + (++fileN) + '.txt'); fs.writeFileSync(l, list.map(t => `file '${t.replace(/'/g, "'\\''")}'`).join('\n')); const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', l, '-c', 'copy', ...fast(file), outOf(file)]); try { fs.unlinkSync(l) } catch {} return r.code === 0 }
  // Which recordings hold a moment. files: [{ file, t0 (ms), dur (s) }]. The answer is every stretch that exists, oldest
  // first, and what is missing in plain words: the recorder started late, stopped early, or stopped and started again.
  function covering(files, from, to) {
    const parts = []; let at = from
    for (const f of files.filter(f => f && f.dur > 0).slice().sort((a, b) => a.t0 - b.t0)) {
      const a = Math.max(at, f.t0), b = Math.min(to, f.t0 + f.dur * 1000)
      if (b - a < 500) continue
      parts.push({ src: f.file, ss: (a - f.t0) / 1000, dur: (b - a) / 1000, a, b }); at = b
    }
    const want = (to - from) / 1000, have = parts.reduce((n, p) => n + p.dur, 0), bits = []
    if (parts.length) {
      const head = (parts[0].a - from) / 1000, tail = (to - parts[parts.length - 1].b) / 1000, mid = want - have - head - tail
      if (head >= 1.5) bits.push('the first ' + Math.round(head) + ' seconds (the recording started after this moment began)')
      if (mid >= 1.5) bits.push(Math.round(mid) + ' seconds in the middle (the recorder was stopped and started again)')
      if (tail >= 1.5) bits.push('the last ' + Math.round(tail) + ' seconds (the recording had stopped)')
    }
    return { parts, have, want, missing: Math.max(0, want - have), note: bits.length ? 'Not all of this moment was recorded. Missing: ' + bits.join(', ') + '.' : '' }
  }
  // write one clip from the stretches that exist: one stretch is a plain cut; several are cut and then joined
  async function cutParts(parts, file) {
    if (!parts.length) return false
    if (parts.length === 1) return cut(parts[0].src, parts[0].ss, parts[0].dur, file)
    working++; const tmp = []
    try {
      for (let i = 0; i < parts.length; i++) { const t = path.join(RING, 'gap-' + Date.now() + '-' + i + '.mkv'); if (await cut0(parts[i].src, parts[i].ss, parts[i].dur, t)) tmp.push(t) }
      if (tmp.length > 1 && await join(tmp, file)) return true
      // the pieces would not join (two recordings with different settings): keep the longest stretch
      const best = parts.slice().sort((a, b) => b.dur - a.dur)[0]; return await cut0(best.src, best.ss, best.dur, file)
    } finally { working--; for (const t of tmp) try { fs.unlinkSync(t) } catch {} }
  }

  // ---- the session log: every moment window of every LIVE, with or without video ----
  const SESF = path.join(DIR, 'sessions.json'); let SES = {}
  try { SES = JSON.parse(fs.readFileSync(SESF, 'utf8')) || {} } catch {}
  const saveSes = () => { try { const cur = SES[sid]; if (cur) cur.top = topNow(); const ks = Object.keys(SES).sort(); while (ks.length > 40) delete SES[ks.shift()]; writeAtomic(SESF, JSON.stringify(SES)) } catch {} }
  let rsNow = ''
  const ses = () => SES[sid] || (SES[sid] = { sid, since: +sid, liveStart: 0, marks: [], top: [], recs: [], rs: rsNow || String(liveSid() || '') })
  let markN = 0
  function mark(from, to, why, label, who) { const m = { id: 'k' + Date.now().toString(36) + (++markN), from, to, why, label: safeName(label), who: who || [], clip: '' }; ses().marks.push(m); if (ses().marks.length > 400) ses().marks.shift(); saveSes(); send({ type: 'momentMark', mark: { id: m.id, from, to, why, label: m.label } }); return m }
  const marked = (m, it) => { if (m && it) { m.clip = it.id; saveSes() } return it }
  const pendingOf = S => (S ? S.marks : []).filter(m => !m.clip || !items.some(i => i.id === m.clip))
  // Cut every listed moment out of the recordings given. Each moment is cut from the file that holds it; one that
  // straddles two files (the recorder stopped and started again) is cut from every part that exists and says what is
  // missing. skip(m, c): leave a moment waiting (more of it may still be on its way). Returns how many clips were made.
  async function extractMarks(files, marks, src, S, skip) {
    files = (files || []).filter(f => f && f.dur > 0); if (!files.length) return { made: 0, total: marks.length, why: 'That file could not be read as a video.' }
    let made = 0, outside = 0, partial = 0
    for (const m of marks) {
      const c = covering(files, m.from, m.to)
      if (c.have < 1) { outside++; continue }
      if (skip && skip(m, c)) continue
      const f = newFile(m.label, m.from)
      if (await cutParts(c.parts, f)) { const it = await finish(f, m.label, m.why, m.who, src, { at: m.to, live: S ? S.sid : sid, mark: m.id, late: true, note: c.note, of: c.parts.map(q => q.src) }); if (it) { m.clip = it.id; made++; if (c.note) partial++ } }
    }
    saveSes(); const p = files[0]; return { made, total: marks.length, outside, partial, dur: p.dur, w: p.w, h: p.h, fps: p.fps }
  }

  // ---- folder source: LIVE Studio's local recording, or any recorder that writes into a folder ----
  // Every recording file seen is noted on the LIVE it belongs to (its start and length), so a LIVE recorded as several
  // files (the recorder was stopped and started again) is still one time line, and a moment is cut from the right file.
  let FOLD = { state: 'off', file: '', t0: 0, rt: null, checked: 0, msg: '' }, foldT = null, foldBusy = false
  const allRecs = () => { const m = new Map(); for (const S of Object.values(SES)) for (const r of S.recs || []) { const o = m.get(r.file); if (!o || (r.done && !o.done)) m.set(r.file, r) } return [...m.values()] }
  function recNote(f, t0, x) { const S = ses(); S.recs = S.recs || []; let r = S.recs.find(q => q.file === f); if (!r) { r = { file: f, name: path.basename(f), t0, dur: 0, done: false }; S.recs.push(r); if (S.recs.length > 40) S.recs.shift() } if (x) Object.assign(r, x); return r }
  const recDone = (f, dur) => { for (const S of Object.values(SES)) for (const r of S.recs || []) if (r.file === f) { r.dur = dur; r.done = true } }
  const known = () => allRecs().filter(r => r.done && r.dur > 0 && fs.existsSync(r.file)).map(r => ({ file: r.file, t0: r.t0, dur: r.dur }))
  const setFold = (state, msg = '') => { if (FOLD.state === state && FOLD.msg === msg) return; FOLD.state = state; FOLD.msg = msg; send({ type: 'momentsState', on: active(), source: { kind: 'folder', state, msg, file: FOLD.file ? path.basename(FOLD.file) : '' } }) }
  async function scanFolder() {
    if (foldBusy) return; foldBusy = true
    try {
      if (!(!held && C.on && C.src === 'folder')) { FOLD.file = ''; return setFold('off') }
      let names; try { names = fs.readdirSync(C.folder || path.sep + 'nope') } catch { return setFold('nofolder', C.folder ? 'That folder was not found.' : 'Choose the folder your recordings are saved in.') }
      const now = Date.now(), vids = names.filter(n => VID.test(n)).map(n => { try { const f = path.join(C.folder, n), st = fs.statSync(f); return st.isFile() ? { f, st } : null } catch { return null } }).filter(Boolean).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
      const top = vids[0], growing = top && now - top.st.mtimeMs < Math.max(20000, pollMs * 3)
      if (growing) {
        if (top.f !== FOLD.file) { const old = FOLD.file, oldT = FOLD.t0; FOLD.file = top.f; FOLD.rt = null; FOLD.checked = 0; FOLD.t0 = top.st.birthtimeMs > 0 && top.st.birthtimeMs <= top.st.mtimeMs ? top.st.birthtimeMs : now; recNote(FOLD.file, FOLD.t0); saveSes(); if (old) await fileDone(old, oldT) }
        recNote(FOLD.file, FOLD.t0).dur = (now - FOLD.t0) / 1000
        if (FOLD.rt !== true && now - FOLD.checked > Math.min(15000, pollMs * 3)) { FOLD.checked = now; FOLD.rt = !!(await probe(top.f)) }
        setFold(FOLD.rt ? 'recording' : 'later', FOLD.rt ? '' : 'This recording can only be read once it is finished. Your moments are remembered and the clips are cut when the recording stops. Recording as MKV makes them instant.')
      } else {
        if (FOLD.file) { const f = FOLD.file, t0 = FOLD.t0; FOLD.file = ''; await fileDone(f, t0) }
        setFold('waiting', 'Waiting for a recording to start in that folder.')
        await sweepFolder(vids)
      }
    } finally { foldBusy = false }
  }
  // a recording has stopped: cut every moment that is still waiting and that the recordings of that LIVE hold. A moment
  // that runs on past the end of this file waits while another recording is already running: the rest of it is in there.
  async function fileDone(f, t0) {
    if (!fs.existsSync(f)) return
    const p = await probe(f); if (!p || !p.dur) return
    recDone(f, p.dur); saveSes()
    const end = t0 + p.dur * 1000, all = []; for (const S of Object.values(SES)) for (const m of pendingOf(S)) if (m.to > t0 - 5000) all.push([S, m])
    if (!all.length) return
    const files = known(), more = !!FOLD.file && FOLD.file !== f
    for (const S of new Set(all.map(x => x[0]))) await extractMarks(files, all.filter(x => x[0] === S).map(x => x[1]), 'folder', S, m => more && m.to > end + 1500)
  }
  // Recordings that finished while nobody was looking (the Bridge was closed, or a recording was started and stopped
  // between two looks): while moments are waiting, every finished file written after the oldest of them is read once.
  // Such a file is taken to end when it was last written, so it started its own length before that.
  const swept = new Set()
  async function sweepFolder(vids) {
    const pend = []; for (const S of Object.values(SES)) for (const m of pendingOf(S)) pend.push([S, m]); if (!pend.length) return
    const first = Math.min(...pend.map(x => x[1].from)), have = allRecs(); let fresh = 0
    for (const v of vids) {
      const k = v.f + '|' + v.st.mtimeMs; if (swept.has(k) || v.st.mtimeMs < first || have.some(r => r.file === v.f && r.done)) continue; swept.add(k)
      const p = await probe(v.f); if (!p || !p.dur) continue
      const t0 = v.st.mtimeMs - p.dur * 1000, t1 = v.st.mtimeMs
      for (const S of new Set(pend.map(x => x[0]))) if (S.marks.some(m => m.to > t0 && m.from < t1)) { S.recs = S.recs || []; if (!S.recs.some(r => r.file === v.f)) { S.recs.push({ file: v.f, name: path.basename(v.f), t0, dur: p.dur, done: true }); fresh++ } }
    }
    if (!fresh) return
    saveSes(); const files = known()
    for (const S of new Set(pend.map(x => x[0]))) await extractMarks(files, pendingOf(S), 'folder', S)
  }
  const syncFold = () => { clearInterval(foldT); foldT = null; if (!held && C.on && C.src === 'folder') { foldT = setInterval(scanFolder, pollMs); if (foldT.unref) foldT.unref() } scanFolder() }
  async function clipFolder(label, sec, why, range, who) {
    lastWhy = ''
    if (FOLD.state !== 'recording' || !FOLD.file) { lastWhy = FOLD.msg || 'No recording is running in that folder.'; return null }
    const now = Date.now(), from = range ? range.from : now - sec * 1000, to = range ? Math.min(range.to, now) : now
    // the running file, and any earlier file of this LIVE that holds the start of the moment
    const c = covering(known().filter(r => r.file !== FOLD.file).concat({ file: FOLD.file, t0: FOLD.t0, dur: (now - FOLD.t0) / 1000 }), from, to)
    if (!c.parts.length) { lastWhy = 'That moment is not in the recording.'; return null }
    const f = newFile(label), okk = await cutParts(c.parts, f)
    if (!okk) { lastWhy = 'The recording could not be cut yet.'; return null }
    return finish(f, label, why, who, 'folder', { at: to, note: c.note })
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
  // Several files for one LIVE (the recorder was stopped and started, or the replay was downloaded in parts). Local
  // recordings each say when they ended, so each is placed by its own file time. Otherwise they are laid end to end in
  // order from the start of the LIVE. The creator can move any one of them, or all together.
  function layFiles(infos, S, o = {}) {
    if (infos.length === 1) { const g = guessStart(infos[0].st, infos[0].p, S, o); return [{ t0: g.t0, by: g.by }] }
    const ref = S.liveStart || S.since, end = Math.max(ref, ...S.marks.map(m => m.to)), own = o.starts && typeof o.starts === 'object' ? o.starts : {}
    const byFile = infos.map(i => i.st.mtimeMs - i.p.dur * 1000)
    const useFile = !o.fromLive && byFile.every(t => t > ref - 20 * 60000 && t < end + 20 * 60000)
    let at = ref
    return infos.map((i, k) => { const mine = Number(own[i.file]); const r = mine > 0 ? { t0: mine, by: 'you' } : useFile ? { t0: byFile[k], by: 'file' } : { t0: at, by: k ? 'order' : 'live' }; at = r.t0 + i.p.dur * 1000; return r })
  }
  async function readFiles(paths) {
    const out = []
    for (const file of paths) {
      let st; try { st = fs.statSync(file) } catch { return { ok: false, why: paths.length > 1 ? path.basename(file) + ' was not found.' : 'That file was not found.' } }
      if (!st.isFile() || !VID.test(file)) return { ok: false, why: 'Choose a video file (MP4, MOV, MKV, FLV or TS).' }
      const p = await probe(file); if (!p || !p.dur) return { ok: false, why: paths.length > 1 ? path.basename(file) + ' could not be read as a video.' : 'That file could not be read as a video.' }
      out.push({ file, st, p })
    }
    // in the order they were recorded: the time each was last written, then the name
    out.sort((a, b) => a.st.mtimeMs - b.st.mtimeMs || a.file.localeCompare(b.file, undefined, { numeric: true }))
    return { ok: true, infos: out }
  }
  const pathsOf = j => [...new Set((Array.isArray(j.paths) ? j.paths : [j.path]).map(p => String(p || '').trim()).filter(Boolean))].slice(0, 24)
  // what the chosen recordings are and where the remembered moments fall in them (for the alignment time line; cuts nothing)
  async function lookAt(paths, sidX, o = {}) {
    if (!paths.length) return { ok: false, why: 'That file was not found.' }
    const S = SES[sidX || sid]; if (!S) return { ok: false, why: 'That LIVE was not found.' }
    const R = await readFiles(paths); if (!R.ok) return R
    const lay = layFiles(R.infos, S, o), files = R.infos.map((i, k) => ({ path: i.file, name: path.basename(i.file), dur: i.p.dur, w: i.p.w, h: i.p.h, fps: i.p.fps, t0: lay[k].t0, by: lay[k].by })), f0 = files[0]
    return { ok: true, name: f0.name, dur: f0.dur, w: f0.w, h: f0.h, fps: f0.fps, t0: f0.t0, by: f0.by, files, liveStart: S.liveStart || S.since, marks: S.marks.map(m => ({ id: m.id, from: m.from, to: m.to, label: m.label, why: m.why, has: !!(m.clip && items.some(i => i.id === m.clip)) })) }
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
    const paths = Array.isArray(file) ? file : [file]; if (!paths.length || !paths[0]) return { ok: false, why: 'That file was not found.' }
    const R = await readFiles(paths); if (!R.ok) return R
    const S = SES[sidX || sid]; if (!S || !S.marks.length) return { ok: false, why: 'No moments were remembered for that LIVE.' }
    // when did each recording start? A local recording ends when the file was last written; a downloaded replay does
    // not, so it is taken to start when the LIVE started. The creator can nudge it either way.
    const lay = layFiles(R.infos, S, o), off = (Number(o.offset) || 0) * 1000
    const now = R.infos.map((i, k) => ({ file: i.file, t0: lay[k].t0 + off, dur: i.p.dur, w: i.p.w, h: i.p.h, fps: i.p.fps }))
    // The files become part of that LIVE's time line (shown in Session History). Files imported earlier for the same
    // LIVE stay on it, so the parts of one LIVE can be handed over one at a time, and a moment across two of them still
    // gets both parts. Handing a file over again (with a nudge) moves it.
    const mine = new Set(now.map(f => f.file))
    S.recs = (S.recs || []).filter(r => !(r.imp && mine.has(r.file))).concat(now.map(f => ({ file: f.file, name: path.basename(f.file), t0: f.t0, dur: f.dur, done: true, imp: true })))
    const files = now.concat(S.recs.filter(r => r.imp && !mine.has(r.file) && fs.existsSync(r.file)).map(r => ({ file: r.file, t0: r.t0, dur: r.dur })))
    // A clip from an earlier import is made again when these files hold its moment, or when it was cut from a file that
    // is being moved now; it is replaced, not doubled. Clips recorded live, and imported clips these files have nothing
    // to do with, are kept as they are.
    const kept = {}
    const redo = S.marks.filter(m => { const it = m.clip && items.find(i => i.id === m.clip); if (!it) return true; if (it.src !== 'import' || busy.has(it.id)) return false
      if (!(it.of || []).some(f => mine.has(f)) && covering(now, m.from, m.to).have < 1) return false
      if (it.fav || it.label !== m.label) kept[m.id] = { fav: !!it.fav, label: it.label }   // the creator's own star and name go to the new cut
      drop(it); m.clip = ''; return true })
    const r = await extractMarks(files, redo, 'import', S)
    for (const m of S.marks) { const k = kept[m.id], it = k && m.clip && items.find(i => i.id === m.clip); if (it) { it.fav = k.fav; it.label = k.label } }
    save()
    return { ok: r.made > 0, ...r, files: now.length, t0: now[0].t0, by: lay[0].by, why: r.made ? '' : r.why || 'None of the moments fall inside ' + (files.length > 1 ? 'those recordings' : 'that recording') + '. Try the timing nudge.' }
  }
  const slots = () => Math.ceil((Math.max(C.sec, 60) + (C.max || 300) + (C.pre || 15)) / segSec) + 3
  function clean() { for (const f of fs.readdirSync(RING)) try { fs.unlinkSync(path.join(RING, f)) } catch {} }
  // MOM-3: the playback recording used to get one try, at the moment the LIVE connected. A missing address, or a stream that was not
  // ready or dropped once, left the whole LIVE without clips, with nothing said. Now, for as long as the LIVE lasts, it asks TikTok's
  // room info for a fresh address and tries again, and the page is told what is happening.
  const PLAY = { state: 'off', msg: '', tries: 0, t: null, busy: false, size: -1, moved: 0 }
  const playWanted = () => !held && C.on && C.exp && C.src === 'tiktok' && canExp() && !!room
  const setPlay = (state, msg = '') => { if (PLAY.state === state && PLAY.msg === msg) return; PLAY.state = state; PLAY.msg = msg; send({ type: 'momentsState', on: state === 'recording', ...(msg ? { error: msg } : {}), source: { kind: 'tiktok', state, msg } }) }
  const playStop = () => { clearTimeout(PLAY.t); PLAY.t = null; PLAY.tries = 0; PLAY.size = -1; setPlay('off') }
  const playNext = ms => { clearTimeout(PLAY.t); PLAY.t = setTimeout(playCheck, ms); PLAY.t.unref?.() }
  const ringSize = () => { let n = 0; try { for (const f of fs.readdirSync(RING)) if (/^r\d+\.mkv$/.test(f)) { const st = fs.statSync(path.join(RING, f)); n += st.size + st.mtimeMs } } catch {} return n }
  async function playCheck() {
    if (PLAY.busy) return; if (!playWanted()) return playStop()
    const z = ringSize()
    if (proc && z !== PLAY.size) { PLAY.size = z; PLAY.moved = Date.now(); if (z > 0) { PLAY.tries = 0; setPlay('recording') } return playNext(playMs) }
    if (proc && Date.now() - PLAY.moved < playMs * 4) return playNext(playMs)   // connected, and the first pictures are on their way
    PLAY.busy = true
    try {
      stop(); PLAY.tries++
      setPlay('trying', !ffmpeg ? 'This computer cannot cut clips.' : 'Your LIVE is not being recorded right now. Trying again by itself. Your moments are remembered.')
      let info = PLAY.tries > 1 ? null : room; const mine = room
      if (!streamUrlOf(info)) { try { info = await fresh() } catch { info = null } }
      const u = streamUrlOf(info); if (u && room === mine && playWanted() && !proc) { start(u); PLAY.size = ringSize(); PLAY.moved = Date.now() }
    } finally { PLAY.busy = false }
    if (playWanted()) playNext(proc ? playMs : Math.min(30000, playMs * Math.min(6, PLAY.tries))); else playStop()
  }
  // input: a playback URL, or ffmpeg input arguments (tests)
  function start(inp, enc) {
    if (!ffmpeg || proc) return false
    input = inp; clean(); startedAt = Date.now()
    const args = ['-hide_banner', '-loglevel', 'error', ...(Array.isArray(inp) ? inp : ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', inp]),
      ...(enc || ['-c', 'copy']), '-f', 'segment', '-segment_time', String(segSec), '-segment_wrap', String(slots()), '-segment_format', 'matroska', '-reset_timestamps', '1', path.join(RING, 'r%03d.mkv')]
    const me = proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''; me.stderr.on('data', d => { err = (err + d).slice(-2000) })
    me.on('error', e => { err = String(e && e.message || 'The recorder could not start.') })
    me.on('close', () => { if (proc !== me) return; proc = null; if (PLAY.t) playNext(Math.min(1000, playMs)); else if (err) send({ type: 'momentsState', on: false, error: err.split('\n').filter(Boolean).pop() }) })
    if (Array.isArray(inp)) send({ type: 'momentsState', on: true }); return true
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
    if (C.src === 'tiktok' && !canExp()) return Promise.resolve(null)   // never cut from playback pieces without the permission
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
  // every video frame of a file as it is stored: when it is shown (seconds from the start) and a fingerprint of its bytes
  async function packets(f) {
    const o = await runOut(['-hide_banner', '-loglevel', 'error', '-i', f, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', '-']), tb = o.match(/#tb 0: (\d+)\/(\d+)/), q = tb ? +tb[1] / +tb[2] : .001, out = []
    for (const l of o.split('\n')) { if (!l || l[0] === '#') continue; const c = l.split(',').map(x => x.trim()); if (c.length >= 6) out.push({ t: +c[2] * q, k: c[4] + ':' + c[5] }) }
    return out.sort((x, y) => x.t - y.t)
  }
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
    const file = newFile(label); let okk = false, joins = null
    if (ps.length === 1) okk = (await run(['-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-' + Math.max(1, (end - from) / 1000).toFixed(2), '-i', ps[0].path, '-t', Math.max(1, (to - from) / 1000).toFixed(2), '-c', 'copy', '-movflags', '+faststart', path.join(DIR, file)])).code === 0
    else {
      // A moment longer than the replay buffer: each saved part gives the stretch since the part before it, then they are
      // joined. A cut without encoding can only start on a keyframe, so each stretch starts a little early; the stretch
      // before it is then ended on exactly the frame the next one starts with. That frame is found by its own bytes (two
      // saves of one replay buffer hold the very same frames where they overlap), so a join neither repeats nor drops a frame.
      // each later stretch starts a little before the save before it ended (OBS hands over a replay that ends a moment
      // before it was asked), never more than half of what two saves share
      const len = C.obsLen > 5 ? C.obsLen : 60, lead = Math.min(3, Math.min(12, len / 3) / 2)
      const segs = []; let a = from
      for (let i = 0; i < ps.length; i++) { const p = ps[i]; if (!fs.existsSync(p.path)) continue; const last = i === ps.length - 1, b = last ? to : p.at; if (b - a < 500) continue
        const t = path.join(RING, 'part-' + Date.now() + '-' + i + '.mkv'), r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-' + ((p.at - a) / 1000 + (segs.length ? lead : 0)).toFixed(2), '-i', p.path, ...(last ? ['-t', ((b - a) / 1000 + (segs.length ? lead : 0)).toFixed(2)] : []), '-c', 'copy', t])
        if (r.code === 0 && fs.existsSync(t)) segs.push({ t, p, a, b }); a = b }
      let loose = 0
      for (let k = 0; k < segs.length - 1; k++) {
        const cur = await packets(segs[k].t), nx = await packets(segs[k + 1].t), t2 = segs[k].t.replace(/\.mkv$/, 'x.mkv')
        let at = -1; if (nx.length > 1) for (let i = 1; i < cur.length - 1; i++) if (cur[i].k === nx[0].k && cur[i + 1].k === nx[1].k) { at = i; break }
        // found: end this stretch just before that frame. Not found (the saves did not overlap): fall back to the clock.
        const end = at > 0 ? cur[at].t - (cur[at].t - cur[at - 1].t) / 2 : (segs[k].b - segs[k].a) / 1000; if (at <= 0) loose++
        const r = await run(['-hide_banner', '-loglevel', 'error', '-y', '-i', segs[k].t, '-t', Math.max(.1, end).toFixed(3), '-c', 'copy', t2])
        if (r.code === 0 && fs.existsSync(t2)) { try { fs.unlinkSync(segs[k].t) } catch {} segs[k].t = t2 }
      }
      if (segs.length) okk = await join(segs.map(x => x.t), file)
      for (const x of segs) try { fs.unlinkSync(x.t) } catch {}
      joins = { n: Math.max(0, segs.length - 1), loose }
    }
    if (!okk) { try { fs.unlinkSync(path.join(DIR, file)) } catch {} lastWhy = 'The replay file could not be cut.'; return null }
    const it = await finish(file, label, why, who, 'obs', { at: to, sec: (to - from) / 1000 })
    if (it && joins) { const x = items.find(i => i.id === it.id); if (x) { x.joins = joins; if (joins.loose) x.note = 'This long moment was joined from ' + (joins.n + 1) + ' saves of the OBS replay buffer. ' + joins.loose + (joins.loose === 1 ? ' join' : ' joins') + ' could not be matched exactly, so up to a second may repeat or be missing there.'; save(); it.joins = joins; it.note = x.note || '' } }
    // say so when the start could not be kept (the buffer was shorter than the moment and no earlier part was saved)
    if (it && range && it.dur && it.dur < (to - from) / 1000 - 4) { const x = items.find(i => i.id === it.id); if (x) { x.note = 'The start is missing: the OBS replay buffer is shorter than this moment. Make it longer in OBS (Settings, Output, Replay Buffer).'; save(); it.note = x.note } }
    return it
  }
  const pub = i => ({ id: i.id, label: i.label, why: i.why, at: i.at, sec: i.sec, dur: i.dur || i.sec, w: i.w || 0, h: i.h || 0, fps: i.fps || 0, size: i.size, who: i.who || [], live: i.live || '', src: i.src || 'tiktok', fav: !!i.fav, late: !!i.late, note: i.note || '', rs: i.rs || '', trimOf: i.trimOf || '', trimmed: !!i.trimmed, card: !!i.card, joins: i.joins || null, busy: busy.has(i.id), draft: i.draft ? { dur: i.draft.dur, from: i.draft.from, to: i.draft.to, exact: !!i.draft.exact, url: '/mo/' + i.id + '.mp4?draft=' + encodeURIComponent(i.draft.file.slice(7, -4)) } : null, undo: !!i.undo, url: '/mo/' + i.id + '.mp4' })
  // automatic moments from LIVE events. A qualifying gift (a big gift, or a gift from this LIVE's MVP) opens a moment that
  // starts `pre` seconds before it; every further qualifying gift keeps it open until `post` seconds after the last one;
  // then it is saved as one clip with every supporter and gift in it.
  let began = 0, mvp = { id: '', c: 0 }, coins = {}, W = null, sid = String(Date.now()), people = {}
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
  // a battle that ends makes one moment, even if the same end is delivered again (a reconnect or a LobbiView replay)
  const seenB = new Set(), seenBattle = ev => { const id = String(ev.battleId || ''); if (!id) return false; if (seenB.has(id)) return true; seenB.add(id); if (seenB.size > 200) seenB.delete(seenB.values().next().value); return false }
  function onEvent(ev) {
    if (ev.type === 'liveReset') { if (W) { clearTimeout(W.t); closeWindow() } saveSes(); mvp = { id: '', c: 0 }; coins = {}; people = {}; sid = String(Date.now()); rsNow = String(ev.sid || ''); if (room && began) { ses().liveStart = began; saveSes() } return }   // a new LIVE is noticed just after it connects: its real start goes with it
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
    } else if (ev.type === 'battleEnd' && !ev.late && C.win && (ev.results || []).some(r => r.me && r.result === 'win') && !seenBattle(ev)) setTimeout(() => { const now = Date.now(), m = mark(now - C.sec * 1000, now, 'battle win', 'Battle win', []); if (active()) Promise.resolve(clip('Battle win', C.sec, 'battle win')).then(it => marked(m, it)).catch(() => {}) }, 4000)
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
  // A title card needs two things this computer may not have: an ffmpeg that can draw words, and a font file. Both are
  // looked for once. Without them the video is made without the card, and says so.
  let cardCan = null
  async function titleFont() {
    if (cardCan) return cardCan
    const list = fonts || [process.env.LL_FONT, '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf', '/Library/Fonts/Arial.ttf', '/System/Library/Fonts/Helvetica.ttc', 'C:\\Windows\\Fonts\\arialbd.ttf', 'C:\\Windows\\Fonts\\segoeuib.ttf', 'C:\\Windows\\Fonts\\arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf']
    const font = list.find(f => f && fs.existsSync(f)), draw = /\bdrawtext\b/.test(await runOut(['-hide_banner', '-filters']))
    return (cardCan = !draw ? { ok: false, why: 'No title card: this version of the video tool cannot draw words.' } : !font ? { ok: false, why: 'No title card: no font was found on this computer.' } : { ok: true, font })
  }
  const fesc = v => String(v).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, '')
  // every clip (and the card) brought to one picture size and frame rate and encoded once
  async function encodeJoin(its, file, card) {
    const W0 = (its[0].w || 1080) & ~1, H0 = (its[0].h || 1920) & ~1, FPS = its[0].fps || 30, args = ['-hide_banner', '-loglevel', 'error', '-y'], v = [], tmp = []
    let n = 0, fc = ''
    const fit = `scale=${W0}:${H0}:force_original_aspect_ratio=decrease,pad=${W0}:${H0}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p`
    const quiet = d => { args.push('-f', 'lavfi', '-t', d.toFixed(2), '-i', 'anullsrc=r=44100:cl=stereo'); return n++ }
    if (card) {
      const t1 = path.join(RING, 'card-' + Date.now() + '-1.txt'), t2 = path.join(RING, 'card-' + Date.now() + '-2.txt'); fs.writeFileSync(t1, card.title); fs.writeFileSync(t2, card.sub); tmp.push(t1, t2)
      args.push('-f', 'lavfi', '-t', '2.5', '-i', `color=c=0x1b1245:s=${W0}x${H0}:r=${FPS}`); const vi = n++, ai = quiet(2.5), fs1 = Math.round(Math.min(W0, H0) / 9), fs2 = Math.round(fs1 * .48)
      fc += `[${vi}:v]drawtext=fontfile='${fesc(card.font)}':textfile='${fesc(t1)}':fontcolor=0xf4d488:fontsize=${fs1}:x=(w-text_w)/2:y=(h-text_h)/2-${fs2},drawtext=fontfile='${fesc(card.font)}':textfile='${fesc(t2)}':fontcolor=0xe9e2ff:fontsize=${fs2}:x=(w-text_w)/2:y=(h/2)+${fs1},fade=t=in:st=0:d=0.4,fade=t=out:st=2.1:d=0.4,format=yuv420p[v${vi}];[${ai}:a]aformat=sample_rates=44100:channel_layouts=stereo[a${vi}];`; v.push(vi)
    }
    for (const i of its) {
      const f = path.join(DIR, i.file), p = (await probe(f)) || {}; args.push('-i', f); const vi = n++, ai = p.audio ? vi : quiet(p.dur || i.dur || i.sec || 1)
      fc += `[${vi}:v]${fit}[v${vi}];[${ai}:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo[a${vi}];`; v.push(vi)
    }
    fc += v.map(k => `[v${k}][a${k}]`).join('') + `concat=n=${v.length}:v=1:a=1[v][a]`
    const r = await run([...args, '-filter_complex', fc, '-map', '[v]', '-map', '[a]', ...ENC, '-movflags', '+faststart', path.join(DIR, file)])
    for (const t of tmp) try { fs.unlinkSync(t) } catch {}
    return r.code === 0
  }
  // One supporter's moments as one video, made when the creator asks. Until then nothing is copied: the clips are only
  // listed against the supporter. The clips are joined as they are when they share a picture size and frame rate and
  // there is no title card; otherwise the video is encoded once so everything fits together.
  async function compileX(supporter, live, o = {}) {
    const its = items.filter(i => (!live || i.live === live) && i.why !== 'mvp highlights' && (i.who || []).some(w => w.id === supporter)).sort((a, b) => a.at - b.at)
    if (!ffmpeg) return { ok: false, why: 'This computer cannot make videos.' }
    if (!its.length) { const wait = pendingOf(SES[live || sid]).filter(m => (m.who || []).some(w => w.id === supporter)).length; return { ok: false, nofootage: true, why: wait ? 'No footage of this supporter yet. ' + wait + (wait === 1 ? ' moment is' : ' moments are') + ' waiting for video: import the recording first.' : 'No footage of this supporter.' } }
    const release = hold(its.map(i => i.id)); working++
    try {
      const name = (its[0].who.find(w => w.id === supporter) || {}).name || 'Supporter', file = newFile(name + ' highlights')
      let card = null, cardWhy = ''
      if (o.title) { const f = await titleFont(); if (f.ok) card = { font: f.font, title: String(o.titleText || name).replace(/[\r\n]/g, ' ').slice(0, 40), sub: String(o.sub || 'Highlights').replace(/[\r\n]/g, ' ').slice(0, 60) }; else cardWhy = f.why }
      const same = its.every(i => i.w === its[0].w && i.h === its[0].h && i.fps === its[0].fps)
      let okk = false
      if (same && !card) okk = await join(its.map(i => path.join(DIR, i.file)), file)
      if (!okk) okk = await encodeJoin(its, file, card)
      if (!okk && card) { card = null; cardWhy = 'The title card could not be drawn, so the video was made without it.'; okk = (same && await join(its.map(i => path.join(DIR, i.file)), file)) || await encodeJoin(its, file, null) }
      if (!okk) { try { fs.unlinkSync(path.join(DIR, file)) } catch {} return { ok: false, why: 'The video could not be made.' } }
      const it = await finish(file, name + ' highlights', 'mvp highlights', [{ id: supporter, name, coins: 0, gifts: [] }], 'made', { live: live || '', sec: its.reduce((a, i) => a + i.sec, 0), parts: its.map(i => i.id), card: !!card })
      return it ? { ok: true, item: it, clips: its.length, card: !!card, cardWhy } : { ok: false, why: 'The video could not be made.' }
    } finally { release(); working-- }
  }
  const compile = (supporter, live, o) => compileX(supporter, live, o).then(r => r.ok ? r.item : null)
  // Trimming a clip. "Save as new clip" makes a second clip and leaves the first alone. "Replace" first makes the shorter
  // cut as a draft beside the original, so it can be watched; only the creator's confirmation swaps it in, and the
  // original is then kept out of sight so the swap can be undone until space is freed.
  async function trim(id, a, b, o = {}) {
    const it = items.find(i => i.id === id); if (!it) return { ok: false, why: 'That clip was not found.' }
    if (!ffmpeg) return { ok: false, why: 'This computer cannot cut clips.' }
    const d = it.dur || it.sec || 0; a = Math.max(0, +a || 0); b = Math.min(d || 1e6, +b > 0 ? +b : d)
    if (!(b - a >= .5)) return { ok: false, why: 'Pick a start and an end at least half a second apart.' }
    const src = path.join(DIR, it.file), release = hold([id])
    try {
      if (o.replace) {
        const df = '.draft-' + Date.now().toString(36) + (++fileN) + '.mp4'
        if (!await cut(src, a, b - a, df, o.exact)) { try { fs.unlinkSync(path.join(DIR, df)) } catch {} return { ok: false, why: 'The clip could not be cut.' } }
        if (it.draft) try { fs.unlinkSync(path.join(DIR, it.draft.file)) } catch {}
        const p = (await probe(path.join(DIR, df))) || {}; it.draft = { file: df, dur: +(p.dur || b - a).toFixed(1), from: a, to: b, exact: !!o.exact }; save()
        return { ok: true, item: pub(it), draft: pub(it).draft }
      }
      const f = newFile(it.label + ' trim', it.at)
      if (!await cut(src, a, b - a, f, o.exact)) { try { fs.unlinkSync(path.join(DIR, f)) } catch {} return { ok: false, why: 'The clip could not be cut.' } }
      const n = await finish(f, (it.label + ' trimmed').slice(0, 40), it.why, it.who, it.src, { at: it.at, live: it.live, trimOf: it.id, late: it.late, note: it.note })
      return n ? { ok: true, item: n } : { ok: false, why: 'The clip could not be cut.' }
    } finally { release() }
  }
  async function trimDone(id, how) {
    const it = items.find(i => i.id === id); if (!it) return { ok: false, why: 'That clip was not found.' }
    const cur = path.join(DIR, it.file)
    if (how === 'cancel') { if (it.draft) { try { fs.unlinkSync(path.join(DIR, it.draft.file)) } catch {} delete it.draft; save() } return { ok: true, item: pub(it) } }
    if (busy.has(id)) return { ok: false, why: 'That clip is being used right now. Try again in a moment.' }
    if (how === 'confirm') {
      if (!it.draft || !fs.existsSync(path.join(DIR, it.draft.file))) return { ok: false, why: 'There is no trimmed version waiting.' }
      try { fs.mkdirSync(UNDO, { recursive: true }) } catch {}
      if (it.undo) try { fs.unlinkSync(path.join(UNDO, it.undo.file)) } catch {}
      const uf = Date.now().toString(36) + '-' + it.file
      try { fs.renameSync(cur, path.join(UNDO, uf)); fs.renameSync(path.join(DIR, it.draft.file), cur) } catch { return { ok: false, why: 'The files could not be swapped.' } }
      it.undo = { file: uf, dur: it.dur, sec: it.sec, size: it.size, w: it.w, h: it.h, fps: it.fps }; delete it.draft
    } else if (how === 'undo') {
      if (!it.undo || !fs.existsSync(path.join(UNDO, it.undo.file))) return { ok: false, why: 'The original is no longer kept.' }
      try { fs.unlinkSync(cur) } catch {}
      try { fs.renameSync(path.join(UNDO, it.undo.file), cur) } catch { return { ok: false, why: 'The original could not be put back.' } }
      delete it.undo
    } else return { ok: false, why: 'unknown' }
    const p = (await probe(cur)) || {}; it.dur = p.dur ? +p.dur.toFixed(1) : it.dur; it.sec = Math.round(p.dur || it.sec); it.w = p.w || it.w; it.h = p.h || it.h; it.fps = p.fps || it.fps; it.size = sizeOf(cur); it.trimmed = how === 'confirm'
    save(); return { ok: true, item: pub(it) }
  }
  // copy the chosen clips into a folder the creator picks, under their own names
  function exportTo(ids, dir) {
    try { if (!fs.statSync(dir).isDirectory()) throw 0 } catch { return { ok: false, why: 'That folder was not found.' } }
    let n = 0
    for (const id of ids) { const it = items.find(i => i.id === id); if (!it) continue; let name = safeName(it.label) + '.mp4', k = 1; while (fs.existsSync(path.join(dir, name))) name = safeName(it.label) + ' ' + (++k) + '.mp4'; try { fs.copyFileSync(path.join(DIR, it.file), path.join(dir, name)); n++ } catch {} }
    return { ok: n > 0, n, folder: dir, why: n ? '' : 'Nothing could be copied there.' }
  }
  function serve(id, req, res, draft, cors) {
    const it = items.find(i => i.id === id); if (!it || (draft && !it.draft)) { res.writeHead(404); return res.end() }
    const f = path.join(DIR, draft ? it.draft.file : it.file); let st; try { st = fs.statSync(f) } catch { res.writeHead(404); return res.end() }
    const h = { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': (cors && cors['Access-Control-Allow-Origin']) || 'https://livelobbi.com', 'Vary': 'Origin', 'Access-Control-Allow-Private-Network': 'true', 'X-Content-Type-Options': 'nosniff' }
    const m = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/)
    if (m) { const a = m[1] ? +m[1] : 0, b = m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1; res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Content-Length': b - a + 1 }); return fs.createReadStream(f, { start: a, end: b }).pipe(res) }
    res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(f).pipe(res)
  }
  // GET /api/moments, POST /api/moments/clip {label, sec}, POST /api/moments/config {...}, POST /api/moments/delete {id}, GET /mo/<id>.mp4
  // No video is running to cut from right now, but this source cuts afterwards: the moment is remembered instead of lost.
  // The same for the button, a hotkey, a shared action and a voice command (press()).
  const later = () => !active() && C.on && (C.src === 'import' || (C.src === 'folder' && FOLD.state === 'later'))
  const remember = (sec, label) => { const now = Date.now(); mark(now - sec * 1000, now, 'button', label, []) }
  function press(label = 'Moment') { if (later()) { remember(C.sec, label); return true } clip(label); return active() }
  function route(url, req, res, cors) {
    const p = url.pathname
    const m = p.match(/^\/mo\/([A-Za-z0-9_-]{8,400})\.mp4$/); if (m) { serve(m[1], req, res, url.searchParams.has('draft'), cors); return true }
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (p === '/api/moments' && req.method === 'GET') { json({ cfg: C, recording: active(), can: !!ffmpeg, obs: { ...OBS.info(), ...OBS.state() }, source: C.src === 'folder' ? { kind: 'folder', state: FOLD.state, msg: FOLD.msg, file: FOLD.file ? path.basename(FOLD.file) : '' } : C.src === 'tiktok' ? { kind: 'tiktok', state: PLAY.state, msg: PLAY.msg } : { kind: C.src }, canPick: !!(desk() && desk().pickRecording), working, lastClipAt: items[0] ? items[0].at : 0, storage: storage(), canCard: cardCan ? cardCan.ok : null, sessions: Object.values(SES).filter(S => S.marks.length || S.sid === sid || items.some(i => i.live === S.sid)).sort((a, b) => b.since - a.since).slice(0, 15).map(S => ({ sid: S.sid, rs: S.rs || '', since: S.liveStart || S.since, recs: (S.recs || []).map(r => ({ name: r.name, t0: r.t0, dur: r.dur, done: !!r.done, imp: !!r.imp })), spans: S.marks.map(m => ({ from: m.from, to: m.to, label: m.label, has: !!(m.clip && items.some(i => i.id === m.clip)) })), marks: S.marks.length, pending: pendingOf(S).length, clips: items.filter(i => i.live === S.sid).length, top: (S.sid === sid && Object.keys(coins).length ? topNow() : S.top || []).slice(0, 3).map(t => ({ name: t.name, coins: t.coins })) })), pending: pendingOf(SES[url.searchParams.get('live') || sid]).map(m => ({ id: m.id, from: m.from, to: m.to, why: m.why, label: m.label, who: (m.who || []).map(w => ({ id: w.id, name: w.name, coins: w.coins })) })), folder: DIR, live: sid, open: W ? { from: W.from, to: W.to, who: Object.values(W.who) } : null, mvps: mvps(url.searchParams.get('live') || sid), items: items.map(pub) }); return true }
    if (!p.startsWith('/api/moments/') || req.method !== 'POST') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 60000) req.destroy() })
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      if (p === '/api/moments/clip') { const sec = Math.max(5, Math.min(120, +j.sec || C.sec))
        if (later()) { remember(sec, j.label || 'Moment'); return json({ ok: true, pending: true, why: C.src === 'import' ? 'Remembered. Import your recording after the LIVE to get the clip.' : 'Remembered. The clip is cut when the recording stops.' }) }
        const it = await clip(j.label || 'Moment', sec, 'button'); return json({ ok: !!it, item: it, why: it ? '' : lastWhy || (proc ? 'Not enough recorded yet. Try again in a few seconds.' : obsWanted() ? (OBS.state().msg || 'OBS is not ready yet.') : 'Moments is off or you are not LIVE.') }) }
      if (p === '/api/moments/mvp') return json(await compileX(String(j.id || ''), j.live ? String(j.live) : '', { title: !!j.title, titleText: j.titleText, sub: j.sub }))
      if (p === '/api/moments/trim') return json(await trim(String(j.id || ''), j.from, j.to, { exact: !!j.exact, replace: !!j.replace }))
      if (p === '/api/moments/trim/confirm' || p === '/api/moments/trim/cancel' || p === '/api/moments/trim/undo') return json(await trimDone(String(j.id || ''), p.split('/').pop()))
      if (p === '/api/moments/storage/plan') return json({ ok: true, ...plan(Math.max(0, +j.mb || 0) * 1048576) })
      if (p === '/api/moments/storage/free') return json(free((Array.isArray(j.ids) ? j.ids : []).map(String).slice(0, 5000), !!j.undo))
      if (p === '/api/moments/export') {   // the app's folder chooser, or a folder path typed in a browser
        const ids = (Array.isArray(j.ids) ? j.ids : []).map(String).slice(0, 500); let dir = typeof j.to === 'string' ? j.to.trim() : ''
        if (!dir) { const d = desk(); try { if (d && d.pickFolder) dir = (await d.pickFolder()) || '' } catch {} if (!dir) return json({ ok: false, pick: true, why: 'Choose the folder to copy them to.' }) }
        return json(exportTo(ids, dir))
      }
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
        if ('keep' in j) C.keep = Math.max(0, Math.min(5000, Math.round(+j.keep || 0)))   // how many clips that are not favourites; 0 is no limit
        if ('maxMb' in j) C.maxMb = Math.max(0, Math.min(2000000, Math.round(+j.maxMb || 0)))   // megabytes for everything; 0 is no limit
        for (const k of ['mvp', 'win']) if (k in j) C[k] = !!j[k]
        save(); if (!C.on || C.src !== 'tiktok') stop(); if (playWanted() ? !PLAY.t : PLAY.t) playCheck(); syncObs(); syncFold(); return json({ ok: true, cfg: C, obs: { ...OBS.info(), ...OBS.state() }, storage: storage() })
      }
      if (p === '/api/moments/obs') {   // the creator's own buttons: try again, or turn the replay buffer on in OBS
        if (j.do === 'retry') { OBS.retry(); return json({ ok: true }) }
        if (j.do === 'startBuffer') { try { await OBS.startBuffer(); return json({ ok: true }) } catch (e) { return json({ ok: false, why: String(e.message || e).slice(0, 120) }) } }
        return json({ error: 'unknown' }, 404)
      }
      if (p === '/api/moments/import') return json(await importFile(pathsOf(j), j.live ? String(j.live) : '', { offset: j.offset, start: j.start, starts: j.starts, fromLive: !!j.fromLive }))
      if (p === '/api/moments/look') return json(await lookAt(pathsOf(j), j.live ? String(j.live) : '', { starts: j.starts, fromLive: !!j.fromLive }))
      if (p === '/api/moments/detect') return json({ ok: true, folders: detectFolders() })
      if (p === '/api/moments/pick') {   // the app's own file or folder chooser; in a browser the path is typed instead
        const d = desk(); try { if (j.what === 'folder' && d && d.pickFolder) return json({ ok: true, path: (await d.pickFolder()) || '' }); if (j.what === 'files' && d && d.pickRecordings) { const ps = (await d.pickRecordings()) || []; return json({ ok: true, paths: ps, path: ps[0] || '' }) } if (d && d.pickRecording) { const one = (await d.pickRecording()) || ''; return json({ ok: true, path: one, paths: one ? [one] : [] }) } } catch {}
        return json({ ok: false, why: 'Type or paste the path here.' })
      }
      if (p === '/api/moments/rename') { const it = items.find(x => x.id === j.id); if (it && typeof j.label === 'string' && j.label.trim()) { it.label = j.label.trim().slice(0, 60); save() } return json({ ok: !!it, item: it ? pub(it) : null }) }
      if (p === '/api/moments/fav') { const it = items.find(x => x.id === j.id); if (it) { it.fav = !!j.on; save() } return json({ ok: !!it }) }
      if (p === '/api/moments/reveal') { const it = items.find(x => x.id === j.id), d = desk(); const f = it ? path.join(DIR, it.file) : DIR; try { if (d && d.reveal) { d.reveal(f); return json({ ok: true }) } } catch {} return json({ ok: false, path: f }) }
      if (p === '/api/moments/forget') { const S = SES[j.live || sid]; if (S) { S.marks = S.marks.filter(m => m.id !== j.id); saveSes() } return json({ ok: !!S }) }
      if (p === '/api/moments/delete') {
        // one clip: the creator's own press deletes it (a clip that a video is being made from waits until that is done).
        // several at once: favourites are left alone, so a wide selection can never take them along.
        if (Array.isArray(j.ids)) { let n = 0, kept = 0; for (const id of j.ids.map(String).slice(0, 5000)) { const i = items.find(x => x.id === id); if (!i) continue; if (prot(i)) { kept++; continue } drop(i); n++ } save(); return json({ ok: true, deleted: n, kept, storage: storage() }) }
        const i = items.find(x => x.id === j.id); if (i && busy.has(i.id)) return json({ ok: false, why: 'A video is being made from this clip. Try again when it is done.' })
        if (i) { drop(i); save() } return json({ ok: !!i })
      }
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  // called by the Bridge when the room connects (with TikTok's room info) and when the LIVE ends
  function live(roomInfo) { room = roomInfo || room; syncObs(); syncFold(); try { const ct = Number((roomInfo?.data || roomInfo || {}).create_time || 0); const S = ses(); if (!S.rs) S.rs = rsNow || String(liveSid() || ''); began = ct > 1e9 ? ct * 1000 : 0; if (!S.liveStart) { S.liveStart = began || Date.now(); saveSes() } } catch {} if (held || !C.on || !C.exp || C.src !== 'tiktok' || !canExp()) return false;   // the playback recording is experimental: only with that feature
    room = room || {}; PLAY.tries = 0; PLAY.size = -1; PLAY.moved = 0; stop(); playCheck(); return true }
  syncObs(); syncFold()
  // stop every kind of recording and watching at once (used when the account loses access); resume puts back what the settings ask for
  const suspend = () => { held = true; if (W) { clearTimeout(W.t); clearTimeout(W.pt); W = null } stop(); try { clean() } catch {} syncObs(); syncFold(); saveSes() }
  // The experimental playback recording's own permission ended: the recording stops, and the unsaved pieces it had buffered
  // are deleted at once, so nothing more can be cut from them (saved clips stay; they are the creator's). The source
  // setting falls back only when LiveLobbi itself says no (refused true). When it only cannot be asked (offline, a restart
  // before the first answer), the creator's choice is kept and the recording comes back with the permission.
  const capOff = (refused = true) => { const was = C.src === 'tiktok', running = !!proc; stop(); try { clean() } catch {} if (was && refused) { C.src = 'obs'; C.exp = false; save(); send({ type: 'momentsState', on: false, error: 'The experimental playback recording is off for this account. Pick another source.' }) } else if (was && running) send({ type: 'momentsState', on: false, error: 'Playback recording is paused until LiveLobbi can confirm your access. Your source is kept.' }); return was }
  const capOn = () => { if (room && !proc) live(room) }   // permission is back during the same LIVE
  const ended = () => { room = null; began = 0; stop(); playStop() }
  const resume = () => { if (!held) return; held = false; syncObs(); syncFold(); if (playWanted() && !PLAY.t) playCheck() }
  // the clip settings Guided Setup may set (never on/off, the source or the folder: those need the creator's own OBS and folder)
  const clipCfg = () => ({ pre: C.pre, post: C.post, sec: C.sec, mvp: !!C.mvp, win: !!C.win })
  function clipSet(j) { for (const k of ['pre', 'post']) if (k in j) C[k] = Math.max(5, Math.min(60, +j[k] || 15)); if ('sec' in j) C.sec = Math.max(10, Math.min(120, +j.sec || 30)); for (const k of ['mvp', 'win']) if (k in j) C[k] = !!j[k]; save(); return clipCfg() }
  return { clipCfg, clipSet, suspend, resume, capOff, capOn, ended, held: () => held, working: () => !held && !!C.on, press, route, onEvent, live, start, stop, clip, mvps, compile, compileX, trim, trimDone, storage, plan, free, covering, obs: OBS, syncObs, importFile, scanFolder, sessions: () => SES, fold: () => FOLD, close: () => { clearTimeout(PLAY.t); PLAY.t = null; stop(); OBS.stop(); clearInterval(foldT); saveSes() }, recording: () => active(), cfg: () => C, list: () => items.map(pub) }
}
