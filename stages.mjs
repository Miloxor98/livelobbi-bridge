// Feature stages from LiveLobbi's server (site supabase/migrations/2026-12-hq-plus.sql, feature_stages_public): the founder
// changes a feature's stage in Headquarters and every Bridge follows within a minute, with no new release.
// Safety:
//   * Only known stage names for well-formed feature names are taken; anything else in the answer is ignored.
//   * features.mjs decides what a stage means and keeps its floor: capture, census and diag never open past the team.
//   * No answer yet (offline at start, the server does not have the stages yet): the built-in table (features.mjs).
//   * The server cannot be reached for a while: the last answer counts for up to KEEP (10 minutes, a setting may only shorten
//     it), so a short network blip does not switch features off mid-LIVE; after that, the built-in table again.
//   * Turned off stays off (A4-3, H1): every good answer is saved in the Bridge's own data folder (file, next to bridge.json
//     and access.json). A feature whose last known stage from the server is 'disabled' stays off while the server cannot be
//     reached, for any length of time and across a restart, until a fresh answer from the server says otherwise. Only
//     'disabled' is kept this way: every other stage still lasts KEEP and never counts after a restart.
//   * The saved file is written to a temporary name and then moved into place, and the one before is kept as a backup. A file
//     that cannot be read is skipped (the backup is tried); unknown names and stages inside it are dropped, the readable
//     'disabled' entries are kept.
// The stages are not personal: who may use a feature is still decided by the linked account's own access answer.
import fs from 'fs'
import { STAGES } from './features.mjs'
const NAME = /^[a-z0-9_-]{2,30}$/
// "turned off by LiveLobbi (last answer Dec 14, 3:05 PM)"
export const offText = at => 'turned off by LiveLobbi (last answer ' + (at ? new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'at an unknown time') + ')'
export function makeStages({ ask, every = 60000, keep = 600000, now = () => Date.now(), file = '' } = {}) {
  let got = null, at = 0, asking = null, err = '', t = null
  const clean = j => {
    if (!j || j.ok !== true || !j.stages || typeof j.stages !== 'object' || Array.isArray(j.stages)) return null
    const out = {}
    for (const [k, v] of Object.entries(j.stages)) if (NAME.test(k) && STAGES.includes(v)) out[k] = v
    return out
  }
  // ---- the saved last answer: only its 'disabled' entries are ever used ----
  const readOne = f => {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'))
      if (!j || typeof j !== 'object' || !j.stages || typeof j.stages !== 'object' || Array.isArray(j.stages)) return null
      const off = Object.keys(j.stages).filter(k => NAME.test(k) && j.stages[k] === 'disabled')
      const when = Number.isFinite(j.at) && j.at > 0 ? j.at : 0
      return { off, at: when }
    } catch { return null }
  }
  let saved = { off: [], at: 0 }
  if (file) saved = readOne(file) || readOne(file + '.bak') || saved
  const save = () => {
    if (!file) return
    try {
      const body = JSON.stringify({ v: 1, at, stages: got })
      try { if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak') } catch {}
      fs.writeFileSync(file + '.tmp', body, { mode: 0o600 }); fs.renameSync(file + '.tmp', file)
    } catch {}
  }
  const refresh = () => {
    if (asking) return asking
    asking = (async () => {
      try {
        const v = clean(await ask())
        if (v) { got = v; at = now(); err = ''; saved = { off: Object.keys(v).filter(k => v[k] === 'disabled'), at }; save() } else err = 'answer not understood'
      } catch { err = 'server not reached' }
      finally { asking = null }
    })()
    return asking
  }
  const fresh = () => !!got && now() - at <= keep
  const kept = f => saved.off.includes(f)
  const of = f => {
    if (fresh()) return Object.prototype.hasOwnProperty.call(got, f) ? got[f] : null
    return kept(f) ? 'disabled' : null   // turned off stays off until the server says otherwise
  }
  const status = () => {
    const live = fresh(), off = live ? Object.keys(got).filter(k => got[k] === 'disabled') : saved.off
    const stages = live ? { ...got } : Object.fromEntries(saved.off.map(k => [k, 'disabled']))
    return { source: live ? 'server' : 'built-in', at: (live ? at : saved.at) || at || null, stages, error: err,
      turnedOff: Object.fromEntries(off.map(k => [k, offText(live ? at : saved.at)])) }
  }
  const api = {
    of, refresh, status,
    start: () => { refresh().catch(() => {}); t = setInterval(() => { refresh().catch(() => {}) }, every); t.unref?.(); return api },
    stop: () => clearInterval(t)
  }
  return api
}
