// Where the Float window goes on screen. Plain functions with no Electron in them, so they can be tested:
// main.cjs hands in the screens (as Electron reports them) and what was saved, and gets back a rectangle.
// Float keeps a place and a size for each screen and for each of its two sizes, so it comes back where it was left on the
// screen it was left on; if that screen is gone, or the saved spot would be off screen, it goes to a safe default.
'use strict'
const SIZE = { compact: { width: 92, height: 470, minW: 84, maxW: 130, minH: 260, maxH: 900 }, expanded: { width: 330, height: 620, minW: 290, maxW: 460, minH: 380, maxH: 1500 } }
const MODES = Object.keys(SIZE)
const modeOf = m => (MODES.includes(m) ? m : 'compact')
const num = v => typeof v === 'number' && Number.isFinite(v)
const area = d => (d && (d.workArea || d.bounds)) || null
// how much of the rectangle lies on that screen
function overlap(b, d) { const a = area(d); if (!a || !b) return 0; const w = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x), h = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y); return w > 0 && h > 0 ? w * h : 0 }
// is enough of the window on some screen to see it and grab it? (at least 60 px wide and 60 px tall of it, with its top on screen)
function isVisible(b, displays, need = 60) {
  if (!b || ![b.x, b.y, b.width, b.height].every(num) || b.width <= 0 || b.height <= 0) return false
  return (displays || []).some(d => { const a = area(d); if (!a) return false
    const w = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x), h = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y)
    return w >= Math.min(need, b.width) && h >= Math.min(need, b.height) && b.y >= a.y - 8 })
}
// the screen a window is on: the one holding most of it
function displayFor(b, displays) { let best = null, most = 0; for (const d of displays || []) { const o = overlap(b, d); if (o > most) { most = o; best = d } } return best }
function clampSize(mode, w, h) { const s = SIZE[modeOf(mode)]; return { width: Math.round(Math.max(s.minW, Math.min(s.maxW, num(w) ? w : s.width))), height: Math.round(Math.max(s.minH, Math.min(s.maxH, num(h) ? h : s.height))) } }
// pull a rectangle fully inside a screen (smaller if the screen is smaller)
function fit(b, d) { const a = area(d); if (!a) return b; const width = Math.min(b.width, a.width), height = Math.min(b.height, a.height); return { x: Math.round(Math.max(a.x, Math.min(a.x + a.width - width, b.x))), y: Math.round(Math.max(a.y, Math.min(a.y + a.height - height, b.y))), width, height } }
// the default spot: top right of the screen, a little in from the edges
// On a portrait (vertical) screen the panel opens taller, about half the screen, so more of it shows without scrolling;
// a screen too short for the usual size gets one that fits (fit() below).
function fallback(mode, d) { const a = area(d) || { x: 0, y: 0, width: 1280, height: 800 }, tall = a.height > a.width * 1.2, s = clampSize(mode, undefined, tall ? Math.round(a.height * (modeOf(mode) === 'expanded' ? .55 : .4)) : undefined); return fit({ x: a.x + a.width - s.width - 24, y: a.y + 80, width: s.width, height: s.height }, { workArea: a }) }
// where to open: saved = { last: displayId, screens: { [displayId]: { compact: {x,y,width,height}, expanded: {...} } } }
function place(saved, displays, mode, primaryId) {
  mode = modeOf(mode); displays = (displays || []).filter(area)
  const primary = displays.find(d => String(d.id) === String(primaryId)) || displays[0] || null, scr = (saved && saved.screens) || {}
  const tryOn = d => { const b = d && scr[String(d.id)] && scr[String(d.id)][mode]; if (!b || ![b.x, b.y].every(num)) return null; const r = Object.assign({ x: b.x, y: b.y }, clampSize(mode, b.width, b.height)); return isVisible(r, [d]) ? fit(r, d) : null }
  const last = saved && displays.find(d => String(d.id) === String(saved.last))
  // 1. the screen it was last on, at its place there. 2. that screen, but the saved spot is no good: its default spot.
  // 3. the main screen, at its saved place or its default.
  let r = tryOn(last); if (r) return Object.assign(r, { display: last.id, why: 'saved' })
  if (last) return Object.assign(fallback(mode, last), { display: last.id, why: 'default on the same screen' })
  r = tryOn(primary); if (r) return Object.assign(r, { display: primary.id, why: 'saved on the main screen' })
  return Object.assign(fallback(mode, primary), { display: primary ? primary.id : null, why: 'default' })
}
// note where the window is now, under the screen it is on and the size it is in. Returns a new object to write to disk.
function remember(saved, bounds, displays, mode) {
  const out = { v: 2, on: !!(saved && saved.on), mode: modeOf(mode), last: saved && saved.last != null ? saved.last : null, screens: JSON.parse(JSON.stringify((saved && saved.screens) || {})) }
  const d = displayFor(bounds, displays); if (!d || !isVisible(bounds, [d])) return out   // dragged off every screen: keep the last good place
  const k = String(d.id); out.last = d.id; out.screens[k] = out.screens[k] || {}
  out.screens[k][out.mode] = Object.assign({ x: Math.round(bounds.x), y: Math.round(bounds.y) }, clampSize(mode, bounds.width, bounds.height))
  const keep = Object.keys(out.screens); if (keep.length > 8) for (const x of keep.slice(0, keep.length - 8)) if (x !== k) delete out.screens[x]   // screens seen long ago
  return out
}
// what an older Bridge saved ({ x, y, on }): its place becomes the compact place on whichever screen it was on
function upgrade(old, displays) {
  if (old && old.v === 2) return old
  const out = { v: 2, on: !!(old && old.on), mode: 'compact', last: null, screens: {} }
  if (old && num(old.x) && num(old.y)) return Object.assign(remember(out, Object.assign({ x: old.x, y: old.y }, clampSize('compact')), displays, 'compact'), { on: !!old.on })
  return out
}
module.exports = { SIZE, MODES, modeOf, isVisible, displayFor, clampSize, fit, fallback, place, remember, upgrade }
