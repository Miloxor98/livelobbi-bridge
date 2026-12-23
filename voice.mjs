// LobbiVoice: hands-free commands in the creator's own voice.
// The microphone the creator picked is read by a small hidden page of the Bridge (never the desktop sound, never the
// stream), sent here, and handed to the engine (voice-engine.cjs, its own process). The engine only ever looks for the
// creator's own command phrases. When it hears one, this file decides whether it may run:
//   listening on, not paused or muted -> push to talk held (if that mode) -> the command is switched on ->
//   it was said by an enrolled voice (when voice check is on) -> not inside its cooldown -> run through the shared actions.
// Every decision lands in a short diagnostics list (what was heard, whose voice, accepted or not and why). Nothing else
// that is said is written down, no audio is stored, and voice prints stay in a file on this computer.
// A voice check is a strong filter, not a lock: it can be wrong, so actions marked sensitive never run from voice at all.
// Three files, all in <home>/voice on this computer: config.json (commands and preferences, also kept by LobbiSync),
// speakers.json (voice prints: never synced, never sent anywhere) and device.json (this computer only: which microphone,
// the measured threshold, whether it is muted). No sound and no words are ever written to disk.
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
// Built-in phrases, for a command typed in the voice page (and ready for LobbiVoice and LobbiFlow): the shared actions they
// run. Games are found by their name ("play hang on", "play trivia"); the action decides whether that game may run.
const GAME_NAMES = { hangon: 'HANG ON', trivia: 'TRIVIA RUSH|TRIVIA', wordrace: 'WORD RACE', scramble: 'WORD SCRAMBLE|SCRAMBLE', higher: 'HIGHER OR LOWER', tug: 'TUG OF WAR', wheel: 'SPIN THE WHEEL|THE WHEEL|WHEEL',
  draw: 'DRAW IT', feud: 'CHAT FEUD|FEUD', nameit: 'NAME IT', puzzle: 'PICTURE PUZZLE', zoom: 'ZOOMED IN', wordchain: 'WORD CHAIN', hottakes: 'HOT TAKES', describe: 'DESCRIBE IT', gamenight: 'GAME NIGHT',
  minority: 'MINORITY RULES', capfact: 'CAP OR FACT', emoji: 'EMOJI DECODER', doors: 'PICK A DOOR', price: 'NAME THAT PRICE', memory: 'MEMORY RUSH', knowme: 'KNOW YOUR STREAMER', crack: 'CRACK THE CODE', treasure: 'TREASURE HUNT',
  vschat: 'STREAMER VERSUS CHAT|STREAMER VS CHAT', choose: 'CHAT CHOOSES', lyric: 'FINISH THE LYRIC', likely: 'MOST LIKELY TO', hotseat: 'HOT SEAT', truths: 'TWO TRUTHS AND A LIE', guessme: 'GUESS MY ANSWER', dontmove: "DON'T MOVE|DONT MOVE", passbomb: 'PASS THE BOMB', king: 'KING OF THE LOBBI|KING OF THE LOBBY', dares: 'DARE ROULETTE',
  connect4: 'CONNECT FOUR|CONNECT 4|FOUR IN A ROW|4 IN A ROW', tictactoe: 'TIC TAC TOE', decides: 'CHAT DECIDES' }
