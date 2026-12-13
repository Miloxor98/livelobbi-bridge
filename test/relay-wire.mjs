// The REAL supabase-js client against a stand-in that speaks Realtime's wire protocol (wire-realtime.mjs). This is the test
// that was missing when hosted staging returned 8 PASS / 4 FAIL (QA-045): the other relay tests replace the client library,
// so they could not see that the library swapped the relay token for the public key after the first channel joined.
//   1. the hosted check script itself, run exactly as on staging, must pass against it
//   2. the Bridge's relay: all four channels join with the relay token, through heartbeats and a token renewal
//   3. the site's relay.js with the site's own copy of the library, in a real browser
import { spawn } from 'child_process'; import path from 'path'; import { fileURLToPath } from 'url'
import { createClient } from '@supabase/supabase-js'; import WS from 'ws'
import { chromium } from 'playwright-core'
import { makeHosted } from './wire-realtime.mjs'
import { makeRelay, privateClient } from '../relay.mjs'
import { tally, SITE } from './pg.mjs'
const T = tally('relay-wire'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms)), here = path.dirname(fileURLToPath(import.meta.url))
const PAGEKEY = 'llk_' + 'C'.repeat(43)
const keys = { [PAGEKEY]: { sub: 'k-page', room: 'a'.repeat(32), send: ['ask', 'cmd'] }, 'llk_view': { sub: 'k-view', room: 'a'.repeat(32), send: ['ask'] }, 'llk_ctl': { sub: 'k-ctl', room: 'a'.repeat(32), send: ['ask', 'cmd'] }, 'llk_host': { sub: 'k-host', room: 'a'.repeat(32), send: ['ask', 'res'] }, 'llk_other': { sub: 'k-other', room: 'b'.repeat(32), send: ['ask', 'cmd'] } }
const DEV = '11111111-1111-4111-8111-111111111111', devices = { [DEV]: { secret: 'devsecret', room: 'a'.repeat(32) } }
const H = await makeHosted({ secret: 'wire-test-secret-'.repeat(3), keys, devices })
const run = (file, env) => new Promise(res => { let out = ''; const p = spawn(process.execPath, [file], { env: { ...process.env, ...env } }); p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('exit', code => res({ code, out })) })

// ---------- 0. the fault itself, for the record (not a pass/fail: a later library version may behave differently) ----------
{ const c = createClient(H.url, H.publishable, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { transport: WS } }); await c.realtime.setAuth(H.mint('x', 'a'.repeat(32), ['ev', 'cmd', 'res', 'ask'], []).token)
  const from = H.joins.length; for (const n of ['ev', 'cmd', 'res', 'ask']) { await new Promise(r => { const ch = c.channel(n + ':' + 'a'.repeat(32), { config: { private: true } }); ch.subscribe(() => r()); setTimeout(r, 3000) }); await sleep(150) }
  console.log('  (for the record) a plain client given the token with setAuth() joined with: ' + H.joins.slice(from, from + 4).map(j => j.token).join(', ')); c.realtime.disconnect() }

// ---------- 1. the hosted check script ----------
{ const from = H.joins.length, r = await run(path.join(here, 'hosted-relay-check.mjs'), { LL_URL: H.url, LL_KEY: H.publishable, LL_VIEW: 'llk_view', LL_CONTROL: 'llk_ctl', LL_OTHER: 'llk_other', LL_HOST: 'llk_host', LL_DEVICE: DEV, LL_DEVICE_SECRET: 'devsecret' })
  const mine = H.joins.slice(from)
  ok(r.code === 0 && /passed 17, failed 0/.test(r.out), 'the hosted check script passes against a server that speaks Realtime\'s own protocol' + (r.code === 0 ? '' : '\n' + r.out.split('\n').filter(l => /FAIL/.test(l)).join('\n')))
  ok(mine.filter(j => j.private && j.ok).length >= 12 && !mine.some(j => j.token === 'publishable'), 'in it, no private channel was ever asked for with the public key in place of the relay token')
  ok(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.|sb_publishable_W|devsecret|llk_view|wire-test-secret/.test(r.out) && /token header: alg HS256/.test(r.out) && /direct join, changed signature: +refused/.test(r.out), 'its diagnostic lines name the header, the claims and the server\'s answers, and contain no token, key, link or secret') }
