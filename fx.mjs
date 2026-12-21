// Overlay FX (dev only for now): your own animations, played automatically by what happens in your LIVE.
// The Bridge shrinks big ProRes/MOV files into small see-through WebM videos, keeps a library with the
// rules for each one, serves the files to the player overlay, and records battle messages in learning mode.
import fs from 'fs'
import { writeAtomic } from './safefile.mjs'
import os from 'os'
import path from 'path'
import { spawn } from 'child_process'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
let FFMPEG = null
try { FFMPEG = require('ffmpeg-static'); if (FFMPEG) FFMPEG = FFMPEG.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep) } catch {}

// Who may use Overlay FX is decided by the Bridge's feature table (the linked account's entitlement), passed in as
// `allowed`. The @ typed into the app is not part of it.

export function makeFx({ HOME, send, getUser, allowed = () => false, act = null }) {
  const DIR = path.join(HOME, 'overlays'); fs.mkdirSync(DIR, { recursive: true })
  const LIB = path.join(DIR, 'library.json')
  let lib = { items: [] }
  try { lib = JSON.parse(fs.readFileSync(LIB, 'utf8')) } catch {}
  for (const i of lib.items) if (i.state === 'converting' || i.state === 'queued') i.state = 'error'
  const pub = () => lib.items.filter(i => i.ready).map(({ id, name, rules, place, size, vol, prio, cool, dur, w, h, fin, fout, x, y, loop, loopN }) => ({ id, name, rules, place, size, vol, prio, cool, dur, w, h, fin, fout, x, y, loop, loopN }))
  const syncSound = () => { try { const L = globalThis.LLD; if (L && L.setSoundWindow) L.setSoundWindow(isDev() && (lib.sound || 'computer') === 'computer' && lib.items.some(i => i.ready), getUser()) } catch {} }
  const play = (id, prio) => { if (lib.items.some(i => i.id === id && i.ready)) send({ type: 'fx', cmd: 'play', id, manual: true, ...(prio ? { prio: +prio } : {}) }) }
  const syncKeys = () => { try { const L = globalThis.LLD; if (L && L.setKeys) L.setKeys(isDev() ? lib.items.filter(i => i.ready && i.key).map(i => ({ key: i.key, id: i.id })) : [], play) } catch {} }
  // auto: the rules that fire effects by themselves (gifts, battles, joins) can be switched off; tapping still plays
  // mvpOn: which battle results celebrate the MVP ('win' by default; 'winDraw'; 'every')
  const MVP_ON = ['win', 'winDraw', 'every'], mvpOn = () => MVP_ON.includes(lib.mvpOn) ? lib.mvpOn : 'win'
  const libMsg = () => ({ type: 'fxLibrary', items: pub(), people: lib.people || [], sound: lib.sound || 'computer', auto: lib.auto !== false, mvpOn: mvpOn() })
  // an MVP person's whole set, now, whatever their links say they wait for (a tap, LobbiVoice, a hotkey or Stream Deck)
  const findPerson = k => { k = String(k || '').replace(/^@/, '').trim().toLowerCase(); return (lib.people || []).find(p => p.id === k || p.who === k) }
  const playSet = k => { const p = findPerson(k); if (!p || !(p.links || []).some(l => l.id || l.sound)) return false; send({ type: 'fx', cmd: 'set', who: p.who, manual: true }); return true }
  const save = () => { try { writeAtomic(LIB, JSON.stringify(lib, null, 1)) } catch {} ; send(libMsg()); syncKeys(); syncSound() }
  const isDev = () => { try { return !!allowed() } catch { return false } }

  // ---------- learning mode: every battle-related message goes to a file on the Desktop ----------
  let learn = false, learnN = 0, soundBlocked = false
  const LEARN = path.join(os.homedir(), 'Desktop', 'LiveLobbi Battle Log.jsonl')
  const COMMON = new Set(['WebcastChatMessage', 'WebcastLikeMessage', 'WebcastMemberMessage', 'WebcastGiftMessage', 'WebcastRoomUserSeqMessage', 'WebcastSocialMessage', 'WebcastEmoteChatMessage'])
  const safe = (k, v) => typeof v === 'bigint' ? v.toString() : (v && v.type === 'Buffer' ? undefined : v)
  function onDecoded(method, dd) {
    if (!learn || COMMON.has(method)) return
    try { fs.appendFileSync(LEARN, JSON.stringify({ t: new Date().toISOString(), method, data: dd && dd.data !== undefined ? dd.data : dd }, safe).slice(0, 60000) + '\n'); learnN++ } catch {}
  }

  // ---------- shrink to see-through WebM ----------
  const queue = []
  let busy = false
  function next() {
    if (busy || !queue.length) return
    const { item, src } = queue.shift(); busy = true
    item.state = 'converting'; item.progress = 0
    const out = path.join(DIR, item.id + '.webm'), thumb = path.join(DIR, item.id + '.png')
    const args = ['-y', '-hide_banner', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-vf', "scale='min(1080,iw)':-2", '-b:v', '0', '-crf', '33', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-auto-alt-ref', '0', '-c:a', 'libopus', '-b:a', '128k', out]
    let dur = 0, err = ''
    const p = spawn(FFMPEG, args)
    p.stderr.on('data', b => {
      const s = b.toString(); err = (err + s).slice(-1500)
      const m = s.match(/Duration: (\d+):(\d+):([\d.]+)/); if (m) dur = +m[1] * 3600 + +m[2] * 60 + +m[3]
      const r = s.match(/, (\d{2,5})x(\d{2,5})/); if (r && !item.w) { item.w = +r[1]; item.h = +r[2] }
      const t = [...s.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop()
      if (t && dur) item.progress = Math.min(99, Math.round((+t[1] * 3600 + +t[2] * 60 + +t[3]) / dur * 100))
    })
    p.on('error', e => { err = String(e.message || e) })
    p.on('close', code => {
      if (code === 0) {
        item.dur = Math.round(dur * 10) / 10; item.progress = 100
        // a still from the middle for the library, keeping transparency
        const q = spawn(FFMPEG, ['-y', '-ss', String(Math.max(0, dur / 2)), '-i', src, '-frames:v', '1', '-vf', 'scale=320:-2', thumb])
        q.on('close', () => { item.ready = true; item.state = 'ready'; busy = false; save(); next() })
        q.on('error', () => { item.ready = true; item.state = 'ready'; busy = false; save(); next() })
      } else { item.state = 'error'; item.error = err.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300); busy = false; save(); next() }
    })
  }
  function add(files) {
    for (const f of files) {
      const id = 'o' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      const name = path.basename(f).replace(/\.[^.]+$/, '')
      const item = { id, name, src: f, state: 'queued', progress: 0, ready: false, rules: guessRules(name), place: 'full', size: 100, vol: 80, prio: 3, cool: 10 }
      lib.items.push(item); queue.push({ item, src: f })
    }
    save(); next()
  }
  // a first guess at the rule from the file name, so X2, Snipe, Follow and the rest work straight away
  function guessRules(n) {
    const s = n.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (/^(x2|2x)/.test(s)) return [{ on: 'battle2x' }]
    if (/^(x3|3x)/.test(s)) return [{ on: 'battle3x' }]
    if (/^(x5|5x)/.test(s)) return [{ on: 'battleWord', word: '5x' }]
    if (s.startsWith('snipe')) return [{ on: 'battleSnipe' }]
    if (s.startsWith('glove')) return [{ on: 'battleWord', word: 'glove' }]
    if (s.startsWith('follow')) return [{ on: 'follow' }]
    if (s === 'w' || s.startsWith('win')) return [{ on: 'battleWin' }]
    const m = n.match(/^(.+?)\s*\d{2}$/); if (m) return [{ on: 'person', who: m[1].trim().toLowerCase(), when: 'join' }]
    return []
  }

  function file(id, ext, res) {
    const it = lib.items.find(i => i.id === id); if (!it) { res.writeHead(404); return res.end() }
    const f = path.join(DIR, id + ext)
    let st; try { st = fs.statSync(f) } catch { res.writeHead(404); return res.end() }
    const type = ext === '.webm' ? 'video/webm' : 'image/png', range = res.req.headers.range
    const h = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'max-age=3600' }
    const m = range && range.match(/bytes=(\d*)-(\d*)/)
    if (m) {
      const a = m[1] ? +m[1] : 0, b = m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1
      res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Content-Length': b - a + 1 })
      return fs.createReadStream(f, { start: a, end: b }).pipe(res)
    }
    res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(f).pipe(res)
  }

  // ---------- http: /api/fx..., /ov/<id>.webm|png, /studio ----------
  function route(url, req, res, cors, fromApp, DESK) {
    const p = url.pathname
    const m = p.match(/^\/ov\/(o[a-z0-9]+)\.(webm|png)$/); if (m) { file(m[1], '.' + m[2], res); return true }
    if (p === '/api/fx' && req.method === 'GET') {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ dev: isDev(), auto: lib.auto !== false, sound: lib.sound || 'computer', blocked: soundBlocked, ffmpeg: !!FFMPEG, learn, learnN, learnFile: LEARN, people: isDev() ? (lib.people || []) : [], mvpOn: mvpOn(), items: isDev() ? lib.items.map(({ src, ...r }) => r) : [] })); return true
    }
    if (p === '/api/fx/play' && req.method === 'GET') {
      const id = url.searchParams.get('id'), nm = String(url.searchParams.get('name') || '').toLowerCase()
      const it = lib.items.find(i => i.ready && (i.id === id || (nm && String(i.name).toLowerCase() === nm)))
      if (it) play(it.id)
      res.writeHead(it ? 200 : 404, { ...cors, 'Content-Type': 'text/plain' }); res.end(it ? 'Playing ' + it.name : 'Not found'); return true
    }
    if (p === '/studio' || p === '/studio/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(STUDIO); return true
    }
    if (!p.startsWith('/api/fx/') || req.method !== 'POST') return false
    let body = ''
    req.on('data', d => { body += d; if (body.length > 200000) req.destroy() })
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      const ok = (o = {}) => { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, ...o })) }
      if (p === '/api/fx/play') { play(j.id, j.prio); return ok() }
      if (p === '/api/fx/stop') { send({ type: 'fx', cmd: 'stop', id: j.id || '' }); return ok() }
      if (p === '/api/fx/set') { if (!isDev()) { res.writeHead(403, cors); return res.end() } return ok({ played: playSet(j.who || j.id) }) }
      if (p === '/api/fx/blocked') { soundBlocked = !!j.on; return ok() }
      if (!isDev() || !fromApp(req)) { res.writeHead(403, cors); return res.end() }
      if (p === '/api/fx/pick') { const files = DESK ? await DESK.pickVideos() : []; if (files.length) add(files); return ok({ n: files.length }) }
      if (p === '/api/fx/save') { for (const u of j.items || []) { const it = lib.items.find(i => i.id === u.id); if (it) for (const k of ['name', 'rules', 'place', 'size', 'vol', 'prio', 'cool', 'key', 'fin', 'fout', 'x', 'y', 'loop', 'loopN']) if (u[k] !== undefined) it[k] = u[k] } if (j.sound === 'computer' || j.sound === 'overlay') lib.sound = j.sound
        // MVP people: an exact TikTok profile, the overlays linked to them, and the play order when several fire together
        // set: the links that fire for one moment play TOGETHER as one set (visuals layered in order, sounds with them), each
        // after its own delay; a link is an overlay (id) or a sound from the media library (sound: /m/<file>)
        if (Array.isArray(j.people)) lib.people = j.people.slice(0, 50).map(p => ({ id: String(p.id || '').replace(/[^\w-]/g, '').slice(0, 24), who: String(p.who || '').replace(/^@/, '').trim().toLowerCase().slice(0, 40), on: p.on !== false, set: p.set === true,
          links: (Array.isArray(p.links) ? p.links : []).slice(0, 12).map(l => ({ id: String(l.id || '').replace(/[^\w]/g, '').slice(0, 24), when: ['join', 'gift', 'mvp', 'chat', 'follow', 'share', 'any'].includes(l.when) ? l.when : 'join',
            ...(/^\/m\/[\w-]+\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(String(l.sound || '')) ? { sound: String(l.sound) } : {}), ...(+l.delay > 0 ? { delay: Math.min(10000, Math.round(+l.delay)) } : {}), ...(l.vol != null && l.vol !== '' ? { vol: Math.max(0, Math.min(100, Math.round(+l.vol) || 0)) } : {}) })) }))
        if (MVP_ON.includes(j.mvpOn)) lib.mvpOn = j.mvpOn
        save(); return ok() }
      if (p === '/api/fx/delete') { const i = lib.items.findIndex(x => x.id === j.id); if (i >= 0) { const [it] = lib.items.splice(i, 1); for (const e of ['.webm', '.png']) try { fs.unlinkSync(path.join(DIR, it.id + e)) } catch {} } save(); return ok() }
      if (p === '/api/fx/retry') { const it = lib.items.find(i => i.id === j.id); if (it && it.src && fs.existsSync(it.src)) { it.state = 'queued'; it.error = ''; queue.push({ item: it, src: it.src }); next() } return ok() }
      if (p === '/api/fx/learn') { learn = !!j.on; if (learn) { learnN = 0; try { fs.appendFileSync(LEARN, JSON.stringify({ t: new Date().toISOString(), method: 'learning started', user: getUser() }) + '\n') } catch {} } return ok({ learn }) }
      if (p === '/api/fx/reveal') { DESK && DESK.reveal(LEARN); return ok() }
      ok()
    })
    return true
  }
  setTimeout(() => { send(libMsg()); syncKeys(); syncSound() }, 3000)
  setInterval(() => { syncKeys(); syncSound() }, 15000)  // picks up the dev login once the username is known
  // ---------- shared actions: LobbiVoice, hotkeys, Stream Deck and Control Center can play effects too ----------
  // Each effect keeps its own place, size, sound and cooldown (the player applies them). Taps from any of these count as
  // one: the shared action system drops the same request arriving twice, and an effect already playing is not doubled.
  if (act) {
    const ready = () => lib.items.filter(i => i.ready)
    act.register('fx.play', { name: 'Play an Overlay FX effect', group: 'Overlay FX', visual: true, cooldown: 1500, args: { id: 'fxeffect' }, feature: 'fx' }, a => { const k = String(a.id || '').trim(), it = ready().find(i => i.id === k) || ready().find(i => String(i.name || '').toLowerCase() === k.toLowerCase()); if (!it) return false; play(it.id) })   // by id, or by its name (hotkey and Stream Deck links)
    act.register('fx.random', { name: 'Play a random Overlay FX effect', group: 'Overlay FX', visual: true, cooldown: 1500, feature: 'fx' }, () => { const r = ready(); if (!r.length) return false; play(r[Math.floor(Math.random() * r.length)].id) })
    act.register('fx.stop', { name: 'Stop the effect playing now', group: 'Overlay FX', visual: true, cooldown: 300, feature: 'fx' }, () => { send({ type: 'fx', cmd: 'stop', id: '' }) })
    act.register('fx.mvpset', { name: 'Play an MVP\'s overlay set', group: 'Overlay FX', visual: true, cooldown: 1500, args: { who: 'mvpperson' }, feature: 'fx' }, a => playSet(a.who || a.id) || false)
    act.register('fx.auto', { name: 'Automatic effects on or off (again switches back)', group: 'Overlay FX', cooldown: 800, args: { on: 'boolean' }, feature: 'fx' }, a => { lib.auto = a && typeof a.on === 'boolean' ? a.on : lib.auto === false; save() })
  }
  const effects = () => lib.items.filter(i => i.ready).map(i => ({ id: i.id, name: i.name }))
  const mvpPeople = () => (lib.people || []).filter(p => p.on !== false).map(p => ({ id: p.id, who: p.who, n: (p.links || []).filter(l => l.id || l.sound).length }))
  return { route, onDecoded, pub, isDev, STUDIO, effects, mvpPeople, playSet, follow: () => { syncSound(); syncKeys() } }
}

