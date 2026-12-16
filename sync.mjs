// LobbiSync (this computer): the one saved copy of every tool's settings and layout.
// Before this, each overlay kept its settings only inside its own browser source, so a cache refresh in OBS, a LIVE Studio
// update, or a copy of the overlay that was closed while you changed something brought back old or default settings.
// Now every save also lands here, every copy reads the newest one, and nothing is ever lost on the way:
//   - each key keeps its last 20 versions (undo a bad change, or restore one tool's settings on its own), each with the
//     reason it was replaced
//   - a full restore point is made once a day, and before the Bridge runs a new version for the first time (named for
//     the version you are leaving)
//   - an older copy can never overwrite a newer one, and a page only saves after it has read what is here, so a fresh
//     default (a new design, a cleared browser source) cannot erase settings
//   - every key carries the number of the shape it is saved in. An old shape is upgraded once, in place, keeping the time
//     the creator last changed it, and the value from before the upgrade stays as a version
//   - after a run in which settings were read and nothing had to be put back, that state is remembered as "last good"
//   - settings can be saved to one file and brought in on this or another computer. Things that belong to one computer
//     (see DEVICE_ONLY) never travel; for everything else the newest change of each key wins and the other is kept
// Keys look like 'lldc_miloxor:opts' (tool and creator, then what it is). Values are plain JSON, at most 256 KB each.
import fs from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'

const KEY_OK = /^[A-Za-z0-9_.@-]{1,80}:(opts|layout|ui|data)$/
const MAX = 256 * 1024, TOTAL = 20 * 1024 * 1024, KEEP = 20, POINTS = 30, FILE_MAX = 8 * 1024 * 1024, FILE_KEYS = 2000
const FILE_APP = 'livelobbi-settings', FILE_FORMAT = 1
// the shape of store.json itself. A Bridge that finds a store saved in a newer shape (an older Bridge after a downgrade) reads it
// but never writes to it: it cannot know what it would be damaging (QA-070)
export const STORE_FORMAT = 2
const LOCKED = { error: 'This Bridge is older than your saved settings, so it will not change them. Update the Bridge. Nothing was lost.', locked: true }

// ---------- what belongs to this computer only ----------
// Everything else is account-wide. A rule names whole keys (key), or entries inside a bundle of saved browser values
// (item), or fields of one saved object (field). These never leave this computer in an account file and are never
// replaced by another computer's copy. "outside" marks things the Bridge keeps in its own files, outside this store.
export const DEVICE_ONLY = [
  { id: 'windows', what: 'Window and monitor positions', where: 'Where the Control Center, LobbiView and Float windows sit on your screens.', key: /^ll(win|window|monitor)[_:]/, outside: true },
  { id: 'workspaces', what: 'Workspace layouts for this screen size', where: 'LobbiView workspaces and panel positions, wide and tall.', key: /^llbui_[A-Za-z0-9_.@-]*:data$/, item: /^llbui:[^:]*:(layout|layout-h|layout-v|ws|tab)$/ },
  { id: 'obs', what: 'OBS address', where: 'The address and password this computer uses to reach OBS.', key: /^llmoments[A-Za-z0-9_.@-]*:(opts|data)$/, field: ['obs', 'obsUrl', 'obsHost', 'obsPort', 'obsPass'], outside: true },
  { id: 'folder', what: 'Recording folder and source', where: 'The folder on this computer where your LIVE recordings are saved, and which recording source Lobbi Moments uses here.', key: /^llmoments[A-Za-z0-9_.@-]*:(opts|data)$/, field: ['folder', 'recFolder', 'src', 'exp'] },
  { id: 'floatwin', what: 'Float size and stay on top', where: 'How the Float window is shown on this computer. Its pinned tools go with your account.', key: /^llfloat_[A-Za-z0-9_.@-]*:opts$/, field: ['mode', 'top'] },
  { id: 'interface', what: 'How each page was left open', where: 'Which tab and sections were open, the zoom and what was selected in control pages and the Control Center.', key: /:(ui|data)$/, item: /^(llv2:[^:]*:(tab|sx|keysOpen|u)$|llfold:|llTogether_|llSnap$|es\.|lv\.|llgs\.fold$|llfx\.|llcc\.(cur|folded|zoom|ui|recent)$)/ },
  { id: 'voiceprint', what: 'Voice enrolment', where: 'The voice samples LobbiVoice learned on this computer.', key: /^$/, outside: true },
  { id: 'media', what: 'Pictures and videos', where: 'Media files you added to the Bridge on this computer. Settings that use one say so when the file is not there.', key: /^$/, outside: true },
  { id: 'mic', what: 'Microphone choice', where: 'Which microphone LobbiVoice listens to on this computer.', key: /^llvoice_[A-Za-z0-9_.@-]*:data$/, field: ['mic', 'micName'] }
]
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v)
// Interface state (which tab was open and the like): kept so a wiped browser gets it back, but a change to it alone is
// not worth a version of its own, and it never travels to another computer.
const SOFT = { test: ik => DEVICE_ONLY.find(r => r.id === 'interface').item.test(ik) }
// ---------- pages that keep several browser values of their own ----------
// A control page, the arcade hub and its stream page, the one-source page and the Control Center each keep a few values
// in the browser (saved arrangements, keyboard shortcuts, the hub's settings, pins). Each of them belongs to one key here,
// as a bundle of { browser value name: text }. assets/lsync.js holds the same table for the pages (test/sync.mjs checks
// that the two agree). CTL_ID turns a control page's folder name into its tool's short name.
export const CTL_ID = { battle: 'bt', battlegames: 'bg', describe: 'di', dice: 'dc', draw: 'dw', essentials: 'es', feud: 'fb', hangon: 'hh', higher: 'hl', hottakes: 'ht', nameit: 'ni', overlays: 'ov', puzzle: 'pz', scoreboard: 'sb', scramble: 'ws', songs: 'songs', sounds: 'gs', texthooks: 'texthooks', trivia: 'tq', tts: 'tts', tug: 'tug', wheel: 'wh', wordchain: 'wc', wordrace: 'wr', zoom: 'zm', voice: 'voice', moments: 'moments', fx: 'fx' }
const TOOL_OK = /^[a-z0-9]{2,12}$/
// which key a browser value belongs to, for creator u ('' when it is not one of these)
export function groupOf(u, name) {
  let m
  if ((m = /^llpresets:([a-z0-9]+):(.+)$/.exec(name))) return m[2] === u && TOOL_OK.test(m[1]) ? 'll' + m[1] + '_' + u + ':ui' : ''
  if ((m = /^llTogether_([a-z0-9]+)$/.exec(name))) return TOOL_OK.test(m[1]) ? 'll' + m[1] + '_' + u + ':ui' : ''
  if ((m = /^ll(?:v2|fold):([a-z0-9]+)(?::|$)/.exec(name))) { const id = CTL_ID[m[1]] || m[1]; return TOOL_OK.test(id) ? 'll' + id + '_' + u + ':ui' : '' }
  if (/^es\./.test(name)) return 'lles_' + u + ':ui'
  if (name === 'llgs.fold') return 'llgs_' + u + ':ui'
  if (/^lv\./.test(name)) return 'llvoice_' + u + ':ui'
  if (name === 'llarcadectl:' + u || name === 'llarcade:' + u || name === 'llarcadevol') return 'llarcade_' + u + ':data'
  if (name === 'lllivetheme:' + u) return 'lllive_' + u + ':data'
  if (/^llcc\./.test(name) || name === 'llrecap.opts' || /^llalltheme:/.test(name) || name === 'llgifts.recent' || name === 'llSnap') return 'llcc_local:ui'
  if (/^llfx\./.test(name)) return 'llfx_local:ui'
  return ''
}
export const isDeviceKey = k => DEVICE_ONLY.some(r => !r.item && !r.field && r.key.test(k))
// the account-wide part of a value (device-only entries and fields taken out); undefined when the whole key stays here
export function stripDevice(k, v) {
  if (isDeviceKey(k)) return undefined
  let out = v
  for (const r of DEVICE_ONLY) { if (!r.key.test(k) || !plain(out)) continue
    if (r.item) out = Object.fromEntries(Object.entries(out).filter(([ik]) => !r.item.test(ik)))
    if (r.field) out = Object.fromEntries(Object.entries(out).filter(([f]) => !r.field.includes(f))) }
  return out
}
// another computer's value with this computer's own device-only parts put back in
export function keepDevice(k, mine, theirs) {
  let out = stripDevice(k, theirs); if (!plain(out) || !plain(mine)) return out
  out = { ...out }
  for (const r of DEVICE_ONLY) { if (!r.key.test(k)) continue
    for (const [f, val] of Object.entries(mine)) if ((r.item && r.item.test(f)) || (r.field && r.field.includes(f))) out[f] = val }
  return out
}

