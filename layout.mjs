// Layouts (dev only, feature 'layouts'): the creator's own map of their screen, marked by hand once (no face tracking).
// Two profiles: Regular, and Battle (in a battle TikTok shows the creator's whole picture, smaller, on their side, so only
// the face needs keeping clear). Each profile is a list of protected zones on the 1080x1920 canvas: the creator's face, TikTok's top bar,
// the buttons on the right, the comments and gifts at the bottom, and in a battle the opponent's half.
// Overlays read it (GET /api/layout) and place their pieces around it with site/assets/place.js.
// Kept per creator (the @ this Bridge reads) per computer, in layout.json in the Bridge's data folder. It is not carried
// by LobbiSync on purpose: where a face sits depends on this computer's camera and how it is set up.
// Every change keeps the one before it, so Undo goes back step by step (up to 10), and Reset puts TikTok's defaults back.
import { makeMoment } from './flow.mjs'
import fs from 'fs'
import path from 'path'

export const CW = 1080, CH = 1920
export const MODES = ['regular', 'compact', 'automated']
// a game can also keep the creator's own hand layout ('mine'): the layout engine leaves that game alone
export const GAME_MODES = MODES.concat(['mine'])
// Solo or Battle framing: 'auto' follows the LIVE (a battle starting or ending switches it); 'solo' and 'battle' are the creator's own
// choice with the one button, kept until the next battle starts or ends
export const FRAMINGS = ['auto', 'solo', 'battle']
export const PROFILES = ['regular', 'battle']
// input (the comment box) and keep1..keep3 (anything else to keep clear) are marked in Guided Setup; they have no default box
export const ZONES = { face: 'Your face', top: 'TikTok top bar', right: 'TikTok buttons', bottom: 'Comments and gifts', opp: 'Opponent', input: 'Comment box', keep1: 'Keep clear', keep2: 'Keep clear 2', keep3: 'Keep clear 3' }
// starting points for a vertical TikTok LIVE; the creator drags them to match their own screen. Most creators sit with their head
// dead centre, two rows of TikTok's own pills on top and the comments from about three quarters down (Milo, 2026-12-23), so games
// go over the head. In a battle TikTok shows the creator's whole picture, smaller, on their side: the bars, the comments and the
// opponent are outside it, so the Battle profile only keeps the face clear.
export const DEFAULTS = {
  regular: [
    { id: 'face', x: 270, y: 700, w: 540, h: 450 },
    { id: 'top', x: 0, y: 0, w: 1080, h: 270 },
    { id: 'right', x: 900, y: 1150, w: 180, h: 240 },
    { id: 'bottom', x: 0, y: 1390, w: 1080, h: 530 }
  ],
  battle: [
    { id: 'face', x: 270, y: 700, w: 540, h: 450 }
  ]
}
const KEEP = 10
const copy = x => JSON.parse(JSON.stringify(x))
const num = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d }
export const fresh = () => ({ v: 1, mode: 'automated', on: true, calibrated: false, profiles: copy(DEFAULTS), games: {}, at: 0 })
// a zone in a safe shape: inside the canvas, at least 40 px each way, a known id
export function cleanZone(z) {
  if (!z || typeof z !== 'object' || !Object.prototype.hasOwnProperty.call(ZONES, z.id)) return null
  const x = num(z.x, 0, CW - 40, 0), y = num(z.y, 0, CH - 40, 0)
  return { id: z.id, x, y, w: num(z.w, 40, CW - x, 40), h: num(z.h, 40, CH - y, 40) }
}
export function cleanProfile(list, def) {
  if (!Array.isArray(list)) return copy(def)
  const seen = new Set(), out = []
  for (const z of list.slice(0, 10)) { const c = cleanZone(z); if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c) } }
  return out
}
// only known fields, in safe shapes: this is written from a web page
export function cleanLayout(p, old = fresh()) {
  const o = copy(old)
  if (!p || typeof p !== 'object') return o
  if (MODES.includes(p.mode)) o.mode = p.mode
  if (typeof p.on === 'boolean') o.on = p.on
  // a mode for one game only (the rest follow the main mode); null or 'recommended' puts that game back to following it
  if (p.games && typeof p.games === 'object' && !Array.isArray(p.games)) {
    o.games = Object.assign({}, o.games || {})
    for (const [k, v] of Object.entries(p.games).slice(0, 80)) {
      if (!/^[a-z0-9_-]{1,24}$/.test(k)) continue
      if (GAME_MODES.includes(v)) o.games[k] = v; else if (v === null || v === 'recommended') delete o.games[k]
    }
    if (Object.keys(o.games).length > 80) o.games = Object.fromEntries(Object.entries(o.games).slice(0, 80))
  }
  if (p.profiles && typeof p.profiles === 'object') for (const k of PROFILES) if (k in p.profiles) o.profiles[k] = cleanProfile(p.profiles[k], DEFAULTS[k])
  return o
}
const handleOf = h => String(h || '').replace(/^@/, '').toLowerCase().replace(/[^a-z0-9._]/g, '').slice(0, 40) || '_'
export function makeLayout({ HOME, who = () => '', now = () => Date.now(), send = () => {}, every = null }) {
  const F = path.join(HOME, 'layout.json')
  let D = (() => { try { const j = JSON.parse(fs.readFileSync(F, 'utf8')); return j && typeof j === 'object' && j.creators ? j : null } catch { return null } })() || { v: 1, creators: {} }
  let battle = false, framing = 'auto', on = ''
  const CLOCK = makeMoment({ now, afterMs: 0 })
  // looks at the clock: a new battle, or none any more, also takes the Solo or Battle button back to automatic
  function check() { const id = CLOCK.battle(); if (id === on) return; on = id; battle = !!id; framing = 'auto'; tell() }
  if (every) { const t = every(check, 5000); if (t && t.unref) t.unref() }
  const inBattle = () => framing === 'battle' ? true : framing === 'solo' ? false : battle
  const save = () => { try { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify(D)); fs.renameSync(F + '.tmp', F) } catch {} }
  const rec = () => { const k = handleOf(who()); if (!D.creators[k]) D.creators[k] = { cur: fresh(), back: [] }; return D.creators[k] }
  const view = () => { const r = rec(); return { ...copy(r.cur), creator: handleOf(who()), battle, battleId: battle && on !== '?' ? on : '', framing, profile: inBattle() ? 'battle' : 'regular', canUndo: r.back.length > 0, defaults: DEFAULTS, zones: ZONES } }
  const tell = () => { try { send({ type: 'lllayout', at: rec().cur.at, battle, battleId: battle && on !== '?' ? on : '', framing }) } catch {} }
  // one change: the one before it is kept for Undo
  function change(next) {
    const r = rec(); r.back.push(copy(r.cur)); while (r.back.length > KEEP) r.back.shift()
    r.cur = next; r.cur.at = now(); save(); tell(); return view()
  }
  const api = {
    get: view,
    set(p) { const next = cleanLayout(p, rec().cur); if (p && p.profiles) next.calibrated = true; return change(next) },
    reset(which) { const next = copy(rec().cur); if (which === 'games') { next.games = {}; return change(next) } for (const k of PROFILES) if (which === 'all' || which === k || !which) next.profiles[k] = copy(DEFAULTS[k]); return change(next) },
    undo() { const r = rec(); if (!r.back.length) return view(); r.cur = r.back.pop(); r.cur.at = now(); save(); tell(); return view() },
    // the Bridge's own events: a battle switches every overlay to the Battle profile until it ends. Which battle is on is decided in
    // one place for LobbiFlow and for this (makeMoment in flow.mjs): hosts or scores of a battle that is over change nothing, the late
    // result of the battle before does not end this one, a battle that was already on is picked up from its scores, the end of the
    // LIVE ends it, and one whose end never came is over soon after its own clock ran out (LAY-BATTLE).
    seen(ev) { if (!ev || !['battleStart', 'battleScore', 'battleEnd', 'battleOff', 'streamEnd', 'liveReset'].includes(ev.type)) return; CLOCK.see(ev); check() },
    check,
    battle: () => battle,
    // the one button: Solo or Battle now, whatever the LIVE says, until the next battle starts or ends; 'auto' hands it back at once
    frame(f) { if (FRAMINGS.includes(f) && f !== framing) { framing = f; tell() } return view() },
    framing: () => framing
  }
  // GET and POST /api/layout. POST { mode, on, profiles, games } saves; { framing: 'auto'|'solo'|'battle' } is the Solo or Battle button (not saved, no Undo entry); { reset: 'regular'|'battle'|'all'|'games' }; { undo: true }
  function route(url, req, res, cors, { okOrigin = () => true } = {}) {
    if (url.pathname !== '/api/layout') return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    // LiveLobbi pages and this computer only: another website must not read where the creator's face is, or move it
    if (req.headers.origin && !okOrigin(req)) return json({ error: 'not allowed' }, 403), true
    if (req.method === 'GET') return json(view()), true
    if (req.method !== 'POST') return json({ error: 'unknown' }, 405), true
    let body = ''; req.on('data', d => { body += d; if (body.length > 8000) req.destroy() })
    req.on('end', () => { let j = null; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      if (!j || typeof j !== 'object') return json({ error: 'bad json' }, 400)
      if (j.undo === true) return json(api.undo())
      if (typeof j.framing === 'string' && Object.keys(j).length === 1) return json(FRAMINGS.includes(j.framing) ? api.frame(j.framing) : { error: 'unknown framing' }, FRAMINGS.includes(j.framing) ? 200 : 400)
      if (j.reset) { const okR = PROFILES.includes(j.reset) || j.reset === 'all' || j.reset === 'games'; return json(okR ? api.reset(j.reset) : { error: 'unknown profile' }, okR ? 200 : 400) }
      json(api.set(j)) })
    return true
  }
  return { route, ...api }
}