// ---------- the Studio page (opens in its own Bridge window) ----------
const STUDIO = String.raw`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Overlay FX</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700;800&display=swap">
<style>
*{box-sizing:border-box}[hidden]{display:none!important}
html{-webkit-app-region:drag}button,input,select,a,label,.card,video{-webkit-app-region:no-drag}
body{margin:0;padding:22px;font:600 14px/1.45 Inter,system-ui,sans-serif;color:#fff;background:radial-gradient(80% 50% at 10% 0%,rgba(155,123,255,.3),transparent 70%),#0d0820;-webkit-user-select:none;user-select:none}
body.mac{padding-top:48px}
h1{margin:0;font-size:24px}
.top{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.top p{margin:2px 0 0;color:#cfc6f2;font-size:13px}
.sp{flex:1}
.btn{border:0;cursor:pointer;padding:11px 16px;border-radius:12px;font:800 14px Inter;color:#fff;background:rgba(255,255,255,.1);box-shadow:inset 0 0 0 1px rgba(255,255,255,.16)}
.btn:hover{background:rgba(255,255,255,.16)}
.btn.gold{background:linear-gradient(180deg,#ffe39a,#e7a93a);color:#2a1a00;box-shadow:none}
.btn.sm{padding:7px 11px;font-size:12.5px;border-radius:10px}
.btn.red{color:#ffb3c2}
.learn{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:14px 16px;border-radius:16px;background:rgba(255,255,255,.06);box-shadow:inset 0 0 0 1px rgba(255,255,255,.12);margin-bottom:16px}
.learn b{font-size:15px}.learn span{color:#cfc6f2;font-size:13px}
.dot{width:10px;height:10px;border-radius:50%;background:#6b6488}.dot.on{background:#ff4f7a;box-shadow:0 0 12px #ff4f7a;animation:bl 1s infinite}
@keyframes bl{50%{opacity:.35}}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px}
.card{border-radius:18px;overflow:hidden;background:rgba(255,255,255,.06);box-shadow:inset 0 0 0 1px rgba(255,255,255,.12)}
.pv{position:relative;height:200px;background:repeating-conic-gradient(#2a2440 0 25%,#221d36 0 50%) 0 0/22px 22px;display:grid;place-items:center}
.pv{overflow:hidden}.pv img,.pv video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block}
.pv .st{position:absolute;left:10px;top:10px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:800;background:rgba(0,0,0,.6)}
.bar{position:absolute;left:10px;right:10px;bottom:10px;height:8px;border-radius:8px;background:rgba(255,255,255,.15);overflow:hidden}.bar i{display:block;height:100%;background:linear-gradient(90deg,#9b7bff,#ff7ad9)}
.bd{padding:12px 14px 14px;display:flex;flex-direction:column;gap:10px}
.bd input[type=text],.bd select,.bd input[type=number]{width:100%;padding:9px 10px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.07);color:#fff;font:600 13.5px Inter}
.bd select option{background:#1b1530}
.nm{font-size:16px!important;font-weight:800!important}
.row{display:flex;gap:8px;align-items:center}
.row>*{flex:1}
.btn.key{min-width:120px;font-variant-numeric:tabular-nums}.btn.key.set{background:rgba(255,215,120,.16);box-shadow:inset 0 0 0 1px rgba(255,215,120,.6);color:#ffe7a8}.btn.key.rec{background:#ffd36e;color:#1a1030}.keyrow{flex-wrap:wrap}
.rule{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px;border-radius:12px;background:rgba(255,255,255,.05)}
.rule select{flex:1 1 150px;min-width:0}.rule input{flex:1 1 90px;min-width:0}
.rule .x,.keyrow .x{flex:none;width:30px;height:30px;border:0;border-radius:9px;background:rgba(255,255,255,.08);color:#ffb3c2;cursor:pointer;font:800 16px Inter}
.lbl{font-size:11.5px;color:#cfc6f2;text-transform:uppercase;letter-spacing:.06em}
.empty{padding:50px 20px;text-align:center;color:#cfc6f2;border-radius:18px;background:rgba(255,255,255,.04)}
.err{color:#ffb3c2;font-size:12px}
.pcard{display:flex;gap:12px;align-items:flex-start;padding:12px;border-radius:14px;background:rgba(255,255,255,.05);box-shadow:inset 0 0 0 1px rgba(255,255,255,.1)}
.pcard.off{opacity:.5}.rank{flex:none;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;font:800 15px Inter;color:#2a1a00;background:linear-gradient(180deg,#ffe39a,#e7a93a)}
.pmain{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}.phead{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.phead b{font-size:16px;margin-right:auto}
.plink{display:flex;gap:6px;align-items:center}.plink select{flex:1 1 140px;min-width:0;padding:7px 8px;border-radius:9px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.07);color:#fff;font:600 13px Inter}.plink select option{background:#1b1530}
.plink .x,.phead .x{flex:none;width:30px;height:30px;border:0;border-radius:9px;background:rgba(255,255,255,.08);color:#fff;cursor:pointer;font:800 14px Inter}.plink .x{color:#ffb3c2}.plink .x:disabled,.phead .x:disabled{opacity:.3;cursor:default}
.saved{color:#9ef5c4;font-size:12px;opacity:0;transition:opacity .3s}.saved.on{opacity:1}
</style></head><body>
<div class="top"><div><h1>Overlay FX</h1><p>Your animations, played automatically by what happens in your LIVE. Dev preview.</p></div><span class="sp"></span><button class="btn gold" id="add">Add animations</button></div>
<div class="learn"><i class="dot" id="ldot"></i><div><b>Battle learning</b><br><span id="ltxt">Records TikTok’s battle messages during your next battle so 2x, 3x and boosters can trigger the right overlay.</span></div><span class="sp"></span><button class="btn sm" id="lbtn">Start learning</button><button class="btn sm" id="lshow" hidden>Show the file</button></div>
<div class="learn"><div><b>Sound</b><br><span id="sndtxt"></span></div><span class="sp"></span><select id="snd"><option value="computer">Play sound from this computer</option><option value="overlay">Play sound inside the stream overlay</option></select></div>
<div class="learn"><div><b>Keys and Stream Deck</b><br><span>Give any animation a key, then press it anytime, even while TikTok LIVE Studio is in front. On a Stream Deck, use the Hotkey action with the same keys, or the Website action with the controller link (turn on GET request in background). F13 to F24 are great Stream Deck keys since no app uses them.</span></div></div>
<div class="learn mvpbox"><div style="flex:1 1 100%"><b>MVP people</b><br><span>Link overlays to an exact TikTok profile. When that person joins, gifts, becomes your MVP and so on, their overlays play. The order of this list is the priority: if several play together, #1 goes first, and each person’s overlays play top to bottom.</span></div>
<div class="row" style="flex:1 1 100%"><input type="text" id="pwho" placeholder="@exact_username" style="padding:9px 10px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.07);color:#fff;font:600 13.5px Inter"><button class="btn sm gold" id="padd" style="flex:none">Add person</button></div>
<div id="people" style="flex:1 1 100%;display:flex;flex-direction:column;gap:10px"></div></div>
<div id="list"></div>
<script>
if(/Mac/.test(navigator.platform)&&window===top)document.body.classList.add('mac')
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
const post=(u,b)=>fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})}).then(r=>r.json()).catch(()=>({}))
const ON=[['','Only when I tap it'],['battle2x','Battle: 2x bonus starts'],['battle3x','Battle: 3x bonus starts'],['battleSnipe','Battle: last 30 seconds'],['battleStart','Battle: starts'],['battleWin','Battle: we win'],['battleLose','Battle: we lose'],['battleWord','Battle: message mentions...'],['person','A person...'],['mvp','New MVP (top gifter)'],['gift','A gift'],['coins','A gift worth at least...'],['follow','Someone follows'],['share','Someone shares'],['likes','Every so many likes'],['level','Someone with gifter level... joins']]
const PLACE=[['full','Full screen'],['center','Center'],['top','Top'],['bottom','Bottom'],['left','Left'],['right','Right']]
let S={items:[]},dirty={},timer=0
function ruleHTML(r,i){
  const o=ON.map(([v,l])=>'<option value="'+v+'"'+(r.on===v?' selected':'')+'>'+l+'</option>').join('')
  let extra=''
  if(r.on==='person')extra='<input type="text" data-k="who" placeholder="@name" value="'+esc(r.who||'')+'"><select data-k="when">'+[['join','joins'],['gift','gifts'],['mvp','becomes MVP'],['any','does anything']].map(([v,l])=>'<option value="'+v+'"'+((r.when||'join')===v?' selected':'')+'>'+l+'</option>').join('')+'</select>'
  if(r.on==='gift')extra='<input type="text" data-k="gift" placeholder="Gift name, like Rose" value="'+esc(r.gift||'')+'">'
  if(r.on==='coins')extra='<input type="number" data-k="min" placeholder="Coins" value="'+esc(r.min||'')+'">'
  if(r.on==='likes')extra='<input type="number" data-k="every" placeholder="Likes" value="'+esc(r.every||'')+'">'
  if(r.on==='level')extra='<input type="number" data-k="min" placeholder="Level" value="'+esc(r.min||'')+'">'
  if(r.on==='battleWord')extra='<input type="text" data-k="word" placeholder="Word, like glove" value="'+esc(r.word||'')+'">'
  return '<div class="rule" data-i="'+i+'"><select data-k="on">'+o+'</select>'+extra+'<button class="x" data-del="'+i+'" title="Remove"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></div>'
}
const IS_MAC=/Mac/.test(navigator.platform)
function pretty(k){return String(k).split('+').map(p=>p==='CommandOrControl'?(IS_MAC?'Cmd':'Ctrl'):p==='Alt'?(IS_MAC?'Option':'Alt'):p).join(' + ')}
function accel(e){
  const k=e.key;if(['Shift','Control','Alt','Meta'].includes(k))return ''
  let main=''
  if(/^F([1-9]|1[0-9]|2[0-4])$/.test(k))main=k
  else if(e.code&&/^Key[A-Z]$/.test(e.code))main=e.code.slice(3)
  else if(e.code&&/^Digit[0-9]$/.test(e.code))main=e.code.slice(5)
  else if(e.code&&/^Numpad[0-9]$/.test(e.code))main='num'+e.code.slice(6)
  else main={ArrowUp:'Up',ArrowDown:'Down',ArrowLeft:'Left',ArrowRight:'Right',' ':'Space',Enter:'Return',Tab:'Tab',Home:'Home',End:'End',PageUp:'PageUp',PageDown:'PageDown',Insert:'Insert',Delete:'Delete'}[k]||''
  if(!main)return ''
  const mods=[];if(e.metaKey||e.ctrlKey)mods.push('CommandOrControl');if(e.altKey)mods.push('Alt');if(e.shiftKey)mods.push('Shift')
  if(!mods.length&&!/^F/.test(main))return 'needmod'
  return mods.concat(main).join('+')
}
let rec=null
document.addEventListener('keydown',e=>{
  if(!rec)return;e.preventDefault();e.stopPropagation()
  if(e.key==='Escape'){rec.btn.textContent=rec.it.key?pretty(rec.it.key):'Set a key';rec.btn.classList.remove('rec');rec=null;return}
  const a=accel(e);if(!a)return
  if(a==='needmod'){rec.btn.textContent='Add Shift, Ctrl/Cmd or Option, or use F13 to F24';return}
  const dup=S.items.find(x=>x!==rec.it&&x.key===a);if(dup){dup.key='';queueSave(dup)}
  rec.it.key=a;queueSave(rec.it);const c=rec.btn.closest('.card');rec=null;c.outerHTML=card(S.items.find(x=>x.id===c.dataset.id));if(dup)render(true)
},true)
function card(it){
  const pv=it.ready?'<img src="/ov/'+it.id+'.png" alt="" data-vid="/ov/'+it.id+'.webm">':'<span class="st">'+(it.state==='error'?'Could not convert':it.state==='queued'?'Waiting':'Shrinking '+(it.progress||0)+'%')+'</span>'+(it.state==='converting'?'<div class="bar"><i style="width:'+(it.progress||0)+'%"></i></div>':'')
  const rules=(it.rules&&it.rules.length?it.rules:[]).map(ruleHTML).join('')
  return '<div class="card" data-id="'+it.id+'"><div class="pv">'+pv+'</div><div class="bd"><input type="text" class="nm" data-f="name" value="'+esc(it.name)+'">'
   +(it.state==='error'?'<div class="err">'+esc(it.error||'')+' <button class="btn sm" data-retry>Try again</button></div>':'')
   +'<div class="lbl">Plays when</div>'+(rules||'<div class="err" style="color:#cfc6f2">No rule yet, it only plays when you tap it.</div>')+'<button class="btn sm" data-addrule>Add a rule</button>'
   +'<div class="row"><label><span class="lbl">Where</span><select data-f="place">'+PLACE.map(([v,l])=>'<option value="'+v+'"'+(it.place===v?' selected':'')+'>'+l+'</option>').join('')+'</select></label><label><span class="lbl">Size %</span><input type="number" data-f="size" min="20" max="150" value="'+(it.size||100)+'"></label></div>'
   +'<div class="row"><label><span class="lbl">Volume</span><input type="number" data-f="vol" min="0" max="100" value="'+(it.vol??80)+'"></label><label><span class="lbl">Priority 1-5</span><input type="number" data-f="prio" min="1" max="5" value="'+(it.prio||3)+'"></label><label><span class="lbl">Wait sec</span><input type="number" data-f="cool" min="0" max="600" value="'+(it.cool??10)+'"></label></div>'
   +'<div class="row"><label><span class="lbl">Fade in</span><select data-f="fin">'+[[0,'Cut'],[.3,'Quick'],[.6,'Medium'],[1,'Slow'],[2,'Very slow']].map(([v,l])=>'<option value="'+v+'"'+((+it.fin||0)===v?' selected':'')+'>'+l+'</option>').join('')+'</select></label><label><span class="lbl">Fade out</span><select data-f="fout">'+[[0,'Cut'],[.3,'Quick'],[.6,'Medium'],[1,'Slow'],[2,'Very slow']].map(([v,l])=>'<option value="'+v+'"'+((+it.fout||0)===v?' selected':'')+'>'+l+'</option>').join('')+'</select></label></div>'
   +'<div class="lbl">Key to play it</div><div class="row keyrow"><button class="btn sm key'+(it.key?' set':'')+'" data-rec>'+(it.key?esc(pretty(it.key)):'Set a key')+'</button>'+(it.key?'<button class="x" data-clearkey title="Remove key"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>':'')+'<button class="btn sm" data-copy>Stream Deck link</button></div>'
   +'<div class="row"><button class="btn sm gold" data-play'+(it.ready?'':' disabled')+'>Play on stream</button><button class="btn sm red" data-delete>Delete</button><span class="saved">Saved</span></div></div></div>'
}
function render(force){
  const focus=document.activeElement&&document.activeElement.closest('.card')
  if((focus||rec)&&!force)return
  $('#list').innerHTML=S.items.length?'<div class="grid">'+S.items.map(card).join('')+'</div>':'<div class="empty">Add your animation files (MOV, MP4 or WebM). The Bridge shrinks each one to a small see-through video. Names like X2, Snipe, Glove, Follow or “Matt 40” get a rule automatically.</div>'
  document.querySelectorAll('.pv img[data-vid]').forEach(im=>{const pv=im.parentElement;pv.onmouseenter=()=>{if(pv.querySelector('video'))return;const v=document.createElement('video');v.src=im.dataset.vid;v.muted=true;v.loop=true;v.playsInline=true;im.hidden=true;pv.appendChild(v);v.play().catch(()=>{})};pv.onmouseleave=()=>{const v=pv.querySelector('video');if(v)v.remove();im.hidden=false}})
}
async function load(){
  const r=await (await fetch('/api/fx',{cache:'no-store'})).json();
  if(!r.dev){document.body.innerHTML='<div class="empty" style="margin-top:80px">Overlay FX is in dev preview.</div>';return}
  const keepP=Date.now()<peopleHold?S.people:null,wasP=JSON.stringify(S.people||[]),wasR=JSON.stringify((S.items||[]).filter(i=>i.ready).map(i=>i.id+i.name))
  if(timer&&Object.keys(dirty).length){S.learn=r.learn;S.learnN=r.learnN}else{const was=JSON.stringify(S.items); S=r; if(was!==JSON.stringify(S.items))render()}
  if(keepP)S.people=keepP;S.people=S.people||[]
  if(wasP!==JSON.stringify(S.people)||wasR!==JSON.stringify((S.items||[]).filter(i=>i.ready).map(i=>i.id+i.name))||!$('#people').innerHTML)renderPeople()
  $('#ldot').classList.toggle('on',r.learn);$('#lbtn').textContent=r.learn?'Stop learning':'Start learning';$('#lshow').hidden=!r.learnN&&!r.learn
  $('#ltxt').textContent=r.learn?('Recording battle messages: '+r.learnN+' so far. Do a battle, then stop and send me the file “LiveLobbi Battle Log” from your Desktop.'):(r.learnN?'Saved '+r.learnN+' messages to “LiveLobbi Battle Log” on your Desktop.':'Records TikTok’s battle messages during your next battle so 2x, 3x and boosters can trigger the right overlay.')
  if(!r.ffmpeg)$('#add').disabled=true
  S.sound=r.sound;S.blocked=r.blocked;if(document.activeElement!==$('#snd'))sndUI()
}
function itemOf(el){return S.items.find(i=>i.id===el.closest('.card').dataset.id)}
function queueSave(it,el){dirty[it.id]=it;clearTimeout(timer);timer=setTimeout(async()=>{const items=Object.values(dirty);await post('/api/fx/save',{items});dirty={};timer=0;const s=el&&el.closest('.card')&&el.closest('.card').querySelector('.saved');if(s){s.classList.add('on');setTimeout(()=>s.classList.remove('on'),1200)}},500)}
$('#list').addEventListener('input',e=>{
  const it=itemOf(e.target);if(!it)return
  const f=e.target.dataset.f;if(f){it[f]=(e.target.type==='number'||f==='fin'||f==='fout')?+e.target.value:e.target.value;return queueSave(it,e.target)}
  const k=e.target.dataset.k,ri=+e.target.closest('.rule').dataset.i;if(k){it.rules[ri][k]=e.target.type==='number'?+e.target.value:e.target.value;queueSave(it,e.target);if(k==='on'){const c=e.target.closest('.card');c.outerHTML=card(it)}}
})
$('#list').addEventListener('click',async e=>{
  const c=e.target.closest('.card');if(!c)return;const it=itemOf(c)
  if(e.target.closest('[data-addrule]')){it.rules=(it.rules||[]).concat([{on:'gift'}]);c.outerHTML=card(it);queueSave(it)}
  const d=e.target.closest('[data-del]');if(d){it.rules.splice(+d.dataset.del,1);c.outerHTML=card(it);queueSave(it)}
  if(e.target.closest('[data-play]'))post('/api/fx/play',{id:it.id})
  if(e.target.closest('[data-retry]')){await post('/api/fx/retry',{id:it.id});load()}
  const rb=e.target.closest('[data-rec]');if(rb){if(rec){rec.btn.classList.remove('rec');rec.btn.textContent=rec.it.key?pretty(rec.it.key):'Set a key'}rec={it,btn:rb};rb.classList.add('rec');rb.textContent='Press keys now, Esc to cancel'}
  if(e.target.closest('[data-clearkey]')){it.key='';queueSave(it);c.outerHTML=card(it)}
  const cp=e.target.closest('[data-copy]');if(cp){const u=location.origin+'/api/fx/play?name='+encodeURIComponent(it.name);try{await navigator.clipboard.writeText(u);cp.textContent='Copied'}catch{cp.textContent=u}setTimeout(()=>cp.textContent='Stream Deck link',2000)}
  const del=e.target.closest('[data-delete]');if(del){if(del.dataset.arm){await post('/api/fx/delete',{id:it.id});S.items=S.items.filter(x=>x!==it);render()}else{del.dataset.arm=1;del.textContent='Tap again to delete';setTimeout(()=>{del.dataset.arm='';del.textContent='Delete'},2500)}}
})
// ---------- MVP people ----------
const WHEN=[['join','joins'],['gift','sends a gift'],['mvp','becomes MVP'],['chat','chats'],['follow','follows'],['share','shares'],['any','does anything']]
let peopleSaveT=0,peopleHold=0
function savePeople(){peopleHold=Date.now()+3000;clearTimeout(peopleSaveT);peopleSaveT=setTimeout(()=>post('/api/fx/save',{items:[],people:S.people}),400)}
function renderPeople(){
  const P=S.people||[],ready=(S.items||[]).filter(i=>i.ready)
  if(document.activeElement&&document.activeElement.closest('#people'))return
  $('#people').innerHTML=P.length?P.map((p,i)=>'<div class="pcard'+(p.on===false?' off':'')+'" data-p="'+i+'"><div class="rank">'+(i+1)+'</div><div class="pmain"><div class="phead"><b>@'+esc(p.who)+'</b>'
    +'<button class="x" data-pup title="Higher priority"'+(i?'':' disabled')+'><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 10.5 8 6l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><button class="x" data-pdown title="Lower priority"'+(i<P.length-1?'':' disabled')+'><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 5.5 8 10l4.5-4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>'
    +'<button class="btn sm" data-ptest>Play their set</button><button class="btn sm" data-pon>'+(p.on===false?'Turn on':'Pause')+'</button><button class="btn sm red" data-pdel>Remove</button></div>'
    +((p.links||[]).map((l,j)=>'<div class="plink" data-l="'+j+'"><span class="lbl" style="flex:none;width:18px">'+(j+1)+'</span><select data-lk="id"><option value="">Pick an overlay</option>'+ready.map(it=>'<option value="'+it.id+'"'+(it.id===l.id?' selected':'')+'>'+esc(it.name)+'</option>').join('')+'</select><span class="lbl" style="flex:none">when they</span><select data-lk="when">'+WHEN.map(([v,t])=>'<option value="'+v+'"'+((l.when||'join')===v?' selected':'')+'>'+t+'</option>').join('')+'</select><button class="x" data-lup title="Play earlier"'+(j?'':' disabled')+'><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 10.5 8 6l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><button class="x" data-ldel title="Unlink"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></div>').join('')||'<span class="lbl">No overlays linked yet</span>')
    +'<div><button class="btn sm" data-ladd>Link an overlay</button></div></div></div>').join(''):'<span class="lbl">No MVP people yet</span>'
}
$('#padd').onclick=()=>{const w=$('#pwho').value.replace(/^@/,'').trim().toLowerCase();if(!w)return;S.people=S.people||[];if(S.people.some(p=>p.who===w))return;S.people.push({id:'p'+Date.now().toString(36),who:w,on:true,links:[{id:'',when:'join'}]});$('#pwho').value='';renderPeople();savePeople()}
$('#pwho').addEventListener('keydown',e=>{if(e.key==='Enter')$('#padd').onclick()})
$('#people').addEventListener('change',e=>{const c=e.target.closest('[data-p]'),l=e.target.closest('[data-l]');if(!c||!l)return;const p=S.people[+c.dataset.p];p.links[+l.dataset.l][e.target.dataset.lk]=e.target.value;savePeople()})
$('#people').addEventListener('click',e=>{
  const c=e.target.closest('[data-p]');if(!c)return;const i=+c.dataset.p,P=S.people,p=P[i],l=e.target.closest('[data-l]'),j=l?+l.dataset.l:-1
  const sw=(a,x,y)=>{const t=a[x];a[x]=a[y];a[y]=t}
  if(e.target.closest('[data-pup]')&&i>0)sw(P,i,i-1)
  else if(e.target.closest('[data-pdown]')&&i<P.length-1)sw(P,i,i+1)
  else if(e.target.closest('[data-pon]'))p.on=p.on===false
  else if(e.target.closest('[data-pdel]')){const b=e.target.closest('[data-pdel]');if(!b.dataset.arm){b.dataset.arm=1;b.textContent='Tap again to remove';return}P.splice(i,1)}
  else if(e.target.closest('[data-ladd]'))p.links.push({id:'',when:(p.links[p.links.length-1]||{}).when||'join'})
  else if(e.target.closest('[data-ldel]'))p.links.splice(j,1)
  else if(e.target.closest('[data-lup]')&&j>0)sw(p.links,j,j-1)
  else if(e.target.closest('[data-ptest]')){p.links.filter(x=>x.id).forEach((x,k)=>post('/api/fx/play',{id:x.id,prio:1000-i*20-k}));return}
  else return
  document.activeElement&&document.activeElement.blur();renderPeople();savePeople()
})
function sndUI(){const v=S.sound||'computer';$('#snd').value=v;$('#sndtxt').textContent=v==='computer'?'The Bridge plays each animation’s sound on this computer, so you always hear it. Make sure TikTok LIVE Studio or OBS captures your computer audio so viewers hear it too.':(S.blocked?'Your streaming app blocked the overlay’s sound. In OBS, right click the overlay, choose Interact and click once. Or switch to this computer.':'Sound plays inside the overlay. In OBS turn on Control audio via OBS for the browser source.')}
$('#snd').onchange=async e=>{S.sound=e.target.value;sndUI();await post('/api/fx/save',{items:[],sound:S.sound})}
$('#add').onclick=async()=>{await post('/api/fx/pick');load()}
$('#lbtn').onclick=async()=>{await post('/api/fx/learn',{on:!S.learn});load()}
$('#lshow').onclick=()=>post('/api/fx/reveal')
load();setInterval(load,1500)
</script></body></html>`
