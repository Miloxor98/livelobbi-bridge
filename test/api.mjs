// A stand-in for Supabase's API in front of the Supabase-like test database (pg.mjs): the Bridge's tracking module talks to
// it over HTTP exactly as it talks to the real thing. Tests can take it down, slow it, or hold one call before it reaches the
// database (api.before, which may then fail it) or after the database answered but before the Bridge hears back (api.after).
import http from 'http'; import crypto from 'crypto'
import { makeDb } from './pg.mjs'
export const SERVICE_KEY = 'service-key-for-tests'
export const sleep = ms => new Promise(r => setTimeout(r, ms))
export const until = async (fn, ms = 4000, step = 60) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return v; await sleep(step) } }
export function gate() { let open; const p = new Promise(r => { open = r }); return { wait: p, open } }
export const roomHash = id => crypto.createHash('sha256').update('ll:' + id).digest('hex').slice(0, 32)
export async function makeApi({ migration = true, port = 8899, conns = 5, security = false } = {}) {
  const x = await makeDb({ migration, security })
  const free = await Promise.all(Array.from({ length: conns }, () => x.api())); for (const c of free) await x.as(c, 'anon')
  const waiters = []
  const take = () => free.length ? Promise.resolve(free.pop()) : new Promise(r => waiters.push(r))
  const give = c => { const w = waiters.shift(); if (w) w(c); else free.push(c) }
  const api = { x, port, url: 'http://localhost:' + port, calls: [], down: null, before: null, after: null, lockTimeout: 0 }
  api.srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d); req.on('end', async () => {
      const fn = req.url.split('/rpc/')[1], body = JSON.parse(b || '{}')
      api.calls.push({ fn, body })
      if (api.down && (api.down === true || api.down(fn, body))) { res.writeHead(503); return res.end() }
      // api.before can hold a call and then fail that same call (503) when it is let go: it returns 'fail' (or 'down', the
      // older name). api.down is judged when a call arrives, so it cannot pick out a call that is already being held.
      if (api.before) { const said = await api.before(fn, body); if (said === 'fail' || said === 'down') { res.writeHead(503); return res.end() } }
      if (Array.isArray(body.p_free)) body.p_free = '{' + body.p_free.join(',') + '}'   // a list of text, as the real API passes it
      const c = await take(); let status = 200, v
      // the server key (as the voice function uses) acts as the server; everything else is a signed-out caller
      try { await x.as(c, req.headers.apikey === SERVICE_KEY ? 'service_role' : 'anon'); await c.query(`set lock_timeout = ${api.lockTimeout || 0}`); v = await x.rpc(c, fn, body) }
      catch (e) { status = e.code === '42501' ? 401 : e.code === '42883' ? 404 : 400; v = { code: e.code } }
      finally { give(c) }
      if (api.after) await api.after(fn, body, v)
      res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v))
    })
  }).listen(port)
  api.acct = async (handle) => { const id = crypto.randomUUID(); await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, 'free')`, [id, handle]); return id }
  api.code = async who => { await x.as(x.user, 'authenticated', who); return (await x.rpc(x.user, 'create_pair_code', {})).code }
  // pretend every computer was linked an hour ago, so tests can use events "from a few minutes ago"
  api.backdate = () => x.q(`update public.devices set created_at = now() - interval '1 hour' where created_at > now() - interval '1 hour'`)
  api.sess = async (A, room) => (await x.q(`select * from public.live_sessions where profile_id = $1 and room_hash = $2`, [A, room]))[0]
  api.close = async () => { api.srv.close(); await x.close() }
  return api
}