export function builtIn(text) {
  // said the way people say it: polite words and lead-ins are dropped ("can you play hang on for me", "let's play trivia"),
  // and "put on", "open", "switch to", "go to" mean "play" (A02-10A)
  const t = say(text).replace(/\b(PLEASE|NOW|OKAY|OK|THANKS|THANK YOU)\b/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(HEY )?(CAN|COULD|WOULD|WILL) (YOU|WE) /, '').replace(/^(I WANT TO|I WANNA|I WOULD LIKE TO|WE WANT TO|GO AHEAD AND|LETS|LET US|LET'S) /, '')
    .replace(/ (FOR ME|FOR US|FOR CHAT|FOR EVERYONE|REAL QUICK|RIGHT)$/, '').replace(/^(PUT ON|OPEN|OPEN UP|SWITCH TO|GO TO|BRING UP|LOAD|LOAD UP) (?!THE SCREEN)/, 'PLAY ').replace(/^PLAY (THE GAME|A GAME OF|SOME|A ROUND OF) /, 'PLAY ').trim()
  const R = [
    [/^(SPIN (THE )?PUNISHMENT WHEEL|PUNISHMENT WHEEL)$/, () => ({ id: 'tool.battle', name: 'Spin the punishment wheel' })],
    [/^SPIN THE WHEEL$/, () => ({ id: 'game.play', args: { id: 'wheel' }, name: 'Show Spin the Wheel and spin it' })],
    [/^(GO BACK|PUT IT BACK|BACK TO BEFORE|GO BACK TO BEFORE)$/, () => ({ id: 'game.back', name: 'Put back what was on stream before' })],
    [/^NEXT GAME$/, () => ({ id: 'gn.nextgame', name: 'Next game in Game Night' })],
    [/^CLEAR (THE )?SCREEN$/, () => ({ id: 'screen.hide', name: 'Clear screen' })],
    [/^BRING (THE )?SCREEN BACK$|^BRING BACK (THE )?SCREEN$/, () => ({ id: 'screen.show', name: 'Bring screen back' })],
    [/^(START|PLAY) (THE )?ARCADE$/, () => ({ id: 'arcade.start', name: 'Start the Arcade game' })],
    [/^PAUSE (THE )?ARCADE$/, () => ({ id: 'arcade.pause', name: 'Pause the Arcade game' })],
    [/^(RESUME|UNPAUSE) (THE )?ARCADE$/, () => ({ id: 'arcade.resume', name: 'Resume the Arcade game' })],
    [/^RESTART (THE )?ARCADE$/, () => ({ id: 'arcade.restart', name: 'Restart the Arcade game' })],
    [/^(PLAY|START|SHOW) (.+)$/, m => { const g = Object.keys(GAME_NAMES).find(k => new RegExp('^(' + GAME_NAMES[k] + ')$').test(m[2].replace(/^THE /, ''))); return g ? { id: 'game.play', args: { id: g }, name: 'Show ' + GAME_NAMES[g].split('|')[0].toLowerCase() + ' and start it' } : null }],
    [/^(PLAY )?(.+?) (SET|OVERLAYS|MVP)$/, m => ({ id: 'fx.mvpset', args: { who: m[2].toLowerCase().replace(/[^a-z0-9._ ]/g, '').replace(/ /g, '_') }, name: 'Play ' + m[2].toLowerCase() + "'s MVP set" })]
  ]
  for (const [re, f] of R) { const m = t.match(re); if (m) { const r = f(m); if (r) return r } }
  return null
}
// A sentence with more than one command: "play hang on then clear the screen", "clear the screen and spin the punishment wheel".
// It is split only at "then", "and then", "after that" or "and", into at most 3 parts, and only when every part is a command
// by itself (resolve(part) -> { id, args, name } or null); otherwise nothing is split, so a game or phrase with "and" in its name
// still matches whole. Returns the parts in order, or null. (A02-10A, compound commands)
export function compound(text, resolve) {
  const t = say(text).replace(/\s+/g, ' ').trim()
  const cut = re => { const parts = t.split(re).map(x => x.trim()).filter(Boolean); if (parts.length < 2 || parts.length > 3) return null; const r = parts.map(p => resolve(p)); return r.every(Boolean) ? r : null }
  return cut(/ (?:AND THEN|THEN|AFTER THAT|AND AFTER THAT) /) || cut(/ (?:AND THEN|THEN|AFTER THAT|AND AFTER THAT|AND) /)
}
// microphones that are not a microphone: they carry the computer's own sound (the stream, an opponent, music), so they
// are never used unless the creator confirms it on purpose
const SYSDEV = /stereo mix|what u hear|wave out mix|loopback|blackhole|soundflower|vb-audio|vb-cable|cable output|voicemeeter|monitor of|multi-output|aggregate device|system audio|desktop audio|obs[- ]|ndi audio|screen ?capture/i
// "Default" and "Communications" are stand-ins the system can point somewhere else at any time: never used
const ALIAS = /^(default|communications)(\s+-\s+|$)/i
export const micKind = d => { const id = String(d && d.id || ''), n = String(d && d.name || ''); return id === 'default' || id === 'communications' || ALIAS.test(n) ? 'alias' : SYSDEV.test(n) ? 'system' : 'mic' }
// how sure the voice check must be. Without a calibration these fixed numbers are used; a calibration replaces them with
// numbers measured from the creator's own readings and from other voices.
export const LEVELS = { strict: 0.55, normal: 0.45, lenient: 0.38 }
const SHORT = 0.2
const BAND = 0.05   // this close under the bar, or this close to another voice, counts as "not sure" and is refused
const r2 = v => +(+v).toFixed(2)
const unit = v => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return v.map(x => +(x / n).toFixed(5)) }
const mean = list => { const o = new Array(list[0].length).fill(0); for (const v of list) for (let i = 0; i < o.length; i++) o[i] += v[i]; return unit(o) }
// thresholds from measured scores. pos: how well the creator's own readings match their voice print; neg: how well other
// voices match it. Normal sits halfway between the closest other voice and the creator's weakest reading.
export function thresholds(pos, neg) {
  const pLow = Math.min(...pos), nHigh = neg.length ? Math.max(...neg) : Math.min(0.3, pLow - 0.3), gap = pLow - nHigh
  const at = k => r2(Math.max(0.2, Math.min(0.8, nHigh + gap * k)))
  // other voices come as close as the creator's own: no bar can tell them apart, so stay just under the creator's weakest reading
  if (gap < 0.08) { const t = r2(Math.max(0.2, Math.min(0.8, pLow - 0.02))); return { thr: { strict: t, normal: t, lenient: t }, gap: r2(gap), ok: false } }
  return { thr: { strict: at(0.75), normal: at(0.5), lenient: at(0.3) }, gap: r2(gap), ok: true }
}
export const cosine = (a, b) => { if (!a || !b || a.length !== b.length) return 0; let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i] } return x && y ? d / Math.sqrt(x * y) : 0 }

const STARTER = [
  { name: 'Doubles', phrases: ['we have doubles'], action: { id: 'es.flash', args: { text: 'x2', style: 'power', sec: 4 } } },
  { name: 'Triples', phrases: ['we have triples'], action: { id: 'es.flash', args: { text: 'x3', style: 'power', sec: 4 } } },
  { name: "Let's go", phrases: ["let's go"], action: { id: 'es.flash', args: { text: "LET'S GO", style: 'celebrate', sec: 3 } }, on: false },
  { name: 'Hide everything', phrases: ['hide everything'], action: { id: 'es.hideall', args: { on: true } } },
  { name: 'Bring it back', phrases: ['bring it back'], action: { id: 'es.hideall', args: { on: false } } }
]

