// LobbiVoice engine. Runs in its own process, so listening never slows the Bridge and a problem here cannot take it down.
// Everything is local: a small keyword spotter (it only ever looks for the creator's own command phrases, it does not
// write down anything else that is said) and a speaker model that turns a short piece of speech into a voice print.
// No audio is kept: the last few seconds live in memory only, to check whose voice said a command, then are overwritten.
//   parent -> here: { t: 'init', kws, spk }  { t: 'kw', items: [{ label, phrase, thr, boost }] }  { t: 'pcm', b: Float32Array 16 kHz }
//                   { t: 'enroll', on, min }  { t: 'cal', on }  { t: 'reset', gen }  { t: 'ping', id }  { t: 'stop' }
//   here -> parent: { t: 'ready', spk }  { t: 'kwset', n, bad }  { t: 'hit', label, emb, secs, utt, gen }
//                   { t: 'enrolled', emb, secs, peak, clip }  { t: 'cal', embs, secs }  { t: 'level', v }  { t: 'pong', id, rss, recycled }  { t: 'err', msg }
// utt names the breath a phrase was part of, so one sentence can never run a command twice. gen is the number the parent
// gave with its last reset (emergency mute, unmute): anything heard before a reset carries the old number and is dropped.
'use strict'
const fs = require('fs'), path = require('path'), os = require('os')
let S = null, kws = null, stream = null, ext = null, pieces = null, K = null
const SR = 16000, RING = SR * 5
const ring = new Float32Array(RING); let rp = 0, total = 0, quietRun = 0
let enrolling = false, enr = [], enrN = 0, enrPk = 0, enrClip = 0, lvT = 0, lvMax = 0, pend = null, fed = false
let gen = 0, calibrating = false, fedN = 0, recycled = 0, kwDir = ''
// a listener that has heard this much sound without a pause is replaced at the next quiet moment, or at the hard limit,
// so a long LIVE with music or constant talking cannot make it grow
const RECYCLE = SR * 30, RECYCLE_HARD = SR * 60
const out = m => { try { process.send(m) } catch {} }

