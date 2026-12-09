// LobbiSync (this computer): the one saved copy of every tool's settings and layout.
// Before this, each overlay kept its settings only inside its own browser source, so a cache refresh in OBS, a LIVE Studio
// update, or a copy of the overlay that was closed while you changed something brought back old or default settings.
// Now every save also lands here, every copy reads the newest one, and nothing is ever lost on the way:
//   - each key keeps its last 20 versions (undo a bad change, or restore one tool's settings on its own)
//   - a full restore point is made once a day, and before the Bridge runs a new version for the first time
//   - an older copy can never overwrite a newer one, and a page only saves after it has read what is here, so a fresh
//     default (a new design, a cleared browser source) cannot erase settings
// Keys look like 'lldc_miloxor:opts' (tool and creator, then what it is). Values are plain JSON, at most 256 KB each.
import fs from 'fs'
import path from 'path'

const KEY_OK = /^[A-Za-z0-9_.@-]{1,80}:(opts|layout|ui|data)$/
const MAX = 256 * 1024, TOTAL = 20 * 1024 * 1024, KEEP = 20, POINTS = 30

export function makeSync({ HOME, version = '', send = () => {} }) {
  const DIR = path.join(HOME, 'sync'), F = path.join(DIR, 'store.json'), BK = path.join(DIR, 'restore-points')
  try { fs.mkdirSync(BK, { recursive: true }) } catch {}
  // S[key] = { v: value, at: ms, hist: [{ v, at }] }   meta = { version, lastPoint }
  let S = {}, meta = {}
  try { const j = JSON.parse(fs.readFileSync(F, 'utf8')); S = j.store || {}; meta = j.meta || {} } catch {
    // a damaged store: start from the newest restore point instead of from nothing
    const pts = points(); if (pts.length) try { S = JSON.parse(fs.readFileSync(path.join(BK, pts[0].file), 'utf8')).store || {} } catch {}
  }
  let dirty = null
  const write = () => { clearTimeout(dirty); dirty = setTimeout(flush, 300) }
  function flush() {
    const tmp = F + '.tmp'
    try { fs.writeFileSync(tmp, JSON.stringify({ meta, store: S })); fs.renameSync(tmp, F) } catch {}
  }
  function points() {
    try { return fs.readdirSync(BK).filter(f => f.endsWith('.json')).map(f => ({ file: f, at: fs.statSync(path.join(BK, f)).mtimeMs })).sort((a, b) => b.at - a.at) } catch { return [] }
  }
  function point(why) {
    if (!Object.keys(S).length) return null
    const name = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + ' ' + String(why).replace(/[^\w .-]/g, '').slice(0, 40) + '.json'
    try { fs.writeFileSync(path.join(BK, name), JSON.stringify({ why, at: Date.now(), version, store: Object.fromEntries(Object.entries(S).map(([k, o]) => [k, { v: o.v, at: o.at }])) })) } catch { return null }
    const all = points(); for (const p of all.slice(POINTS)) try { fs.unlinkSync(path.join(BK, p.file)) } catch {}
    meta.lastPoint = Date.now(); write(); return name
  }
  // a restore point before a new Bridge version runs for the first time, and one a day
  if (version && meta.version && meta.version !== version) point('before ' + version)
  meta.version = version || meta.version; write()
  setInterval(() => { if (Date.now() - (meta.lastPoint || 0) > 86400000) point('daily') }, 600000).unref?.()
  if (Date.now() - (meta.lastPoint || 0) > 86400000) point('daily')

  function size() { return Buffer.byteLength(JSON.stringify(S)) }
  function put(k, v, at) {
    if (!KEY_OK.test(k)) return { error: 'bad key' }
    const len = Buffer.byteLength(JSON.stringify(v ?? null)); if (len > MAX) return { error: 'too big' }
    at = Number(at) || Date.now()
    const cur = S[k]
    if (cur && cur.at > at) return { ok: true, stale: true, at: cur.at, v: cur.v }   // an older copy cannot overwrite a newer one
    if (cur && JSON.stringify(cur.v) === JSON.stringify(v)) return { ok: true, at: cur.at }
    if (size() + len > TOTAL) return { error: 'full' }
    const hist = cur ? [{ v: cur.v, at: cur.at }, ...(cur.hist || [])].slice(0, KEEP) : []
    S[k] = { v, at, hist }
    write(); send({ type: 'llsync', k, at }); return { ok: true, at }
  }
  const get = k => S[k] ? { v: S[k].v, at: S[k].at } : null
  function restore(file, keys) {
    const p = points().find(x => x.file === file); if (!p) return { error: 'no such restore point' }
    let j; try { j = JSON.parse(fs.readFileSync(path.join(BK, file), 'utf8')) } catch { return { error: 'unreadable' } }
    point('before restoring ' + file.slice(0, 19))
    const want = Array.isArray(keys) && keys.length ? keys : Object.keys(j.store || {})
    let n = 0
    for (const k of want) { const o = (j.store || {})[k]; if (!o || !KEY_OK.test(k)) continue; const cur = S[k]; S[k] = { v: o.v, at: Date.now(), hist: cur ? [{ v: cur.v, at: cur.at }, ...(cur.hist || [])].slice(0, KEEP) : [] }; n++; send({ type: 'llsync', k, at: S[k].at }) }
    write(); return { ok: true, restored: n }
  }
  function undo(k, i = 0) {
    const cur = S[k]; if (!cur || !cur.hist || !cur.hist[i]) return { error: 'nothing to go back to' }
    const back = cur.hist[i]; S[k] = { v: back.v, at: Date.now(), hist: [{ v: cur.v, at: cur.at }, ...cur.hist.filter((_, j) => j !== i)].slice(0, KEEP) }
    write(); send({ type: 'llsync', k, at: S[k].at }); return { ok: true, at: S[k].at }
  }
  // GET /api/sync?k=  POST /api/sync {k,v,at}  GET /api/sync/keys  GET /api/sync/points  POST /api/sync/point {why}
  // POST /api/sync/restore {file, keys?}  POST /api/sync/undo {k, i}  GET /api/sync/history?k=
  function route(url, req, res, cors) {
    const p = url.pathname; if (!p.startsWith('/api/sync')) return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.method === 'GET') {
      if (p === '/api/sync') { const k = url.searchParams.get('k') || ''; if (!KEY_OK.test(k)) return json({ error: 'bad key' }, 400), true; return json(get(k) || {}), true }
      if (p === '/api/sync/keys') return json({ keys: Object.entries(S).map(([k, o]) => ({ k, at: o.at, versions: (o.hist || []).length })) }), true
      if (p === '/api/sync/points') return json({ points: points().map(x => ({ file: x.file, at: x.at })) }), true
      if (p === '/api/sync/history') { const o = S[url.searchParams.get('k') || '']; return json({ items: o ? (o.hist || []).map((h, i) => ({ i, at: h.at })) : [] }), true }
      return false
    }
    if (req.method !== 'POST') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > MAX + 4096) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      if (p === '/api/sync') { const r = put(String(j.k || ''), j.v, j.at); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/point') { const f = point(String(j.why || 'by hand')); return json({ ok: !!f, file: f }) }
      if (p === '/api/sync/restore') { const r = restore(String(j.file || ''), j.keys); return json(r, r.error ? 400 : 200) }
      if (p === '/api/sync/undo') { const r = undo(String(j.k || ''), +j.i || 0); return json(r, r.error ? 400 : 200) }
      json({ error: 'unknown' }, 404)
    })
    return true
  }
  return { route, put, get, point, points, restore, undo, flush, keys: () => Object.keys(S) }
}
