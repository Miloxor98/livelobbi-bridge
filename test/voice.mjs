// LobbiVoice. Part A runs everywhere (rules, storage, decisions). Part B needs the native engine and the speaker model:
//   LL_VOICE_MODELS=/folder/with/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx node test/voice.mjs
// The voices in test/fixtures/voice are computer made (three different ones), so they prove the pipeline end to end:
// they are not a measure of how well real people are told apart.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { EventEmitter } from 'events'
import { createRequire } from 'module'
import { tally } from './tally.mjs'
import { makeActions } from '../actions.mjs'
import { makeVoice, say, variants, cosine, SPK, micKind, thresholds, LEVELS, EAR_HTML } from '../voice.mjs'
const T = tally('voice'), ok = T.ok, eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + ' (got ' + JSON.stringify(a) + ')')
const require = createRequire(import.meta.url)
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice-'))
let clock = 1_000_000
const ran = []
const mk = (extra = {}) => { const act = makeActions({ now: () => clock }); act.register('es.flash', { name: 'Flash', cooldown: 0 }, a => { ran.push('flash:' + a.text) }); act.register('es.hideall', { name: 'Hide', cooldown: 0 }, a => { ran.push('hide:' + a.on) }); act.register('account.reset', { name: 'Reset everything', sensitive: true }, () => { ran.push('RESET') })
  return { act, V: makeVoice(Object.assign({ HOME, act, pickMs: 0, now: () => clock, modelsDir: process.env.LL_VOICE_MODELS || path.join(HOME, 'none') }, extra)) } }

// ---------- A: rules ----------
eq(say('We have doubles!'), 'WE HAVE DOUBLES', 'a phrase becomes what it sounds like')
eq(say("let’s go"), "LET'S GO", 'curly apostrophes are fine')
eq(say('x2 now'), 'TIMES TWO NOW', 'numbers are said as words')
ok(variants('we have doubles', false).length === 1, 'exact matching listens for the phrase as written')
ok(variants('we have doubles', true).includes("WE'VE GOT DOUBLES"), 'flexible matching also answers to the usual other ways to say it')
ok(variants('show the welcome banner please', true).includes('SHOW WELCOME BANNER'), 'flexible matching ignores small filler words')
ok(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-9 && Math.abs(cosine([1, 0], [0, 1])) < 1e-9, 'voice prints are compared by angle')
{
  const { V } = mk(), s = V.state()
  ok(s.config.on === false, 'LobbiVoice starts switched off')
  ok(s.commands.length === 5 && s.commands.some(c => c.name === 'Doubles'), 'starter commands are there to edit')
  ok(!s.actions.some(a => a.id === 'account.reset'), 'sensitive actions are not offered for voice commands')
  const r = V.command({ op: 'add', cmd: { name: 'Welcome', phrases: ['show the welcome banner'], match: 'flexible', action: { id: 'es.flash', args: { text: 'HI' } }, cooldown: 5, group: 'Intro', fav: true } })
  ok(r.ok && V.state().commands[0].name === 'Welcome' && V.state().commands[0].fav, 'a command can be added with a group and a favourite mark')
  V.command({ op: 'set', id: r.id, cmd: { name: 'Welcome banner', priority: 9 } }); ok(V.state().commands[0].name === 'Welcome banner' && V.state().commands[0].phrases.length === 1, 'editing one thing keeps the rest')
  const d = V.command({ op: 'dup', id: r.id }); ok(d.ok && V.state().commands[1].on === false && V.state().commands[1].name === 'Welcome banner copy', 'a copy starts switched off')
  V.command({ op: 'del', id: d.id }); ok(!V.state().commands.some(c => c.id === d.id), 'a command can be deleted')
  ok(V.command({ op: 'add', cmd: { name: 'x', phrases: ['a'] } }).ok && V.state().commands[0].phrases.length === 0, 'a one-letter phrase is refused as too short to tell apart')
  V.setConfig({ strict: 5, sens: -2, mode: 'nonsense', wake: 'x' }); const c = V.state().config
  ok(c.strict === 0.8 && c.sens === 0 && c.mode === 'natural' && c.wake === 'hey lobby', 'settings stay inside safe ranges')
  // decisions, with made-up voice prints
  const me = Array.from({ length: 8 }, (_, i) => i === 0 ? 1 : 0), other = Array.from({ length: 8 }, (_, i) => i === 1 ? 1 : 0)
  const dbl = V.state().commands.find(c => c.name === 'Doubles'), hit = { cmd: dbl.id, phrase: 'WE HAVE DOUBLES' }
  V.setConfig({ strict: 0.45 })
  let e = V._heard(hit, me, 1.2); ok(!e.ok && /no voice is enrolled/.test(e.why), 'with the voice check on and nobody enrolled, nothing runs')
  fs.writeFileSync(path.join(HOME, 'voice', 'speakers.json'), JSON.stringify({ speakers: [{ id: 's1', name: 'Milo', me: true, emb: me, n: 1, at: 1 }, { id: 's2', name: 'Hazel', me: false, emb: other, n: 1, at: 1 }] }))
  await new Promise(r => setTimeout(r, 300))
}
{
  const { V } = mk(), me = [1, 0, 0, 0, 0, 0, 0, 0], other = [0, 1, 0, 0, 0, 0, 0, 0], third = [0, 0, 1, 0, 0, 0, 0, 0]
  ok(V.state().speakers.length === 2 && V.state().commands[0].name === 'x', 'commands and voices are still there after a restart')
  ok(!('emb' in V.state().speakers[0]), 'voice prints never leave the Bridge')
  const dbl = V.state().commands.find(c => c.name === 'Doubles'), hit = { cmd: dbl.id, phrase: 'WE HAVE DOUBLES' }
  let e = V._heard(hit, me, 1.2); ok(e.ok && e.verified === true && e.speaker === 'Milo' && ran.at(-1) === 'flash:x2', 'the creator says it: it runs')
  clock += 1000; e = V._heard(hit, me, 1.2); ok(!e.ok && /cooling down/.test(e.why) && e.cooldown > 0, 'said again inside the cooldown: refused, with the seconds left')
  clock += 5000; e = V._heard(hit, third, 1.2); ok(!e.ok && /not an enrolled voice/.test(e.why) && e.verified === false, 'an unknown voice (an opponent, a guest): refused, with the match score')
  e = V._heard(hit, other, 1.2); ok(!e.ok && /Hazel, who may not use/.test(e.why), 'another enrolled voice that this command is not set for: refused by name')
  V.command({ op: 'set', id: dbl.id, cmd: { who: ['s2'] } }); e = V._heard(hit, other, 1.2); ok(e.ok, 'a command can be given to an extra enrolled voice')
  V.command({ op: 'set', id: dbl.id, cmd: { who: 'me', cooldown: 0 } })
  clock += 5000; V.quick({ paused: true }); e = V._heard(hit, me, 1); ok(!e.ok && /paused/.test(e.why), 'paused: heard but not run'); V.quick({ paused: false })
  V.quick({ muted: true }); e = V._heard(hit, me, 1); ok(!e.ok && /muted/.test(e.why), 'emergency mute: nothing runs'); V.quick({ muted: false })
  V.setConfig({ mode: 'ptt' }); clock += 1000; e = V._heard(hit, me, 1); ok(!e.ok && /push to talk/.test(e.why), 'push to talk mode: ignored unless the key is held')
  V.quick({ ptt: true, ms: 3000 }); clock += 1000; e = V._heard(hit, me, 1); ok(e.ok, 'push to talk held: it runs'); V.setConfig({ mode: 'natural' })
  clock += 1000; V.hold(2000); e = V._heard(hit, me, 1); ok(!e.ok && /LiveLobbi was speaking/.test(e.why), 'ignored while LiveLobbi itself is talking')
  clock += 3000; const n = ran.length; V.quick({ practice: true }); e = V._heard(hit, me, 1); ok(e.ok && e.practice && ran.length === n, 'practice mode: accepted, shown, and nothing is sent to the stream'); V.quick({ practice: false })
  const s = V.command({ op: 'add', cmd: { name: 'Danger', phrases: ['reset my account'], action: { id: 'account.reset' } } })
  clock += 1000; e = V._heard({ cmd: s.id, phrase: 'RESET MY ACCOUNT' }, me, 1); ok(!e.ok && !ran.includes('RESET') && /only runs from a button/.test(e.why), 'a sensitive action never runs from voice, even in the right voice')
  V.setConfig({ verify: false }); clock += 1000; e = V._heard(hit, null, 1); ok(e.ok && e.verified === null, 'voice check off: any voice on the chosen microphone may run it')
  V.setConfig({ verify: true })
  const st = V.state(); ok(st.diag.length >= 10 && st.diag[0].at && 'why' in st.diag[0] && st.diag.every(d => !('text' in d) && !('audio' in d)), 'the diagnostics list holds decisions about command phrases only')
  ok(st.diag.every(d => !d.phrase || st.commands.some(c => c.phrases.map(p => say(p).toLowerCase()).some(p => d.phrase.includes(p) || p.includes(d.phrase))) || d.phrase === 'reset my account'), 'no other speech is written down')
  // the HTTP side refuses pages that are not LiveLobbi
  let code = 0; V.route(new URL('http://x/api/voice'), { method: 'GET', headers: {} }, { writeHead: c => { code = c }, end: () => {} }, {}, { okOrigin: () => false }); ok(code === 403, 'other websites cannot read or change LobbiVoice')
  await new Promise(r => setTimeout(r, 300))
  ok(fs.statSync(path.join(HOME, 'voice', 'speakers.json')).size > 20 && JSON.parse(fs.readFileSync(path.join(HOME, 'voice', 'config.json'))).commands.length >= 6, 'settings and voices are saved on this computer')
}

