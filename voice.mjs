// LobbiVoice: hands-free commands in the creator's own voice.
// The microphone the creator picked is read by a small hidden page of the Bridge (never the desktop sound, never the
// stream), sent here, and handed to the engine (voice-engine.cjs, its own process). The engine only ever looks for the
// creator's own command phrases. When it hears one, this file decides whether it may run:
//   listening on, not paused or muted -> push to talk held (if that mode) -> the command is switched on ->
//   it was said by an enrolled voice (when voice check is on) -> not inside its cooldown -> run through the shared actions.
// Every decision lands in a short diagnostics list (what was heard, whose voice, accepted or not and why). Nothing else
// that is said is written down, no audio is stored, and voice prints stay in a file on this computer.
// A voice check is a strong filter, not a lock: it can be wrong, so actions marked sensitive never run from voice at all.
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { fork } from 'child_process'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// inside the installed app the engine, its model and the native library sit next to the app archive, as real files
const REAL = /app\.asar(?!\.unpacked)/.test(HERE) ? HERE.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked') : HERE
// the speaker model is fetched once, the first time LobbiVoice is switched on (the keyword model ships inside the app)
export const SPK = { file: '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx', bytes: 29596979, sha256: '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx' }
const MODES = ['natural', 'wake', 'ptt']
const clamp = (v, a, b, d) => { v = +v; return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d }
const txt = (v, n) => String(v ?? '').replace(/[<>"\\\u0000-\u001f]/g, '').trim().slice(0, n)
// what a phrase sounds like: capital letters and apostrophes, numbers as words (the engine does the same)
const NUM = ['ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE']
export const say = p => String(p || '').toUpperCase().replace(/\bX\s?(\d+)\b/g, 'TIMES $1').replace(/\d+/g, d => NUM[+d] || d.split('').map(c => NUM[+c]).join(' ')).replace(/[’`]/g, "'").replace(/[^A-Z' ]+/g, ' ').replace(/\s+/g, ' ').trim()
// flexible matching: the same command also answers to the small ways people really say it
const FILL = new Set(['PLEASE', 'NOW', 'OKAY', 'OK', 'JUST', 'THE', 'A', 'AN', 'MY', 'OUR'])
const SWAP = [[/\bWE HAVE\b/, "WE'VE GOT"], [/\bWE HAVE\b/, 'WE GOT'], [/\bWE'VE GOT\b/, 'WE HAVE'], [/\bLET'S\b/, 'LET US'], [/\bIT IS\b/, "IT'S"], [/\bIT'S\b/, 'IT IS'], [/\bEVERYTHING\b/, 'IT ALL']]
export function variants(phrase, flexible) {
  const base = say(phrase), out = new Set(base ? [base] : [])
  if (flexible && base) {
    const lean = base.split(' ').filter(w => !FILL.has(w)).join(' '); if (lean.split(' ').length >= 2) out.add(lean)
    for (const [re, to] of SWAP) if (re.test(base)) out.add(base.replace(re, to))
  }
  return [...out].slice(0, 6)
}
export const cosine = (a, b) => { if (!a || !b || a.length !== b.length) return 0; let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i] } return x && y ? d / Math.sqrt(x * y) : 0 }

const STARTER = [
  { name: 'Doubles', phrases: ['we have doubles'], action: { id: 'es.flash', args: { text: 'x2', style: 'power', sec: 4 } } },
  { name: 'Triples', phrases: ['we have triples'], action: { id: 'es.flash', args: { text: 'x3', style: 'power', sec: 4 } } },
  { name: "Let's go", phrases: ["let's go"], action: { id: 'es.flash', args: { text: "LET'S GO", style: 'celebrate', sec: 3 } }, on: false },
  { name: 'Hide everything', phrases: ['hide everything'], action: { id: 'es.hideall', args: { on: true } } },
  { name: 'Bring it back', phrases: ['bring it back'], action: { id: 'es.hideall', args: { on: false } } }
]

export function makeVoice({ allowed = () => true, HOME, act, send = () => {}, sync = null, kwsDir = path.join(REAL, 'voice-kws-en'), modelsDir = '', engine = path.join(REAL, 'voice-engine.cjs'), now = () => Date.now(), desk = null, fetchImpl = globalThis.fetch }) {
  const DIR = path.join(HOME, 'voice'), F = path.join(DIR, 'config.json'), SF = path.join(DIR, 'speakers.json'), MD = modelsDir || path.join(DIR, 'models')
  try { fs.mkdirSync(DIR, { recursive: true }); fs.mkdirSync(MD, { recursive: true }) } catch {}
  const KEY = 'llvoice_local:data'
  // ---- settings and commands (kept on this computer, with versions and restore points through LobbiSync) ----
  let C = { v: 1, on: false, mic: '', micName: '', mode: 'natural', wake: 'hey lobby', verify: true, strict: 0.45, sens: 0.6, commands: [], seeded: false }
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
  const fromSync = sync && sync.get(KEY), disk = read(F)
  const newest = [fromSync && { v: fromSync.v, at: fromSync.at }, disk && { v: disk, at: disk.at || 0 }].filter(Boolean).sort((a, b) => (b.at || 0) - (a.at || 0))[0]
  if (newest && newest.v && typeof newest.v === 'object') C = Object.assign(C, newest.v)
  let SP = read(SF) || { speakers: [] }
  if (!Array.isArray(SP.speakers)) SP = { speakers: [] }
  const cmdClean = (c, old = {}) => {
    const o = Object.assign({ id: 'c' + crypto.randomBytes(4).toString('hex'), name: 'Command', phrases: [], match: 'exact', who: 'me', action: { id: '', args: {} }, cooldown: 3, priority: 5, on: true, group: '', fav: false }, old)
    if ('name' in c) o.name = txt(c.name, 40) || 'Command'
    if ('phrases' in c) o.phrases = (Array.isArray(c.phrases) ? c.phrases : [c.phrases]).map(p => txt(p, 60)).filter(p => say(p).split(' ').filter(Boolean).length >= 2 || say(p).length >= 6).slice(0, 5)
    if ('match' in c) o.match = c.match === 'flexible' ? 'flexible' : 'exact'
    if ('who' in c) o.who = c.who === 'any' ? 'any' : Array.isArray(c.who) ? c.who.map(x => txt(x, 20)).slice(0, 6) : 'me'
    if (c.action && typeof c.action === 'object') { const id = txt(c.action.id, 40); o.action = { id, args: c.action.args && typeof c.action.args === 'object' ? JSON.parse(JSON.stringify(c.action.args).slice(0, 2000)) : {} } }
    if ('cooldown' in c) o.cooldown = clamp(c.cooldown, 0, 600, 3)
    if ('priority' in c) o.priority = clamp(c.priority, 1, 9, 5)
    if ('on' in c) o.on = !!c.on
    if ('group' in c) o.group = txt(c.group, 30)
    if ('fav' in c) o.fav = !!c.fav
    return o
  }
  C.commands = (Array.isArray(C.commands) ? C.commands : []).map(c => cmdClean(c, c)).slice(0, 60)
  if (!C.seeded) { C.commands = STARTER.map(c => cmdClean(c)).concat(C.commands); C.seeded = true }
  let saveT = null
  const save = () => { C.at = now(); clearTimeout(saveT); saveT = setTimeout(() => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify(C)); fs.renameSync(F + '.tmp', F) } catch {} if (sync) try { sync.put(KEY, C, C.at) } catch {} }, 200) }
  const saveSpeakers = () => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(SF + '.tmp', JSON.stringify(SP), { mode: 0o600 }); fs.renameSync(SF + '.tmp', SF) } catch {} }

  // ---- state ----
  let child = null, ready = false, hasSpk = false, err = '', bad = [], paused = false, muted = false, pttUntil = 0, holdUntil = 0, ear = null, devices = [], level = 0, lastPcm = 0, practice = false
  let dl = { state: fs.existsSync(path.join(MD, SPK.file)) ? 'ready' : 'none', got: 0, why: '' }
  const diag = [], last = new Map(); let lastRun = 0, enrollFor = null, enrollCb = null
  const note = e => { e.at = now(); diag.unshift(e); diag.length = Math.min(diag.length, 60); send({ type: 'llvoice', ev: e, status: status() }); return e }
  const status = () => ({ on: !!C.on, listening: !!(C.on && ready && ear && now() - lastPcm < 3000 && !muted), engine: ready ? 'ready' : err ? 'error' : child ? 'starting' : 'off', error: err, mic: !!ear, micName: C.micName || '', level, paused, muted, practice, ptt: now() < pttUntil, speakerModel: dl.state, enrolled: SP.speakers.length, mode: C.mode })
  const pub = () => ({ status: status(), config: { on: C.on, mic: C.mic, micName: C.micName, mode: C.mode, wake: C.wake, verify: C.verify, strict: C.strict, sens: C.sens }, commands: C.commands, speakers: SP.speakers.map(s => ({ id: s.id, name: s.name, at: s.at, samples: s.n || 1 })), devices, download: dl, unusable: bad, diag: diag.slice(0, 40), actions: act ? act.list().filter(a => !a.sensitive) : [] })

  // ---- the engine process ----
  const labelOf = new Map()
  const pongs = new Map(); let pongN = 0
  // resolves once the engine has worked through everything sent so far (used by tests and by Practice)
  const flush = () => new Promise(ok => { if (!child) return ok(); const id = ++pongN; pongs.set(id, ok); try { child.send({ t: 'ping', id }) } catch { ok() } })
  function keywords() {
    labelOf.clear(); const items = [], seen = new Set()
    const wake = C.mode === 'wake' ? say(C.wake) : ''
    // sensitivity 0..1: higher answers more easily (lower threshold, a little more boost)
    const thr = +(0.30 - 0.22 * C.sens).toFixed(2), boost = +(1.2 + 1.6 * C.sens).toFixed(2)
    for (const c of C.commands) { if (!c.on) continue
      let i = 0
      for (const p of c.phrases) for (const v of variants(p, c.match === 'flexible')) {
        const phrase = wake ? wake + ' ' + v : v; if (seen.has(phrase)) continue; seen.add(phrase)
        const label = c.id + '_' + (i++); labelOf.set(label, { cmd: c.id, phrase: v })
        items.push({ label, phrase, thr: c.match === 'flexible' ? Math.max(0.08, thr - 0.04) : thr, boost })
      }
    }
    return items
  }
  function start() {
    if (child || !C.on || !allowed()) return   // not this account's feature: the engine never starts
    err = ''; ready = false
    try {
      // the native library sits in its own folder per system; point the loader at it as well, for systems that need telling
      const lib = path.join(REAL, 'node_modules', 'sherpa-onnx-' + (process.platform === 'win32' ? 'win' : process.platform) + '-' + process.arch), env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
      if (process.platform === 'win32') env.PATH = lib + path.delimiter + (env.PATH || env.Path || ''); else if (process.platform === 'darwin') env.DYLD_LIBRARY_PATH = lib + (env.DYLD_LIBRARY_PATH ? ':' + env.DYLD_LIBRARY_PATH : ''); else env.LD_LIBRARY_PATH = lib + (env.LD_LIBRARY_PATH ? ':' + env.LD_LIBRARY_PATH : '')
      child = fork(engine, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env })
    } catch (e) { err = 'The voice engine could not start'; child = null; return }
    const me = child
    me.on('message', m => { if (me === child) onEngine(m) })
    me.on('exit', code => { if (me !== child) return; child = null; ready = false; if (C.on && code) { err = err || 'The voice engine stopped'; send({ type: 'llvoice', status: status() }); setTimeout(() => { if (C.on && !child) start() }, 5000).unref?.() } })
    me.on('error', () => {})
    const spk = path.join(MD, SPK.file)
    me.send({ t: 'init', kws: kwsDir, spk: fs.existsSync(spk) ? spk : '' })
  }
  function stop() { const c = child; child = null; ready = false; level = 0; if (c) { try { c.send({ t: 'stop' }) } catch {} setTimeout(() => { try { c.kill() } catch {} }, 800).unref?.() } }
  const push = () => { if (child && ready) try { child.send({ t: 'kw', items: keywords() }) } catch {} }
  function onEngine(m) {
    if (m.t === 'ready') { ready = true; hasSpk = !!m.spk; push(); send({ type: 'llvoice', status: status() }) }
    else if (m.t === 'kwset') { bad = m.bad || [] }
    else if (m.t === 'level') { level = +m.v || 0; lastPcm = now() }
    else if (m.t === 'hit') heard(labelOf.get(m.label), m.emb, m.secs, { lag: m.lag })
    else if (m.t === 'enrolled') { const cb = enrollCb; enrollCb = null; cb && cb(m) }
    else if (m.t === 'pong') { const f = pongs.get(m.id); pongs.delete(m.id); f && f() }
    else if (m.t === 'err') { err = String(m.msg || '').slice(0, 160); note({ kind: 'engine', ok: false, why: 'engine: ' + err }) }
  }
  const voiceOf = emb => { let best = { id: '', name: '', score: 0 }; if (emb) for (const s of SP.speakers) { const sc = cosine(emb, s.emb); if (sc > best.score) best = { id: s.id, name: s.name, score: sc } } return best }
  // a command phrase was heard: decide, run, and say why
  function heard(hit, emb, secs, opt = {}) {
    if (!hit) return null
    const c = C.commands.find(x => x.id === hit.cmd); if (!c) return null
    const t = now(), who = voiceOf(emb ? Array.from(emb) : null), score = +who.score.toFixed(2)
    const e = { kind: 'command', cmd: c.id, name: c.name, phrase: hit.phrase.toLowerCase(), speaker: who.name || '', score, secs: +secs || 0, lag: +opt.lag || 0, verified: null, ok: false, why: '', cooldown: 0, practice: !!(practice || opt.practice) }
    const no = why => note(Object.assign(e, { ok: false, why }))
    if (muted) return no('LobbiVoice is muted')
    if (paused) return no('listening is paused')
    if (t < holdUntil && !opt.test) return no('ignored while LiveLobbi was speaking')
    if (C.mode === 'ptt' && t > pttUntil && !opt.test) return no('push to talk was not held')
    if (!c.on) return no('this command is switched off')
    if (C.verify && c.who !== 'any' && !opt.test) {
      if (!SP.speakers.length) return no('no voice is enrolled yet')
      if (!emb) return no(hasSpk ? 'too short to check whose voice it was' : 'the voice check is still getting ready')
      const allowed = c.who === 'me' ? SP.speakers.filter(s => s.me !== false) : SP.speakers.filter(s => c.who.includes(s.id))
      let best = 0, bn = ''; for (const s of allowed) { const sc = cosine(Array.from(emb), s.emb); if (sc > best) { best = sc; bn = s.name } }
      e.score = +best.toFixed(2); e.verified = best >= C.strict; e.speaker = e.verified ? bn : who.id && who.score >= C.strict ? who.name : ''
      if (!e.verified) return no(who.id && who.score >= C.strict ? 'said by ' + who.name + ', who may not use this command' : 'not an enrolled voice (match ' + Math.round(best * 100) + '%, needs ' + Math.round(C.strict * 100) + '%)')
    }
    const lastAt = last.get(c.id) || 0, cd = c.cooldown * 1000
    if (cd && t - lastAt < cd) { e.cooldown = Math.ceil((cd - (t - lastAt)) / 1000); return no('cooling down, ' + e.cooldown + 's left') }
    if (t - lastRun < 400 && !opt.test) return no('too soon after another command')
    if (!c.action.id) return no('no action is set for this command')
    if (e.practice) { last.set(c.id, t); return note(Object.assign(e, { ok: true, why: 'practice: heard and accepted, nothing was sent to your stream' })) }
    const r = act ? act.run(c.action.id, c.action.args || {}, { src: opt.test ? 'test' : 'voice' }) : { ok: false, why: 'actions are not ready' }
    if (r.ok) { last.set(c.id, t); lastRun = t }
    return note(Object.assign(e, { ok: !!r.ok, why: r.ok ? 'done' : r.why || 'the action did not run' }))
  }

  // ---- the microphone page connects here and sends 16 kHz audio ----
  function onEar(ws) {
    if (ear && ear !== ws) try { ear.close() } catch {}
    ear = ws
    ws.on('message', (data, isBinary) => {
      if (isBinary) { if (!C.on || muted || !child || !ready || !allowed()) return; if (data.byteLength > 64000 || data.byteLength % 4) return; lastPcm = now()
        const f = new Float32Array(data.byteLength / 4); Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(Buffer.from(f.buffer)); try { child.send({ t: 'pcm', b: f }) } catch {} return }
      let m; try { m = JSON.parse(String(data)) } catch { return }
      if (m.t === 'devices' && Array.isArray(m.list)) { devices = m.list.slice(0, 30).map(d => ({ id: txt(d.id, 200), name: txt(d.name, 80) })); send({ type: 'llvoice', status: status(), devices }) }
      if (m.t === 'mic') { C.micName = txt(m.name, 80); err = m.error ? txt(m.error, 120) : err === 'mic' ? '' : err; if (m.error) note({ kind: 'mic', ok: false, why: txt(m.error, 120) }); send({ type: 'llvoice', status: status() }) }
    })
    ws.on('close', () => { if (ear === ws) { ear = null; level = 0; send({ type: 'llvoice', status: status() }) } })
    tellEar()
  }
  const tellEar = () => { if (ear) try { ear.send(JSON.stringify({ t: 'cfg', on: !!C.on && !muted, mic: C.mic })) } catch {} }
  const earWindow = () => { if (desk && desk.setEarWindow) try { desk.setEarWindow(!!C.on && allowed()) } catch {} }

  // ---- the speaker model: fetched once, checked against its fingerprint ----
  async function download() {
    if (dl.state === 'ready' || dl.state === 'getting') return
    dl = { state: 'getting', got: 0, why: '' }; const tmp = path.join(MD, SPK.file + '.part')
    try {
      const r = await fetchImpl(SPK.url, { redirect: 'follow' }); if (!r.ok || !r.body) throw new Error('download answered ' + r.status)
      const h = crypto.createHash('sha256'), w = fs.createWriteStream(tmp); let t = 0
      for await (const chunk of r.body) { h.update(chunk); dl.got += chunk.length; if (dl.got > SPK.bytes + 1e6) throw new Error('too big'); if (!w.write(chunk)) await new Promise(ok => w.once('drain', ok)); if (now() - t > 700) { t = now(); send({ type: 'llvoice', download: dl }) } }
      await new Promise((ok, no) => { w.end(e => e ? no(e) : ok()) })
      if (h.digest('hex') !== SPK.sha256) throw new Error('the file did not match')
      fs.renameSync(tmp, path.join(MD, SPK.file)); dl = { state: 'ready', got: SPK.bytes, why: '' }
      if (child) { stop(); setTimeout(start, 900) }
    } catch (e) { try { fs.unlinkSync(tmp) } catch {} dl = { state: 'failed', got: 0, why: String(e && e.message || e).slice(0, 100) } }
    send({ type: 'llvoice', download: dl, status: status() })
  }

  // ---- changes ----
  function setConfig(p) {
    if ('on' in p) C.on = !!p.on
    if ('mic' in p) { C.mic = txt(p.mic, 200); C.micName = (devices.find(d => d.id === C.mic) || {}).name || '' }
    if ('mode' in p && MODES.includes(p.mode)) C.mode = p.mode
    if ('wake' in p) { const w = txt(p.wake, 30); if (say(w).split(' ').length >= 2) C.wake = w }
    if ('verify' in p) C.verify = !!p.verify
    if ('strict' in p) C.strict = clamp(p.strict, 0.2, 0.8, 0.45)
    if ('sens' in p) C.sens = clamp(p.sens, 0, 1, 0.6)
    save()
    if (C.on) { start(); if (dl.state === 'none' && C.verify) download() } else stop()
    push(); tellEar(); earWindow(); send({ type: 'llvoice', status: status() })
  }
  function command(p) {
    const i = C.commands.findIndex(c => c.id === p.id)
    if (p.op === 'add') { if (C.commands.length >= 60) return { error: 'That is the most commands LobbiVoice keeps (60).' }; const n = cmdClean(p.cmd || {}); C.commands.unshift(n); save(); push(); return { ok: true, id: n.id } }
    if (i < 0) return { error: 'That command is gone.' }
    if (p.op === 'set') C.commands[i] = cmdClean(p.cmd || {}, C.commands[i])
    else if (p.op === 'dup') { if (C.commands.length >= 60) return { error: 'That is the most commands LobbiVoice keeps (60).' }; const n = Object.assign(JSON.parse(JSON.stringify(C.commands[i])), { id: 'c' + crypto.randomBytes(4).toString('hex'), name: (C.commands[i].name + ' copy').slice(0, 40), on: false }); C.commands.splice(i + 1, 0, n); save(); push(); return { ok: true, id: n.id } }
    else if (p.op === 'del') C.commands.splice(i, 1)
    else if (p.op === 'test') return { ok: true, result: heard({ cmd: C.commands[i].id, phrase: say(C.commands[i].phrases[0] || C.commands[i].name) }, null, 0, { test: true, practice: !!p.practice }) }
    else return { error: 'unknown' }
    save(); push(); return { ok: true }
  }
  // enrolment: the creator reads a few lines; only the voice print (512 numbers) is kept, never the recording
  function enroll(p) {
    if (p.op === 'start') { if (!child || !ready) return { error: 'Switch LobbiVoice on first.' }; if (!hasSpk) return { error: dl.state === 'getting' ? 'The voice check is still downloading.' : 'The voice check is not ready yet.' }; enrollFor = { id: txt(p.id, 20), name: txt(p.name, 30) || 'Me', me: p.me !== false }; try { child.send({ t: 'enroll', on: true }) } catch {} return { ok: true } }
    if (p.op === 'cancel') { enrollFor = null; enrollCb = () => {}; try { child && child.send({ t: 'enroll', on: false }) } catch {} return { ok: true } }
    if (p.op === 'finish') return new Promise(done => {
      if (!enrollFor || !child) return done({ error: 'Nothing is being recorded.' })
      const f = enrollFor; enrollFor = null
      const to = setTimeout(() => { enrollCb = null; done({ error: 'That took too long. Try again.' }) }, 8000)
      enrollCb = m => { clearTimeout(to)
        if (!m.emb) return done({ error: m.secs < 3 ? 'That was too short (' + m.secs + 's of speech). Read all the lines in your normal LIVE voice.' : 'Could not make a voice print. Try again.' })
        const emb = Array.from(m.emb).map(v => +v.toFixed(5)); let s = SP.speakers.find(x => x.id === f.id)
        if (s) { const n = s.n || 1; s.emb = s.emb.map((v, i) => +((v * n + emb[i]) / (n + 1)).toFixed(5)); s.n = n + 1; s.at = now() }
        else { if (SP.speakers.length >= 6) return done({ error: 'LobbiVoice keeps up to 6 voices.' }); s = { id: 's' + crypto.randomBytes(3).toString('hex'), name: f.name, me: f.me, emb, n: 1, at: now() }; SP.speakers.push(s) }
        saveSpeakers(); send({ type: 'llvoice', status: status() }); done({ ok: true, id: s.id, secs: m.secs })
      }
      try { child.send({ t: 'enroll', on: false }) } catch { clearTimeout(to); enrollCb = null; done({ error: 'The voice engine is not running.' }) }
    })
    if (p.op === 'delete') { SP.speakers = SP.speakers.filter(s => s.id !== p.id); saveSpeakers(); send({ type: 'llvoice', status: status() }); return { ok: true } }
    if (p.op === 'rename') { const s = SP.speakers.find(x => x.id === p.id); if (s) { s.name = txt(p.name, 30) || s.name; saveSpeakers() } return { ok: true } }
    return { error: 'unknown' }
  }
  const quick = p => {
    if ('paused' in p) paused = !!p.paused
    if ('muted' in p) { muted = !!p.muted; tellEar() }   // emergency mute: the microphone page lets go of the mic
    if ('practice' in p) practice = !!p.practice
    if ('ptt' in p) pttUntil = p.ptt ? now() + clamp(p.ms, 500, 15000, 6000) : 0
    send({ type: 'llvoice', status: status() }); return { ok: true, status: status() }
  }
  // LiveLobbi's own voices and sounds: commands are ignored while they play, on top of the voice check
  const hold = ms => { holdUntil = Math.max(holdUntil, now() + clamp(ms, 0, 15000, 1500)) }

  function route(url, req, res, cors, { okOrigin = () => true } = {}) {
    const p = url.pathname; if (!p.startsWith('/api/voice')) return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (!okOrigin(req)) return json({ error: 'not allowed' }, 403), true
    if (req.method === 'GET' && p === '/api/voice') return json(pub()), true
    if (req.method !== 'POST') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 60000) req.destroy() })
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      try {
        if (p === '/api/voice/config') { setConfig(j); return json(pub()) }
        if (p === '/api/voice/command') { const r = command(j); return json(Object.assign({}, r, pub()), r.error ? 400 : 200) }
        if (p === '/api/voice/enroll') { const r = await enroll(j); return json(Object.assign({}, r, { speakers: pub().speakers }), r.error ? 400 : 200) }
        if (p === '/api/voice/quick') return json(quick(j))
        if (p === '/api/voice/download') { download(); return json({ ok: true, download: dl }) }
        if (p === '/api/voice/clear') { diag.length = 0; return json({ ok: true }) }
      } catch (e) { return json({ error: 'That did not work.' }, 500) }
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  if (act) {
    act.register('voice.pause', { name: 'Pause or resume LobbiVoice', group: 'LobbiVoice' }, () => { quick({ paused: !paused }) })
    act.register('voice.mute', { name: 'Mute LobbiVoice (emergency)', group: 'LobbiVoice' }, () => { quick({ muted: true }) })
    act.register('voice.ptt', { name: 'Push to talk (hold to speak a command)', group: 'LobbiVoice', cooldown: 0 }, a => { quick({ ptt: true, ms: a && a.ms }) })
  }
  if (C.on) setTimeout(() => { if (allowed()) { start(); earWindow() } }, 1500).unref?.()
  // follow the account's access while running: listening stops at once when it is taken away and comes back when it returns
  const follow = () => { if (C.on && allowed()) { if (!child) start() } else if (child) stop(); earWindow() }
  return { follow, route, onEar, hold, status, state: pub, setConfig, command, enroll, quick, download, stop, _heard: heard, _engine: () => child, _labels: () => labelOf, _flush: flush, _ready: () => ready }
}

// the hidden microphone page: reads only the microphone the creator picked and sends 16 kHz sound to the Bridge on
// this computer. It never plays anything, never records to disk, and lets go of the microphone when LobbiVoice is off.
export const EAR_HTML = `<!doctype html><meta charset="utf-8"><title>LobbiVoice microphone</title><body style="background:#0d0820;color:#cbbff2;font:600 14px system-ui;padding:20px">LobbiVoice microphone<script>
(() => {
  let ws, stream, ctx, node, want = { on: false, mic: '' }, cur = '', busy = false
  const WS = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/voice-ear'
  const say = o => { try { ws && ws.readyState === 1 && ws.send(JSON.stringify(o)) } catch {} }
  async function devices() { try { const l = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); say({ t: 'devices', list: l.map(d => ({ id: d.deviceId, name: d.label || 'Microphone' })) }) } catch {} }
  function drop() { try { node && node.disconnect() } catch {} try { stream && stream.getTracks().forEach(t => t.stop()) } catch {} try { ctx && ctx.close() } catch {} node = stream = ctx = null; cur = '' }
  async function apply() {
    if (busy) return; busy = true
    try {
      const key = want.on ? 'on:' + want.mic : ''
      if (key === cur) return
      drop(); if (!want.on) return
      // only this microphone: no desktop sound, no stream sound. Echo cancelling keeps what your speakers play out of it.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: want.mic ? { exact: want.mic } : undefined, channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
      ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
      const src = ctx.createMediaStreamSource(stream)
      const code = 'class P extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(1600);this.n=0}process(i){const c=i[0][0];if(c){for(let k=0;k<c.length;k++){this.b[this.n++]=c[k];if(this.n===1600){this.port.postMessage(this.b.slice(0));this.n=0}}}return true}}registerProcessor("ll-ear",P)'
      await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
      node = new AudioWorkletNode(ctx, 'll-ear'); node.port.onmessage = e => { if (ws && ws.readyState === 1 && ws.bufferedAmount < 400000) ws.send(e.data.buffer) }
      src.connect(node); cur = key
      const tr = stream.getAudioTracks()[0]; say({ t: 'mic', name: tr ? tr.label : '' }); tr && (tr.onended = () => { drop(); say({ t: 'mic', name: '', error: 'The microphone was unplugged' }) })
      devices()
    } catch (e) { drop(); say({ t: 'mic', name: '', error: e && e.name === 'NotAllowedError' ? 'Microphone permission was not given' : e && e.name === 'OverconstrainedError' ? 'That microphone is not plugged in' : 'The microphone could not be opened' }) }
    finally { busy = false; if ((want.on ? 'on:' + want.mic : '') !== cur && !(want.on && !stream)) apply() }
  }
  function connect() {
    ws = new WebSocket(WS); ws.binaryType = 'arraybuffer'
    ws.onopen = () => devices()
    ws.onmessage = e => { if (typeof e.data !== 'string') return; let m; try { m = JSON.parse(e.data) } catch { return } if (m.t === 'cfg') { want = { on: !!m.on, mic: String(m.mic || '') }; apply() } }
    ws.onclose = () => { want.on = false; apply(); setTimeout(connect, 2000) }
  }
  navigator.mediaDevices.addEventListener && navigator.mediaDevices.addEventListener('devicechange', devices)
  connect()
})()
</script>`
