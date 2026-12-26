// Layouts (layout.mjs, dev only): the creator's protected zones per creator per computer, Regular and Battle profiles,
// safe shapes from a web page, undo and reset, battle switching from the Bridge's own events, the origin check, and the
// feature gate and wiring in core.mjs and features.mjs.
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'
import { makeLayout, cleanLayout, cleanZone, DEFAULTS, fresh } from '../layout.mjs'
import { FEATURES, makeFeatures } from '../features.mjs'
import { tally } from './tally.mjs'
const T = tally('layout'), ok = T.ok
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lllayout-'))
let who = 'miloxor', t = 1000; const sent = []
const L = makeLayout({ HOME, who: () => who, now: () => ++t, send: ev => sent.push(ev) })

// ---- defaults ----
let v = L.get()
ok(!v.calibrated && v.mode === 'automated' && v.on === true, 'a new creator: TikTok defaults, not set up yet, Automated')
ok(v.profiles.regular.map(z => z.id).join() === 'face,top,right,bottom', 'Regular: face, top bar, buttons, comments')
ok(v.profiles.battle.length === 1 && v.profiles.battle[0].id === 'face' && v.profiles.regular.find(z => z.id === 'face').x + v.profiles.regular.find(z => z.id === 'face').w / 2 === 540, 'the head starts dead centre; Battle keeps only the face clear (TikTok shows the whole picture on the creator\'s side)')
ok(!v.canUndo && v.profile === 'regular' && v.battle === false, 'nothing to undo, no battle')
ok(Object.values(DEFAULTS).flat().every(z => z.x >= 0 && z.y >= 0 && z.x + z.w <= 1080 && z.y + z.h <= 1920), 'every default zone is inside the canvas')

// ---- safe shapes ----
ok(cleanZone({ id: 'face', x: -50, y: 99999, w: 5000, h: 1 }).y === 1880 && cleanZone({ id: 'face', x: -50, y: 0, w: 5000, h: 1 }).w === 1080, 'a zone is pulled inside the canvas, at least 40 px')
ok(cleanZone({ id: 'evil', x: 0, y: 0, w: 10, h: 10 }) === null && cleanZone(null) === null && cleanZone({ id: '__proto__' }) === null, 'unknown zone ids are dropped')
const c = cleanLayout({ mode: 'party', on: 'yes', profiles: { regular: [{ id: 'face', x: 10, y: 10, w: 100, h: 100 }, { id: 'face', x: 0, y: 0, w: 50, h: 50 }], hacker: [] }, extra: 1 })
ok(c.mode === 'automated' && c.on === true && !('extra' in c) && !('hacker' in c.profiles), 'unknown fields, modes and profiles are ignored')
ok(c.profiles.regular.length === 1 && c.profiles.regular[0].x === 10, 'a zone named twice is kept once')
ok(cleanLayout({ profiles: { regular: 'x' } }).profiles.regular.length === 4, 'a broken profile falls back to the defaults')
ok(cleanLayout({ profiles: { regular: Array(50).fill({ id: 'face', x: 1, y: 1, w: 50, h: 50 }) } }).profiles.regular.length === 1, 'at most 8 zones are read')

// ---- saving, undo, reset ----
v = L.set({ profiles: { regular: [{ id: 'face', x: 300, y: 200, w: 480, h: 500 }, ...DEFAULTS.regular.slice(1)] } })
ok(v.calibrated && v.profiles.regular[0].y === 200 && v.canUndo, 'saving zones marks the layout as set up, and Undo is possible')
ok(JSON.parse(fs.readFileSync(path.join(HOME, 'layout.json'), 'utf8')).creators.miloxor.cur.profiles.regular[0].y === 200, 'kept in layout.json in the Bridge data folder')
ok(sent.some(e => e.type === 'lllayout'), 'overlays are told a layout changed')
v = L.set({ mode: 'compact' }); ok(v.mode === 'compact' && v.profiles.regular[0].y === 200, 'changing the mode keeps the zones')
v = L.set({ on: false }); ok(v.on === false, 'Layouts can be turned off without losing anything')
v = L.undo(); ok(v.on === true && v.mode === 'compact', 'undo: back one change'); v = L.undo(); ok(v.mode === 'automated' && v.profiles.regular[0].y === 200, 'undo: another step')
v = L.reset('regular'); ok(v.profiles.regular[0].y === DEFAULTS.regular[0].y && v.canUndo, 'reset the Regular profile to TikTok defaults')
v = L.undo(); ok(v.profiles.regular[0].y === 200, 'a reset can be undone')
v = L.set({ profiles: { battle: [{ id: 'face', x: 0, y: 300, w: 400, h: 400 }] } }); v = L.reset('regular'); ok(v.profiles.battle.length === 1, 'resetting Regular leaves Battle alone')
for (let i = 0; i < 25; i++) L.set({ mode: i % 2 ? 'regular' : 'compact' })
let n = 0; while (L.get().canUndo) { L.undo(); n++ } ok(n === 10, 'undo keeps the last 10 changes', n)

