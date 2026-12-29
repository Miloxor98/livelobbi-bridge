// Shared pieces for the browser QA suites (browser-*.mjs). Not a suite itself.
// Everything here is local: the site folder served from this computer with its server address pointed at a local stand-in,
// a stand-in for LiveLobbi's server (sign-in, tables, functions) in front of the Supabase-like test database (pg.mjs),
// the real Bridge started as its own process, and headless Chrome with every request outside this computer refused.
// Production is never contacted: the site server refuses to serve any file that still names it, and the browser blocks
// every address that is not localhost.
import './no-net.mjs'   // default deny: no test reaches anything but this computer
import { launch as guardedLaunch } from './browser-guard.mjs'
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto'
import { SITE } from './pg.mjs'

process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
export const sleep = ms => new Promise(r => setTimeout(r, ms))
export const until = async (fn, ms = 5000, step = 100) => { const t = Date.now(); for (;;) { let v; try { v = await fn() } catch { v = null } if (v) return v; if (Date.now() - t > ms) return v; await sleep(step) } }
export const PROD = 'towipxebbouslkhygfvb'
export const ANON_KEY = 'sb_publishable_local_test_only'
export const SERVICE_KEY = 'service-key-for-browser-tests'
export const B = 'http://localhost:8787'
export const CHROME = process.env.LL_CHROME || '/usr/bin/google-chrome'
// the desktop app hands core.mjs its version (main.cjs sets LL_VERSION); tests do the same, from package.json
export const BRIDGE_VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
export const hasChrome = () => fs.existsSync(CHROME)

// ---------- cleanup: every child process group, server and temp folder goes away on exit ----------
const cleanups = []
export const onExit = fn => cleanups.push(fn)
let cleaned = false
export function cleanup() { if (cleaned) return; cleaned = true; for (const f of cleanups.reverse()) { try { f() } catch {} } }
process.on('exit', cleanup); for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { cleanup(); process.exit(130) })
export function tmpDir(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); onExit(() => fs.rmSync(d, { recursive: true, force: true })); return d }

// ---------- the site, served from this folder ----------
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css', json: 'application/json', webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', mp3: 'audio/mpeg', mp4: 'video/mp4', webm: 'video/webm', svg: 'image/svg+xml', txt: 'text/plain', woff2: 'font/woff2', ico: 'image/x-icon', glb: 'model/gltf-binary', wav: 'audio/wav', ogg: 'audio/ogg' }
const BLOCK = /^\/(QA|ops|scripts|supabase|\.git)(\/|$)/
// lockdown: true serves the site in its after-lockdown state (old public rooms closed), as compat-pages does
// root: another copy of the site to serve (the upgrade test serves the public version from a second folder)
export function startSite({ port, cloud, lockdown = true, root = SITE }) {
  const served = []
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'
    served.push(p)
    const f = path.join(root, p)
    if (BLOCK.test(p) || !f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found') }
    const ext = p.split('.').pop(); let body = fs.readFileSync(f)
    if (['html', 'js', 'json', 'css'].includes(ext)) {
      let text = body.toString()
      if (p === '/assets/config.js') {
        text = text.replace(/supabaseUrl: '[^']*'/, `supabaseUrl: '${cloud}'`).replace(/supabaseKey: '[^']*'/, `supabaseKey: '${ANON_KEY}'`).replace(/(stripe[A-Za-z]*): '[^']*'/g, "$1: ''")
        text = text.replace(/legacyRelay: (true|false)/, 'legacyRelay: ' + !lockdown).replace(/legacyAccess: (true|false)/, 'legacyAccess: ' + !lockdown)
      }
      if (text.includes(PROD)) { res.writeHead(500); return res.end('still names production: not served') }
      body = Buffer.from(text)
    }
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(body)
  }).listen(port, '127.0.0.1')
  onExit(() => srv.close())
  return { url: 'http://localhost:' + port, served, close: () => srv.close() }
}