H.madeUp = 0   // (the minute of refusals the script's last test causes is over)
// each server-side cause is told apart by the script
{ const Hs = await makeHosted({ secret: 'vault-value-'.repeat(4), keys }); Hs.verifyWith = 'realtime-key-'.repeat(4)
  const r = await run(path.join(here, 'hosted-relay-check.mjs'), { LL_URL: Hs.url, LL_KEY: Hs.publishable, LL_VIEW: 'llk_view', LL_CONTROL: 'llk_ctl', LL_OTHER: 'llk_other' }); Hs.close()
  ok(r.code === 1 && /CAUSE: SIGNING KEY/.test(r.out), 'a Vault value that is not the secret Realtime verifies with is reported as SIGNING KEY') }
{ const Hp = await makeHosted({ secret: 'policy-case-secret-'.repeat(3), keys }); Hp.denyAll = true
  const r = await run(path.join(here, 'hosted-relay-check.mjs'), { LL_URL: Hp.url, LL_KEY: Hp.publishable, LL_VIEW: 'llk_view', LL_CONTROL: 'llk_ctl', LL_OTHER: 'llk_other' }); Hp.close()
  ok(r.code === 1 && /CAUSE: CHANNEL RULES/.test(r.out), 'a token that is accepted but refused by the database rules is reported as CHANNEL RULES') }

// ---------- 2. the Bridge's relay ----------
const room = 'a'.repeat(32), fired = []; let allow = true
const timers = { set: (f, ms) => { fired.push(f); if (ms === 0) setTimeout(f, 0); return fired.length }, clear: () => {} }
const got = [], client = privateClient(createClient, H.url, H.publishable, { transport: WS, heartbeatIntervalMs: 300 })
const relay = makeRelay({ client, timers, getToken: async () => allow ? (await fetch(H.url + '/rest/v1/rpc/relay_token_device', { method: 'POST', body: JSON.stringify({ p_device: DEV, p_secret: 'devsecret' }) })).json() : { ok: false, error: 'device' }, onMessage: (m, ch) => got.push({ ch, type: m.type }) })
let from = H.joins.length; relay.start(); for (let i = 0; i < 40 && !relay.ready(); i++) await sleep(100)
ok(relay.ready() && H.joins.slice(from).filter(j => j.ok && j.private && j.token === 'relay').length === 4 && !H.joins.slice(from).some(j => j.token !== 'relay'), 'the Bridge joins its four private channels, each with the relay token')
await sleep(1300)
ok(relay.ready() && !H.refreshes.some(r => r.token !== 'relay') && !H.joins.slice(from).some(j => j.token === 'publishable'), 'several heartbeats later it is still joined and has never offered the public key')
const link = privateClient(createClient, H.url, H.publishable, { transport: WS }); await link.realtime.setAuth((await (await fetch(H.url + '/rest/v1/rpc/relay_token', { method: 'POST', body: JSON.stringify({ p_key: 'llk_ctl' }) })).json()).token)
const lgot = [], sub = n => new Promise(r => { const ch = link.channel(n + ':' + room, { config: { private: true, broadcast: { self: false } } }); ch.on('broadcast', { event: 'm' }, ({ payload }) => lgot.push(payload.type)); ch.subscribe(st => st === 'SUBSCRIBED' && r(ch)) })
const lEv = await sub('ev'), lCmd = await sub('cmd')
relay.send({ type: 'gift', user: 'someone' }); await lCmd.send({ type: 'broadcast', event: 'm', payload: { type: 'skip', sim: true, _s: 'link', _n: 1, _t: Date.now() } }); await lEv.send({ type: 'broadcast', event: 'm', payload: { type: 'gift', _s: 'link', _n: 2, _t: Date.now() } }); await sleep(600)
ok(lgot.includes('gift') && got.some(m => m.ch === 'cmd' && m.type === 'skip'), 'an event from the Bridge reaches a private link, and a control link\'s command reaches the Bridge')
ok(H.dropped.some(d => d.topic === 'ev:' + room && d.type === 'gift') && lgot.filter(t => t === 'gift').length === 1, 'a link\'s attempt to put an event on the event channel is dropped by the server')
{ const again = H.joins.length; H.kick(); await sleep(700); if (!relay.ready()) await fired[fired.length - 1](); for (let i = 0; i < 60 && !(relay.ready() && H.joins.slice(again).filter(j => j.ok && j.private && /^(ev|cmd|res|ask):a/.test(j.topic)).length >= 4); i++) await sleep(100)
  const back = H.joins.slice(again)
  ok(relay.ready() && !back.some(j => j.private && j.token !== 'relay'), 'after the connection drops the Bridge is back on its four channels, again with the relay token') }
