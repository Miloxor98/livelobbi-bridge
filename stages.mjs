// Feature stages from LiveLobbi's server (site supabase/migrations/2026-12-hq-plus.sql, feature_stages_public): the founder
// changes a feature's stage in Headquarters and every Bridge follows within a minute, with no new release.
// Safety:
//   * Only known stage names for well-formed feature names are taken; anything else in the answer is ignored.
//   * features.mjs decides what a stage means and keeps its floor: capture, census and diag never open past testers.
//   * No answer yet (offline at start, the server does not have the stages yet): the built-in table (features.mjs).
//   * The server cannot be reached for a while: the last answer counts for up to KEEP (10 minutes, a setting may only shorten
//     it), so a short network blip does not switch features off mid-LIVE; after that, the built-in table again.
// The stages are not personal: who may use a feature is still decided by the linked account's own access answer.
import { STAGES } from './features.mjs'
export function makeStages({ ask, every = 60000, keep = 600000, now = () => Date.now() } = {}) {
  let got = null, at = 0, asking = null, err = '', t = null
  const clean = j => {
    if (!j || j.ok !== true || !j.stages || typeof j.stages !== 'object' || Array.isArray(j.stages)) return null
    const out = {}
    for (const [k, v] of Object.entries(j.stages)) if (/^[a-z0-9_-]{2,30}$/.test(k) && STAGES.includes(v)) out[k] = v
    return out
  }
  const refresh = () => {
    if (asking) return asking
    asking = (async () => {
      try { const v = clean(await ask()); if (v) { got = v; at = now(); err = '' } else err = 'answer not understood' }
      catch { err = 'server not reached' }
      finally { asking = null }
    })()
    return asking
  }
  const fresh = () => !!got && now() - at <= keep
  const of = f => fresh() && Object.prototype.hasOwnProperty.call(got, f) ? got[f] : null
  const status = () => ({ source: fresh() ? 'server' : 'built-in', at: at || null, stages: fresh() ? { ...got } : {}, error: err })
  const api = {
    of, refresh, status,
    start: () => { refresh().catch(() => {}); t = setInterval(() => { refresh().catch(() => {}) }, every); t.unref?.(); return api },
    stop: () => clearInterval(t)
  }
  return api
}