// ---------- A2: hardening rules (no engine needed) ----------
const wait = ms => new Promise(r => setTimeout(r, ms))
const fakeEar = () => { const ws = new EventEmitter(); ws.sent = []; ws.closed = false; ws.send = m => ws.sent.push(JSON.parse(m)); ws.close = () => { ws.closed = true }; ws.say = o => ws.emit('message', Buffer.from(JSON.stringify(o)), false); return ws }
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(f => f.isDirectory() ? walk(path.join(d, f.name)) : [path.join(d, f.name)])
{
  // which microphone: remembered on this computer only, never a stand-in, never the computer's own sound, never a silent swap
  const H = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice-mic-')), puts = []
  const sync = { get: () => null, put: (k, v) => { puts.push(JSON.stringify([k, v])) } }
  const act = makeActions({ now: () => clock }), V = makeVoice({ HOME: H, act, pickMs: 0, now: () => clock, sync, modelsDir: path.join(H, 'none') })
  eq([micKind({ id: 'default', name: 'Default - USB Mic' }), micKind({ id: 'communications', name: 'Communications - Headset' }), micKind({ id: 'a1', name: 'Stereo Mix (Realtek Audio)' }), micKind({ id: 'a2', name: 'BlackHole 2ch' }), micKind({ id: 'a3', name: 'Monitor of Built-in Audio' }), micKind({ id: 'a4', name: 'CABLE Output (VB-Audio Virtual Cable)' }), micKind({ id: 'a5', name: 'Shure MV7' }), micKind({ id: 'a6', name: 'MacBook Pro Microphone' })],
    ['alias', 'alias', 'system', 'system', 'system', 'system', 'mic', 'mic'], 'inputs are sorted into real microphones, computer-sound inputs and system stand-ins')
  const ear = fakeEar(); V.onEar(ear); V.setConfig({ on: true })
  ear.say({ t: 'devices', list: [{ id: 'default', name: 'Default - Shure MV7' }, { id: 'communications', name: 'Communications - Headset' }, { id: 'mix', name: 'Stereo Mix (Realtek Audio)' }, { id: 'shure', name: 'Shure MV7' }] })
  let st = V.state()
  ok(st.devices.find(d => d.id === 'mix').kind === 'system' && st.devices.find(d => d.id === 'default').kind === 'alias' && st.devices.find(d => d.id === 'shure').kind === 'mic', 'the Bridge marks each input the microphone page reports')
  ok(st.status.on && !st.status.micChosen && !st.status.listening && /Choose your microphone/.test(st.status.micWhy) && ear.sent.at(-1).on === false, 'switched on with no microphone chosen: nothing is opened, and it says to choose one')
  let r = V.setConfig({ mic: 'default' }); ok(r.error && V.state().config.mic === '', '"Default" is refused: ' + r.error)
  r = V.setConfig({ mic: 'communications' }); ok(r.error && V.state().config.mic === '', '"Communications" is refused')
  r = V.setConfig({ mic: 'mix' }); ok(r.error && /computer sound/.test(r.error) && V.state().config.mic === '' && ear.sent.at(-1).on === false, 'a computer-sound input (Stereo Mix) is refused unless confirmed on purpose')
  r = V.setConfig({ mic: 'shure' }); ok(r.ok && V.state().config.mic === 'shure' && V.state().config.micName === 'Shure MV7' && ear.sent.at(-1).on === true && ear.sent.at(-1).mic === 'shure', 'a real microphone is accepted and the page is told to open exactly that one')
  ok(!V.state().status.micLive, 'until the page says the microphone is open, it does not show as live')
  ear.say({ t: 'mic', name: 'Shure MV7', id: 'shure' }); st = V.state().status
  ok(st.micLive && st.micName === 'Shure MV7' && st.micWhy === '', 'the open microphone is named: ' + st.micName)
  ear.say({ t: 'mic', name: 'Headset', id: 'other-id' }); st = V.state().status
  ok(!st.micLive && /different microphone/.test(st.micWhy), 'another input answering instead of the chosen one counts as not listening: ' + st.micWhy)
  ear.say({ t: 'mic', name: 'Shure MV7', id: 'shure' }); let dn = V.state().diag.length
  ear.say({ t: 'mic', name: '', id: '', error: 'Your microphone was unplugged, so LobbiVoice stopped listening' }); ear.say({ t: 'mic', name: '', id: '', error: 'Your microphone was unplugged, so LobbiVoice stopped listening' }); st = V.state()
  ok(!st.status.micLive && !st.status.listening && /unplugged/.test(st.status.micWhy) && st.diag.length === dn + 1 && st.diag[0].kind === 'mic' && st.config.mic === 'shure', 'the microphone disappears: listening stops, the reason is shown once, and the choice is kept (no other input is used)')
  ok(!ear.sent.some(m => m.mic && m.mic !== 'shure'), 'the page was never told to open any input but the chosen one')
  // a second copy of the microphone page: the first is closed and no longer listened to
  const ear2 = fakeEar(); V.onEar(ear2); ear.say({ t: 'mic', name: 'Shure MV7', id: 'shure' })
  ok(ear.closed && !V.state().status.micLive, 'a second microphone page replaces the first, and the old one is ignored (sound cannot arrive twice)')
  r = V.setConfig({ mic: 'mix', confirm: true }); ok(r.ok && V.state().config.mic === 'mix', 'a computer-sound input can still be chosen on purpose, with a confirmation')
  V.setConfig({ mic: 'shure' }); await wait(350)
  const dev = JSON.parse(fs.readFileSync(path.join(H, 'voice', 'device.json'), 'utf8')), cfg = JSON.parse(fs.readFileSync(path.join(H, 'voice', 'config.json'), 'utf8'))
  ok(dev.mic === 'shure' && !('mic' in cfg) && !('micName' in cfg) && puts.length > 0 && !puts.some(x => /shure|"mic"|emb/.test(x)), 'the microphone is kept in a this-computer file: it is not in the synced settings')
  // an older settings file that carried the microphone: moved to this computer's file
  const H2 = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice-old-')); fs.mkdirSync(path.join(H2, 'voice')); fs.writeFileSync(path.join(H2, 'voice', 'config.json'), JSON.stringify({ on: false, mic: 'abc123', micName: 'Old Mic', strict: 0.5, seeded: true, commands: [], at: 5 }))
  const V2 = makeVoice({ HOME: H2, act: makeActions({ now: () => clock }), now: () => clock, modelsDir: path.join(H2, 'none') })
  ok(V2.state().config.mic === 'abc123' && V2.state().config.level === 'custom' && V2.state().threshold.now === 0.5, 'settings from the earlier version carry over (microphone, and a threshold set by hand stays as set)')
  const V3 = makeVoice({ HOME: H, act: makeActions({ now: () => clock }), now: () => clock, modelsDir: path.join(H, 'none') })
  ok(V3.state().config.mic === 'shure' && V3.state().config.micName === 'Shure MV7' && V3.state().config.on === true, 'after a restart the same microphone is still the chosen one')
  V.setConfig({ on: false }); V3.setConfig({ on: false })
  ok(/deviceId: \{ exact: want\.mic \}/.test(EAR_HTML) && !/deviceId: want\.mic \?/.test(EAR_HTML) && !/getDisplayMedia|desktopCapturer|chromeMediaSource/.test(EAR_HTML), 'the microphone page asks for exactly the chosen device and has no way to capture desktop or tab sound')
}
{
  // thresholds from measured numbers
  let t = thresholds([0.7], [0.1, 0.3]); eq(t, { thr: { strict: 0.6, normal: 0.5, lenient: 0.42 }, gap: 0.4, ok: true }, 'the threshold sits between the closest other voice and the creator: strict nearer the creator, lenient nearer the others')
  t = thresholds([0.5], [0.47]); ok(!t.ok && t.thr.normal === 0.48 && t.thr.strict === 0.48, 'when another voice scores as high as the creator, it says so instead of pretending a threshold can tell them apart')
  ok(LEVELS.strict > LEVELS.normal && LEVELS.normal > LEVELS.lenient, 'without a calibration, fixed strict, normal and lenient numbers apply')
}
{
  // emergency mute, pending commands, double triggers, uncertain voices
  const H = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice-hard-')), sent = []; ran.length = 0
  const act = makeActions({ now: () => clock, send: e => sent.push(e) }); act.register('es.flash', { name: 'Flash', cooldown: 0 }, a => { ran.push('flash:' + a.text) }); act.register('es.hideall', { name: 'Hide', cooldown: 0 }, a => { ran.push('hide:' + a.on) })
  const mkV = () => makeVoice({ HOME: H, act, pickMs: 0, now: () => clock, modelsDir: path.join(H, 'none') })
  let V = mkV(); const v8 = (a, b = 0, c = 0) => [a, b, c, 0, 0, 0, 0, 0], me = v8(1), hazel = v8(0, 1)
  fs.writeFileSync(path.join(H, 'voice', 'speakers.json'), JSON.stringify({ speakers: [{ id: 's1', name: 'Milo', me: true, emb: me, n: 1, at: 1 }, { id: 's2', name: 'Hazel', me: false, emb: hazel, n: 1, at: 1 }] })); V = mkV()
  const dbl = V.state().commands.find(c => c.name === 'Doubles'), tri = V.state().commands.find(c => c.name === 'Triples'), hit = { cmd: dbl.id, phrase: 'WE HAVE DOUBLES' }, hit3 = { cmd: tri.id, phrase: 'WE HAVE TRIPLES' }
  for (const c of [dbl, tri]) V.command({ op: 'set', id: c.id, cmd: { cooldown: 0 } })
  // uncertain matches (threshold 0.45 normal, 0.05 band)
  const at = s => v8(s, 0, Math.sqrt(1 - s * s))
  clock += 5000; let e = V._heard(hit, at(0.47), 1.2); ok(e.ok && e.need === 0.45 && e.score === 0.47, 'just over the bar: accepted (match ' + e.score + ', needs ' + e.need + ')')
  clock += 5000; e = V._heard(hit, at(0.42), 1.2); ok(!e.ok && e.uncertain === true && /not sure it was you \(match 42%, needs 45%\)/.test(e.why), 'just under the bar: refused as uncertain, with both numbers (' + e.why + ')')
  clock += 5000; e = V._heard(hit, at(0.30), 1.2); ok(!e.ok && !e.uncertain && /not an enrolled voice/.test(e.why), 'well under the bar: refused as not the creator')
  clock += 5000; e = V._heard(hit, [0.72, 0.69, 0, 0, 0, 0, 0, 0], 1.2); ok(!e.ok && e.uncertain && /not sure whose voice/.test(e.why), 'about as close to another enrolled voice as to the creator: refused as uncertain (' + e.why + ')')
  clock += 5000; e = V._heard(hit, me, 0.4); ok(!e.ok && e.uncertain && /too little speech/.test(e.why), 'too little speech to judge: refused as uncertain')
  V.setConfig({ level: 'strict' }); clock += 5000; e = V._heard(hit, at(0.5), 1.2); ok(!e.ok && e.need === 0.55 && e.strictness === 'strict', 'Strict raises the bar (needs ' + e.need + ')')
  V.setConfig({ level: 'lenient' }); clock += 5000; e = V._heard(hit, at(0.4), 1.2); ok(e.ok && e.need === 0.38, 'Lenient lowers it (needs ' + e.need + ')'); V.setConfig({ level: 'normal' })
  // one sentence, one command
  let n = ran.length; clock += 5000
  V._engineMsg({ t: 'hit', label: 'x', gen: V._gen() })   // unknown label: nothing
  const labels = () => [...V._labels().entries()]
  V.setConfig({ on: false })   // labels are built when the engine asks; build them by hand for this part
  const H1 = (h, utt, emb = me) => V._heard(h, emb, 1.2, { utt })
  e = H1(hit, 700); const e2 = H1(hit, 700), e3 = H1(hit3, 700)
  ok(e.ok && !e2.ok && !e3.ok && /already answered this sentence/.test(e2.why) && /already answered/.test(e3.why) && ran.length === n + 1, 'the same sentence reported three times (twice the same command, once another): it runs once')
  clock += 500; e = H1(hit3, 701); ok(e.ok && ran.at(-1) === 'flash:x3', 'the next sentence runs normally')
  ok(sent.filter(x => x.type === 'llaction').length === ran.length, 'each accepted command reached the stream exactly once')
  // commands with a delay: pending until it passes
  V.command({ op: 'set', id: dbl.id, cmd: { delay: 0.25 } }); n = ran.length; clock += 5000
  e = H1(hit, 800); ok(!e.ok && e.pending === true && V.state().status.waiting === 1 && ran.length === n, 'a command with a delay waits first')
  e = H1(hit, 801); ok(!e.ok && /already waiting/.test(e.why), 'said again while it waits: it is not queued twice')
  await wait(400); ok(ran.length === n + 1 && V.state().diag[0].ok && V.state().status.waiting === 0, 'when the delay passes, it runs once')
  // emergency mute cancels what is pending, and nothing fires until unmuted
  clock += 5000; n = ran.length; e = H1(hit, 802); ok(e.pending, 'a command is pending')
  const g0 = V._gen(); V.quick({ muted: true })
  ok(V.state().status.muted && V.state().status.waiting === 0 && V.state().diag[0].cancelled && /Emergency mute/.test(V.state().diag[0].why), 'Emergency mute cancels the pending command at once')
  await wait(400); ok(ran.length === n, 'and it never runs, even after its delay has passed')
  e = H1(hit3, 803); ok(!e.ok && /muted/.test(e.why) && ran.length === n, 'while muted, a heard command is refused')
  V.quick({ ptt: true, ms: 5000 }); V.quick({ muted: true }); ok(V.state().status.muted, 'muting twice changes nothing')
  const dn = V.state().diag.length; V._engineMsg({ t: 'hit', label: 'whatever', gen: g0, utt: 804 })
  V.quick({ muted: false }); const g1 = V._gen()
  ok(g1 !== g0, 'mute and unmute each start a new listening period')
  // something the engine heard before the mute arrives late, after unmuting: dropped without a trace
  const lab = 'late_0'; V._labels().set(lab, hit3); V._engineMsg({ t: 'hit', label: lab, emb: me, secs: 1.2, gen: g0, utt: 805 }); V._engineMsg({ t: 'hit', label: lab, emb: me, secs: 1.2, gen: g0 + 1, utt: 805 })
  ok(ran.length === n && V.state().diag.length === dn, 'a command heard before the mute and reported after unmuting is dropped')
  clock += 500; V._engineMsg({ t: 'hit', label: lab, emb: me, secs: 1.2, gen: g1, utt: 806 }); ok(ran.length === n + 1 && ran.at(-1) === 'flash:x3', 'after unmuting, a new command runs')
  // Pause also cancels a pending command; muted survives a restart
  clock += 5000; n = ran.length; e = H1(hit, 807); V.quick({ paused: true }); await wait(400); ok(e.pending && ran.length === n && /paused/.test(V.state().diag[0].why), 'Pause cancels a pending command too'); V.quick({ paused: false })
  V.quick({ muted: true }); const V4 = mkV(); ok(V4.state().status.muted === true, 'still muted after the Bridge restarts (it stays muted until you unmute)'); V4.quick({ muted: false })
  // the diagnostics list: bounded, memory only, explains every decision
  for (let i = 0; i < 80; i++) { clock += 10; V._heard(hit3, at(0.1), 1.2, { utt: 900 + i }) }
  const st = V.state(); ok(st.diag.length === st.diagKeeps && st.diagKeeps === 50, 'the diagnostics list never holds more than its last ' + st.diagKeeps + ' entries')
  const d0 = st.diag[0]; ok(d0.phrase === 'we have triples' && typeof d0.score === 'number' && d0.need === 0.45 && d0.ok === false && d0.why && 'cooldown' in d0 && d0.strictness === 'normal', 'each entry has the phrase, the voice score, the score needed, accepted or not, why, and the cooldown')
  await wait(350); const files = walk(H).map(f => path.relative(H, f)).sort()
  eq(files, ['voice/config.json', 'voice/device.json', 'voice/speakers.json'], 'only settings, voice prints and this-computer choices are on disk')
  ok(!files.some(f => /triples|not an enrolled|"diag"/.test(fs.readFileSync(path.join(H, f), 'utf8').replace(/"phrases":\[[^\]]*\]/g, ''))), 'what was heard and decided is not written to disk')
  await V.route(new URL('http://x/api/voice/clear'), Object.assign(new EventEmitter(), { method: 'POST', headers: {} }), { writeHead: () => {}, end: () => {} }, {}, {})
}