const before = H.refreshes.length; H.tokenLife = 301; await sleep(1100); await fired[fired.length - 1](); await sleep(500)
ok(H.refreshes.length - before >= 4 && H.refreshes.slice(before).every(r => r.token === 'relay') && relay.ready(), 'a renewed token is sent to all four channels and they stay joined')
allow = false; await fired[fired.length - 1](); await sleep(300)
ok(!relay.ready() && relay.status().error === 'device', 'when the computer is removed from the account the Bridge leaves the relay')
relay.stop(); client.realtime.disconnect(); link.realtime.disconnect()

// ---------- 3. the site's relay.js, with the site's own copy of the library, in a real browser ----------
{ const port = 8095, site = spawn(process.execPath, [SITE + 'scripts/staging-site.mjs'], { env: { ...process.env, LL_STAGING_URL: H.url, LL_STAGING_KEY: H.publishable, LL_STAGING_PORT: String(port) }, stdio: 'ignore' }); process.on('exit', () => site.kill('SIGKILL'))
  let up = false; for (let i = 0; i < 40 && !up; i++) { await sleep(150); try { up = (await fetch('http://localhost:' + port + '/assets/config.js')).ok } catch {} }
  const browser = await chromium.launch({ executablePath: process.env.LL_CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] }), ctx = await browser.newContext()
  await ctx.route(u => !/^(http|ws)s?:\/\/(localhost|127\.0\.0\.1)/.test(u.toString()), r => r.abort())
  from = H.joins.length; const sentFrom = H.sent.length, refFrom = H.refreshes.length
  const page = await ctx.newPage(); await page.goto('http://localhost:' + port + '/play/hangon/control.html?u=wiretest#k=' + PAGEKEY, { waitUntil: 'domcontentloaded' }).catch(() => {})
  for (let i = 0; i < 60 && H.joins.slice(from).filter(j => j.ok && j.private).length < 4; i++) await sleep(150)
  await sleep(1200); const mine = H.joins.slice(from)
  ok(up && mine.filter(j => j.ok && j.private && j.token === 'relay').length === 4 && !mine.some(j => j.private && j.token !== 'relay'), 'a control page opened with a private link joins its four private channels with the relay token (' + (mine.map(j => j.topic.split(':')[0] + ':' + j.token + (j.ok ? '' : ':refused')).join(' ') || 'no joins') + ')')
  ok(H.sent.slice(sentFrom).some(m => m.private && m.topic === 'ask:' + room), 'and then asks for the Bridge on the question channel, which only happens once all four are joined')
  // the connection drops (Wi-Fi blip, server restart): the page must come back with the relay token, not the public key
  const again = H.joins.length; H.kick()
  for (let i = 0; i < 80 && H.joins.slice(again).filter(j => j.ok && j.private).length < 4; i++) await sleep(150)
  const back = H.joins.slice(again), swaps = H.refreshes.slice(refFrom).filter(r => r.token !== 'relay')
  ok(back.filter(j => j.ok && j.private && j.token === 'relay').length >= 4 && !back.some(j => j.private && j.token !== 'relay') && !swaps.length, 'after the connection drops it joins again with the relay token, never the public key (' + (back.map(j => j.topic.split(':')[0] + ':' + j.token + (j.ok ? '' : ':refused')).join(' ') || 'no joins') + ')')
  await browser.close(); site.kill('SIGKILL') }
H.close()
const { fail } = T.done(); process.exit(fail ? 1 : 0)