// ---------- shapes ----------
// The Bridge's own upgrades, tried in order whenever a key is loaded or saved in an older shape. Each one says which keys,
// from which shape number to which, and how. up() returns the new value and never throws away what it does not know.
//   shape 0  the raw text the old settings backup (Bridge 3.3.x, /api/backup) kept for a tool
//   shape 1  the settings themselves
// Pages have their own upgrades for their own settings (Essentials v1 to v3, for example) and send the shape number
// with every save, so the store always knows which shape it holds.
export const MIGRATIONS = [
  { id: 'backup-text', match: /:(opts|layout)$/, from: 0, to: 1, up: v => { if (typeof v !== 'string') return v; const j = JSON.parse(v); if (!plain(j)) throw new Error('not settings'); return j } },
  { id: 'backup-bundle', match: /:data$/, from: 0, to: 1, up: v => plain(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) : {} }
]

// ---------- a saved window position that is no longer on any screen ----------
// (the desktop app applies the same rule through winsafe.cjs; kept here too so the store's own tests cover it)
export function safeBounds(saved, displays, def, min = { width: 200, height: 120 }) {
  const w = saved || {}
  if (![w.x, w.y].every(Number.isFinite)) return { ...def }
  const width = Number.isFinite(w.width) && w.width >= min.width ? w.width : def.width, height = Number.isFinite(w.height) && w.height >= min.height ? w.height : def.height
  const on = (displays || []).some(d => { const a = d.workArea || d.bounds || d; return w.x + 80 < a.x + a.width && w.x + width - 80 > a.x && w.y + 40 < a.y + a.height && w.y + 20 > a.y - 20 })
  return on ? { ...def, x: w.x, y: w.y, width, height } : { ...def }
}

// the same text for the same settings whatever order their fields are in (a database may hand them back in another order)
export function canon(v) { return JSON.stringify(v, (_, x) => plain(x) ? Object.fromEntries(Object.keys(x).sort().map(f => [f, x[f]])) : x) }
// a tool is everything before the colon: 'lldc_miloxor:opts' belongs to 'lldc_miloxor'
export const toolOf = k => String(k).split(':')[0]
// has a saved value lost most of what it held? (a page that came up with defaults and saved them looks like this)
export const rich = v => Array.isArray(v) ? v.length > 0 : plain(v) ? Object.keys(v).length > 0 : typeof v === 'string' ? v.length > 2 : false
export function looksReset(prev, next) {
  if (!plain(prev)) return false
  if (!plain(next)) return Object.values(prev).filter(rich).length >= 2
  const had = Object.keys(prev).filter(f => rich(prev[f])), lost = had.filter(f => !rich(next[f]))
  return lost.length >= 2 && lost.length * 2 >= had.length
}
// plain data only: whatever a file holds is copied value by value, and names that could reach into the program are dropped
const BAD_NAME = new Set(['__proto__', 'constructor', 'prototype'])
function clean(v, depth = 0) {
  if (depth > 40) return null
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (Array.isArray(v)) return v.map(x => clean(x, depth + 1))
  if (typeof v === 'object') { const o = {}; for (const f of Object.keys(v)) if (!BAD_NAME.has(f)) o[f] = clean(v[f], depth + 1); return o }
  return null
}

