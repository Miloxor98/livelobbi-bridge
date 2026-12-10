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
import { makeVoice, say, variants, cosine, SPK } from '../voice.mjs'
const T = tally('voice'), ok = T.ok, eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + ' (got ' + JSON.stringify(a) + ')')
const require = createRequire(import.meta.url)
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice-'))
let clock = 1_000_000
const ran = []
const mk = (extra = {}) => { const act = makeActions({ now: () => clock }); act.register('es.flash', { name: 'Flash', cooldown: 0 }, a => { ran.push('flash:' + a.text) }); act.register('es.hideall', { name: 'Hide', cooldown: 0 }, a => { ran.push('hide:' + a.on) }); act.register('account.reset', { name: 'Reset everything', sensitive: true }, () => { ran.push('RESET') })
  return { act, V: makeVoice(Object.assign({ HOME, act, now: () => clock, modelsDir: process.env.LL_VOICE_MODELS || path.join(HOME, 'none') }, extra)) } }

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

// ---------- B: the real engine on real sound ----------
const model = path.join(process.env.LL_VOICE_MODELS || '', SPK.file)
let native = true; try { require('sherpa-onnx-node') } catch { native = false }
if (!native || !fs.existsSync(model)) { console.log('  (skipped: engine tests need sherpa-onnx-node and the speaker model; set LL_VOICE_MODELS)') } else {
  const S = require('sherpa-onnx-node'), FX = new URL('./fixtures/voice/', import.meta.url).pathname
  const H2 = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice2-')); ran.length = 0
  const act = makeActions({ now: () => clock }); act.register('es.flash', { name: 'Flash', cooldown: 0 }, a => { ran.push('flash:' + a.text) }); act.register('es.hideall', { name: 'Hide', cooldown: 0 }, a => { ran.push('hide:' + a.on) })
  const V = makeVoice({ HOME: H2, act, now: () => clock, modelsDir: process.env.LL_VOICE_MODELS })
  const ws = new EventEmitter(); ws.send = () => {}; ws.close = () => {}
  V.setConfig({ on: true, verify: true }); V.onEar(ws)
  for (let i = 0; i < 100 && !V._ready(); i++) await new Promise(r => setTimeout(r, 100))
  ok(V._ready(), 'the engine starts in its own process')
  const play = async name => { const x = name ? S.readWave(FX + name + '.wav').samples : new Float32Array(0), pad = new Float32Array(16000 * 1.5), all = new Float32Array(x.length + pad.length); all.set(x)
    for (let i = 0; i < all.length; i += 1600) { const c = all.slice(i, i + 1600); ws.emit('message', Buffer.from(c.buffer, c.byteOffset, c.byteLength), true) }
    await V._flush(); clock += Math.round(all.length / 16) + 50; return V.state().diag }
  // enrol the first voice from three read lines
  ok(V.enroll({ op: 'start', name: 'Milo' }).ok, 'enrolment starts')
  for (const n of ['amy_enroll1', 'amy_enroll2', 'amy_enroll3']) await play(n)
  const en = await V.enroll({ op: 'finish' }); ok(en.ok && en.secs > 6, 'three read lines make a voice print (' + en.secs + 's of speech)')
  ok(!fs.readdirSync(path.join(H2, 'voice')).some(f => /\.(wav|pcm|webm|ogg)$/.test(f)), 'no recording is kept, only the voice print')
  let d = await play('amy_doubles'); ok(d[0] && d[0].ok && d[0].name === 'Doubles' && d[0].verified && ran.at(-1) === 'flash:x2', 'enrolled voice says "we have doubles": x2 runs (voice match ' + (d[0] && d[0].score) + ')')
  d = await play('amy_triples'); ok(d[0].ok && ran.at(-1) === 'flash:x3', '"we have triples": x3 runs (' + d[0].why + ', match ' + d[0].score + ')')
  await play('amy_hideall')   // the small model does not catch every phrase every time; how often it does is measured at the end
  let n = ran.length, dn = V.state().diag.length
  d = await play('ryan_doubles'); ok(d.length === dn + 1 && !d[0].ok && d[0].verified === false && ran.length === n, 'a different voice says the same words: refused (voice match ' + d[0].score + ')')
  d = await play('alan_triples'); ok(!d[0].ok && d[0].verified === false && ran.length === n, 'a third voice: refused (voice match ' + d[0].score + ')')
  dn = V.state().diag.length; d = await play('amy_chat'); ok(d.length === dn && ran.length === n, 'ordinary talking to chat by the creator: nothing happens and nothing is written down')
  d = await play('ryan_chat'); ok(d.length === dn, 'ordinary talking by someone else: nothing')
  // wake word mode: the phrase alone is ignored, with the wake word it runs
  V.setConfig({ mode: 'wake', wake: 'hey lobby' }); await V._flush(); await new Promise(r => setTimeout(r, 300)); await V._flush()
  dn = V.state().diag.length; n = ran.length; d = await play('amy_doubles'); ok(d.length === dn && ran.length === n, 'wake word mode: the phrase without the wake word is ignored')
  d = await play('amy_lobbi_doubles'); ok(d.length === dn + 1 && d[0].ok && ran.at(-1) === 'flash:x2', 'wake word mode: "hey lobby, we have doubles" runs')
  V.setConfig({ mode: 'natural' }); await new Promise(r => setTimeout(r, 300)); await V._flush()
  // a second enrolled voice
  V.enroll({ op: 'start', name: 'Hazel', me: false }); for (const k of ['ryan_enroll1', 'ryan_enroll2', 'ryan_enroll3']) await play(k); const e2 = await V.enroll({ op: 'finish' })
  ok(e2.ok && V.state().speakers.length === 2, 'an extra voice can be enrolled')
  const dbl = V.state().commands.find(c => c.name === 'Doubles'); n = ran.length
  d = await play('ryan_doubles'); ok(!d[0].ok && /may not use/.test(d[0].why) && ran.length === n, 'the extra voice is recognised but this command is still only for the creator')
  V.command({ op: 'set', id: dbl.id, cmd: { who: [e2.id] } }); d = await play('ryan_doubles'); ok(d[0].ok && d[0].speaker === 'Hazel', 'once the command is given to them, it runs for them')
  V.enroll({ op: 'delete', id: e2.id }); ok(V.state().speakers.length === 1, 'a voice can be deleted')
  V.quick({ muted: true }); dn = V.state().diag.length; d = await play('amy_triples'); ok(d.length === dn, 'muted: audio is not even looked at'); V.quick({ muted: false })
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
  V.setConfig({ on: false }); await new Promise(r => setTimeout(r, 1200)); ok(!V._engine(), 'switched off: the engine process is gone')
}
// access taken away while listening: the engine stops by itself and comes back when access returns
{
  let allow = true; const H3 = fs.mkdtempSync(path.join(os.tmpdir(), 'llvoice3-')), wait = ms => new Promise(r => setTimeout(r, ms))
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
T.done(); process.exit(T.fail ? 1 : 0)