// ---- words to the pieces the model hears (SentencePiece unigram model: the split with the best total score) ----
function loadPieces(file) {
  const b = fs.readFileSync(file); let p = 0; const m = new Map()
  const varint = () => { let x = 0, s = 0; for (;;) { const c = b[p++]; x += (c & 127) * 2 ** s; s += 7; if (c < 128) return x } }
  while (p < b.length) {
    const tag = varint(), f = tag >>> 3, w = tag & 7
    if (w === 2) { const n = varint(), end = p + n
      if (f === 1) { let piece = '', score = 0, type = 1
        while (p < end) { const t = varint(), ff = t >>> 3, ww = t & 7
          if (ww === 2) { const k = varint(); if (ff === 1) piece = b.toString('utf8', p, p + k); p += k } else if (ww === 5) { if (ff === 2) score = b.readFloatLE(p); p += 4 } else if (ww === 0) { const v = varint(); if (ff === 3) type = v } else if (ww === 1) p += 8; else break }
        if (type === 1) m.set(piece, score) }
      p = end } else if (w === 0) varint(); else if (w === 5) p += 4; else if (w === 1) p += 8; else break
  }
  return m
}
// spoken forms: letters and apostrophes only, numbers as words, the way they are said
const NUM = ['ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE']
function say(phrase) {
  return String(phrase || '').toUpperCase().replace(/\bX\s?(\d+)\b/g, 'TIMES $1').replace(/\d+/g, d => NUM[+d] || d.split('').map(c => NUM[+c]).join(' ')).replace(/[’`]/g, "'").replace(/[^A-Z' ]+/g, ' ').replace(/\s+/g, ' ').trim()
}
function tokens(phrase) {
  const str = say(phrase).split(' ').filter(Boolean).map(w => '▁' + w).join(''), n = str.length
  if (!n || !pieces) return null
  const best = new Array(n + 1).fill(-Infinity), back = new Array(n + 1).fill(-1); best[0] = 0
  for (let i = 1; i <= n; i++) for (let j = Math.max(0, i - 24); j < i; j++) { if (best[j] === -Infinity) continue; const q = str.slice(j, i); if (pieces.has(q)) { const v = best[j] + pieces.get(q); if (v > best[i]) { best[i] = v; back[i] = j } } }
  if (best[n] === -Infinity) return null
  const o = []; for (let i = n; i > 0; i = back[i]) o.unshift(str.slice(back[i], i))
  return o
}

function init(m) {
  S = require('sherpa-onnx-node'); K = m.kws; kwDir = m.dir || ''
  pieces = loadPieces(path.join(K, 'bpe.model'))
  if (m.spk && fs.existsSync(m.spk)) ext = new S.SpeakerEmbeddingExtractor({ model: m.spk, numThreads: 1, debug: 0 })
  out({ t: 'ready', spk: !!ext })
}
let kwFile = ''
function setKeywords(items) {
  const lines = [], bad = []
  for (const it of items || []) {
    const tk = tokens(it.phrase); if (!tk || tk.length < 2) { bad.push(it.phrase); continue }
    lines.push(tk.join(' ') + (it.boost ? ' :' + (+it.boost).toFixed(2) : '') + (it.thr ? ' #' + (+it.thr).toFixed(2) : '') + ' @' + String(it.label).replace(/[^A-Za-z0-9_.-]/g, '_'))
  }
  stream = null; kws = null
  if (lines.length) {
    // the list of command phrases the listener is given: one file in LobbiVoice's own folder, replaced each time (never speech)
    kwFile = kwDir ? path.join(kwDir, 'keywords.txt') : path.join(os.tmpdir(), 'llvoice-' + process.pid + '.txt'); fs.writeFileSync(kwFile, lines.join('\n') + '\n')
    const f = n => path.join(K, n)
    kws = new S.KeywordSpotter({ featConfig: { sampleRate: SR, featureDim: 80 }, modelConfig: { transducer: { encoder: f('encoder.int8.onnx'), decoder: f('decoder.int8.onnx'), joiner: f('joiner.int8.onnx') }, tokens: f('tokens.txt'), numThreads: 1, provider: 'cpu', debug: 0 }, maxActivePaths: 4, numTrailingBlanks: 1, keywordsScore: 1.5, keywordsThreshold: 0.2, keywordsFile: kwFile })
    stream = kws.createStream(); fed = false; fedN = 0
  }
  pend = null
  out({ t: 'kwset', n: lines.length, bad })
}
const embed = x => { if (!ext || x.length < SR * 0.5) return null; const es = ext.createStream(); es.acceptWaveform({ samples: x, sampleRate: SR }); es.inputFinished(); return ext.compute(es, false) }
// the stretch of speech a phrase was part of: from where talking started after the last real pause to where it stopped,
// at most the last 4 seconds of it. The keyword is often reported a moment after the last word, so "now" is not used.
let spStart = -1, spEnd = 0
function speech() {
  const to = Math.min(total, spEnd + SR * 0.05), from = Math.max(to - SR * 4, spStart - SR * 0.1, total - RING, 0), n = Math.max(0, Math.round(to - from)), o = new Float32Array(n), back = total - to
  for (let i = 0; i < n; i++) o[i] = ring[(((rp - back - n + i) % RING) + RING) % RING]
  return o
}
function report(p) { const seg = speech(); let emb = null; try { emb = embed(seg) } catch {} out({ t: 'hit', label: p.label, emb, secs: +(seg.length / SR).toFixed(2), lag: +((total - spEnd) / SR).toFixed(2), utt: p.utt, gen }) }
const fresh = () => { if (kws) { stream = kws.createStream(); recycled++ } fed = false; fedN = 0 }
function pcm(b) {
  const x = b instanceof Float32Array ? b : new Float32Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 4))
  let sum = 0, pk = 0
  for (let i = 0; i < x.length; i++) { const v = x[i]; ring[rp] = v; rp = (rp + 1) % RING; sum += v * v; const a = v < 0 ? -v : v; if (a > pk) pk = a }
  const before = total; total += x.length
  const rms = Math.sqrt(sum / Math.max(1, x.length)), quiet = rms < 0.008
  if (quiet) { quietRun += x.length
    // after a real pause the listener starts fresh, which is when this small model hears best
    if (kws && fed && !pend && (quietRun >= SR * 1.0 || (fedN >= RECYCLE && quietRun >= SR * 0.3))) fresh() }
  else { if (spStart < 0 || quietRun >= SR * 0.3) spStart = before; quietRun = 0; spEnd = total }
  if (pk > lvMax) lvMax = pk
  if (total - lvT >= SR * 0.2) { lvT = total; out({ t: 'level', v: Math.min(1, lvMax) }); lvMax = 0 }
  if (enrolling || calibrating) { if (!quiet && enrN < SR * 40) { enr.push(Float32Array.from(x)); enrN += x.length; if (pk > enrPk) enrPk = pk; for (let i = 0; i < x.length; i++) if (x[i] > 0.985 || x[i] < -0.985) enrClip++ } return }
  if (!kws) return
  // a phrase was just heard: wait for the end of that breath (or a quarter second), then check whose voice it was
  if (pend && (total >= pend.until || quietRun >= SR * 0.1)) { const p = pend; pend = null; report(p) }
  if (!quiet) fed = true
  if (fedN >= RECYCLE_HARD && !pend) fresh()
  fedN += x.length
  stream.acceptWaveform({ samples: x, sampleRate: SR })
  while (kws.isReady(stream)) {
    kws.decode(stream)
    const r = kws.getResult(stream)
    if (r && r.keyword) {
      if (pend) { const p = pend; pend = null; report(p) }
      if (quietRun >= SR * 0.1) report({ label: r.keyword, utt: spStart }); else pend = { label: r.keyword, utt: spStart, until: total + SR * 0.25 }
      kws.reset(stream)
    }
  }
}
const taken = () => { const n = enrN, all = new Float32Array(n); let o = 0; for (const c of enr) { all.set(c, o); o += c.length } enr = []; enrN = 0; return all }
// one reading for enrolment: only the speech is kept, in memory, until its voice print is made
function enroll(on, min) {
  if (on) { enrolling = true; calibrating = false; enr = []; enrN = 0; enrPk = 0; enrClip = 0; return }
  enrolling = false; spStart = -1   // what is said next is its own sentence, not part of the reading
  const all = taken(), n = all.length
  let emb = null; try { if (n >= SR * (min > 0 ? min : 3)) emb = embed(all) } catch {}
  out({ t: 'enrolled', emb, secs: +(n / SR).toFixed(1), peak: +enrPk.toFixed(3), clip: n ? +(enrClip / n).toFixed(4) : 0 })
}
// calibration: other voices played into the microphone (an opponent, a guest) become a handful of voice prints, used once
// to measure how close they come to the creator, then dropped. No sound and no words are kept.
function calibrate(on, win) {
  if (on) { calibrating = true; enrolling = false; enr = []; enrN = 0; enrPk = 0; enrClip = 0; return }
  calibrating = false; spStart = -1
  const all = taken(), W = Math.round(SR * (win > 0.5 ? win : 1.5)), embs = []
  for (let i = 0; i + W <= all.length && embs.length < 20; i += W) { try { const e = embed(all.subarray(i, i + W)); if (e) embs.push(e) } catch {} }
  out({ t: 'cal', embs, secs: +(all.length / SR).toFixed(1), peak: +enrPk.toFixed(3) })
}
// emergency mute and unmute: forget everything half heard, so nothing said before can run afterwards
function reset(g) {
  gen = +g || 0; pend = null; enrolling = false; calibrating = false; enr = []; enrN = 0
  ring.fill(0); spStart = -1; spEnd = total; quietRun = 0; lvMax = 0
  if (kws) { stream = kws.createStream(); fed = false; fedN = 0 }
}
if (process.send) {
process.on('message', m => {
  try {
    if (m.t === 'pcm') pcm(m.b)
    else if (m.t === 'init') init(m)
    else if (m.t === 'kw') setKeywords(m.items)
    else if (m.t === 'enroll') enroll(!!m.on, +m.min)
    else if (m.t === 'cal') calibrate(!!m.on, +m.win)
    else if (m.t === 'reset') reset(m.gen)
    else if (m.t === 'embed') out({ t: 'embedded', id: m.id, emb: embed(m.b instanceof Float32Array ? m.b : new Float32Array(m.b.buffer, m.b.byteOffset, Math.floor(m.b.byteLength / 4))) })
    else if (m.t === 'ping') out({ t: 'pong', id: m.id, rss: process.memoryUsage().rss, recycled })
    else if (m.t === 'stop') process.exit(0)
  } catch (e) { out({ t: 'err', msg: String(e && e.message || e).slice(0, 200) }) }
})
process.on('disconnect', () => process.exit(0))
process.on('exit', () => { try { if (kwFile) fs.unlinkSync(kwFile) } catch {} })
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0))
}
module.exports = { say, loadPieces, tokensWith: (m, phrase) => { pieces = m; return tokens(phrase) } }
