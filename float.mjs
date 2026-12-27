// Float: the small always-on-top window with the controls used most during a LIVE. Its page is float.html (served at
// /float, and it also opens in an ordinary browser, which is how it is tested). This file serves the page and keeps the
// creator's Float preferences (which tools are pinned, which size, stay on top) in a file on this computer, so they are
// the same after a restart. The window itself (position per screen, always on top) is in main.cjs and float-win.cjs.
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const FLOAT_HTML = fs.readFileSync(path.join(HERE, 'float.html'), 'utf8')
const TOOL = /^([a-z][a-z0-9]{1,11}|[epf]:[A-Za-z0-9_-]{1,40}|a:tool\.[a-z0-9]{2,20})$/   // built-in tools, Essentials pins, and games' main buttons
// only known fields, in safe shapes: this file is written from a web page
export function cleanPrefs(p, old = {}) {
  const o = Object.assign({ v: 1, mode: 'compact', pins: ['cc', 'moment', 'vmute', 'vpause', 'hideall', 'test'], esBar: true, top: true }, old)
  if (!p || typeof p !== 'object') return o
  if (p.mode === 'compact' || p.mode === 'expanded') o.mode = p.mode
  if (Array.isArray(p.pins)) o.pins = [...new Set(p.pins.map(String).filter(x => TOOL.test(x)))].slice(0, 24)
  if (typeof p.esBar === 'boolean') o.esBar = p.esBar
  if (typeof p.top === 'boolean') o.top = p.top
  return o
}
export function makeFloat({ HOME, desk = null }) {
  const F = path.join(HOME, 'float.json')
  let P = cleanPrefs((() => { try { return JSON.parse(fs.readFileSync(F, 'utf8')) } catch { return null } })())
  const save = () => { try { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify(P)); fs.renameSync(F + '.tmp', F) } catch {} }
  // GET /float (the page), GET and POST /api/float/prefs
  function route(url, req, res, cors, { okOrigin = () => true } = {}) {
    const p = url.pathname
    if (p === '/float' && req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(FLOAT_HTML); return true }
    if (p !== '/api/float/prefs') return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    // the Bridge's own pages only: another website must not read or change what is on the creator's quick bar
    if (req.headers.origin && !okOrigin(req)) return json({ error: 'not allowed' }, 403), true
    if (req.method === 'GET') return json(P), true
    if (req.method !== 'POST') return json({ error: 'unknown' }, 405), true
    let body = ''; req.on('data', d => { body += d; if (body.length > 8000) req.destroy() })
    req.on('end', () => { let j = null; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      const was = P.mode; P = cleanPrefs(j, P); save()
      // the desktop window follows the size the page asked for, also when it was changed from another copy of the page
      if (desk && desk.floatMode && P.mode !== was) try { desk.floatMode(P.mode) } catch {}
      json(P) })
    return true
  }
  return { route, prefs: () => P }
}