// ---- per creator, per computer ----
who = 'someoneelse'; ok(!L.get().calibrated && L.get().creator === 'someoneelse', 'another creator on this computer starts with the defaults')
who = '@MiloXor'; ok(L.get().calibrated && L.get().creator === 'miloxor', 'the same creator (any case, with an @) gets theirs back')
const L2 = makeLayout({ HOME, who: () => 'miloxor' }); ok(L2.get().calibrated, 'kept after a restart')

// ---- battle ----
sent.length = 0; L.seen({ type: 'battleStart', battleId: 1 }); ok(L.get().battle && L.get().profile === 'battle' && sent.some(e => e.type === 'lllayout' && e.battle), 'a battle switches to the Battle profile and tells overlays')
L.seen({ type: 'chat' }); ok(L.battle(), 'other events change nothing')
L.seen({ type: 'battleEnd' }); ok(!L.get().battle && L.get().profile === 'regular', 'the battle ends: back to Regular')
// ---- one battle at a time (LAY-BATTLE; ChatGPT QA-06, 2026-12-25) ----
{ let t = 5e6, tick = null; const W = makeLayout({ HOME, who: () => 'battler', now: () => t, every: f => { tick = f } }), S = (type, battleId, more) => { W.seen({ type, battleId, ...more }); return W.get().profile }
  ok(S('battleStart', 'A') === 'battle' && S('battleEnd', 'A') === 'regular' && S('battleStart', 'A') === 'regular' && S('battleScore', 'A') === 'regular' && S('battleEnd', 'A') === 'regular', 'hosts, scores and the result of a finished battle, late or again: Solo stays')
  ok(S('battleStart', 'B') === 'battle' && S('battleEnd', 'A') === 'battle' && S('battleStart', 'C') === 'battle' && S('battleEnd', 'B') === 'battle' && S('battleEnd', 'C') === 'regular', 'the late result of the battle before does not end the one that is on')
  ok(S('battleStart', 'D') === 'battle' && S('streamEnd') === 'regular', 'the LIVE ends in the middle of a battle: Solo')
  ok(S('battleScore', 'E', { end: t + 200000 }) === 'battle', 'a battle that was already on (the Bridge started late, or came back) is picked up from its scores')
  t += 150000; tick(); ok(W.get().profile === 'battle', 'and stays Battle while its clock runs, with no message for a while')
  t += 60000; tick(); ok(W.get().profile === 'regular', 'its end never came (the connection was down): Solo again by itself after its clock ran out')
  S('battleStart', 'F'); W.frame('solo'); ok(S('battleScore', 'F') === 'regular' && W.get().framing === 'solo', 'Solo by hand is not taken back by the scores of the same battle'); W.seen({ type: 'streamEnd' }) }
// ---- the Solo or Battle button ----
{ const undo0 = L.get().canUndo, at0 = L.get().at; sent.length = 0
  let f = L.frame('battle'); ok(f.framing === 'battle' && f.profile === 'battle' && f.battle === false && sent.some(e => e.type === 'lllayout' && e.framing === 'battle'), 'Battle by hand: the Battle framing with no battle on, and overlays are told')
  ok(L.get().canUndo === undo0 && L.get().at === at0, 'the button is not a saved change: no Undo entry')
  L.seen({ type: 'battleStart' }); ok(L.get().framing === 'auto' && L.get().profile === 'battle', 'a real battle starting takes over again')
  f = L.frame('solo'); ok(f.profile === 'regular' && f.battle === true, 'Solo by hand in the middle of a battle')
  L.seen({ type: 'battleEnd' }); ok(L.get().framing === 'auto' && L.get().profile === 'regular', 'and the battle ending hands it back to automatic')
  ok(L.frame('sideways').framing === 'auto', 'an unknown framing changes nothing') }
// ---- a game can keep the creator's own layout ----
{ let g = L.set({ games: { ho: 'mine', tq: 'compact', zz: 'nonsense' } }).games; ok(g.ho === 'mine' && g.tq === 'compact' && !('zz' in g), 'per game: Regular, Compact, Automated or "mine" (my own layout); anything else is refused')
  g = L.set({ games: { ho: null } }).games; ok(!('ho' in g), 'and back to following the main design') }