// ---------- B: the real engine on real sound ----------
const model = path.join(process.env.LL_VOICE_MODELS || '', SPK.file)
let native = true; try { require('sherpa-onnx-node') } catch { native = false }
if (!native || !fs.existsSync(model)) { console.log('  (skipped: engine tests need sherpa-onnx-node and the speaker model; set LL_VOICE_MODELS)') } else {
  const S = require('sherpa-onnx-node'), FX = new URL('./fixtures/voice/', import.meta.url).pathname
  const H2 = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice2-')); ran.length = 0
  const tmpBefore = new Set(fs.readdirSync(os.tmpdir()))
  const act = makeActions({ now: () => clock }); act.register('es.flash', { name: 'Flash', cooldown: 0 }, a => { ran.push('flash:' + a.text) }); act.register('es.hideall', { name: 'Hide', cooldown: 0 }, a => { ran.push('hide:' + a.on) })
  const V = makeVoice({ HOME: H2, act, now: () => clock, modelsDir: process.env.LL_VOICE_MODELS })
  let ws = fakeEar(); const micOn = () => ws.say({ t: 'mic', name: 'Test microphone', id: 'm1' })
  V.onEar(ws); ws.say({ t: 'devices', list: [{ id: 'm1', name: 'Test microphone' }] }); V.setConfig({ on: true, verify: true, mic: 'm1' }); micOn()
  for (let i = 0; i < 100 && !V._ready(); i++) await new Promise(r => setTimeout(r, 100))
  ok(V._ready(), 'the engine starts in its own process')
  const wav = name => S.readWave(FX + name + '.wav').samples
  const join = (...xs) => { const o = new Float32Array(xs.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of xs) { o.set(x, p); p += x.length } return o }
  const quiet = secs => new Float32Array(Math.round(16000 * secs))
  const feed = async x => { for (let i = 0; i < x.length; i += 1600) { const c = x.slice(i, i + 1600); ws.emit('message', Buffer.from(c.buffer, c.byteOffset, c.byteLength), true) } await V._flush(); clock += Math.round(x.length / 16) + 50 }
  const play = async name => { await feed(join(typeof name === 'string' ? wav(name) : name || quiet(0), quiet(1.5))); return V.state().diag }
  const post = async (pth, body) => { let out = null; const req = Object.assign(new EventEmitter(), { method: 'POST', headers: {} }); V.route(new URL('http://x/api/voice' + pth), req, { writeHead: () => {}, end: b => { out = JSON.parse(b) } }, {}, {}); req.emit('data', JSON.stringify(body)); req.emit('end'); for (let i = 0; i < 200 && !out; i++) { await V._flush(); await wait(20) } return out }

  // ---- enrolment: five readings, each judged, one read again ----
  ok(V.enroll({ op: 'begin', name: 'Milo' }).ok && V.state().enrolling.need === 5, 'enrolment asks for five readings')
  const reading = async (i, x) => { V.enroll({ op: 'record', i }); await feed(join(x, quiet(0.3))); return V.enroll({ op: 'stop' }) }
  const READ = [wav('amy_enroll1'), wav('amy_enroll2'), wav('amy_enroll3'), wav('amy_chat'), join(wav('amy_doubles'), wav('amy_triples'), wav('amy_hideall'), wav('amy_lobbi_doubles'))]
  let q = []; for (let i = 0; i < 3; i++) q.push((await reading(i, READ[i])).sample)
  ok(q.every(x => x.grade === 'good' && x.secs > 2 && x.level > 0.05), 'each reading comes back with its quality (seconds of speech, level, verdict): ' + q.map(x => x.grade + ' ' + x.secs + 's').join(', '))
  let r = await reading(3, wav('amy_letsgo')); ok(r.sample.grade === 'poor' && /Too short/.test(r.sample.why), 'a reading that is too short is marked: ' + r.sample.why)
  r = await reading(4, wav('ryan_enroll1')); ok(r.sample.grade === 'poor' && /Does not sound like/.test(r.sample.why) && r.sample.match < 0.5, 'a reading in another voice is marked: ' + r.sample.why + ' (match ' + r.sample.match + ')')
  r = V.enroll({ op: 'save' }); ok(r.error && /needs 5 good readings\. 3 so far/.test(r.error) && V.state().speakers.length === 0, 'saving with fewer than five good readings is refused: ' + r.error)
  r = await reading(3, READ[3]); const r5 = await reading(4, READ[4])
  ok(r.sample.grade !== 'poor' && r5.sample.grade !== 'poor' && r5.samples.filter(x => x.grade !== 'poor').length === 5, 'the two marked readings are read again on their own; the other three are kept (' + r5.samples.map(x => x.grade + (x.match != null ? ' ' + x.match : '')).join(', ') + ')')
  const en = V.enroll({ op: 'save' }); ok(en.ok && en.readings === 5 && V.state().speakers[0].samples === 5 && V.state().speakers[0].me, 'five good readings make the voice print')
  ok(!walk(H2).some(f => /\.(wav|pcm|webm|ogg|raw|mp3)$/.test(f)), 'no recording is kept, only the voice print')
  // ---- calibration: the threshold comes from measured numbers ----
  let th = V.state().threshold, c = th.calib
  ok(c && c.pos.n === 5 && c.neg.reference === 2 && c.ok && th.levels.strict > th.levels.normal && th.levels.normal > th.levels.lenient && th.now === th.levels.normal, 'saving measures a threshold: own readings ' + c.pos.min + ' to ' + c.pos.mean + ', closest other voice ' + c.neg.max + ' (' + c.neg.n + ' voices) -> strict ' + th.levels.strict + ', normal ' + th.levels.normal + ', lenient ' + th.levels.lenient)
  ok(c.neg.reference === 2, 'the reference voice that is this same voice is left out, so it cannot spoil the measurement')
  // the creator says a few commands (how short phrases really score)
  r = await post('/calibrate', { op: 'start', who: 'me' }); await feed(join(wav('amy_doubles'), wav('amy_triples'), wav('amy_hideall'), wav('amy_lobbi_doubles'), quiet(0.3))); r = await post('/calibrate', { op: 'stop' })
  ok(r.ok && r.who === 'me' && r.heard.windows >= 2 && r.calib.pos.commands === r.heard.windows, 'the creator says a few commands: ' + r.heard.windows + ' short pieces scored ' + r.heard.min + ' to ' + r.heard.max)
  // "play your opponent's audio now": other voices through the microphone
  r = await post('/calibrate', { op: 'start', who: 'other' }); ok(V.state().status.capturing === 'other', 'capturing another voice shows in the status')
  let dn0 = V.state().diag.length; await feed(join(wav('ryan_chat'), wav('ryan_doubles'), wav('alan_chat'), wav('alan_triples'), quiet(0.3))); r = await post('/calibrate', { op: 'stop' })
  ok(r.ok && r.who === 'other' && r.heard.windows >= 4 && r.calib.neg.captured === r.heard.windows && V.state().diag.length === dn0, 'opponent audio through the microphone: ' + r.heard.windows + ' pieces, closest ' + r.heard.max + '; no command runs while capturing')
  th = V.state().threshold; c = th.calib
  ok(c.ok && c.gap > 0.2 && th.levels.normal > c.neg.max + 0.05 && th.levels.normal < c.pos.floor - 0.05, 'the threshold sits clear of both: other voices reach ' + c.neg.max + ', own commands start at ' + c.pos.floor + ', normal is ' + th.levels.normal + ' (strict ' + th.levels.strict + ', lenient ' + th.levels.lenient + ')')
  const dev = JSON.parse(fs.readFileSync(path.join(H2, 'voice', 'device.json'), 'utf8'))
  ok(dev.neg.every(v => typeof v === 'number') && dev.pos.every(v => typeof v === 'number') && !JSON.stringify(dev).includes('emb') && JSON.stringify(dev).length < 4000, 'of the other voices only the scores are kept: no voice print of anyone else, no sound')
  console.log('  measured: calibration ' + JSON.stringify({ pos: c.pos, neg: c.neg, gap: c.gap, thr: c.thr }))

  // ---- commands on real sound ----
  let d = await play('amy_doubles'); ok(d[0] && d[0].ok && d[0].name === 'Doubles' && d[0].verified && d[0].need === th.levels.normal && ran.at(-1) === 'flash:x2', 'enrolled voice says "we have doubles": x2 runs (voice match ' + (d[0] && d[0].score) + ', needs ' + (d[0] && d[0].need) + ')')
  d = await play('amy_triples'); ok(d[0].ok && ran.at(-1) === 'flash:x3', '"we have triples": x3 runs (' + d[0].why + ', match ' + d[0].score + ')')
  await play('amy_hideall')   // the small model does not catch every phrase every time; how often it does is measured at the end
  let n = ran.length, dn = V.state().diag.length
  d = await play('ryan_doubles'); ok(d.length === dn + 1 && !d[0].ok && d[0].verified === false && ran.length === n, 'a different voice says the same words: refused (voice match ' + d[0].score + ', needs ' + d[0].need + ': ' + d[0].why + ')')
  d = await play('alan_triples'); ok(!d[0].ok && d[0].verified === false && ran.length === n, 'a third voice: refused (voice match ' + d[0].score + ')')
  // creator-only and uncertain: the creator's phrase with another voice talking over it at the same time
  { const a = wav('amy_doubles'), b = wav('ryan_chat'), mix = new Float32Array(a.length); for (let i = 0; i < a.length; i++) mix[i] = 0.5 * a[i] + 0.9 * (b[i + 8000] || 0)
    dn = V.state().diag.length; n = ran.length; d = await play(mix); const got = d.length - dn
    ok(ran.length === n && (got === 0 || (!d[0].ok && d[0].verified === false)), 'the creator and another voice talking at once: nothing runs (' + (got ? 'match ' + d[0].score + ', needs ' + d[0].need + ': ' + d[0].why : 'no command phrase was made out') + ')') }
  // strict: a real but weaker match is refused rather than guessed
  V.setConfig({ level: 'strict' }); dn = V.state().diag.length; n = ran.length; d = await play('amy_letsgo'); V.command({ op: 'set', id: V.state().commands.find(x => x.name === "Let's go").id, cmd: { on: true } }); await wait(300); await V._flush()
  d = await play('amy_letsgo'); const lg = d.find(x => x.name === "Let's go")
  console.log('  measured: "let\'s go" (0.9s) by the enrolled voice on Strict: ' + (lg ? 'match ' + lg.score + ', needs ' + lg.need + ', ' + (lg.ok ? 'accepted' : lg.why) : 'not heard'))
  ok(!lg || lg.ok === (lg.score >= lg.need), 'on Strict the decision follows the measured score against the stricter bar'); V.setConfig({ level: 'normal' })
  dn = V.state().diag.length; n = ran.length; d = await play('amy_chat'); ok(d.length === dn && ran.length === n, 'ordinary talking to chat by the creator: nothing happens and nothing is written down')
  d = await play('ryan_chat'); ok(d.length === dn, 'ordinary talking by someone else: nothing')
  // wake word mode: the phrase alone is ignored, with the wake word it runs
  V.setConfig({ mode: 'wake', wake: 'hey lobby' }); await V._flush(); await new Promise(r => setTimeout(r, 300)); await V._flush()
  dn = V.state().diag.length; n = ran.length; d = await play('amy_doubles'); ok(d.length === dn && ran.length === n, 'wake word mode: the phrase without the wake word is ignored')
  d = await play('amy_lobbi_doubles'); ok(d.length === dn + 1 && d[0].ok && ran.at(-1) === 'flash:x2', 'wake word mode: "hey lobby, we have doubles" runs')
  V.setConfig({ mode: 'natural' }); await new Promise(r => setTimeout(r, 300)); await V._flush()
  // a second enrolled voice (one long reading, the earlier way, still works)
  V.enroll({ op: 'start', name: 'Hazel', me: false }); for (const k of ['ryan_enroll1', 'ryan_enroll2', 'ryan_enroll3']) await play(k); const e2 = await V.enroll({ op: 'finish' })
  ok(e2.ok && V.state().speakers.length === 2, 'an extra voice can be enrolled')
  const dbl = V.state().commands.find(c => c.name === 'Doubles'); n = ran.length
  d = await play('ryan_doubles'); ok(!d[0].ok && /may not use/.test(d[0].why) && ran.length === n, 'the extra voice is recognised but this command is still only for the creator')
  V.command({ op: 'set', id: dbl.id, cmd: { who: [e2.id] } }); d = await play('ryan_doubles'); ok(d[0].ok && d[0].speaker === 'Hazel', 'once the command is given to them, it runs for them')
  V.enroll({ op: 'delete', id: e2.id }); ok(V.state().speakers.length === 1, 'a voice can be deleted'); V.command({ op: 'set', id: dbl.id, cmd: { who: 'me' } })

  // ---- emergency mute on real sound ----
  // muted in the middle of a sentence: the rest is not heard, and the half heard before is forgotten
  { const x = wav('amy_triples'), half = Math.floor(x.length * 0.55)
    dn = V.state().diag.length; n = ran.length; await feed(x.slice(0, half)); V.quick({ muted: true })
    ok(ws.sent.at(-1).on === false && !V.state().status.micLive && !V.state().status.listening, 'Emergency mute: the microphone page is told to let go of the microphone at once')
    await feed(join(x.slice(half), quiet(1.5))); await play('amy_doubles')
    ok(V.state().diag.length === dn && ran.length === n, 'muted: the rest of the sentence and the next command are not even looked at')
    V.quick({ muted: false }); ok(ws.sent.at(-1).on === true, 'unmuting asks the page to open the same microphone again')
    await feed(join(x.slice(half), quiet(1.5))); ok(V.state().diag.length === dn && ran.length === n, 'until the microphone is open again nothing is heard')
    micOn(); await feed(join(x.slice(half), quiet(1.5))); ok(V.state().diag.length === dn && ran.length === n, 'the second half of a sentence that began before the mute does not run anything after unmuting')
    d = await play('amy_triples'); ok(d.length === dn + 1 && d[0].ok && ran.length === n + 1, 'a whole new command after unmuting runs once') }
  // a command accepted with a delay, then muted before it runs
  { V.command({ op: 'set', id: dbl.id, cmd: { delay: 1 } }); await wait(300); await V._flush(); n = ran.length
    d = await play('amy_doubles'); ok(d[0].pending === true && ran.length === n, 'a command with a one second delay is accepted and waits')
    V.quick({ muted: true }); await wait(1300); ok(ran.length === n && V.state().diag[0].cancelled, 'Emergency mute inside that second: it never runs')
    V.quick({ muted: false }); micOn(); await wait(200); ok(ran.length === n, 'and it does not run after unmuting either'); V.command({ op: 'set', id: dbl.id, cmd: { delay: 0 } }); await wait(300); await V._flush() }
  // the microphone goes away while listening
  { dn = V.state().diag.length; n = ran.length; ws.say({ t: 'mic', name: '', id: '', error: 'Your microphone was unplugged, so LobbiVoice stopped listening' })
    d = await play('amy_doubles'); const st = V.state().status
    ok(ran.length === n && d.length === dn + 1 && d[0].kind === 'mic' && !st.listening && /unplugged/.test(st.micWhy), 'the microphone is unplugged: listening stops and says why (' + st.micWhy + '); sound from anywhere else is not used')
    micOn(); d = await play('amy_doubles'); ok(d[0].ok && ran.length === n + 1, 'the same microphone back: listening again') }
  // two copies of the microphone page and the settings page polling: still one run per sentence
  { const ws2 = fakeEar(); const old = ws; n = ran.length; dn = V.state().diag.length
    const x = join(wav('amy_triples'), quiet(1.5))
    for (let i = 0; i < x.length; i += 1600) { const cc = x.slice(i, i + 1600), b = Buffer.from(cc.buffer, cc.byteOffset, cc.byteLength); ws.emit('message', b, true); if (i === 3200) { V.onEar(ws2); ws2.say({ t: 'mic', name: 'Test microphone', id: 'm1' }) } if (i >= 3200) ws2.emit('message', b, true); if (i % 8000 === 0) V.state() }
    await V._flush(); clock += 3000
    ok(old.closed && ran.length - n <= 1 && V.state().diag.length - dn <= 1, 'a second microphone page opening mid-sentence while the settings page reads the state: the sentence is heard at most once (' + (ran.length - n) + ' run)')
    ws = ws2; clock += 5000; const n1 = ran.length; d = await play('amy_triples'); ok(ran.length === n1 + 1 && d[0].ok, 'and listening carries on with the newer page') }

  // how often phrases are caught, and that talk never triggers anything (voice check off, so only hearing is measured)
  V.setConfig({ verify: false }); for (const c of V.state().commands) V.command({ op: 'set', id: c.id, cmd: { cooldown: 0, on: true, who: 'me' } }); await new Promise(r => setTimeout(r, 300)); await V._flush()
  let heardN = 0, saidN = 0, falseN = 0; const missed = []
  for (const v of ['amy', 'ryan', 'alan']) for (const k of ['doubles', 'triples', 'hideall', 'letsgo', 'chat']) { const n0 = V.state().diag.length; const dd = await play(v + '_' + k); const got = dd.length - n0
    if (k === 'chat') falseN += got; else { saidN++; if (got === 1 && dd[0].ok) heardN++; else { missed.push(v + ' ' + k + (got ? ' (' + dd[0].why + ')' : '')); if (got > 1) falseN += got - 1 } } }
  ok(falseN === 0, 'talking never set off a command (' + falseN + ' false triggers)')
  ok(heardN / saidN >= 0.7, 'command phrases caught: ' + heardN + ' of ' + saidN + ' across three computer-made voices (real voices still need a real microphone test). Missed: ' + missed.join(', '))
  V.setConfig({ verify: true })
  // speed: how much processor listening takes
  const t0 = Date.now(); let secs = 0; for (const k of ['amy_chat', 'ryan_chat', 'alan_chat', 'amy_chat']) { secs += S.readWave(FX + k + '.wav').samples.length / 16000 + 1.5; await play(k) }
  const pct = (Date.now() - t0) / 10 / secs; ok(pct < 25, 'listening uses a small share of one processor core (' + pct.toFixed(1) + '% here)')
  const lags = V.state().diag.filter(e => e.lag > 0).map(e => e.lag); console.log('  measured: decision made ' + (lags.reduce((a, b) => a + b, 0) / Math.max(1, lags.length)).toFixed(2) + 's after the last word on average (longest ' + Math.max(0, ...lags).toFixed(2) + 's), over ' + lags.length + ' commands')
  console.log('  measured: phrases caught ' + heardN + '/' + saidN + (missed.length ? ' (missed: ' + missed.join(', ') + ')' : '') + ', false triggers ' + falseN + ', listening cost ' + pct.toFixed(1) + '% of one core')

  // ---- a long session: ten minutes of sound, faster than real time ----
  { const SOAK = +(process.env.LL_VOICE_SOAK_SECS || 600), talk = join(wav('amy_chat'), wav('ryan_chat'), wav('alan_chat')), cmdA = join(wav('amy_doubles'), quiet(1.5))
    // warm up first so one-time allocations are not counted as growth
    for (let i = 0; i < 4; i++) { await feed(talk); await feed(cmdA) }
    const m0 = await V._mem(), t1 = Date.now(), n0 = ran.length; let fed = 0, said = 0, slow = 0, phase = 0
    const mems = []
    while (fed < SOAK) {
      // three kinds of minute: talk with pauses, talk with no pause at all (a battle, music under the voice), and commands
      const kind = phase++ % 3
      if (kind === 0) { await feed(join(talk, quiet(1.2))); fed += talk.length / 16000 + 1.2 }
      else if (kind === 1) { const hum = new Float32Array(talk.length); for (let i = 0; i < hum.length; i++) hum[i] = talk[i] * 0.8 + 0.02 * Math.sin(i * 0.05); await feed(join(hum, hum, hum)); fed += 3 * hum.length / 16000 }
      else { await feed(quiet(1.2)); const a = Date.now(), before = ran.length; await feed(cmdA); said++; if (ran.length === before) slow++; else if (Date.now() - a > 1500) slow++; fed += cmdA.length / 16000 + 1.2 }
      if (phase % 9 === 0) mems.push(Math.round((await V._mem()).rss / 1048576))
    }
    const m1 = await V._mem(), wall = (Date.now() - t1) / 1000, grew = (m1.rss - m0.rss) / 1048576, half = mems.slice(Math.floor(mems.length / 2)), drift = half.length > 1 ? half.at(-1) - half[0] : 0
    console.log('  measured: soak ' + Math.round(fed) + 's of sound in ' + wall.toFixed(0) + 's (' + (fed / wall).toFixed(1) + 'x real time); engine memory ' + Math.round(m0.rss / 1048576) + ' MB -> ' + Math.round(m1.rss / 1048576) + ' MB (' + (grew >= 0 ? '+' : '') + grew.toFixed(1) + ' MB), second half drift ' + drift + ' MB, samples ' + mems.join(' ') + '; listener replaced ' + (m1.recycled - m0.recycled) + ' times; commands run ' + (ran.length - n0) + ' of ' + said)
    ok(fed >= SOAK && fed / wall > 1, 'a ' + Math.round(fed / 60) + ' minute session was played through the engine faster than real time')
    ok(grew < 40 && drift < 15, 'engine memory does not keep growing over the session (+' + grew.toFixed(1) + ' MB overall, ' + drift + ' MB across the second half)')
    ok(m1.recycled - m0.recycled >= Math.floor(SOAK / 120), 'the listener is replaced safely during the session, also when there is never a pause (' + (m1.recycled - m0.recycled) + ' times)')
    ok(said - slow >= Math.ceil(said * 0.9), 'commands stay responsive all the way through: ' + (said - slow) + ' of ' + said + ' ran promptly')
    d = await play('amy_triples'); ok(d[0].ok && d[0].lag < 1, 'and at the end a command still runs right away (decided ' + d[0].lag + 's after the last word)') }

  // ---- nothing that was said is on disk; settings survive a restart ----
  await wait(400)
  const files = walk(H2).map(f => path.relative(H2, f)).sort()
  eq(files, ['voice/config.json', 'voice/device.json', 'voice/keywords.txt', 'voice/speakers.json'], 'after all of that the voice folder holds settings, voice prints, this-computer choices and the list of command phrases')
  const all = files.map(f => fs.readFileSync(path.join(H2, f), 'utf8')).join('\n'), kwf = fs.readFileSync(path.join(H2, 'voice', 'keywords.txt'), 'utf8')
  ok(!/roses|joining right now|thank you so much/i.test(all) && files.every(f => fs.statSync(path.join(H2, f)).size < 200000), 'no transcript of ordinary talk and no sound: nothing said to chat is in any file')
  ok(kwf.split('\n').filter(Boolean).every(l => / @c[0-9a-f]+_\d+$/.test(l)) && kwf.split('\n').filter(Boolean).length <= 40, 'the phrase list holds only the creator\'s own command phrases')
  ok(![...fs.readdirSync(os.tmpdir())].some(f => !tmpBefore.has(f) && /^llvoice-\d+\.txt$|\.(wav|pcm|webm)$/.test(f)), 'nothing was left in the system temp folder')
  const before = V.state(); V.setConfig({ level: 'strict' }); await wait(350)
  const Vr = makeVoice({ HOME: H2, act: makeActions({ now: () => clock }), now: () => clock, modelsDir: process.env.LL_VOICE_MODELS }), after = Vr.state()
  ok(after.config.mic === 'm1' && after.config.level === 'strict' && after.speakers.length === 1 && after.speakers[0].samples === 5 && after.commands.length === before.commands.length && after.threshold.calib && after.threshold.levels.strict === before.threshold.levels.strict && after.threshold.now === before.threshold.levels.strict, 'after a restart: same microphone, same strictness, same measured thresholds, same voice and commands')
  Vr.setConfig({ on: false })
  V.setConfig({ on: false }); await new Promise(r => setTimeout(r, 1200)); ok(!V._engine(), 'switched off: the engine process is gone')
  ok(!fs.existsSync(path.join(H2, 'voice', 'keywords.txt')), 'and the phrase list is removed with it')
}
// access taken away while listening: the engine stops by itself and comes back when access returns
{
  let allow = true; const H3 = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice3-'))
  const act = makeActions({ now: () => clock }), V = makeVoice({ allowed: () => allow, HOME: H3, act, now: () => clock, modelsDir: process.env.LL_VOICE_MODELS || path.join(H3, 'none') })
  allow = false; V.setConfig({ on: true }); await wait(600)
  ok(!V._engine(), 'no access: turning LobbiVoice on starts nothing')
  if (process.env.LL_VOICE_MODELS) {
    allow = true; V.follow(); await wait(1500); ok(!!V._engine(), 'access given: it starts listening')
    allow = false; V.follow(); await wait(1300); ok(!V._engine(), 'access taken away while listening: the engine process is gone')
    allow = true; V.follow(); await wait(1500); ok(!!V._engine(), 'access back: listening again with the same settings')
  }
  V.setConfig({ on: false }); await wait(1200)
}
// priority: one sentence that matches two commands runs only the higher priority one; a shared phrase belongs to it too
{ const H9 = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice-prio-')), { V } = mk({ HOME: H9, pickMs: 40 }); V.setConfig({ verify: false })
  const lo = V.command({ op: 'add', cmd: { name: 'Low', phrases: ['next round please'], action: { id: 'es.flash', args: { text: 'LOW' } }, priority: 2, cooldown: 0 } }), loC = V.state().commands.find(c => c.id === lo.id)
  const hi = V.command({ op: 'add', cmd: { name: 'High', phrases: ['next round now'], action: { id: 'es.flash', args: { text: 'HIGH' } }, priority: 8, cooldown: 0 } })
  V._labels().set('lo_0', { cmd: lo.id, phrase: 'NEXT ROUND PLEASE' }); V._labels().set('hi_0', { cmd: hi.id, phrase: 'NEXT ROUND NOW' })
  clock += 10000; const n = ran.length, g = V._gen()
  V._engineMsg({ t: 'hit', label: 'lo_0', gen: g, utt: 9001 }); V._engineMsg({ t: 'hit', label: 'hi_0', gen: g, utt: 9001 })
  await wait(150)
  ok(ran.length === n + 1 && ran.at(-1) === 'flash:HIGH', 'one sentence matching two commands runs only the higher priority one (' + ran.slice(n).join(', ') + ')')
  ok(V.state().diag.some(e => e.cmd === lo.id && /higher priority/.test(e.why)), 'and the diagnostics say why the other did not run')
  clock += 10000; const n2 = ran.length; V._engineMsg({ t: 'hit', label: 'lo_0', gen: V._gen(), utt: 9002 }); await wait(150)
  ok(ran.length === n2 + 1 && ran.at(-1) === 'flash:LOW', 'on its own, the lower priority command still runs')
  V.command({ op: 'add', cmd: { name: 'Clash', phrases: ['next round now'], action: { id: 'es.flash', args: { text: 'CLASH' } }, priority: 1, cooldown: 0 } })
  const kw = V._keywords ? V._keywords() : null
  if (kw) ok(kw.filter(k => k.phrase === 'NEXT ROUND NOW').length === 1 && V._labels().get(kw.find(k => k.phrase === 'NEXT ROUND NOW').label).cmd === hi.id, 'two commands with the same phrase: the higher priority one owns it') }
T.done(); process.exit(T.fail ? 1 : 0)
