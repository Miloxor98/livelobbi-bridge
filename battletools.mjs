// Battle Tools settings owner (dev only, feature 'setup'). The Battle Tools overlay (site play/battle) already keeps its settings in the
// Bridge's sync store under 'llbt_<creator>:opts' (the same store every game's options use), and every open copy of the overlay refreshes
// from it when it changes ('llsync'). This module is the ONE place that other parts of the Bridge (Guided Setup) change the MVP
// celebration, the punishment wheel, what happens when a battle ends and the snipe alert, instead of writing that store key by hand.
//
//   get()                 what the settings are now (store value over the overlay's own defaults) and which ones the creator changed
//   set(patch, opts)      change some of them. A setting the creator customized (differs from the default) is KEPT unless opts.force
//                         or the patch is the same value; the result lists what was written and what was kept.
//                         opts.mine: { field: value } the asker itself wrote earlier. A setting still at that value is the asker's own, not
//                         the creator's, so it may be changed again (REL-7).
//   pending               settings waiting for an overlay that has never saved to the Bridge (an older browser source keeps its own
//                         settings in the browser until it first syncs). They are applied, under the same keep rule, the moment
//                         that overlay saves, on top of ITS values, so nothing the older source held is lost.
//   restore(was, wrote)   Undo: put back the values a set() changed, unless the creator changed them again afterwards.
// Nothing here touches credentials, TikTok, or the real LIVE. Writes go through sync.put, so a restore point, history and refresh
// to open overlays come for free.
import fs from 'fs'
import path from 'path'
import { writeAtomic } from './safefile.mjs'

// the overlay's own defaults for the fields this owner changes (site play/battle/index.html; test/battletools.mjs compares them)
export const DEFAULTS = {
  mvpAlert: true, mvpOn: 'win',
  wheel: true, wheelOn: 'lose', wheelSecs: 12,
  punish: 'Do 10 push ups\nSing the chorus of a song chat picks\nTalk in an accent for 2 minutes\nLet chat pick your next profile picture\nEat something sour\nNo talking for 1 minute\nDance for 15 seconds\nShout out the other host\nRead the next 5 comments in a baby voice\nFree pass',
  snipeAlert: true, snipeSecs: 30
}
export const FIELDS = Object.keys(DEFAULTS)
const ENUM = { mvpOn: ['win', 'winDraw', 'every'], wheelOn: ['lose', 'win', 'every'] }
const BOOL = ['mvpAlert', 'wheel', 'snipeAlert']
const NUM = { wheelSecs: [5, 60], snipeSecs: [5, 120] }