// ---- the route: origin check, methods, bodies ----
const srv = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); if (!L.route(url, req, res, {}, { okOrigin: r => /^https:\/\/livelobbi\.com$/.test(r.headers.origin || '') })) { res.writeHead(404); res.end() } })
await new Promise(r => srv.listen(0, '127.0.0.1', r)); const B = 'http://127.0.0.1:' + srv.address().port
const call = (p, o = {}) => fetch(B + p, o).then(async r => ({ s: r.status, j: await r.json().catch(() => null) }))
let r = await call('/api/layout'); ok(r.s === 200 && r.j.creator === 'miloxor', 'GET with no origin (this computer) answers')
r = await call('/api/layout', { headers: { origin: 'https://livelobbi.com' } }); ok(r.s === 200, 'GET from LiveLobbi answers')
r = await call('/api/layout', { headers: { origin: 'https://evil.example' } }); ok(r.s === 403, 'another website may not read where the face is')
r = await call('/api/layout', { method: 'POST', headers: { origin: 'https://evil.example' }, body: '{"mode":"compact"}' }); ok(r.s === 403, 'nor change it')
L.set({ mode: 'regular' })
r = await call('/api/layout', { method: 'POST', body: '{"mode":"compact"}' }); ok(r.s === 200 && r.j.mode === 'compact', 'POST saves')
r = await call('/api/layout', { method: 'POST', body: '{"undo":true}' }); ok(r.s === 200 && r.j.mode === 'regular', 'POST undo')
r = await call('/api/layout', { method: 'POST', body: '{"reset":"battle"}' }); ok(r.s === 200 && r.j.profiles.battle.length === DEFAULTS.battle.length, 'POST reset one profile')
// a mode for one game only (Guided Setup Phase 3): saved, kept next to the main mode, put back one by one or all at once
r = await call('/api/layout', { method: 'POST', body: '{"games":{"ws":"compact","tq":"automated"}}' }); ok(r.s === 200 && r.j.games.ws === 'compact' && r.j.games.tq === 'automated', 'POST saves a mode for one game')
r = await call('/api/layout', { method: 'POST', body: '{"games":{"ws":null,"bad id!":"compact","hl":"huge"}}' }); ok(r.j.games.ws === undefined && r.j.games.tq === 'automated' && !('bad id!' in r.j.games) && r.j.games.hl === undefined, 'null puts one game back; a bad id or mode is ignored')
r = await call('/api/layout', { method: 'POST', body: '{"mode":"regular"}' }); ok(r.j.games.tq === 'automated', 'changing the main mode leaves a game its own mode')
r = await call('/api/layout', { method: 'POST', body: '{"reset":"games"}' }); ok(r.s === 200 && Object.keys(r.j.games).length === 0 && r.j.profiles.regular.length > 0, 'reset games clears them and keeps the areas')
r = await call('/api/layout', { method: 'POST', body: '{"undo":true}' }); ok(r.j.games.tq === 'automated', 'Undo brings the per-game modes back')
r = await call('/api/layout', { method: 'POST', body: '{"reset":"nope"}' }); ok(r.s === 400, 'an unknown profile to reset is refused')
r = await call('/api/layout', { method: 'POST', body: 'not json' }); ok(r.s === 400, 'bad json is refused')
r = await call('/api/layout', { method: 'PUT' }); ok(r.s === 405, 'other methods are refused')
r = await call('/api/layout/x'); ok(r.s === 404, 'other paths are not this route')
srv.close()

// ---- feature and wiring ----
ok(FEATURES.layouts === 'dev', "feature 'layouts' is dev only")
ok(makeFeatures({}).can('layouts') === false && makeFeatures({ isDev: f => f === 'layouts' }).can('layouts') === true, 'off for ordinary accounts, on for the team or early access')
const core = fs.readFileSync(new URL('../core.mjs', import.meta.url), 'utf8')
ok(/p === '\/api\/layout' && !FEAT\.can\('layouts'\)\) \{ res\.writeHead\(200[^}]*\}\); return res\.end\(req\.method === 'GET' \? 'null'/.test(core), 'without the feature core.mjs answers /api/layout with an empty answer (null): nothing read or stored, and no failed request in creators\' overlays')
ok(core.indexOf("FEAT.can('layouts')") > 0 && core.indexOf("FEAT.can('layouts')") < core.indexOf('LAYOUT.route('), 'the gate comes before the route')
ok(/LAYOUT\.route\(url, req, res, cors, \{ okOrigin: r => !!\(LIVE && LIVE\.okOrigin\(r\)\) \}\)/.test(core), 'the route uses the same origin check as Float')
ok(/LAYOUT\.seen\(ev\)/.test(core), 'battle events reach the layout')
ok(!fs.readFileSync(new URL('../syncfiles.mjs', import.meta.url), 'utf8').includes('layout.json'), 'not carried by LobbiSync: a face position belongs to this computer')
fs.rmSync(HOME, { recursive: true, force: true })
process.exit(T.done().fail ? 1 : 0)
