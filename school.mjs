// LobbiSchool progress on this computer: which lessons the creator finished, so every LiveLobbi screen agrees.
// Small JSON only: lesson ids with a version number or a time.
import fs from 'fs'
import { writeAtomic } from './safefile.mjs'
import path from 'path'
export function makeSchool({ HOME }) {
  const F = path.join(HOME, 'school.json')
  let S = { done: {}, seen: {} }; try { Object.assign(S, JSON.parse(fs.readFileSync(F, 'utf8'))) } catch {}
  const clean = o => { const r = {}; if (o && typeof o === 'object') for (const [k, v] of Object.entries(o).slice(0, 300)) if (/^[a-z0-9_.-]{1,40}$/i.test(k) && Number.isFinite(+v)) r[k] = +v; return r }
  function route(url, req, res, cors) {
    if (url.pathname !== '/api/school') return false
    if (req.method === 'GET') { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(S)); return true }
    if (req.method !== 'POST') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 40000) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body) } catch {}
      // merge: a lesson stays done; the higher version and the later time win
      const d = clean(j.done), s = clean(j.seen)
      for (const k in d) S.done[k] = Math.max(S.done[k] || 0, d[k])
      for (const k in s) S.seen[k] = Math.max(S.seen[k] || 0, s[k])
      try { writeAtomic(F, JSON.stringify(S)) } catch {}
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(S))
    })
    return true
  }
  return { route, state: () => S }
}
