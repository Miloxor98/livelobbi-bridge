// A stand-in for a hosted project that speaks Realtime's real wire protocol, so the REAL supabase-js client can be tested
// (mock-realtime.mjs replaces the client itself, which is how the token fault of QA-045 went unseen). It applies the same
// rules hosted Realtime is documented to apply and gives the same kinds of refusal:
//   a private channel is joined only with a token signed with the project's secret, not expired, with role and exp, whose
//   ll_listen names the topic; a broadcast is passed on only if the sender's current token names the topic in ll_send;
//   a token replaced on a live channel (access_token) is checked again and the channel is closed if it no longer allows it.
// Two switches imitate the two server-side faults: verifyWith (Realtime verifies with a different secret than the tokens are
// signed with) and denyAll (the token is accepted but the database rules refuse it).
// It also answers the few database calls test/hosted-relay-check.mjs makes. Every join is recorded with the KIND of token it
// carried (relay, publishable key, none, other), never the token.
import http from 'http'; import crypto from 'crypto'
import { WebSocketServer } from 'ws'
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
export const sign = (secret, claims, header = { alg: 'HS256', typ: 'JWT' }) => { const hb = b64(header) + '.' + b64(claims); return hb + '.' + crypto.createHmac('sha256', secret).update(hb).digest('base64url') }
export async function makeHosted({ secret, publishable = 'sb_publishable_WIRETEST', keys = {}, devices = {}, role = 'authenticated', publicAllowed = true }) {
  const H = { joins: [], refreshes: [], sent: [], dropped: [], secret, publishable, publicAllowed, tokenLife: 300, madeUp: 0, billed: 0, legacy: false }
  const subs = new Set()
  const check = token => {
    if (!token) return { err: 'none' }
    if (token === publishable) return { err: 'publishable', claims: { role: 'anon' } }
    const p = String(token).split('.'); if (p.length !== 3) return { err: 'MalformedJWT: The token provided is not a valid JWT' }
    let h, c; try { h = JSON.parse(Buffer.from(p[0], 'base64url')); c = JSON.parse(Buffer.from(p[1], 'base64url')) } catch { return { err: 'MalformedJWT: The token provided is not a valid JWT' } }
    if (h.alg !== 'HS256' || crypto.createHmac('sha256', H.verifyWith || H.secret).update(p[0] + '.' + p[1]).digest('base64url') !== p[2]) return { err: 'InvalidJWTToken: Token signature is invalid' }
    if (!c.role || !c.exp) return { err: 'InvalidJWTToken: Fields `role` and `exp` are required in JWT' }
    if (c.exp * 1000 <= Date.now()) return { err: 'InvalidJWTToken: Token has expired' }
    return { claims: c }
  }
  const kind = t => !t ? 'none' : t === publishable ? 'publishable' : check(t).claims ? 'relay' : 'other'
  const may = (token, topic, list) => { const r = check(token); return !H.denyAll && !!(r.claims && Array.isArray(r.claims[list]) && r.claims[list].includes(topic)) }
  const mint = (sub, room, listen, send) => { const n = Math.floor(Date.now() / 1000)
    return { ok: true, token: sign(H.secret, { role, aud: 'authenticated', iss: 'livelobbi-relay', sub, iat: n, exp: n + H.tokenLife, ll_listen: listen.map(t => t + ':' + room), ll_send: send.map(t => t + ':' + room) }), exp: n + H.tokenLife, now: n, room, listen, send, legacy: !!H.legacy } }
  H.mint = mint
  const srv = http.createServer((req, res) => { let body = ''; req.on('data', d => body += d); req.on('end', () => {
    const out = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }); res.end(typeof o === 'string' ? o : JSON.stringify(o)) }
    if (req.method === 'OPTIONS') return out(200, {})
    let j = {}; try { j = JSON.parse(body || '{}') } catch {}
    const u = req.url.split('?')[0]
    // like the database: once a caller has sent 20 made-up keys in a minute, every key call from it is refused for that minute, valid keys too
    if (H.madeUp >= 20 && /^\/rest\/v1\/rpc\/relay_token/.test(u)) return out(200, { ok: false, error: 'slow' })
    if (u === '/rest/v1/rpc/relay_token') { const k = keys[j.p_key]; return out(200, k ? mint(k.sub, k.room, ['ev', 'cmd', 'res', 'ask'], k.send) : { ok: false, error: 'key' }) }
    if (u === '/rest/v1/rpc/relay_token_device') { const d = devices[j.p_device]; return out(200, d && d.secret === j.p_secret ? mint(j.p_device, d.room, ['ev', 'cmd', 'res', 'ask'], ['ev', 'cmd', 'res', 'ask']) : { ok: false, error: 'device' }) }
    if (u === '/rest/v1/rpc/key_access') return out(200, { ok: false, error: ++H.madeUp > 20 ? 'slow' : 'key' })
    if (u.startsWith('/rest/v1/rpc/')) return out(401, { message: 'permission denied' })
    if (u.startsWith('/rest/v1/')) return out(401, { message: 'permission denied' })
    if (u.startsWith('/storage/v1/')) return out(400, { message: 'new row violates row-level security policy' })
    out(404, {}) }) })
  const wss = new WebSocketServer({ noServer: true })
  srv.on('upgrade', (req, sock, head) => { if (!req.url.startsWith('/realtime/v1/websocket')) return sock.destroy(); wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req)) })
  wss.on('connection', (ws, req) => {
    const apikey = new URL(req.url, 'http://x').searchParams.get('apikey') || '', mine = new Map()
    ws.on('close', () => { for (const s of mine.values()) subs.delete(s) })
    ws.on('message', (raw, isBinary) => {
      let m
      if (isBinary) {   // protocol 2.0.0 sends a broadcast as a binary frame: kind 3, five lengths, encoding, then the fields
        try { const b = Buffer.from(raw); if (b[0] !== 3) return; const [jl, rl, tl, el, ml, enc] = [b[1], b[2], b[3], b[4], b[5], b[6]]; let o = 7; const take = n => { const v = b.subarray(o, o + n).toString('utf8'); o += n; return v }
          const jr = take(jl), rf = take(rl), tp = take(tl), ev = take(el); take(ml); if (enc !== 1) return
          m = [jr || null, rf || null, tp, 'broadcast', { type: 'broadcast', event: ev, payload: JSON.parse(b.subarray(o).toString('utf8')) }] } catch { return } }
      else { try { m = JSON.parse(raw) } catch { return } }
      const arr = Array.isArray(m), [jref, ref, topic, event, payload] = arr ? m : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      const push = (ev, pl, r = ref, t = topic, jr = jref) => { try { ws.send(JSON.stringify(arr ? [jr, r, t, ev, pl] : { topic: t, event: ev, payload: pl, ref: r, join_ref: jr })) } catch {} }
      const reply = (status, response) => push('phx_reply', { status, response })
      const name = String(topic).replace(/^realtime:/, '')
      if (event === 'heartbeat') return reply('ok', {})
      if (event === 'phx_join') { const cfg = payload?.config || {}, priv = !!cfg.private, token = payload?.access_token || '', rec = { topic: name, private: priv, token: kind(token), ok: false, reason: '' }
        H.joins.push(rec)
        if (priv) { const r = check(token || apikey)
          if (r.err && !r.claims) { rec.reason = r.err === 'none' ? 'Unauthorized: no token' : r.err; return reply('error', { reason: rec.reason }) }
          if (!may(token, name, 'll_listen')) { rec.reason = 'Unauthorized: You do not have permissions to read from this Channel topic: ' + name; return reply('error', { reason: rec.reason }) } }
        else if (!H.publicAllowed) { rec.reason = 'PrivateOnly: This topic is private only'; return reply('error', { reason: rec.reason }) }
        rec.ok = true; const s = { ws, topic: name, priv, token, self: !!cfg.broadcast?.self, jref, arr, push }; mine.set(topic, s); subs.add(s); return reply('ok', { postgres_changes: [] }) }
      const s = mine.get(topic)
      if (event === 'phx_leave') { if (s) { subs.delete(s); mine.delete(topic) } return reply('ok', {}) }
      if (!s) return
      if (event === 'access_token') { const t = payload?.access_token || ''; H.refreshes.push({ topic: name, token: kind(t) }); s.token = t
        if (s.priv && !may(t, name, 'll_listen')) { subs.delete(s); mine.delete(topic); push('system', { status: 'error', extension: 'system', message: 'Unauthorized: token no longer allows this topic' }, null); push('phx_close', {}, null) }
        return }
      if (event === 'broadcast') { if (ref) reply('ok', {})
        if (s.priv && !may(s.token, name, 'll_send')) { H.dropped.push({ topic: name, type: payload?.payload?.type }); return }
        H.sent.push({ topic: name, private: s.priv, type: payload?.payload?.type })
        H.billed++   // counted the way hosted Realtime counts: one for the send and one for each listener
        for (const o of subs) if (o.topic === name && o.priv === s.priv && (o !== s || s.self)) H.billed++, o.push('broadcast', payload, null, topic, o.jref) } })
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  H.url = 'http://127.0.0.1:' + srv.address().port
  H.kick = () => { for (const c of wss.clients) c.terminate() }   // a dropped connection: clients reconnect and join again
  H.close = () => { for (const c of wss.clients) c.terminate(); srv.close() }
  return H
}