export function makeVoice({ allowed = () => true, HOME, act, send = () => {}, sync = null, kwsDir = path.join(REAL, 'voice-kws-en'), modelsDir = '', engine = path.join(REAL, 'voice-engine.cjs'), onAir = () => null, now = () => Date.now(), desk = null, fetchImpl = globalThis.fetch, pickMs = 250 }) {
  const DIR = path.join(HOME, 'voice'), F = path.join(DIR, 'config.json'), SF = path.join(DIR, 'speakers.json'), MD = modelsDir || path.join(DIR, 'models')
  try { fs.mkdirSync(DIR, { recursive: true }); fs.mkdirSync(MD, { recursive: true }) } catch {}
  const KEY = 'llvoice_local:data'
  // ---- settings and commands (kept on this computer, with versions and restore points through LobbiSync) ----
  let C = { v: 1, on: false, mode: 'natural', wake: 'hey lobby', verify: true, strict: 0.45, level: '', sens: 0.6, commands: [], seeded: false }
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
  const fromSync = sync && sync.get(KEY), disk = read(F)
  const newest = [fromSync && { v: fromSync.v, at: fromSync.at }, disk && { v: disk, at: disk.at || 0 }].filter(Boolean).sort((a, b) => (b.at || 0) - (a.at || 0))[0]
  if (newest && newest.v && typeof newest.v === 'object') C = Object.assign(C, newest.v)
  // this computer only (never part of LobbiSync): the chosen microphone, the measured thresholds, emergency mute
  const DF = path.join(DIR, 'device.json')
  let D = Object.assign({ mic: '', micName: '', muted: false, calib: null, neg: [], pos: [] }, read(DF) || {})
  if (!D.mic && C.mic && C.mic !== 'default' && C.mic !== 'communications') { D.mic = String(C.mic); D.micName = String(C.micName || '') }   // older versions kept the microphone with the synced settings
  delete C.mic; delete C.micName
  if (!C.level) C.level = C.strict === 0.45 ? 'normal' : 'custom'   // a number someone set by hand before stays theirs
  const saveDev = () => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(DF + '.tmp', JSON.stringify(D), { mode: 0o600 }); fs.renameSync(DF + '.tmp', DF) } catch {} }
  let NEG = []; try { NEG = JSON.parse(fs.readFileSync(path.join(HERE, 'voice-negatives.json'), 'utf8')).voices || [] } catch {}
  let SP = read(SF) || { speakers: [] }
  if (!Array.isArray(SP.speakers)) SP = { speakers: [] }
  const cmdClean = (c, old = {}) => {
    const o = Object.assign({ id: 'c' + crypto.randomBytes(4).toString('hex'), name: 'Command', phrases: [], match: 'exact', who: 'me', action: { id: '', args: {} }, cooldown: 3, delay: 0, priority: 5, on: true, group: '', fav: false }, old)
    if ('name' in c) o.name = txt(c.name, 40) || 'Command'
    if ('phrases' in c) o.phrases = (Array.isArray(c.phrases) ? c.phrases : [c.phrases]).map(p => txt(p, 60)).filter(p => say(p).split(' ').filter(Boolean).length >= 2 || say(p).length >= 6).slice(0, 5)
    if ('match' in c) o.match = c.match === 'flexible' ? 'flexible' : 'exact'
    if ('who' in c) o.who = c.who === 'any' ? 'any' : Array.isArray(c.who) ? c.who.map(x => txt(x, 20)).slice(0, 6) : 'me'
    if (c.action && typeof c.action === 'object') { const id = txt(c.action.id, 40); o.action = { id, args: c.action.args && typeof c.action.args === 'object' ? JSON.parse(JSON.stringify(c.action.args).slice(0, 2000)) : {} } }
    if ('cooldown' in c) o.cooldown = clamp(c.cooldown, 0, 600, 3)
    if ('delay' in c) o.delay = clamp(c.delay, 0, 10, 0)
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
  let child = null, ready = false, hasSpk = false, err = '', bad = [], paused = false, muted = !!D.muted, pttUntil = 0, holdUntil = 0, ear = null, devices = [], level = 0, lastPcm = 0, practice = false
  let gen = 1, uttDone = null, micLive = false, micWhy = '', rss = 0, recycled = 0, ES = null, capCb = null, capturing = false
  const waiting = new Map()   // commands accepted and waiting out their short delay: emergency mute and pause cancel them
  const DIAG = 50             // the diagnostics list lives in memory only and never holds more than this many entries
  const thr = () => C.level !== 'custom' && LEVELS[C.level] ? (D.calib && D.calib.thr && D.calib.thr[C.level]) || LEVELS[C.level] : C.strict
  let dl = { state: fs.existsSync(path.join(MD, SPK.file)) ? 'ready' : 'none', got: 0, why: '' }
  const diag = [], last = new Map(); let lastRun = 0, enrollFor = null, enrollCb = null
  const note = e => { e.at = now(); diag.unshift(e); diag.length = Math.min(diag.length, DIAG); send({ type: 'llvoice', ev: e, status: status() }); return e }
  // micLive: the chosen microphone itself is open and sending sound. micWhy: why not, in plain words (not chosen, unplugged, refused).
  const status = () => ({ on: !!C.on, listening: !!(C.on && ready && ear && micLive && now() - lastPcm < 3000 && !muted), engine: ready ? 'ready' : err ? 'error' : child ? 'starting' : 'off', error: err, mic: !!ear, micChosen: !!D.mic, micLive: !!(micLive && !muted && C.on), micName: D.micName || '', micWhy: C.on && !muted ? (!D.mic ? 'Choose your microphone first. LobbiVoice never picks one for you.' : micWhy) : '', level, paused, muted, practice, ptt: now() < pttUntil, speakerModel: dl.state, enrolled: SP.speakers.length, mode: C.mode, need: r2(thr()), strictness: C.level, calibrated: !!(D.calib && D.calib.thr), waiting: waiting.size, capturing })
  const pubSamples = () => ES ? ES.samples.map((x, i) => x ? { i, secs: x.secs, level: x.peak, grade: x.grade, why: x.why, match: x.match } : { i, grade: 'none' }) : []
  const pub = () => ({ status: status(), config: { on: C.on, mic: D.mic, micName: D.micName, mode: C.mode, wake: C.wake, verify: C.verify, strict: C.strict, level: C.level, sens: C.sens }, commands: C.commands, speakers: SP.speakers.map(s => ({ id: s.id, name: s.name, at: s.at, me: s.me !== false, samples: (s.samples || []).length || s.n || 1 })), devices, download: dl, unusable: bad, diag: diag.slice(0, DIAG), diagKeeps: DIAG,
    threshold: { now: r2(thr()), level: C.level, levels: Object.fromEntries(Object.keys(LEVELS).map(k => [k, (D.calib && D.calib.thr && D.calib.thr[k]) || LEVELS[k]])), custom: C.strict, band: BAND, calib: D.calib },
    enrolling: ES ? { id: ES.id, name: ES.name, need: ES.need, rec: ES.rec, samples: pubSamples() } : null, engine: { rss, recycled },
    actions: act ? act.list().filter(a => !a.sensitive) : [], onAir: onAir() })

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
    // higher priority first, so when two commands share a phrase the higher one owns it
    for (const c of [...C.commands].sort((a, b) => (b.priority || 5) - (a.priority || 5))) { if (!c.on) continue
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
    me.send({ t: 'init', kws: kwsDir, spk: fs.existsSync(spk) ? spk : '', dir: DIR }); try { me.send({ t: 'reset', gen }) } catch {}
  }
  function stop() { const c = child; child = null; ready = false; level = 0; cancelWaiting('LobbiVoice was switched off'); ES = null; capturing = false; if (c) { try { c.send({ t: 'stop' }) } catch {} setTimeout(() => { try { c.kill() } catch {} }, 800).unref?.() } }
  const push = () => { if (child && ready) try { child.send({ t: 'kw', items: keywords() }) } catch {} }
  function onEngine(m) {
    if (m.t === 'ready') { ready = true; hasSpk = !!m.spk; push(); send({ type: 'llvoice', status: status() }) }
    else if (m.t === 'kwset') { bad = m.bad || [] }
    else if (m.t === 'level') { level = +m.v || 0; lastPcm = now() }
    else if (m.t === 'hit') { if (m.gen === gen) pick(labelOf.get(m.label), m) }   // heard before the last mute or unmute: dropped
    else if (m.t === 'cal') { const cb = capCb; capCb = null; cb && cb(m) }
    else if (m.t === 'enrolled') { const cb = enrollCb; enrollCb = null; cb && cb(m) }
    else if (m.t === 'pong') { rss = +m.rss || rss; recycled = +m.recycled || 0; const f = pongs.get(m.id); pongs.delete(m.id); f && f() }
    else if (m.t === 'err') { err = String(m.msg || '').slice(0, 160); note({ kind: 'engine', ok: false, why: 'engine: ' + err }) }
  }
  const voiceOf = emb => { let best = { id: '', name: '', score: 0 }; if (emb) for (const s of SP.speakers) { const sc = cosine(emb, s.emb); if (sc > best.score) best = { id: s.id, name: s.name, score: sc } } return best }
  // commands that were accepted and are waiting out their delay
  function cancelWaiting(why) { for (const [id, w] of waiting) { clearTimeout(w.timer); waiting.delete(id); note(Object.assign({}, w.e, { ok: false, pending: false, cancelled: true, why })) } }
  function fire(c, e, opt, t) {
    const r = act ? act.run(c.action.id, c.action.args || {}, { src: opt.test ? 'test' : 'voice', key: opt.utt != null ? 'v' + gen + ':' + opt.utt : '' }) : { ok: false, why: 'actions are not ready' }
    if (r.ok) { last.set(c.id, t); lastRun = t }
    return note(Object.assign(e, { ok: !!r.ok, pending: false, why: r.ok ? 'done' : r.why === 'duplicate' ? 'already answered this sentence' : r.why || 'the action did not run' }))
  }
  // a command phrase was heard: decide, run, and say why
  // One sentence can match more than one command ("next song" and "next"). The listener reports each; they are held for a
  // moment and the command with the highest priority runs (on a tie, the one heard first). Without a sentence id there is
  // nothing to group, so it runs at once.
  const PICK_MS = pickMs, pend = new Map()
  function pick(hit, m) {
    if (!hit) return
    if (m.utt == null || !PICK_MS) return heard(hit, m.emb, m.secs, { lag: m.lag, utt: m.utt })
    const k = gen + ':' + m.utt, prio = (C.commands.find(x => x.id === hit.cmd) || {}).priority || 5
    const cur = pend.get(k)
    if (cur) { if (prio > cur.prio) { cur.lost.push(cur.hit.cmd); Object.assign(cur, { hit, m, prio }) } else if (hit.cmd !== cur.hit.cmd) cur.lost.push(hit.cmd); return }
    const ent = { hit, m, prio, lost: [] }; pend.set(k, ent)
    setTimeout(() => { pend.delete(k); const r = heard(ent.hit, ent.m.emb, ent.m.secs, { lag: ent.m.lag, utt: ent.m.utt })
      for (const id of ent.lost) { const c = C.commands.find(x => x.id === id); if (c) note({ kind: 'command', cmd: c.id, name: c.name, phrase: '', ok: false, why: 'the same sentence also matched a command with a higher priority' }) } return r }, PICK_MS)
  }
  function heard(hit, emb, secs, opt = {}) {
    if (!hit || !allowed()) return null
    const c = C.commands.find(x => x.id === hit.cmd); if (!c) return null
    const t = now(), who = voiceOf(emb ? Array.from(emb) : null), score = +who.score.toFixed(2), need = r2(thr())
    const e = { kind: 'command', cmd: c.id, name: c.name, phrase: hit.phrase.toLowerCase(), speaker: who.name || '', score, need, strictness: C.level, secs: +secs || 0, lag: +opt.lag || 0, verified: null, uncertain: false, ok: false, why: '', cooldown: 0, practice: !!(practice || opt.practice) }
    const no = why => note(Object.assign(e, { ok: false, why }))
    if (muted) return no('LobbiVoice is muted')
    if (paused) return no('listening is paused')
    // one sentence, one command: the listener can report the same breath more than once (two ways to say it, a late echo)
    if (opt.utt != null && uttDone === gen + ':' + opt.utt) return no('already answered this sentence')
    if (t < holdUntil && !opt.test) return no('ignored while LiveLobbi was speaking')
    if (C.mode === 'ptt' && t > pttUntil && !opt.test) return no('push to talk was not held')
    if (!c.on) return no('this command is switched off')
    if (C.verify && c.who !== 'any' && !opt.test) {
      if (!SP.speakers.length) return no('no voice is enrolled yet')
      if (!emb) return no(hasSpk ? 'too short to check whose voice it was' : 'the voice check is still getting ready')
      const v = Array.from(emb), may = c.who === 'me' ? SP.speakers.filter(s => s.me !== false) : SP.speakers.filter(s => c.who.includes(s.id))
      let best = 0, bn = '', other = 0, on = ''
      for (const s of SP.speakers) { const sc = cosine(v, s.emb); if (may.includes(s)) { if (sc > best) { best = sc; bn = s.name } } else if (sc > other) { other = sc; on = s.name } }
      const pct = x => Math.round(x * 100) + '%'
      e.score = +best.toFixed(2); e.verified = best >= need; e.speaker = e.verified ? bn : other >= need ? on : ''
      if (!e.verified) {
        if (other >= need) return no('said by ' + on + ', who may not use this command')
        if (best >= need - BAND) { e.uncertain = true; return no('not sure it was ' + (c.who === 'me' ? 'you' : 'an allowed voice') + ' (match ' + pct(best) + ', needs ' + pct(need) + ')') }
        return no('not an enrolled voice (match ' + pct(best) + ', needs ' + pct(need) + ')')
      }
      // over the bar, but not clearly: another known voice is about as close, or there was too little speech to judge
      if (other >= best - BAND && other >= need - BAND) { e.verified = false; e.uncertain = true; return no('not sure whose voice it was: ' + bn + ' ' + pct(best) + ', ' + on + ' ' + pct(other)) }
      if (e.secs > 0 && e.secs < 0.6) { e.verified = false; e.uncertain = true; return no('too little speech to be sure it was you (' + e.secs + 's)') }
    }
    const lastAt = last.get(c.id) || 0, cd = c.cooldown * 1000
    if (cd && t - lastAt < cd) { e.cooldown = Math.ceil((cd - (t - lastAt)) / 1000); return no('cooling down, ' + e.cooldown + 's left') }
    if (waiting.has(c.id)) return no('already waiting to run')
    if (t - lastRun < 400 && !opt.test) return no('too soon after another command')
    if (!c.action.id) return no('no action is set for this command')
    if (opt.utt != null) uttDone = gen + ':' + opt.utt
    if (e.practice) { last.set(c.id, t); return note(Object.assign(e, { ok: true, why: 'practice: heard and accepted, nothing was sent to your stream' })) }
    // a command with a delay waits here first. Emergency mute, Pause and switching off cancel it before it runs.
    if (c.delay > 0 && !opt.test) {
      last.set(c.id, t); const g = gen
      const timer = setTimeout(() => { const w = waiting.get(c.id); if (!w || w.timer !== timer) return; waiting.delete(c.id)
        if (g !== gen || muted || paused || !allowed()) return note(Object.assign({}, e, { ok: false, pending: false, cancelled: true, why: 'cancelled before it ran' }))
        fire(c, Object.assign({}, e), opt, now()) }, c.delay * 1000)
      waiting.set(c.id, { timer, e })
      return note(Object.assign(e, { ok: false, pending: true, why: 'accepted, runs in ' + c.delay + 's (Emergency mute or Pause cancels it)' }))
    }
    return fire(c, e, opt, t)
  }

  // ---- the microphone page connects here and sends 16 kHz audio ----
  function onEar(ws) {
    if (ear && ear !== ws) try { ear.close() } catch {}
    ear = ws; micLive = false
    ws.on('message', (data, isBinary) => {
      if (ear !== ws) return   // an older copy of the microphone page: only the newest one is listened to, so sound is never heard twice
      if (isBinary) { if (!C.on || muted || !micLive || !child || !ready || !allowed()) return; if (data.byteLength > 64000 || data.byteLength % 4) return; lastPcm = now()
        const f = new Float32Array(data.byteLength / 4); Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(Buffer.from(f.buffer)); try { child.send({ t: 'pcm', b: f }) } catch {} return }
      let m; try { m = JSON.parse(String(data)) } catch { return }
      if (m.t === 'devices' && Array.isArray(m.list)) { devices = m.list.slice(0, 30).map(d => ({ id: txt(d.id, 200), name: txt(d.name, 80) })).map(d => Object.assign(d, { kind: micKind(d) })); send({ type: 'llvoice', status: status(), devices }) }
      // the page says which microphone it really opened. Anything but the chosen one counts as not listening, and the reason is shown.
      if (m.t === 'mic') {
        const id = txt(m.id, 200), bad = m.error ? txt(m.error, 120) : id && D.mic && id !== D.mic ? 'A different microphone answered, so LobbiVoice is not listening' : ''
        const again = bad && bad === micWhy; micLive = !bad && !!m.name; micWhy = bad
        if (micLive) { const n = txt(m.name, 80); if (n && n !== D.micName) { D.micName = n; saveDev() } }
        else { level = 0; cancelWaiting('the microphone stopped'); if (bad && !again) note({ kind: 'mic', ok: false, why: bad + (D.micName ? ' (' + D.micName + ')' : '') }) }
        send({ type: 'llvoice', status: status() }) }
    })
    ws.on('close', () => { if (ear === ws) { ear = null; micLive = false; level = 0; send({ type: 'llvoice', status: status() }) } })
    tellEar()
  }
  // the page opens the chosen microphone and only that one. No microphone chosen means no listening at all.
  const tellEar = () => { if (ear) try { ear.send(JSON.stringify({ t: 'cfg', on: !!C.on && !muted && !!D.mic && allowed(), mic: D.mic })) } catch {} }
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
    let refused = ''
    if ('mic' in p) { const id = txt(p.mic, 200), d = devices.find(x => x.id === id), k = d ? d.kind : micKind({ id })
      if (!id) { D.mic = ''; D.micName = ''; micLive = false }
      else if (k === 'alias') refused = 'Pick the microphone itself. "Default" and "Communications" can switch to another input without telling you.'
      else if (k === 'system' && p.confirm !== true) refused = 'That input carries your computer sound (your stream, an opponent, music), not just your voice. Pick your real microphone.'
      else if (id !== D.mic) { D.mic = id; D.micName = d ? d.name : ''; micLive = false; micWhy = '' }
      saveDev() }
    if ('level' in p && (LEVELS[p.level] || p.level === 'custom')) C.level = p.level
    if ('mode' in p && MODES.includes(p.mode)) C.mode = p.mode
    if ('wake' in p) { const w = txt(p.wake, 30); if (say(w).split(' ').length >= 2) C.wake = w }
    if ('verify' in p) C.verify = !!p.verify
    if ('strict' in p) { C.strict = clamp(p.strict, 0.2, 0.8, 0.45); if (!('level' in p)) C.level = 'custom' }
    if ('sens' in p) C.sens = clamp(p.sens, 0, 1, 0.6)
    save()
    if (C.on) { start(); if (dl.state === 'none' && C.verify) download() } else stop()
    push(); tellEar(); earWindow(); send({ type: 'llvoice', status: status() })
    return refused ? { error: refused } : { ok: true }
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
  const LINES = 5   // readings needed before a voice can be saved (up to 8 can be kept)
  // how good one reading is: long enough, loud enough, not distorted, and like the other readings
  function grade() {
    const good = ES.samples.filter(x => x && x.emb)
    for (const x of ES.samples) { if (!x) continue
      const rest = good.filter(y => y !== x); x.match = x.emb && rest.length >= 2 ? r2(cosine(x.emb, mean(rest.map(y => y.emb)))) : null
      x.grade = 'good'; x.why = 'Clear'
      if (!x.emb || x.secs < 2) { x.grade = 'poor'; x.why = 'Too short. Read the whole line.' }
      else if (x.peak < 0.04) { x.grade = 'poor'; x.why = 'Too quiet. Move closer to the microphone.' }
      else if (x.clip > 0.01) { x.grade = 'poor'; x.why = 'Too loud, it distorted. Move back a little.' }
      else if (x.match != null && x.match < 0.5) { x.grade = 'poor'; x.why = 'Does not sound like your other readings (another voice, or noise).' }
      else if (x.match != null && x.match < 0.65) { x.grade = 'ok'; x.why = 'Usable. A little different from your other readings.' }
      else if (x.peak < 0.1) { x.grade = 'ok'; x.why = 'Usable, but quiet.' } }
  }
  // the threshold, worked out from numbers: the creator's own readings against their voice print (each reading against the
  // rest), and other voices against it (the reference voices that ship with the app, other enrolled voices, and voices
  // captured through the microphone). Only the scores are kept.
  function calibrate() {
    const me = SP.speakers.find(x => x.me !== false)
    if (!me || !(me.samples || []).length || me.samples.length < 3) { if (D.calib) { D.calib = null; saveDev() } return null }
    if (D.negFor !== me.id + ':' + me.at) { D.neg = []; D.pos = []; D.negFor = me.id + ':' + me.at }   // captured against an older voice print: not comparable
    const pos = me.samples.map((v, i) => cosine(v, mean(me.samples.filter((_, j) => j !== i)))), said = (D.pos || []).slice().sort((a, b) => a - b)
    // A short command is a harder match than a long reading (measured: about 0.2 lower). With the creator's own short
    // commands captured, those numbers are used (ignoring the single worst when there are five or more); without them,
    // the readings are marked down by that much.
    const pLow = said.length ? Math.min(said.length >= 5 ? said[1] : said[0], Math.min(...pos)) : Math.min(...pos) - SHORT
    // a reference voice that matches as well as the creator's own readings is not a different voice (or is the creator): skipped
    const ref = NEG.map(n => cosine(n.emb, me.emb)).filter(v => v < pLow - BAND), others = SP.speakers.filter(x => x !== me).map(x => cosine(x.emb, me.emb))
    const cap = D.neg || [], neg = ref.concat(others, cap), T = thresholds([pLow], neg), avg = a => a.length ? r2(a.reduce((x, y) => x + y, 0) / a.length) : null
    D.calib = { at: now(), speaker: me.id, pos: { n: pos.length, min: r2(Math.min(...pos)), mean: avg(pos), commands: said.length, commandsMin: said.length ? r2(said[0]) : null, floor: r2(pLow) }, neg: { n: neg.length, max: neg.length ? r2(Math.max(...neg)) : null, mean: avg(neg), reference: ref.length, voices: others.length, captured: cap.length },
      gap: T.gap, ok: T.ok, thr: T.thr, note: T.ok ? '' : 'Another voice scores almost as high as your own readings. Read your lines again in a quiet room, or use push to talk during battles.' }
    saveDev(); return D.calib
  }
  // "play your opponent's audio now": other voices through the microphone, turned into scores against the creator's voice print
  function capture(p) {
    const me = SP.speakers.find(x => x.me !== false)
    if (p.op === 'forget') { D.neg = []; D.pos = []; saveDev(); return { ok: true, calib: calibrate() } }
    if (p.op === 'recalc') return { ok: true, calib: calibrate() }
    if (p.op === 'start') { if (!child || !ready || !hasSpk) return { error: 'Switch LobbiVoice on first.' }; if (!me || !(me.samples || []).length) return { error: 'Read your five lines first.' }; if (muted) return { error: 'Unmute LobbiVoice first.' }
      capturing = p.who === 'me' ? 'me' : 'other'; try { child.send({ t: 'cal', on: true }) } catch {} send({ type: 'llvoice', status: status() }); return { ok: true } }
    if (p.op === 'stop') return new Promise(done => {
      if (!capturing || !child) return done({ error: 'Nothing is being captured.' })
      const to = setTimeout(() => { capCb = null; capturing = false; done({ error: 'That took too long. Try again.' }) }, 15000)
      const mine = capturing === 'me'
      capCb = m => { clearTimeout(to); capturing = false
        const sc = (m.embs || []).map(v => r2(cosine(Array.from(v), me.emb)))
        if (!sc.length) { send({ type: 'llvoice', status: status() }); return done({ error: 'Not enough speech was heard (' + (m.secs || 0) + 's). Turn the other voice up and try again.' }) }
        calibrate(); if (mine) D.pos = (D.pos || []).concat(sc).slice(-30); else D.neg = (D.neg || []).concat(sc).slice(-60)
        const c = calibrate()
        send({ type: 'llvoice', status: status() }); done({ ok: true, who: mine ? 'me' : 'other', heard: { windows: sc.length, secs: m.secs, max: Math.max(...sc), min: Math.min(...sc), scores: sc }, calib: c }) }
      try { child.send({ t: 'cal', on: false, win: 1.5 }) } catch { clearTimeout(to); capCb = null; capturing = false; done({ error: 'The voice engine is not running.' }) }
    })
    return { error: 'unknown' }
  }
  function enroll(p) {
    // several readings, each judged on its own, any of them read again, then saved together as one voice print
    if (p.op === 'begin') { if (!child || !ready) return { error: 'Switch LobbiVoice on first.' }; if (!hasSpk) return { error: dl.state === 'getting' ? 'The voice check is still downloading.' : 'The voice check is not ready yet.' }; if (muted) return { error: 'Unmute LobbiVoice first.' }
      const old = SP.speakers.find(x => x.id === p.id); if (!old && SP.speakers.length >= 6) return { error: 'LobbiVoice keeps up to 6 voices.' }
      ES = { id: old ? old.id : '', name: txt(p.name, 30) || (old ? old.name : 'Me'), me: old ? old.me !== false : p.me !== false, need: LINES, rec: -1, samples: [] }; return { ok: true, need: LINES, samples: [] } }
    if (p.op === 'record') { if (!ES) return { error: 'Start again.' }; const i = clamp(p.i, 0, 7, 0) | 0; ES.rec = i; try { child.send({ t: 'enroll', on: true }) } catch {} return { ok: true, i } }
    if (p.op === 'stop') return new Promise(done => {
      if (!ES || ES.rec < 0 || !child) return done({ error: 'Nothing is being recorded.' })
      const i = ES.rec, S0 = ES; ES.rec = -1
      const to = setTimeout(() => { enrollCb = null; done({ error: 'That took too long. Try again.' }) }, 8000)
      enrollCb = m => { clearTimeout(to); if (ES !== S0) return done({ error: 'Start again.' })
        ES.samples[i] = { emb: m.emb ? unit(Array.from(m.emb)) : null, secs: +m.secs || 0, peak: +m.peak || 0, clip: +m.clip || 0 }; grade()
        done({ ok: true, sample: pubSamples()[i], samples: pubSamples() }) }
      try { child.send({ t: 'enroll', on: false, min: 1.5 }) } catch { clearTimeout(to); enrollCb = null; done({ error: 'The voice engine is not running.' }) }
    })
    if (p.op === 'drop') { if (ES) { ES.samples[clamp(p.i, 0, 7, 0) | 0] = null; grade() } return { ok: true, samples: pubSamples() } }
    if (p.op === 'save') { if (!ES) return { error: 'Start again.' }
      grade(); const good = ES.samples.filter(x => x && x.grade !== 'poor')
      if (good.length < ES.need) return { error: 'LobbiVoice needs ' + ES.need + ' good readings. ' + good.length + ' so far: read the ones marked again.', samples: pubSamples() }
      const embs = good.slice(0, 8).map(x => x.emb), emb = mean(embs); let sp = SP.speakers.find(x => x.id === ES.id)
      if (sp) Object.assign(sp, { emb, samples: embs, n: embs.length, at: now() }); else { sp = { id: 's' + crypto.randomBytes(3).toString('hex'), name: ES.name, me: ES.me, emb, samples: embs, n: embs.length, at: now() }; SP.speakers.push(sp) }
      ES = null; saveSpeakers(); const c = calibrate(); send({ type: 'llvoice', status: status() }); return { ok: true, id: sp.id, readings: embs.length, calib: c } }
    if (p.op === 'cancel' && ES) { ES = null; enrollCb = () => {}; try { child && child.send({ t: 'enroll', on: false }) } catch {} return { ok: true } }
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
    if (p.op === 'delete') { SP.speakers = SP.speakers.filter(s => s.id !== p.id); saveSpeakers(); calibrate(); send({ type: 'llvoice', status: status() }); return { ok: true } }
    if (p.op === 'rename') { const s = SP.speakers.find(x => x.id === p.id); if (s) { s.name = txt(p.name, 30) || s.name; saveSpeakers() } return { ok: true } }
    return { error: 'unknown' }
  }
  const quick = p => {
    if ('paused' in p) { paused = !!p.paused; if (paused) cancelWaiting('cancelled: listening was paused') }
    // Emergency mute: the microphone is let go at once, the engine forgets what it was in the middle of hearing, anything
    // waiting to run is cancelled, and whatever the engine still reports from before is dropped (it carries the old number).
    // Unmuting starts clean the same way, so nothing said while muted, or just before, can run afterwards. Mute is kept
    // across a restart of the Bridge: it stays muted until the creator unmutes it.
    if ('muted' in p && !!p.muted !== muted) { muted = !!p.muted; D.muted = muted; saveDev(); gen++; uttDone = null; pttUntil = 0
      if (muted) { cancelWaiting('cancelled by Emergency mute'); level = 0; micLive = false; if (ES) { ES = null; enrollCb = () => {} } capturing = false; capCb = null }
      try { child && child.send({ t: 'reset', gen }) } catch {} tellEar() }
    if ('practice' in p) practice = !!p.practice
    if ('ptt' in p) pttUntil = p.ptt ? now() + clamp(p.ms, 500, 15000, 6000) : 0
    send({ type: 'llvoice', status: status() }); return { ok: true, status: status() }
  }
  // LiveLobbi's own voices and sounds: commands are ignored while they play, on top of the voice check
  const hold = ms => { holdUntil = Math.max(holdUntil, now() + clamp(ms, 0, 15000, 1500)) }

  // A command typed instead of spoken (the voice page's command field): the creator's own commands first (with or without
  // the wake word), then the built-in phrases. It runs through the shared actions like a button: no voice check, since it was
  // typed on this computer; muted or not, a typed command still runs (muting is about the microphone).
  function typed(j) {
    if (!allowed()) return { ok: false, why: 'LobbiVoice is not open for this account' }
    let t = say(txt(j.text, 120)).trim(); if (!t) return { ok: false, why: 'Type a command first' }
    for (const w of [say(C.wake || ''), 'HEY LOBBY', 'HEY LOBBI', 'LOBBY', 'LOBBI'].filter(Boolean)) if (t.startsWith(w + ' ')) { t = t.slice(w.length + 1).trim(); break }
    const run = (id, args, name) => { if (!act || !act.has(id)) return { ok: false, why: name + ' is not available on this computer right now', name }; const r = act.run(id, args || {}, { src: 'typed' }); note({ kind: 'command', name, phrase: t.toLowerCase(), typed: true, ok: !!r.ok, why: r.ok ? 'done (typed)' : r.why }); return Object.assign({ name, id }, r) }
    for (const c of [...C.commands].sort((a, b) => (b.priority || 5) - (a.priority || 5))) {
      if (!c.on || !c.action || !c.action.id) continue
      if (c.phrases.some(p => variants(p, true).concat(variants(p, false)).includes(t))) return run(c.action.id, c.action.args, c.name)
    }
    const b = builtIn(t); if (b) return run(b.id, b.args, b.name)
    // more than one command in a sentence: each part in order. After a game is put on stream the next part waits for it to load.
    const own = part => { for (const c of [...C.commands].sort((a, b) => (b.priority || 5) - (a.priority || 5))) if (c.on && c.action && c.action.id && c.phrases.some(p => variants(p, true).concat(variants(p, false)).includes(part))) return { id: c.action.id, args: c.action.args, name: c.name }; return builtIn(part) }
    const parts = compound(t, own)
    if (parts) {
      const missing = parts.find(x => !act || !act.has(x.id)); if (missing) return { ok: false, why: missing.name + ' is not available on this computer right now', name: missing.name }
      const first = run(parts[0].id, parts[0].args, parts[0].name); if (!first.ok) return first
      let wait = 0; parts.slice(1).forEach((x, i) => { wait += parts[i].id === 'game.play' ? 4000 : 900; const tm = setTimeout(() => run(x.id, x.args, x.name), wait); if (tm.unref) tm.unref() })
      return Object.assign({}, first, { name: parts.map(x => x.name).join(', then '), steps: parts.map(x => x.id) })
    }
    return { ok: false, why: 'No command matches "' + t.toLowerCase() + '". Try one of your command phrases, or: play hang on, spin the wheel, next game, go back, clear the screen. Join two with "then".' }
  }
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
        if (p === '/api/voice/config') { const r = setConfig(j); return json(Object.assign({}, r, pub()), r.error ? 400 : 200) }
        if (p === '/api/voice/calibrate') { const r = await capture(j); return json(Object.assign({}, r, { threshold: pub().threshold, status: status() }), r.error ? 400 : 200) }
        if (p === '/api/voice/command') { const r = command(j); return json(Object.assign({}, r, pub()), r.error ? 400 : 200) }
        if (p === '/api/voice/enroll') { const r = await enroll(j); return json(Object.assign({}, r, { speakers: pub().speakers, enrolling: pub().enrolling, threshold: pub().threshold }), r.error ? 400 : 200) }
        if (p === '/api/voice/quick') return json(quick(j))
        if (p === '/api/voice/typed') { const r = typed(j); return json(r, r.ok ? 200 : 200) }
        if (p === '/api/voice/download') { download(); return json({ ok: true, download: dl }) }
        if (p === '/api/voice/clear') { diag.length = 0; return json({ ok: true }) }
      } catch (e) { return json({ error: 'That did not work.' }, 500) }
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  if (act) {
    act.register('voice.pause', { name: 'Pause or resume LobbiVoice', group: 'LobbiVoice' }, () => { quick({ paused: !paused }) })
    act.register('voice.mute', { name: 'Mute LobbiVoice (emergency)', group: 'LobbiVoice', cooldown: 0 }, () => { quick({ muted: true }) })
    act.register('voice.ptt', { name: 'Push to talk (hold to speak a command)', group: 'LobbiVoice', cooldown: 0 }, a => { quick({ ptt: true, ms: a && a.ms }) })
  }
  if (C.on) setTimeout(() => { if (allowed()) { start(); earWindow() } }, 1500).unref?.()
  // follow the account's access while running: listening stops at once when it is taken away and comes back when it returns
  const follow = () => { if (C.on && allowed()) { if (!child) start() } else if (child) stop(); tellEar(); earWindow() }
  // long sessions: ask the engine how much memory it holds once a minute; if it ever passes the cap, it is replaced with a
  // fresh one at a quiet moment (nothing being said, nothing waiting), which takes about a second
  const CAP = (+process.env.LL_VOICE_RSS_MB || 900) * 1048576
  setInterval(() => { if (!child || !ready) return; flush().then(() => { if (rss > CAP && level < 0.02 && !waiting.size && !ES && !capturing) { note({ kind: 'engine', ok: true, why: 'the voice engine was refreshed after a long session' }); stop(); setTimeout(start, 900) } }) }, 60000).unref?.()
  return { follow, route, onEar, hold, status, state: pub, setConfig, command, enroll, calibrate: capture, quick, download, stop, _heard: heard, _keywords: keywords, _engineMsg: onEngine, _gen: () => gen, _mem: () => flush().then(() => ({ rss, recycled })), _files: () => ({ DIR, F, SF, DF }), _engine: () => child, _labels: () => labelOf, _flush: flush, _ready: () => ready }
}