// ---------- stand-in for LiveLobbi's server: sign-in, tables (with row security), functions, the voice function ----------
// A small subset of what Supabase's API does, enough for supabase-js 2 as the site uses it. Every query runs on the test
// database as the caller's role (anon, authenticated with the user's id, or service_role), so the real row-security rules
// and function permissions decide what each caller sees.
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url')
export const jwtFor = (sub, email) => { const now = Math.floor(Date.now() / 1000), h = b64u({ alg: 'HS256', typ: 'JWT' }), b = b64u({ sub, email, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 86400 }); return h + '.' + b + '.' + crypto.createHmac('sha256', 'local-test').update(h + '.' + b).digest('base64url') }
const claimsOf = t => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url')) } catch { return null } }
const qi = s => '"' + String(s).replace(/"/g, '""') + '"'
export async function startCloud({ x, port, conns = 6 }) {
  const free = await Promise.all(Array.from({ length: conns }, () => x.api())), waiters = []
  const take = () => free.length ? Promise.resolve(free.pop()) : new Promise(r => waiters.push(r))
  const give = c => { const w = waiters.shift(); if (w) w(c); else free.push(c) }
  const cloud = { url: 'http://localhost:' + port, calls: [], users: {}, down: null, fn: null }
  const params = {}, rets = {}, pks = {}
  const paramTypes = async fn => params[fn] || (params[fn] = Object.fromEntries((await x.q(`select p.parameter_name n, p.data_type t from information_schema.parameters p join information_schema.routines r on r.specific_name = p.specific_name where r.routine_schema = 'public' and r.routine_name = $1 and p.parameter_mode = 'IN'`, [fn])).map(r => [r.n, r.t])))
  const retOf = async fn => rets[fn] || (rets[fn] = (await x.q(`select p.proretset s, t.typtype k from pg_proc p join pg_type t on t.oid = p.prorettype join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1 limit 1`, [fn]))[0] || { s: false, k: 'b' })
  const pkOf = async t => pks[t] || (pks[t] = (await x.q(`select a.attname n from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = ('public.' || $1)::regclass and i.indisprimary`, [t])).map(r => r.n))
  cloud.addUser = async (email, password, handle, plan = 'free') => { const id = crypto.randomUUID(); await x.q(`insert into auth.users (id, email) values ($1, $2)`, [id, email]); if (handle !== null) await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, $3)`, [id, handle, plan]); cloud.users[email] = { id, email, password }; return id }
  const userObj = u => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z', email_confirmed_at: '2026-01-01T00:00:00Z' })
  const session = u => ({ access_token: jwtFor(u.id, u.email), token_type: 'bearer', expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, refresh_token: 'r_' + u.id, user: userObj(u) })
  // filters in the query string, the way supabase-js writes them: col=eq.v, col=is.null, col=in.(a,b), col=neq.v, col=gt.v ...
  const where = (sp, vals) => { const w = []
    for (const [k, v] of sp) { if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue
      const m = /^(not\.)?(eq|neq|is|in|gt|gte|lt|lte|like|ilike)\.(.*)$/s.exec(v); if (!m) throw Object.assign(new Error('filter not supported here: ' + k), { code: 'PGRST100' })
      const [, not, op, raw] = m, col = qi(k); let s
      if (op === 'is') s = `${col} is ${raw === 'null' ? 'null' : raw === 'true' ? 'true' : 'false'}`
      else if (op === 'in') { const list = raw.replace(/^\(|\)$/g, '').split(',').map(z => z.replace(/^"|"$/g, '')); s = `${col}::text = any($${vals.push(list)})` }
      else s = `${col}::text ${({ eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'like', ilike: 'ilike' })[op]} $${vals.push(op.includes('like') ? raw.replace(/\*/g, '%') : raw)}`
      w.push(not ? `not (${s})` : s) }
    return w.length ? ' where ' + w.join(' and ') : '' }
  const cols = sel => !sel || sel === '*' ? '*' : sel.split(',').map(c => c.trim()).filter(Boolean).map(c => { if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw Object.assign(new Error('select not supported here: ' + c), { code: 'PGRST100' }); return qi(c) }).join(',')
  const order = o => o ? ' order by ' + o.split(',').map(p => { const [c, d, n] = p.split('.'); return qi(c) + (d === 'desc' ? ' desc' : ' asc') + (n === 'nullsfirst' ? ' nulls first' : n === 'nullslast' ? ' nulls last' : '') }).join(',') : ''
  async function handleRest(req, u, body, c) {
    const sp = u.searchParams, parts = u.pathname.split('/').filter(Boolean)   // rest v1 <table> | rest v1 rpc <fn>
    const prefer = String(req.headers.prefer || ''), single = /vnd\.pgrst\.object/.test(String(req.headers.accept || ''))
    if (parts[2] === 'rpc') {
      const fn = parts[3]; if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw Object.assign(new Error('bad name'), { code: '42883' })
      const j = body ? JSON.parse(body) : {}, types = await paramTypes(fn), vals = [], args = []
      for (const k of Object.keys(j)) { let v = j[k]
        if (Array.isArray(v) && types[k] === 'ARRAY') v = '{' + v.map(z => '"' + String(z).replace(/(["\\])/g, '\\$1') + '"').join(',') + '}'
        else if (v !== null && typeof v === 'object') v = JSON.stringify(v)
        args.push(`${qi(k)} => $${vals.push(v)}`) }
      const r = await retOf(fn), call = `public.${qi(fn)}(${args.join(',')})`
      if (r.s || r.k === 'c') { const rows = (await c.query(`select * from ${call}`, vals)).rows; return { status: 200, json: r.s ? rows : rows[0] ?? null } }
      return { status: 200, json: (await c.query(`select ${call} v`, vals)).rows[0].v }
    }
    const table = parts[2]; if (!/^[a-z_][a-z0-9_]*$/.test(table)) throw Object.assign(new Error('bad name'), { code: '42P01' })
    const T = 'public.' + qi(table), vals = []
    if (req.method === 'GET' || req.method === 'HEAD') {
      const w = where(sp, vals), lim = sp.get('limit') ? ' limit ' + (+sp.get('limit') || 0) : '', off = sp.get('offset') ? ' offset ' + (+sp.get('offset') || 0) : ''
      const rows = (await c.query(`select ${cols(sp.get('select'))} from ${T}${w}${order(sp.get('order'))}${lim}${off}`, vals)).rows
      const headers = {}; if (/count=exact/.test(prefer)) headers['Content-Range'] = (rows.length ? '0-' + (rows.length - 1) : '*') + '/' + rows.length
      if (single) return rows.length === 1 ? { status: 200, json: rows[0], headers } : { status: 406, json: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${rows.length} rows` } }
      return { status: 200, json: req.method === 'HEAD' ? null : rows, headers }
    }
    const rep = /return=representation/.test(prefer)
    if (req.method === 'POST') {
      const list = [].concat(JSON.parse(body || '[]')); if (!list.length) return { status: 201, json: [] }
      const keys = [...new Set(list.flatMap(Object.keys))]
      const valsSql = list.map(o => '(' + keys.map(k => { const v = o[k]; return v === undefined ? 'default' : '$' + vals.push(v !== null && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : v) }).join(',') + ')').join(',')
      let sql = `insert into ${T} (${keys.map(qi).join(',')}) values ${valsSql}`
      if (/resolution=(merge|ignore)-duplicates/.test(prefer)) { const pk = sp.get('on_conflict') ? sp.get('on_conflict').split(',') : await pkOf(table)
        sql += /ignore/.test(prefer) ? ` on conflict (${pk.map(qi).join(',')}) do nothing` : ` on conflict (${pk.map(qi).join(',')}) do update set ` + keys.filter(k => !pk.includes(k)).map(k => `${qi(k)} = excluded.${qi(k)}`).join(',') }
      const rows = (await c.query(sql + (rep ? ' returning *' : ''), vals)).rows
      return { status: 201, json: rep ? (single ? rows[0] : rows) : null }
    }
    if (req.method === 'PATCH') {
      const o = JSON.parse(body || '{}'), set = Object.keys(o).map(k => `${qi(k)} = $${vals.push(o[k] !== null && typeof o[k] === 'object' && !Array.isArray(o[k]) ? JSON.stringify(o[k]) : o[k])}`).join(',')
      const rows = (await c.query(`update ${T} set ${set}${where(sp, vals)}${rep ? ' returning *' : ''}`, vals)).rows
      return { status: rep ? 200 : 204, json: rep ? rows : null }
    }
    if (req.method === 'DELETE') { const rows = (await c.query(`delete from ${T}${where(sp, vals)}${rep ? ' returning *' : ''}`, vals)).rows; return { status: rep ? 200 : 204, json: rep ? rows : null } }
    return { status: 405, json: { message: 'method' } }
  }
  const srv = http.createServer((req, res) => { let body = ''; req.on('data', d => body += d); req.on('end', async () => {
    const cors = { 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, prefer, accept, accept-profile, content-profile, range, x-supabase-api-version', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, HEAD, OPTIONS', 'Access-Control-Expose-Headers': 'Content-Range, X-Supabase-Api-Version', Vary: 'Origin' }
    const u = new URL(req.url, 'http://x')
    // the voice function: handed to whatever the test set up (the real function under Deno). Its own answer goes back as it is,
    // headers included (CORS, X-Used), so the browser sees exactly what the deployed function sends.
    if (u.pathname.startsWith('/functions/v1/')) {
      cloud.calls.push({ method: req.method, path: u.pathname, body, origin: req.headers.origin || '' })
      if (!cloud.fn) { res.writeHead(404, cors); return res.end('{"error":"no function here"}') }
      try { const fh = {}; for (const k of ['content-type', 'origin', 'apikey', 'authorization', 'access-control-request-method', 'access-control-request-headers']) if (req.headers[k]) fh[k] = req.headers[k]
        const r = await fetch(cloud.fn + u.search, { method: req.method, headers: { ...fh, Connection: 'close' }, body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : body })
        const h = {}; r.headers.forEach((v, k) => { if (!['content-length', 'connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'date'].includes(k)) h[k] = v })
        res.writeHead(r.status, h); return res.end(Buffer.from(await r.arrayBuffer())) } catch (e) { res.writeHead(502, cors); return res.end('{"error":"down"}') }
    }
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
    const send = (status, json, headers = {}) => { res.writeHead(status, { ...cors, 'Content-Type': 'application/json', ...headers }); res.end(json === null || json === undefined ? '' : JSON.stringify(json)) }
    cloud.calls.push({ method: req.method, path: u.pathname + u.search, body, origin: req.headers.origin || '' })
    if (cloud.down && (cloud.down === true || cloud.down(u.pathname, body))) return send(503, { message: 'down' })
    // sign-in (only what the dashboard needs)
    if (u.pathname.startsWith('/auth/v1/')) {
      const tok = String(req.headers.authorization || '').replace(/^Bearer /, ''), cl = claimsOf(tok), me = cl && Object.values(cloud.users).find(z => z.id === cl.sub)
      if (u.pathname === '/auth/v1/token' && u.searchParams.get('grant_type') === 'password') { const j = JSON.parse(body || '{}'), z = cloud.users[j.email]; return z && z.password === j.password ? send(200, session(z)) : send(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials', error: 'invalid_grant', error_description: 'Invalid login credentials' }) }
      if (u.pathname === '/auth/v1/token' && u.searchParams.get('grant_type') === 'refresh_token') { const j = JSON.parse(body || '{}'), z = Object.values(cloud.users).find(q => 'r_' + q.id === j.refresh_token); return z ? send(200, session(z)) : send(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' }) }
      if (u.pathname === '/auth/v1/user' && req.method === 'GET') return me ? send(200, userObj(me)) : send(401, { msg: 'not signed in' })
      if (u.pathname === '/auth/v1/logout') return send(204, null)
      return send(400, { msg: 'not supported in the local stand-in: ' + u.pathname })
    }
    if (!u.pathname.startsWith('/rest/v1/')) return send(404, { message: 'not here' })
    const tok = String(req.headers.authorization || '').replace(/^Bearer /, ''), cl = claimsOf(tok)
    const role = req.headers.apikey === SERVICE_KEY || tok === SERVICE_KEY ? 'service_role' : cl && cl.role === 'authenticated' && cl.sub ? 'authenticated' : 'anon'
    const c = await take()
    try { await x.as(c, role, role === 'authenticated' ? cl.sub : undefined); await c.query('begin'); const r = await handleRest(req, u, body, c); await c.query('commit'); send(r.status, r.json, r.headers) }
    catch (e) { await c.query('rollback').catch(() => {}); const st = e.code === '42501' ? (role === 'anon' ? 401 : 403) : e.code === '23505' ? 409 : e.code === '42883' || e.code === '42P01' ? 404 : e.code === 'PGRST100' ? 400 : 400
      send(st, { code: e.code, message: e.message, details: e.detail || null, hint: e.hint || null }) }
    finally { give(c) }
  }) }).listen(port, '127.0.0.1')
  onExit(() => srv.close())
  cloud.close = () => srv.close()
  return cloud
}

// ---------- the real Bridge, as its own process (callers hold the 8787 lock) ----------
// home: start again in the same home folder (a restart of the same Bridge, keeping its link and LIVE memory)
// fakeTikTok: a port for the stand-in TikTok connection (fake-tiktok.mjs), so TikTok-shaped messages go through the Bridge's own
// handlers; the real connector is replaced by the stand-in, so nothing reaches TikTok
export async function startBridge({ site, cloud, username = 'miloxor', env = {}, home = '', fakeTikTok = 0 }) {
  const HOME = home || tmpDir('llbr-')
  fs.mkdirSync(path.join(HOME, '.livelobbi'), { recursive: true })
  if (username) fs.writeFileSync(path.join(HOME, '.livelobbi', 'bridge.json'), JSON.stringify({ username }))
  const cenv = { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: cloud, LL_SB_KEY: ANON_KEY, LL_SITE: site, LL_DEV_ORIGIN: site, LL_VERSION: BRIDGE_VERSION, ...env }
  if (fakeTikTok) { cenv.LL_FAKE_TT_PORT = String(fakeTikTok); delete cenv.LL_TIKTOK_OFF }   // the stand-in is the only connector this Bridge can load
  const args = fakeTikTok ? ['--import', fileURLToPath(new URL('./fake-tiktok.mjs', import.meta.url))] : []
  const p = spawn(process.execPath, [...args, fileURLToPath(new URL('../core.mjs', import.meta.url))], { env: cenv, detached: true, stdio: 'ignore' })
  const stop = () => { try { process.kill(-p.pid, 'SIGKILL') } catch { try { p.kill('SIGKILL') } catch {} } }
  onExit(stop)
  const up = await until(async () => (await fetch(B + '/api/state')).ok, 12000, 250)
  return { p, HOME, up: !!up, stop }
}
export const bridgeFree = async () => { try { await fetch(B + '/api/state', { signal: AbortSignal.timeout(800) }); return false } catch { return true } }

// ---------- headless Chrome ----------
// Every test browser starts through browser-guard.mjs (QA-160): no proxy, no outside names, no Chrome background traffic,
// service workers blocked, every outside request and WebSocket aborted. This adds the kit's usual flags and clean-up.
export async function launch(chromium, opts = {}) {
  const browser = await guardedLaunch(chromium, { executablePath: CHROME, ...opts, args: opts.args || ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  onExit(() => { browser.close().catch(() => {}) })
  return browser
}
// a browser context where nothing outside this computer can be reached; what was refused is recorded (ctx.blocked)
export async function localContext(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...opts })   // guarded by browser-guard.mjs
  if (!browser.guarded) throw new Error('localContext: start the browser with launch() from browser-kit.mjs or browser-guard.mjs')
  ctx.setDefaultTimeout(8000)
  return ctx
}
// what went wrong on a page: script errors, console errors, failed requests and error answers from this computer
// (missing: files that may be absent, by design: only a plain 404 for them is let through, never another error)
export function watch(page, { ignore = [], missing = [] } = {}) {
  const st = { errors: [], console: [], failed: [], bad: [], ws: [], frames: [], sent: [] }
  const skip = s => /\/favicon\.ico/.test(s) || ignore.some(r => r.test(s))   // (the browser asks for a favicon by itself; streaming apps do not show one)
  page.on('pageerror', e => { const at = (/https?:\/\/[^/]+(\/[^\s)]+)/.exec(String(e.stack || '')) || [])[1], m = String(e.message).slice(0, 200) + (at ? ' at ' + at.slice(0, 120) : ''); if (!skip(m)) st.errors.push(m) })
  page.on('console', m => { if (m.type() !== 'error') return; const t = m.text().slice(0, 200), loc = (m.location() || {}).url || ''
    if (/status of 404/.test(t) && missing.some(r => r.test(loc))) return
    if (/Failed to load resource|ERR_BLOCKED_BY_CLIENT/.test(t) && (!/localhost|127\.0\.0\.1/.test(loc) || skip(loc))) return   // outside addresses refused on purpose, counted in ctx.blocked
    if (/Failed to load resource/.test(t) && st.bad.some(b => b.includes(loc)) ) return   // counted below in st.bad
    if (!skip(t) && !skip(loc)) st.console.push(t + (loc ? ' @ ' + loc.replace(/^https?:\/\/[^/]+/, '') : '')) })
  page.on('requestfailed', q => { const u = q.url(), f = (q.failure() || {}).errorText || ''; if (!/localhost|127\.0\.0\.1/.test(u) || /blockedbyclient|ERR_BLOCKED_BY_CLIENT/i.test(f) || /ERR_ABORTED/.test(f) || skip(u)) return; st.failed.push(f + ' ' + u.replace(/^https?:\/\/[^/]+/, '').slice(0, 120)) })
  page.on('response', r => { const u = r.url(); if (r.status() === 404 && missing.some(x => x.test(u))) return; if (r.status() >= 400 && /localhost|127\.0\.0\.1/.test(u) && !skip(u)) st.bad.push(r.status() + ' ' + u.replace(/^https?:\/\/[^/]+/, '').slice(0, 120)) })
  page.on('websocket', w => { st.ws.push(w.url()); w.on('framereceived', f => { try { st.frames.push(JSON.parse(f.payload)) } catch {} }); w.on('framesent', f => { try { st.sent.push(JSON.parse(f.payload)) } catch {} }) })
  st.clean = () => !st.errors.length && !st.console.length && !st.failed.length && !st.bad.length
  st.why = () => [st.errors[0] && 'script error: ' + st.errors[0], st.console[0] && 'console: ' + st.console[0], st.failed[0] && 'failed: ' + st.failed[0], st.bad[0] && 'answer: ' + st.bad[0]].filter(Boolean).join('; ')
  return st
}
// a page that talks to the Bridge the way a control page does (to send commands and listen)
export async function probe(ctx, site) {
  const page = await ctx.newPage(); await page.goto(site + '/assets/build.txt')
  await page.evaluate(() => new Promise(res => { window.got = []; const ws = new WebSocket('ws://localhost:8787'); window.ws = ws; ws.onmessage = e => { try { window.got.push(JSON.parse(e.data)) } catch {} }; ws.onopen = () => res(); setTimeout(res, 3000) }))
  return { page,
    send: ev => page.evaluate(ev => window.ws.send(JSON.stringify({ type: 'sim', event: ev })), ev),
    mark: () => page.evaluate(() => window.got.length),
    since: n => page.evaluate(n => window.got.slice(n), n),
    wait: async (pred, ms = 4000, from = 0) => until(async () => (await page.evaluate(n => window.got.slice(n), from)).find(pred), ms, 100) }
}
// "not run" lines for the runner: a suite with nothing to run passes nothing and fails nothing
export function notRun(T, why) { console.log('  not run: ' + why); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
// relative luminance contrast of two CSS colors (rgb/rgba), WCAG formula
export function contrast(a, b) {
  const lum = c => { const v = c.slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] }
  const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
}