// one field, checked: the clean value, or undefined when it is not acceptable
export function cleanField(k, v) {
  if (BOOL.includes(k)) return typeof v === 'boolean' ? v : undefined
  if (ENUM[k]) return ENUM[k].includes(v) ? v : undefined
  if (NUM[k]) { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(NUM[k][0], Math.min(NUM[k][1], n)) : undefined }
  if (k === 'punish') { const L = (Array.isArray(v) ? v : String(v ?? '').split('\n')).map(x => String(x).trim().slice(0, 80)).filter(Boolean).slice(0, 24); return L.length ? L.join('\n') : undefined }
  return undefined
}
export function cleanPatch(p) { const o = {}; if (p && typeof p === 'object') for (const k of FIELDS) if (k in p) { const v = cleanField(k, p[k]); if (v !== undefined) o[k] = v } return o }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function makeBattleTools({ HOME, sync, who = () => '', now = () => Date.now(), send = () => {} }) {
  const FILE = path.join(HOME, 'battletools.json')
  let D = (() => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { return null } })() || {}
  if (!D || typeof D !== 'object') D = {}
  D = Object.assign({ v: 1, pending: null }, D)
  const save = () => { try { writeAtomic(FILE, JSON.stringify(D)) } catch {} }
  // the store key: this creator's, else the only llbt key that exists
  const keys = () => sync.keys().filter(k => /^llbt(_[A-Za-z0-9_.@-]*)?:opts$/.test(k))
  const keyFor = () => { const me = String(who() || '').replace(/^@/, '').toLowerCase(), mine = me ? 'llbt_' + me + ':opts' : ''
    if (mine && keys().includes(mine)) return mine; const ks = keys(); if (!mine && ks.length === 1) return ks[0]; return mine || (ks[0] || '') }
  const stored = () => { const k = keyFor(), e = k ? sync.get(k) : null; return { k, e, v: e && e.v && typeof e.v === 'object' ? e.v : null } }
  const current = () => { const { v } = stored(), out = {}; for (const f of FIELDS) out[f] = v && f in v ? v[f] : DEFAULTS[f]; return out }
  const customized = cur => FIELDS.filter(f => !eq(cur[f], DEFAULTS[f]))

  function get() { const cur = current(), { e } = stored(); return { values: cur, customized: customized(cur), saved: !!e, pending: D.pending ? Object.keys(D.pending.patch) : [] } }

  // write the fields that may be written; returns { wrote: {field: [was, now]}, kept: [{ field, why }] }
  function write(patch, o = {}) {
    const p = cleanPatch(patch), { k, e, v } = stored(), cur = current(), wrote = {}, kept = []
    if (!k) return { ok: false, error: 'Battle Tools has no creator to save for yet.' }
    for (const f of Object.keys(p)) {
      if (eq(cur[f], p[f])) continue
      if (!o.force && !eq(cur[f], DEFAULTS[f]) && !(o.mine && f in o.mine && eq(cur[f], o.mine[f]))) { kept.push({ field: f, why: 'You changed it yourself, so it stays as it is.' }); continue }
      wrote[f] = [cur[f], p[f]]
    }
    if (!Object.keys(wrote).length) return { ok: true, wrote, kept }
    if (!e) {
      // no overlay has saved yet: do NOT create the store key from defaults (that would hide an older browser source's own settings).
      // Keep the wish and apply it when that overlay's settings arrive.
      D.pending = { at: now(), patch: Object.fromEntries(Object.entries(wrote).map(([f, w]) => [f, w[1]])), force: !!o.force }; save()
      return { ok: true, wrote, kept, pending: true }
    }
    const next = Object.assign({}, v || {}); for (const f of Object.keys(wrote)) next[f] = wrote[f][1]
    const r = sync.put(k, next, now(), { schema: e.schema })
    if (r && r.error) return { ok: false, error: r.error }
    return { ok: true, wrote, kept }
  }

  // a setting overlay just saved its own values: apply what was waiting, under the same rule, on top of them
  function arrived(key) {
    if (!D.pending || !/^llbt(_[A-Za-z0-9_.@-]*)?:opts$/.test(String(key))) return null
    const p = D.pending; D.pending = null; save()
    return write(p.patch, { force: p.force })
  }
  function drop() { if (D.pending) { D.pending = null; save() } }

  // Undo: wrote = { field: [was, now] } from write(). A field the creator changed since stays; the rest goes back.
  function restore(wrote) {
    const { e } = stored(), cur = current(), back = {}, kept = []
    if (D.pending) { for (const f of Object.keys(wrote || {})) if (D.pending.patch && f in D.pending.patch) delete D.pending.patch[f]; if (!Object.keys(D.pending.patch || {}).length) D.pending = null; save() }
    for (const f of Object.keys(wrote || {})) { const [was, now_] = wrote[f]; if (!eq(cur[f], now_)) { if (!eq(cur[f], was)) kept.push({ field: f, why: 'You changed it after setup, so it stays as you set it.' }); continue } back[f] = was }
    if (!Object.keys(back).length || !e) return { ok: true, kept }
    const { k, v } = stored(), next = Object.assign({}, v || {}); for (const f of Object.keys(back)) next[f] = back[f]
    const r = sync.put(k, next, now(), { schema: e.schema }); return r && r.error ? { ok: false, error: r.error, kept } : { ok: true, kept }
  }
  return { get, set: write, arrived, drop, restore, FIELDS, DEFAULTS }
}