// the hidden microphone page: reads only the microphone the creator picked and sends 16 kHz sound to the Bridge on
// this computer. It never plays anything, never records to disk, and lets go of the microphone when LobbiVoice is off.
// It opens exactly the chosen device or nothing: no microphone chosen, the device unplugged, or the system offering a
// different one all end the same way, not listening, with the reason sent to the Bridge. It never falls back to another input.
export const EAR_HTML = `<!doctype html><meta charset="utf-8"><title>LobbiVoice microphone</title><body style="background:#0d0820;color:#cbbff2;font:600 14px system-ui;padding:20px">LobbiVoice microphone<script>
(() => {
  let ws, stream, ctx, node, want = { on: false, mic: '' }, cur = '', tried = '', busy = false, lost = false
  const keyOf = () => want.on && want.mic ? 'on:' + want.mic : ''
  const WS = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/voice-ear'
  const say = o => { try { ws && ws.readyState === 1 && ws.send(JSON.stringify(o)) } catch {} }
  const inputs = async () => (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput')
  async function devices() {
    try { const l = await inputs(); say({ t: 'devices', list: l.map(d => ({ id: d.deviceId, name: d.label || 'Microphone' })) })
      const there = !!want.mic && l.some(d => d.deviceId === want.mic)
      // the chosen microphone went away while it was open: stop, say why, and wait for that same one to come back
      if (stream && !there) { drop(); lost = true; say({ t: 'mic', name: '', id: '', error: 'Your microphone was unplugged, so LobbiVoice stopped listening' }) }
      else if (!stream && want.on && there && lost) { lost = false; apply() }
    } catch {}
  }
  function drop() { try { node && node.disconnect() } catch {} try { stream && stream.getTracks().forEach(t => t.stop()) } catch {} try { ctx && ctx.close() } catch {} node = stream = ctx = null; cur = '' }
  async function apply() {
    if (busy) return; busy = true
    try {
      const key = tried = keyOf()
      if (key === cur) return
      drop(); if (!key) { say({ t: 'mic', name: '', id: '' }); return }
      // only this microphone: no desktop sound, no stream sound. Echo cancelling keeps what your speakers play out of it.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: want.mic }, channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
      const tr = stream.getAudioTracks()[0], got = tr && tr.getSettings ? tr.getSettings().deviceId : ''
      if (!tr || (got && got !== want.mic)) { drop(); say({ t: 'mic', name: '', id: got || '', error: 'A different microphone answered, so LobbiVoice is not listening' }); return }
      ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
      const src = ctx.createMediaStreamSource(stream)
      const code = 'class P extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(1600);this.n=0}process(i){const c=i[0][0];if(c){for(let k=0;k<c.length;k++){this.b[this.n++]=c[k];if(this.n===1600){this.port.postMessage(this.b.slice(0));this.n=0}}}return true}}registerProcessor("ll-ear",P)'
      await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
      node = new AudioWorkletNode(ctx, 'll-ear'); node.port.onmessage = e => { if (ws && ws.readyState === 1 && ws.bufferedAmount < 400000) ws.send(e.data.buffer) }
      src.connect(node); cur = key; lost = false
      say({ t: 'mic', name: tr.label || 'Microphone', id: want.mic }); tr.onended = () => { drop(); lost = true; say({ t: 'mic', name: '', id: '', error: 'Your microphone was unplugged, so LobbiVoice stopped listening' }) }
      devices()
    } catch (e) { drop(); lost = !!(e && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')); say({ t: 'mic', name: '', id: '', error: e && e.name === 'NotAllowedError' ? 'Microphone permission was not given' : lost ? 'Your chosen microphone is not plugged in, so LobbiVoice is not listening' : 'The microphone could not be opened' }) }
    finally { busy = false; const k = keyOf(); if (k !== cur && k !== tried) apply() }
  }
  function connect() {
    ws = new WebSocket(WS); ws.binaryType = 'arraybuffer'
    ws.onopen = () => devices()
    ws.onmessage = e => { if (typeof e.data !== 'string') return; let m; try { m = JSON.parse(e.data) } catch { return } if (m.t === 'cfg') { want = { on: !!m.on, mic: String(m.mic || '') }; const k = keyOf(); if (k !== cur && (k !== tried || !k)) { lost = false; apply() } } }
    ws.onclose = () => { want.on = false; tried = 'x'; apply(); setTimeout(connect, 2000) }
  }
  navigator.mediaDevices.addEventListener && navigator.mediaDevices.addEventListener('devicechange', devices)
  window.__ear = { state: () => ({ open: !!stream, cur, want, lost }) }
  connect()
})()
</script>`
