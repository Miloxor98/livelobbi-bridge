// RELAY-COST: the cloud counts one message for each send and one for each listener. Nothing goes there while nobody listens through it, and a
// page on the same computer as the Bridge does not use it at all. The site's real relay script and the Bridge's real rule; nothing leaves here.
import crypto from 'crypto'
import { makeDb, tally, RELAY_SECRET } from './pg.mjs'
import { makeBroker } from './mock-realtime.mjs'
import { makeClock, openPage } from './page.mjs'
import { makeNeed } from '../relay.mjs'
const T = tally('relay-cost'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms)), MIN = 60000
// ---------- the Bridge's rule ----------
{ let t = 1e9; const N = makeNeed({ now: () => t })
  ok(!N.wants('pub') && !N.wants('priv'), 'nobody heard: nothing is sent')
  N.start('priv'); ok(N.wants('priv') && !N.wants('pub'), 'after a start, a room is served for three minutes'); t += 3 * MIN + 1; ok(!N.wants('priv'), 'and then not, when nobody said they are here')
  ok(N.heard('priv', 'here?') === true && N.wants('priv') && !N.wants('pub'), 'a page that says it is here is served, on its own room only')
  N.heard('priv', 'bridgeHello?'); for (let i = 0; i < 30; i++) { t += MIN; if (!(N.heard('priv', 'here?') === false)) ok(false, 'served without a break', i) }
  ok(N.wants('priv'), 'and stays served while it says so every minute'); t += 3 * MIN + 1; ok(!N.wants('priv'), 'three minutes after the last word it stops')
  N.heard('pub', 'bridgeHello?'); t += 11 * 60 * MIN; ok(N.wants('pub'), 'a page from before this (it only asks once) is served for twelve hours'); t += 2 * 60 * MIN; ok(!N.wants('pub'), 'not forever') }
// ---------- the page ----------
const x = await makeDb({ security: true }), id = crypto.randomUUID(); await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, 'alpha', 'premium')`, [id])
const mk = async caps => { await x.as(x.user, 'authenticated', id); return x.rpc(x.user, 'create_access_key', { p_caps: `{${caps.join(',')}}`, p_label: null }) }, rpc = async (fn, a) => { await x.as(x.user, 'anon'); return x.rpc(x.user, fn, a) }
const key = (await mk(['view', 'report'])).key, clock = makeClock(), broker = makeBroker({ secret: RELAY_SECRET, now: () => clock.t }), url = 'https://livelobbi.com/play/hangon/?u=alpha#k=' + key
const open = o => openPage({ url, broker, clock, rpc, ...o }), go = async ms => { await clock.advance(ms); await sleep(120) }
const inCloud = () => Object.values(broker.log).length, asks = () => broker.log.filter(l => l.payload && l.payload.type === 'here?').length
{ const P = open({ local: { name: 'alpha' } }); const n = inCloud(); P.connect(); await go(50)
  ok(P.state.open && P.got[0]?.type === 'hello' && inCloud() === n && !P.fetched.some(f => /relay_token/.test(f.url)), 'same computer, same @: straight to the Bridge, and nothing at all goes through the cloud')
  P.sockets[0].say({ type: 'chat', text: 'hi' }); ok(P.got.some(m => m.type === 'chat'), 'its events arrive')
  P.sockets[0].close(); ok(!P.state.open && P.state.closes === 1, 'the Bridge closes: the page is told once, so it connects again') }
{ const P = open({ local: { name: 'someoneelse' } }); P.connect(); await go(50); ok(P.state.open && P.sockets[0].readyState === 3, 'a Bridge here for another @ is not used: the cloud is') }
{ const P = open({ local: { name: 'alpha' }, ua: 'Mozilla/5.0 (iPhone)' }); P.connect(); await go(50); ok(P.state.open && !P.sockets.length, 'a phone never looks for a Bridge on itself') }
{ let L = null; const P = open({ local: () => L }); const a0 = asks(); P.connect(); await go(50); ok(P.state.open && asks() === a0 + 1, 'another computer: the cloud, and it says it is here'); await go(3 * MIN); ok(asks() >= a0 + 4, 'once a minute')
  L = { name: 'alpha' }; await go(2 * MIN); ok(P.state.open && P.state.closes === 0 && P.sockets.at(-1).readyState === 1, 'a Bridge opened later on this computer is found, without a break'); const a1 = asks()
  P.sockets.at(-1).say({ type: 'chat', text: 'local now' }); ok(P.got.at(-1).text === 'local now', 'and its events arrive from there') }
// ---------- a LIVE, counted the way the cloud counts ----------
{ const events = 30000, listeners = 12, before = events * 2 + events * listeners, after = 0
  let t = 0, sent = 0; const N = makeNeed({ now: () => t }); N.start('pub'); N.start('priv')
  for (let i = 0; i < events; i++) { t += 3 * 3600000 / events; if (N.wants('pub')) sent++; if (N.wants('priv')) sent++ }
  ok(sent < events * .04, `a three hour LIVE with ${events} events and nobody on the cloud: ${sent} messages instead of ${events * 2} for the sends alone, and ${before} with ${listeners} pages of this computer listening`) }
const { fail } = T.done(); await x.close(); process.exit(fail ? 1 : 0)