export function makeSync({ HOME, version = '', send = () => {}, migrations = MIGRATIONS, mediaDir = path.join(HOME, 'media'), now = () => Date.now(), deviceName = '' }) {
  const DIR = path.join(HOME, 'sync'), F = path.join(DIR, 'store.json'), BK = path.join(DIR, 'restore-points'), GOOD = path.join(DIR, 'last-good.json')
  try { fs.mkdirSync(BK, { recursive: true }) } catch {}
  // S[key] = { v: value, at: ms, sc: shape number, imp?: true (taken from the old backup, no page has saved it yet), hist: [{ v, at, sc, why }] }
  // meta = { version, lastPoint, device, pts: { file: { why, version, n } }, session: { at, reads, resets }, missing: {} }
  let S = {}, meta = {}, damaged = false, locked = false
  // (a save is written to a temp file and renamed, so F is whole or old; if F is gone or broken but the temp file is whole, that one is used)
  const readStore = f => { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (!plain(j) || !plain(j.store)) throw new Error('not a store'); return j }
  try { let j; try { j = readStore(F) } catch (e) { j = readStore(F + '.tmp') } S = j.store || {}; meta = j.meta || {} } catch {
    // a damaged store: start from the newest restore point instead of from nothing
    const pts = points(); if (pts.length) try { S = JSON.parse(fs.readFileSync(path.join(BK, pts[0].file), 'utf8')).store || {}; damaged = true } catch {}
    for (const k in S) S[k] = { v: S[k].v, at: S[k].at, sc: S[k].sc ?? 1, hist: [] }
  }
  if (Number(meta.fmt) > STORE_FORMAT) locked = true
  if (!meta.device) meta.device = crypto.randomBytes(8).toString('hex')
  if (!plain(meta.pts)) meta.pts = {}
  if (!plain(meta.missing)) meta.missing = {}
  // keys removed on purpose: a marker { at, hist } stays, so the old backup, another computer or an older page cannot bring
  // the key back by accident, and what it held can still be looked up (see remove)
  if (!plain(meta.gone)) meta.gone = {}
  const back = k => { const g = meta.gone[k]; if (!g) return []; delete meta.gone[k]; return Array.isArray(g.hist) ? g.hist : [] }
  const device = () => ({ id: meta.device, name: String(deviceName || os.hostname() || 'This computer').replace(/\.local$/, '').slice(0, 40) })
  let dirty = null
  const write = () => { if (locked) return; clearTimeout(dirty); dirty = setTimeout(flush, 300) }
  // written whole to a temp file, pushed to the disk, then renamed over the old one: a crash or a dropped drive mid-save leaves the old file
  function flush() {
    clearTimeout(dirty); if (locked) return; const tmp = F + '.tmp'
    try { meta.fmt = STORE_FORMAT; const fd = fs.openSync(tmp, 'w'); try { fs.writeSync(fd, JSON.stringify({ meta, store: S })); try { fs.fsyncSync(fd) } catch {} } finally { fs.closeSync(fd) } fs.renameSync(tmp, F) } catch {}
  }
  const snap = () => Object.fromEntries(Object.entries(S).map(([k, o]) => [k, { v: o.v, at: o.at, sc: o.sc ?? 1 }]))
  const older = (cur, why) => [{ v: cur.v, at: cur.at, sc: cur.sc ?? 1, why: why || '' }, ...(cur.hist || [])].slice(0, KEEP)
  function points() {
    try { return fs.readdirSync(BK).filter(f => f.endsWith('.json')).map(f => ({ file: f, at: fs.statSync(path.join(BK, f)).mtimeMs })).sort((a, b) => b.at - a.at || (a.file < b.file ? 1 : -1)) } catch { return [] }
  }
  // the list the backups screen shows: when, why, which version of the Bridge made it and how many things it holds
  const pointList = () => points().map(p => { const i = meta.pts[p.file] || {}; return { file: p.file, at: p.at, why: i.why || p.file.slice(20).replace(/\.json$/, '') || 'restore point', version: i.version || '', n: i.n || 0 } })
  let seq = 0
  function point(why) {
    if (!Object.keys(S).length) return null
    why = String(why || 'by hand').slice(0, 80)
    let name = new Date(now()).toISOString().replace(/[:.]/g, '-').slice(0, 19) + ' ' + why.replace(/[^\w .-]/g, '').slice(0, 40) + '.json'
    if (fs.existsSync(path.join(BK, name))) name = name.replace(/\.json$/, ' ' + (++seq) + '.json')   // two in the same second
    try { fs.writeFileSync(path.join(BK, name), JSON.stringify({ why, at: now(), version: meta.version || version, device: meta.device, store: snap() })) } catch { return null }
    meta.pts[name] = { why, version: meta.version || version, n: Object.keys(S).length }
    const all = points(); for (const p of all.slice(POINTS)) { try { fs.unlinkSync(path.join(BK, p.file)) } catch {} delete meta.pts[p.file] }
    meta.lastPoint = now(); write(); return name
  }

  // ---------- start-up, in this order ----------
  // 1. Last good: the store as the previous run left it, if that run read settings and nothing had to be put back.
  //    Taken before anything of this version touches the store.
  const prev = meta.session
  if (!damaged && prev && prev.reads > 0 && !prev.resets && Object.keys(S).length) {
    try { fs.writeFileSync(GOOD + '.tmp', JSON.stringify({ why: 'last good', at: now(), from: prev.at || 0, version: meta.version || '', device: meta.device, store: snap() })); fs.renameSync(GOOD + '.tmp', GOOD) } catch {}
  }
  meta.session = { at: now(), reads: 0, resets: damaged ? 1 : 0 }
  const reset = () => { meta.session.resets++; write() }
  // 2. A restore point before a new Bridge version runs for the first time, named for the version being left.
  let updatedFrom = ''
  if (version && meta.version && meta.version !== version) { updatedFrom = meta.version; point('before update from ' + meta.version + ' to ' + version) }
  meta.version = version || meta.version
  // 3. Old shapes are upgraded, each once (see MIGRATIONS).
  const upgraded = []
  let migPoint = false   // the first upgrade of a run makes a restore point first (unless an update already did)
  function upgrade(k) {
    const o = S[k]; if (!o) return false
    let did = false
    for (let guard = 0; guard < 20; guard++) {
      const sc = o.sc ?? 1, m = migrations.find(x => x.match.test(k) && x.from === sc); if (!m) break
      if (!migPoint && !locked) { migPoint = true; if (!updatedFrom) point('before the settings upgrade') }
      let nv; try { nv = m.up(JSON.parse(JSON.stringify(o.v)), k) } catch { nv = undefined }
      // an upgrade that cannot read the value leaves it exactly as it is (and stops trying): nothing is thrown away
      if (nv === undefined) { o.stuck = m.id; break }
      o.hist = older(o, 'before the upgrade to settings shape ' + m.to); o.v = nv; o.sc = m.to; delete o.stuck; did = true   // o.at stays: an upgrade is not the creator's change
    }
    if (did) { upgraded.push(k); write() }
    return did
  }
  for (const k of Object.keys(S)) { if (S[k].sc == null) S[k].sc = 1; if (!S[k].stuck && !locked) upgrade(k) }
  write()
  const daily = setInterval(() => { if (now() - (meta.lastPoint || 0) > 86400000) point('daily') }, 600000); daily.unref?.()
  if (now() - (meta.lastPoint || 0) > 86400000) point('daily')

  function size() { return Buffer.byteLength(JSON.stringify(S)) }
  // put(k, v, at, { schema, keep })
  //   schema  the shape number the page saved in (pages that never say are shape 1)
  //   keep    this is an upgrade of what was already saved, not a new change: the time stamp stays
  function put(k, v, at, o = {}) {
    if (locked) return LOCKED
    if (!KEY_OK.test(k)) return { error: 'bad key' }
    const len = Buffer.byteLength(JSON.stringify(v ?? null)); if (len > MAX) return { error: 'too big' }
    const cur = S[k], sc = Number.isInteger(o.schema) && o.schema >= 0 && o.schema < 1000 ? o.schema : (cur && !cur.imp ? Math.max(1, cur.sc ?? 1) : 1)
    at = Number(at) || (o.keep && cur ? cur.at : now())
    if (cur && cur.at > at) return { ok: true, stale: true, at: cur.at, v: cur.v, schema: cur.sc ?? 1 }   // an older copy cannot overwrite a newer one
    // a page or tool that still saves in an older shape than what is here is out of date (a source nobody refreshed after an update):
    // it never overwrites the newer shape, whatever its clock says. It is told, so it can reload.
    if (cur && !cur.imp && sc < (cur.sc ?? 1) && !o.keep) return { ok: true, stale: true, outdated: true, at: cur.at, v: cur.v, schema: cur.sc ?? 1 }
    if (!cur && meta.gone[k] && meta.gone[k].at > at) return { ok: true, stale: true, gone: true, at: meta.gone[k].at }   // it was removed after this copy was made
    // the same moment in an older shape is the copy from before an upgrade (another open page that has not upgraded yet)
    if (cur && cur.at === at && sc < (cur.sc ?? 1)) return { ok: true, stale: true, at: cur.at, v: cur.v, schema: cur.sc ?? 1 }
    if (cur && JSON.stringify(cur.v) === JSON.stringify(v)) { if (cur.imp || (cur.sc ?? 1) !== sc) { delete cur.imp; cur.sc = sc; write() } return { ok: true, at: cur.at } }
    if (size() + len > TOTAL) return { error: 'full' }
    const up = !!cur && (o.keep || cur.at === at) && sc > (cur.sc ?? 1)
    const sus = !!cur && !up && looksReset(cur.v, v)
    if (sus) reset()
    const hist = cur ? older(cur, up ? 'before the upgrade to settings shape ' + sc : sus ? 'before a large change (most of it was emptied)' : '') : back(k)
    S[k] = { v, at: up ? Math.max(cur.at, at) : at, sc, hist }
    upgrade(k); forget(k)
    write(); send({ type: 'llsync', k, at: S[k].at }); return { ok: true, at: S[k].at, ...(up ? { upgraded: true } : {}) }
  }
  const get = k => S[k] ? { v: S[k].v, at: S[k].at, schema: S[k].sc ?? 1, ...(S[k].it ? { items: S[k].it } : {}) } : null
  // patch(k, { name: text | null }, at, { stamps, carry }): some entries of a bundle changed.
  // Pages that keep several browser values under one key send only the ones they changed, each with the time it was
  // changed, and the newest change of each ENTRY wins. Before this a page sent the whole bundle, so a page that had been
  // open for a while (a stream source) could put back another page's older values along with its own change.
  //   stamps  { name: ms } when each entry was changed (default: at)
  //   carry   these are values a browser held from before it joined LobbiSync: they fill gaps and never replace what is
  //           here; where they differ from what is here they are filed as a version, so nothing is lost
  function patch(k, items, at, o = {}) {
    if (locked) return LOCKED
    if (!KEY_OK.test(k) || !plain(items)) return { error: 'bad key' }
    const cur = S[k]; if (cur && !plain(cur.v)) return { error: 'not a bundle' }
    const base = cur ? cur.v : {}, it = { ...((cur && cur.it) || {}) }, nv = { ...base }, stamps = plain(o.stamps) ? o.stamps : {}, lost = {}, took = []
    at = Number(at) || now()
    let hard = false, soft = false, newest = cur ? cur.at : 0
    for (const [ik, val] of Object.entries(items)) {
      if (!ik || ik.length > 120 || BAD_NAME.has(ik) || (val !== null && typeof val !== 'string')) continue
      const t = Math.min(Number(stamps[ik]) || at, now() + 60000), have = it[ik] ?? (ik in base ? cur.at : 0)
      if (val === null ? !(ik in nv) : nv[ik] === val) { if (!o.carry && t > have && ik in nv) it[ik] = t; continue }
      if (o.carry) { if (val === null) continue; if (!(ik in nv)) { nv[ik] = val; it[ik] = t; took.push(ik); newest = Math.max(newest, t); if (SOFT.test(ik)) soft = true; else hard = true } else if (!SOFT.test(ik)) lost[ik] = val; continue }
      if (t < have) continue   // older than what is here: an older copy never overwrites a newer one
      if (val === null) delete nv[ik]; else nv[ik] = val
      it[ik] = t; took.push(ik); newest = Math.max(newest, t); if (SOFT.test(ik)) soft = true; else hard = true
    }
    const nLost = Object.keys(lost).length
    if (!hard && !soft && !nLost) { if (cur) { cur.it = it; write() } return { ok: true, at: cur ? cur.at : 0, took } }
    const len = Buffer.byteLength(JSON.stringify(nv)); if (len > MAX) return { error: 'too big' }
    if (!cur && size() + len > TOTAL) return { error: 'full' }
    if (!cur && meta.gone[k] && meta.gone[k].at > (newest || at)) return { ok: true, at: meta.gone[k].at, took: [], gone: true }
    let hist = cur ? (cur.hist || []) : back(k)
    if (cur && hard) hist = older(cur, '')
    if (nLost) hist = [{ v: { ...base, ...lost }, at: Math.min(at, cur ? cur.at : at), sc: cur ? cur.sc ?? 1 : 1, why: 'what a browser held before it joined LobbiSync (yours here was kept)' }, ...hist].slice(0, KEEP)
    S[k] = { v: nv, at: newest || at, sc: cur ? Math.max(1, cur.sc ?? 1) : 1, it, hist }
    write(); if (hard) send({ type: 'llsync', k, at: S[k].at })
    return { ok: true, at: S[k].at, took, ...(nLost ? { kept: Object.keys(lost) } : {}) }
  }
  const readPoint = file => { const p = points().find(x => x.file === file); if (!p) return null; try { return JSON.parse(fs.readFileSync(path.join(BK, file), 'utf8')) } catch { return undefined } }
  // put values back from a snapshot: every one that changes keeps what it replaces as a version
  function bring(store, want, why) {
    let n = 0
    for (const k of want) { const o = (store || {})[k]; if (!o || !KEY_OK.test(k)) continue; const cur = S[k]
      if (cur && JSON.stringify(cur.v) === JSON.stringify(o.v)) continue
      S[k] = { v: o.v, at: now(), sc: o.sc ?? 1, hist: cur ? older(cur, why) : back(k) }; upgrade(k); forget(k); n++; send({ type: 'llsync', k, at: S[k].at }) }
    write(); return n
  }
  // restore(file, keys?, tool?): everything in the restore point, only the keys named, or only one tool's
  function restore(file, keys, tool) {
    if (locked) return LOCKED
    const j = readPoint(file); if (j === null) return { error: 'no such restore point' }; if (!j) return { error: 'unreadable' }
    let want = Array.isArray(keys) && keys.length ? keys.map(String) : Object.keys(j.store || {})
    if (tool) want = want.filter(k => toolOf(k) === tool)
    if (!want.some(k => (j.store || {})[k])) return { error: 'that restore point has nothing for it' }
    const made = point('before restoring ' + file.slice(0, 19)); reset()
    return { ok: true, restored: bring(j.store, want, 'before restoring from ' + file.slice(0, 10)), point: made }
  }
  function undo(k, i = 0) {
    if (locked) return LOCKED
    const cur = S[k]; if (!cur || !cur.hist || !cur.hist[i]) return { error: 'nothing to go back to' }
    const back = cur.hist[i]; S[k] = { v: back.v, at: now(), sc: back.sc ?? 1, hist: [{ v: cur.v, at: cur.at, sc: cur.sc ?? 1, why: 'before going back to an earlier version' }, ...cur.hist.filter((_, j) => j !== i)].slice(0, KEEP) }
    upgrade(k); forget(k); reset()
    write(); send({ type: 'llsync', k, at: S[k].at }); return { ok: true, at: S[k].at }
  }
  // ---------- reset everything ----------
  // A restore point first (so it can be undone), then every saved key is removed the way a single tool is (a marker, so other
  // computers remove it too instead of sending it back). Nothing outside the settings store (media files, voice enrolment) is touched.
  function factory() {
    if (locked) return LOCKED
    const ks = Object.keys(S); if (!ks.length) return { error: 'nothing saved yet' }
    const made = point('before everything was reset'); if (!made) return { error: 'could not make a restore point first, so nothing was reset' }
    reset(); let n = 0
    for (const k of ks) if (remove(k, { why: 'before everything was reset' }).ok) n++
    return { ok: true, removed: n, point: made }
  }
  // what would change if the keys of a snapshot were put back: [{ k, state }] state is 'changes', 'new' (not saved now) or 'same'
  function diff(store, keys) {
    const out = []
    for (const k of keys) { const o = (store || {})[k]; if (!o) continue; const cur = S[k]
      out.push({ k, state: !cur ? 'new' : JSON.stringify(cur.v) === JSON.stringify(o.v) ? 'same' : 'changes' }) }
    return out
  }
  function previewPoint(file, tool = '') {
    const j = readPoint(file); if (j === null) return { error: 'no such restore point' }; if (!j) return { error: 'unreadable' }
    const ks = Object.keys(j.store || {}).filter(k => !tool || toolOf(k) === tool)
    const items = diff(j.store, ks), n = st => items.filter(x => x.state === st).length
    return { ok: true, at: j.at, why: j.why || '', version: j.version || '', changes: n('changes'), added: n('new'), same: n('same'), items: items.filter(x => x.state !== 'same').slice(0, 200) }
  }
  // what bringing in a checked file would do, tool by tool, before anything is changed
  function previewFile(f) {
    const same = !!f.device.id && f.device.id === meta.device, tools = {}
    const add = (k, w) => { const t = (tools[toolOf(k)] = tools[toolOf(k)] || { tool: toolOf(k), changes: 0, keep: 0, added: 0, same: 0, onlyReplace: 0 }); t[w]++ }
    for (const [k, o] of Object.entries(f.store)) {
      if (!same && isDeviceKey(k)) continue
      const cur = S[k], theirs = same ? o.v : (cur ? keepDevice(k, cur.v, o.v) : stripDevice(k, o.v)); if (theirs === undefined) continue
      if (!cur) { add(k, 'added'); continue }
      if (canon(same ? cur.v : stripDevice(k, cur.v)) === canon(same ? o.v : stripDevice(k, o.v))) { add(k, 'same'); continue }
      if (o.at > cur.at && (o.sc ?? 1) >= (cur.sc ?? 1)) add(k, 'changes'); else { add(k, 'keep'); add(k, 'onlyReplace') }
    }
    const list = Object.values(tools), sum = w => list.reduce((a, t) => a + t[w], 0)
    return { tools: list.sort((a, b) => a.tool < b.tool ? -1 : 1), changes: sum('changes'), keep: sum('keep'), added: sum('added'), same: sum('same') }
  }
  // ---------- last good ----------
  const readGood = () => { try { const j = JSON.parse(fs.readFileSync(GOOD, 'utf8')); return plain(j.store) ? j : null } catch { return null } }
  const good = () => { const j = readGood(); if (!j) return null; const ks = Object.keys(j.store); return { at: j.at, from: j.from || 0, version: j.version || '', n: ks.length, differs: ks.filter(k => !S[k] || JSON.stringify(S[k].v) !== JSON.stringify(j.store[k].v)).length } }
  function goBack() {
    if (locked) return LOCKED
    const j = readGood(); if (!j) return { error: 'there is no last good state yet' }
    const made = point('before going back to the last good settings'); reset()
    return { ok: true, restored: bring(j.store, Object.keys(j.store), 'before going back to the last good settings'), point: made }
  }
  // ---------- tools and their versions ----------
  function tools() {
    const m = {}
    for (const [k, o] of Object.entries(S)) { const t = toolOf(k); (m[t] = m[t] || { tool: t, at: 0, keys: [] }).keys.push({ k, at: o.at, schema: o.sc ?? 1, versions: (o.hist || []).length, deviceOnly: isDeviceKey(k) }); m[t].at = Math.max(m[t].at, o.at) }
    return Object.values(m).sort((a, b) => a.tool < b.tool ? -1 : 1)
  }
  // every earlier state one tool can go back to: the versions of each of its keys, and the restore points that hold it
  function versions(tool) {
    const out = []
    for (const [k, o] of Object.entries(S)) if (toolOf(k) === tool) (o.hist || []).forEach((h, i) => out.push({ from: 'version', k, i, at: h.at, why: h.why || '', schema: h.sc ?? 1 }))
    for (const p of pointList()) { const j = readPoint(p.file); if (!j || !plain(j.store)) continue
      const ks = Object.keys(j.store).filter(k => toolOf(k) === tool); if (!ks.length) continue
      out.push({ from: 'point', file: p.file, at: p.at, why: p.why, keys: ks, differs: ks.filter(k => !S[k] || JSON.stringify(S[k].v) !== JSON.stringify(j.store[k].v)).length }) }
    return out.sort((a, b) => b.at - a.at)
  }
  // ---------- one file out, one file in ----------
  // scope 'all': a full backup of this computer. scope 'account': what may travel to another computer (no device-only parts).
  function exportFile({ scope = 'all', tool = '' } = {}) {
    const store = {}
    for (const [k, o] of Object.entries(S)) { if (tool && toolOf(k) !== tool) continue
      const v = scope === 'account' ? stripDevice(k, o.v) : o.v; if (v === undefined) continue
      store[k] = { v, at: o.at, sc: o.sc ?? 1 } }
    return { app: FILE_APP, format: FILE_FORMAT, made: now(), version, device: device(), scope: scope === 'account' ? 'account' : 'all', tool: tool || '', store }
  }
  // Checks a settings file before anything is changed. The file is data and nothing else: it is read as JSON, copied value
  // by value, and every key and size is checked. Nothing in it is ever run, opened or used as a path.
  function validate(file) {
    if (!plain(file) || file.app !== FILE_APP) return { error: 'This is not a LiveLobbi settings file.' }
    if (!Number.isInteger(file.format) || file.format < 1 || file.format > FILE_FORMAT) return { error: 'This settings file was made by a newer LiveLobbi. Update the Bridge first.' }
    if (!plain(file.store)) return { error: 'This settings file is empty or damaged.' }
    const ks = Object.keys(file.store); if (!ks.length) return { error: 'This settings file has nothing in it.' }
    if (ks.length > FILE_KEYS) return { error: 'This settings file holds too many items.' }
    const store = {}, skipped = []; let total = 0
    for (const k of ks) { const o = file.store[k]
      if (!KEY_OK.test(k) || !plain(o) || !('v' in o)) { skipped.push(k.slice(0, 80)); continue }
      const v = clean(o.v), len = Buffer.byteLength(JSON.stringify(v ?? null))
      if (len > MAX) { skipped.push(k); continue }
      total += len; if (total > TOTAL) return { error: 'This settings file is too large.' }
      const at = Number(o.at)
      // a time in the future (a wrong clock) would beat every later change, so it is pulled back to now
      store[k] = { v, at: Number.isFinite(at) && at > 0 ? Math.min(at, now()) : 1, sc: Number.isInteger(o.sc) && o.sc >= 0 && o.sc < 1000 ? o.sc : 1 } }
    if (!Object.keys(store).length) return { error: 'Nothing in this settings file could be used.' }
    const dev = plain(file.device) ? { id: String(file.device.id || '').slice(0, 40), name: String(file.device.name || '').replace(/[^\w .()'-]/g, '').slice(0, 40) } : { id: '', name: '' }
    return { ok: true, store, skipped, device: dev, scope: file.scope === 'account' ? 'account' : 'all', made: Number(file.made) || 0, version: String(file.version || '').slice(0, 20) }
  }
  // Two computers that both changed things while apart: for each KEY the newest change wins and the other one is kept as
  // a version of that key. Keys only one side has are simply kept. A tool is never emptied as a whole, an empty value
  // never replaces a filled one, and device-only parts of this computer are never touched.
  function merge(store, { from = 'another computer', sameDevice = false, why = '', localAt = null, before = null, tieRemote = false } = {}) {
    if (locked) return { ...LOCKED, took: [], kept: [], same: 0, deviceOnly: [] }
    let told = false; const first = () => { if (!told && before) { told = true; try { before() } catch {} } }
    const r = { ok: true, took: [], kept: [], same: 0, deviceOnly: [] }
    for (const [k, o] of Object.entries(store || {})) {
      if (!KEY_OK.test(k) || !plain(o)) continue
      if (!sameDevice && isDeviceKey(k)) { r.deviceOnly.push(k); continue }
      const cur = S[k], theirs = sameDevice ? o.v : (cur ? keepDevice(k, cur.v, o.v) : stripDevice(k, o.v))
      if (theirs === undefined) { r.deviceOnly.push(k); continue }
      if (cur && canon(sameDevice ? cur.v : stripDevice(k, cur.v)) === canon(sameDevice ? o.v : stripDevice(k, o.v))) { r.same++; continue }
      const empty = !rich(theirs) && theirs !== 0 && theirs !== false
      if (!cur) { if (empty) continue
        if (meta.gone[k] && meta.gone[k].at >= o.at) { r.kept.push(k); continue }   // removed here after that change was made: it stays removed
        first(); S[k] = { v: theirs, at: o.at, sc: o.sc ?? 1, hist: back(k) }; upgrade(k); r.took.push(k); send({ type: 'llsync', k, at: o.at }); continue }
      // an older shape never replaces a newer one (another computer or a file from before an update); it is kept as a version
      if ((o.sc ?? 1) < (cur.sc ?? 1)) {
        const txt = canon(theirs)
        if (!empty && !(cur.hist || []).some(h => canon(h.v) === txt)) cur.hist = [{ v: theirs, at: o.at, sc: o.sc ?? 1, why: 'an older change from ' + from + ' (saved by an older version, yours was kept)' }, ...(cur.hist || [])].sort((a, b) => b.at - a.at).slice(0, KEEP)
        r.kept.push(k); continue
      }
      // and a newer shape wins over an older one even when the older one was changed later (it is the same settings, saved by a
      // tool that has been updated since): the older copy is kept as a version so nothing is lost
      if ((o.sc ?? 1) > (cur.sc ?? 1) && !empty && !(canon(theirs) === canon(cur.v))) {
        first(); S[k] = { v: theirs, at: Math.max(o.at, 1), sc: o.sc ?? 1, hist: older(cur, why || 'replaced by the newer version of these settings from ' + from) }; upgrade(k); forget(k); r.took.push(k); send({ type: 'llsync', k, at: S[k].at }); continue
      }
      // (localAt: when the part of this key that travels was last changed here, if the caller keeps track of that)
      const mineAt = (localAt && localAt(k)) || cur.at
      // (tieRemote: when both carry the same time, the copy every computer can see wins, so they all end up the same)
      // (and a copy here that holds nothing gives way to one that holds something, whatever their times)
      if ((o.at > mineAt || (tieRemote && o.at === mineAt) || (!empty && !rich(stripDevice(k, cur.v)))) && !(empty && rich(cur.v))) {
        first(); S[k] = { v: theirs, at: o.at, sc: o.sc ?? 1, hist: older(cur, why || 'replaced by a newer change from ' + from) }; upgrade(k); forget(k); r.took.push(k); send({ type: 'llsync', k, at: o.at })
      } else {
        // ours is newer (or theirs is empty): ours stays, theirs is filed among the versions so it can still be chosen
        // (unless it is a value this key already went through, such as the settings both computers started from)
        const txt = canon(theirs)
        if (!(cur.hist || []).some(h => canon(h.v) === txt)) cur.hist = [{ v: theirs, at: o.at, sc: o.sc ?? 1, why: 'an older change from ' + from + ' (yours was newer)' }, ...(cur.hist || [])].sort((a, b) => b.at - a.at).slice(0, KEEP)
        r.kept.push(k)
      }
    }
    write(); return r
  }
  // remove(k): a key is taken out on purpose. What it held is kept with the marker, and a restore point holds it too.
  function remove(k, { at = 0, why = 'before it was removed' } = {}) {
    if (locked) return LOCKED
    const cur = S[k]; if (!cur) return { error: 'nothing saved under that' }
    const ids = Object.keys(meta.gone); if (ids.length >= 300) delete meta.gone[ids[0]]
    meta.gone[k] = { at: Number(at) || now(), hist: older(cur, why).slice(0, 5) }
    delete S[k]; forget(k); write(); send({ type: 'llsync', k, at: meta.gone[k].at, gone: true }); return { ok: true, at: meta.gone[k].at }
  }
  const gone = () => Object.fromEntries(Object.entries(meta.gone).map(([k, g]) => [k, g.at]))
  // What another of this account's computers changed, as LiveLobbi's server handed it over: [{ k, v, at, sc, del, from }].
  // It is data from outside this computer, so it is checked like a settings file (keys, sizes, plain values only) and
  // then merged key by key: the newest change wins, what loses is kept as a version, device-only parts stay as they are
  // here, and an empty copy never empties a tool. before() is called once, just before the first thing changes.
  function applyRemote(rows, { localAt = null, before = null } = {}) {
    if (locked) return LOCKED
    const r = { took: [], kept: [], removed: [], same: 0, skipped: [] }
    let told = false; const first = () => { if (!told && before) { told = true; try { before() } catch {} } }
    for (const row of Array.isArray(rows) ? rows.slice(0, 500) : []) {
      const k = String((row && row.k) || '').slice(0, 100)
      if (!plain(row) || !KEY_OK.test(k) || isDeviceKey(k)) { r.skipped.push(k); continue }
      const at = Math.min(Number(row.at) || 0, now()); if (!(at > 0)) { r.skipped.push(k); continue }
      const from = String(row.from || 'another computer').replace(/[^\w .()'-]/g, '').slice(0, 40) || 'another computer'
      if (row.del === true) {
        const cur = S[k]
        if (!cur) { if (!meta.gone[k] || meta.gone[k].at < at) { meta.gone[k] = { at, hist: (meta.gone[k] && meta.gone[k].hist) || [] }; write() } continue }
        if (at > ((localAt && localAt(k)) || cur.at)) { first(); remove(k, { at, why: 'before it was removed on ' + from }); r.removed.push(k) } else r.kept.push(k)
        continue
      }
      const v = clean(row.v); if (v === null || Buffer.byteLength(JSON.stringify(v)) > MAX) { r.skipped.push(k); continue }
      if (size() > TOTAL) { r.skipped.push(k); continue }
      const m = merge({ [k]: { v, at, sc: Number.isInteger(row.sc) && row.sc >= 0 && row.sc < 1000 ? row.sc : 1 } }, { from, localAt, before: first, tieRemote: true })
      r.took.push(...m.took); r.kept.push(...m.kept); r.same += m.same
    }
    return r
  }
  // mode 'merge' (the default): newest change of each key wins. mode 'replace': the file wins for everything it holds.
  // Either way a restore point of how things are now is made first, so an import can always be taken back.
  function importFile(file, { mode = 'merge' } = {}) {
    if (locked) return LOCKED
    const f = validate(file); if (!f.ok) return f
    const same = !!f.device.id && f.device.id === meta.device, name = f.device.name || 'another computer'
    const made = point('before bringing in a settings file')
    let r
    if (mode === 'replace') {
      reset(); const took = [], dev = []
      for (const [k, o] of Object.entries(f.store)) { const cur = S[k], v = same ? o.v : (cur ? keepDevice(k, cur.v, o.v) : stripDevice(k, o.v))
        if (v === undefined || (!same && isDeviceKey(k))) { dev.push(k); continue }
        if (cur && JSON.stringify(cur.v) === JSON.stringify(v)) continue
        S[k] = { v, at: now(), sc: o.sc, hist: cur ? older(cur, 'before bringing in a settings file') : back(k) }; upgrade(k); forget(k); took.push(k); send({ type: 'llsync', k, at: S[k].at }) }
      write(); r = { ok: true, took, kept: [], same: 0, deviceOnly: dev }
    } else r = merge(f.store, { from: same ? 'your settings file' : name, sameDevice: same })
    return { ...r, point: made, skipped: f.skipped, from: name, sameDevice: same }
  }
  // ---------- pictures, videos and themes that settings point at but that are gone ----------
  // Media added through Control Center lives in the Bridge's media folder and is used as /m/<name>. A page that finds a
  // theme or file missing reports it too (it shows its default for that one thing and changes nothing else).
  const MEDIA_RE = /\/m\/([A-Za-z0-9_-]{4,64}\.(?:png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|ogg|m4a|aac|flac|weba))\b/g
  function mediaIn(v, name = '', out = [], depth = 0) {
    if (depth > 12) return out
    if (typeof v === 'string') { for (const m of v.matchAll(MEDIA_RE)) out.push({ ref: '/m/' + m[1], file: m[1], item: name }) }
    else if (Array.isArray(v)) v.forEach(x => mediaIn(x, name, out, depth + 1))
    else if (plain(v)) { const n = typeof v.name === 'string' && v.name ? v.name.slice(0, 40) : name; for (const x of Object.values(v)) mediaIn(x, n, out, depth + 1) }
    return out
  }
  const holds = (k, ref) => JSON.stringify(S[k] ? S[k].v : '').includes(JSON.stringify(ref).slice(1, -1))
  function forget(k) { let ch = false; for (const id of Object.keys(meta.missing)) if (meta.missing[id].k === k && !holds(k, meta.missing[id].ref)) { delete meta.missing[id]; ch = true } if (ch) write() }
  function reportMissing({ k, kind, ref, item } = {}) {
    k = String(k || ''); ref = String(ref || '').slice(0, 200); kind = kind === 'theme' ? 'theme' : 'media'
    if (!KEY_OK.test(k) || !S[k] || !ref || !holds(k, ref)) return { ok: false }
    const ids = Object.keys(meta.missing); if (ids.length >= 200) delete meta.missing[ids[0]]
    meta.missing[k + '|' + kind + '|' + ref] = { k, kind, ref, item: String(item || '').slice(0, 40), at: now() }; write(); return { ok: true }
  }
  function missing() {
    const out = [], seen = new Set()
    for (const [k, o] of Object.entries(S)) for (const m of mediaIn(o.v)) { const id = k + '|media|' + m.ref; if (seen.has(id)) continue; seen.add(id)
      let there = false; try { there = fs.existsSync(path.join(mediaDir, path.basename(m.file))) } catch {}
      if (!there) out.push({ k, tool: toolOf(k), kind: 'media', ref: m.ref, item: m.item }) }
    for (const [id, m] of Object.entries(meta.missing)) { if (seen.has(id) || !S[m.k]) continue
      if (m.kind === 'media' && /^\/m\//.test(m.ref)) continue   // the Bridge's own media was checked on disk just above
      seen.add(id); out.push({ k: m.k, tool: toolOf(m.k), kind: m.kind, ref: m.ref, item: m.item || '' }) }
    // the themes in use, so the backups screen can check them against the themes this account can show
    const themes = Object.entries(S).filter(([k, o]) => /:opts$/.test(k) && plain(o.v) && typeof o.v.theme === 'string' && o.v.theme).map(([k, o]) => ({ k, tool: toolOf(k), theme: o.v.theme.slice(0, 40) }))
    return { missing: out, themes }
  }
  // ---------- the old settings backup (Bridge 3.3.x: backup/<creator>.json, one entry per browser value) ----------
  // Which of a creator's old backup entries belong to which key here. Kit games keep '<tool>opts', '<tool>layout2' and their
  // own data values; pages with their own storage are listed by name.
  const OWN_PAGES = u => [{ key: 'llsb_' + u + ':data', match: k => k === 'llsb' || k === 'llsbLayout2' }, { key: 'lltq_' + u + ':data', match: k => k.startsWith('lltq') && !k.startsWith('lltq_' + u) }]
  const STAMPS = /(optsAt|layoutAt|dataAt)$/
  const safeU = u => String(u || '').toLowerCase().replace(/[^a-z0-9_.@-]/g, '')
  const reU = u => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  function fromBackup(u, all) {
    const out = {}, re = new RegExp('^(ll[a-z0-9]{1,12}_' + reU(u) + ')(.*)$')
    const stampOf = (base, w) => { const it = all[base + w + 'At']; const n = it && typeof it.v === 'string' ? Number(it.v) : 0; return Number.isFinite(n) && n > 0 ? n : 0 }
    for (const [bk, it] of Object.entries(all || {})) {
      if (!it || typeof it.v !== 'string' || bk.startsWith('llbk') || bk.startsWith('llsyncAt:') || bk.startsWith('llAcc:')) continue
      const m = re.exec(bk), at = +it.at || 0
      if (m) {
        const base = m[1], rest = m[2]; if (STAMPS.test(rest)) continue
        if (rest === 'opts') out[base + ':opts'] = { raw: it.v, at: stampOf(base, 'opts') || at }
        else if (rest === 'layout2') out[base + ':layout'] = { raw: it.v, at: stampOf(base, 'layout') || at }
        else if (rest && !/^layout\d*$/.test(rest)) { const b = out[base + ':data'] = out[base + ':data'] || { bundle: {}, at: 0 }; b.bundle[bk] = it.v; b.at = Math.max(b.at, stampOf(base, 'data') || at) }
        continue
      }
      let own = false
      for (const pg of OWN_PAGES(u)) if (pg.match(bk)) { own = true; const b = out[pg.key] = out[pg.key] || { bundle: {}, at: 0 }; b.bundle[bk] = it.v; b.at = Math.max(b.at, at) }
      if (own) continue
      // a page's own values (saved arrangements, the arcade hub's settings, ...): each entry keeps its own time
      const g = groupOf(u, bk); if (g) { const b = out[g] = out[g] || { bundle: {}, at: 0, stamps: {}, fill: true }; b.bundle[bk] = it.v; b.stamps[bk] = at; b.at = Math.max(b.at, at) }
    }
    // the one-source page: which game and layers it shows (two browser values, one saved object here)
    const g1 = all['lllive:' + u], g2 = all['lllive2:' + u]
    if (g2 && typeof g2.v === 'string') try { const j = JSON.parse(g2.v); if (plain(j)) out['lllive_' + u + ':ui'] = { obj: { game: g1 && typeof g1.v === 'string' ? g1.v.slice(0, 20) : '', extra: Array.isArray(j.extra) ? j.extra : [], always: plain(j.always) ? j.always : {} }, at: Number(j.at) || +g2.at || 0 } } catch {}
    return out
  }
  // Brings the old backup's settings into the store without ever replacing something a page has saved here: a key is
  // taken only if the store does not have it, or still holds an earlier copy of the same backup entry.
  function adoptBackup(u, all) {
    if (locked) return LOCKED
    u = safeU(u); if (!u || !plain(all)) return 0
    let n = 0
    for (const [k, b] of Object.entries(fromBackup(u, all))) {
      if (!KEY_OK.test(k) || !b.at || meta.gone[k]) continue   // (a key that was removed on purpose is not brought back by the old backup)
      const cur = S[k]
      if (b.fill) {
        // entry by entry: only what the store does not have yet (a page's own saves here are never touched)
        if (cur && !plain(cur.v)) continue
        const add = Object.entries(b.bundle).filter(([ik]) => !cur || !(ik in cur.v)); if (!add.length) continue
        const nv = { ...(cur ? cur.v : {}) }, it = { ...((cur && cur.it) || {}) }; for (const [ik, val] of add) { nv[ik] = val; it[ik] = b.stamps[ik] || 1 }
        if (Buffer.byteLength(JSON.stringify(nv)) > MAX) continue
        S[k] = { v: nv, at: cur ? cur.at : b.at, sc: cur ? cur.sc ?? 1 : 1, it, hist: cur ? cur.hist || [] : [], ...(cur ? {} : { imp: true }) }; n++; continue
      }
      if (b.obj) { if (!cur) { S[k] = { v: b.obj, at: b.at, sc: 1, imp: true, hist: [] }; n++ } continue }
      if (cur && (!cur.imp || cur.at >= b.at)) continue
      const v = b.bundle || b.raw; if (Buffer.byteLength(JSON.stringify(v)) > MAX) continue
      S[k] = { v, at: b.at, sc: 0, imp: true, hist: cur ? older(cur, 'an earlier copy from the old settings backup') : [] }
      upgrade(k); n++
    }
    if (n) write()
    return n
  }
  // What the old backup may hand to a page: for anything the store holds, the store's copy (and its time stamp) replaces
  // the backup's, so the old backup can never put back something older than what is saved here.
  function overlayBackup(u, all) {
    if (locked) return LOCKED
    u = safeU(u); const out = { ...(all || {}) }; if (!u) return out
    const mine = new RegExp('^ll[a-z0-9]{1,12}_' + reU(u) + ':'), pages = OWN_PAGES(u).map(p => p.key)
    for (const [k, o] of Object.entries(S)) {
      if (!mine.test(k) && !pages.includes(k)) continue
      const base = toolOf(k), what = k.split(':')[1]
      if (what === 'opts' && plain(o.v)) { out[base + 'opts'] = { v: JSON.stringify(o.v), at: o.at }; out[base + 'optsAt'] = { v: String(o.at), at: o.at } }
      else if (what === 'layout' && plain(o.v)) { out[base + 'layout2'] = { v: JSON.stringify(o.v), at: o.at }; out[base + 'layoutAt'] = { v: String(o.at), at: o.at } }
      else if (k === 'lllive_' + u + ':ui' && plain(o.v)) { out['lllive:' + u] = { v: String(o.v.game || ''), at: o.at }; out['lllive2:' + u] = { v: JSON.stringify({ extra: o.v.extra || [], always: o.v.always || {}, at: o.at }), at: o.at } }
      else if ((what === 'data' || what === 'ui') && plain(o.v)) {
        // a bundle of browser values: each entry with the time it was last changed
        // (LobbiSync's own bookkeeping is not handed out: a browser works out its own times when it next reads the store)
        const names = Object.keys(o.v).filter(ik => typeof o.v[ik] === 'string' && (ik.startsWith('ll') || /^(es|lv)\.[A-Za-z]{1,20}$/.test(ik)) && !ik.startsWith('llsync') && !ik.startsWith('llbk')); if (!names.length) continue
        for (const ik of names) out[ik] = { v: o.v[ik], at: (o.it && o.it[ik]) || o.at }
        if (what === 'data' && names.every(ik => ik.startsWith(base))) out[base + 'dataAt'] = { v: String(o.at), at: o.at }
      }
    }
    return out
  }
  // every creator's old backup that is on this computer, at start-up
  try { for (const f of fs.readdirSync(path.join(HOME, 'backup'))) { if (!f.endsWith('.json')) continue; try { adoptBackup(f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(HOME, 'backup', f), 'utf8'))) } catch {} } } catch {}

  const info = () => ({ locked, storeFormat: STORE_FORMAT, device: device(), version, updatedFrom, upgraded: upgraded.slice(0, 50), good: good(), session: { ...meta.session }, deviceOnly: DEVICE_ONLY.map(r => ({ id: r.id, what: r.what, where: r.where, outside: !!r.outside, keys: Object.keys(S).filter(k => r.key.test(k)) })), limits: { file: FILE_MAX, value: MAX } })
  // GET  /api/sync?k=   /api/sync/keys   /api/sync/points   /api/sync/history?k=   /api/sync/info   /api/sync/tools
  //      /api/sync/versions?tool=   /api/sync/missing   /api/sync/export?scope=all|account&tool=
  // POST /api/sync {k,v,at,schema?,keep?} or {k,patch,at,stamps?,carry?}   /api/sync/point {why}   /api/sync/restore {file, keys?, tool?}
  //      /api/sync/preview {file, tool?} (what a restore point would change)   /api/sync/factory {confirm: 'reset everything'}
  //      /api/sync/undo {k, i}   /api/sync/good   /api/sync/import {file, mode?}   /api/sync/check {file}
  //      /api/sync/missing {k, kind, ref, item}   /api/sync/remove {k} or {tool}
  function route(url, req, res, cors) {
    const p = url.pathname; if (!p.startsWith('/api/sync')) return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.method === 'GET') {
      if (p === '/api/sync') { const k = url.searchParams.get('k') || ''; if (!KEY_OK.test(k)) return json({ error: 'bad key' }, 400), true; const o = get(k); if (o) { meta.session.reads++; write() } return json(o || {}), true }
      if (p === '/api/sync/keys') return json({ keys: Object.entries(S).map(([k, o]) => ({ k, at: o.at, schema: o.sc ?? 1, versions: (o.hist || []).length })) }), true
      if (p === '/api/sync/points') return json({ points: pointList() }), true
      if (p === '/api/sync/history') { const o = S[url.searchParams.get('k') || '']; return json({ items: o ? (o.hist || []).map((h, i) => ({ i, at: h.at, why: h.why || '', schema: h.sc ?? 1 })) : [] }), true }
      if (p === '/api/sync/info') return json(info()), true
      if (p === '/api/sync/tools') return json({ tools: tools() }), true
      if (p === '/api/sync/versions') return json({ items: versions(String(url.searchParams.get('tool') || '').slice(0, 80)) }), true
      if (p === '/api/sync/missing') return json(missing()), true
      if (p === '/api/sync/export') {
        const scope = url.searchParams.get('scope') === 'account' ? 'account' : 'all', tool = String(url.searchParams.get('tool') || '').replace(/[^A-Za-z0-9_.@-]/g, '').slice(0, 80)
        const name = 'LiveLobbi settings ' + (tool ? tool + ' ' : '') + new Date(now()).toISOString().slice(0, 10) + (scope === 'account' ? ' for another computer' : '') + '.json'
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="' + name + '"', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(exportFile({ scope, tool }))); return true
      }
      return false
    }
    if (req.method !== 'POST') return false
    const big = p === '/api/sync/import' || p === '/api/sync/check', cap = big ? FILE_MAX : MAX + 4096
    let body = '', over = false; req.on('data', d => { if (over) return; body += d; if (body.length > cap) { over = true; body = '' } })
    req.on('end', () => {
      if (over) return json({ error: big ? 'This settings file is too large (8 MB at most).' : 'too big' }, 413)
      let j = {}; try { j = JSON.parse(body || '{}') } catch { return json({ error: big ? 'This file could not be read as a settings file.' : 'bad json' }, 400) }
      if (!plain(j)) return json({ error: 'bad json' }, 400)
      if (p === '/api/sync') { const r = plain(j.patch) ? patch(String(j.k || ''), j.patch, j.at, { stamps: j.stamps, carry: j.carry === true }) : put(String(j.k || ''), j.v, j.at, { schema: j.schema, keep: j.keep === true }); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/preview') { const r = previewPoint(String(j.file || ''), j.tool ? String(j.tool) : ''); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/factory') { if (j.confirm !== 'reset everything') return json({ error: 'not confirmed' }, 400); const r = factory(); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/point') { const f = point(String(j.why || 'by hand')); return json({ ok: !!f, file: f }) }
      if (p === '/api/sync/restore') { const r = restore(String(j.file || ''), j.keys, j.tool ? String(j.tool) : ''); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/undo') { const r = undo(String(j.k || ''), +j.i || 0); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/good') { const r = goBack(); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/remove') { const k = String(j.k || ''), tool = String(j.tool || ''), ks = tool ? Object.keys(S).filter(x => toolOf(x) === tool) : S[k] ? [k] : []; if (locked) return json(LOCKED, 400); if (!ks.length) return json({ error: 'nothing saved under that' }, 400); const made = point('before removing ' + (tool || k).slice(0, 30)); for (const x of ks) remove(x); return json({ ok: true, removed: ks, point: made }) }
      if (p === '/api/sync/check') { const f = validate(j.file); return json(f.ok ? { ok: true, n: Object.keys(f.store).length, tools: [...new Set(Object.keys(f.store).map(toolOf))], skipped: f.skipped, from: f.device.name, sameDevice: !!f.device.id && f.device.id === meta.device, scope: f.scope, made: f.made, version: f.version, would: previewFile(f) } : f, f.ok ? 200 : 400) }
      if (p === '/api/sync/import') { const r = importFile(j.file, { mode: j.mode === 'replace' ? 'replace' : 'merge' }); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/missing') return json(reportMissing(j))
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  return { route, put, patch, get, point, points, pointList, restore, undo, flush, keys: () => Object.keys(S), history: k => (S[k]?.hist || []).map((h, i) => ({ i, at: h.at, why: h.why || '', schema: h.sc ?? 1, v: h.v })),
    good, goBack, factory, previewPoint, tools, versions, exportFile, importFile, validate, merge, remove, gone, applyRemote, entries: () => Object.entries(S).map(([k, o]) => ({ k, v: o.v, at: o.at, sc: o.sc ?? 1 })), missing, reportMissing, adoptBackup, overlayBackup, info, device, close: () => { clearInterval(daily); flush() } }
}
