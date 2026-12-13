// The Bridge's private relay module (relay.mjs) together with the site's real relay script, the test database and the
// Realtime stand-in: both ends of the relay as they will run, minus the hosted service itself.
import crypto from 'crypto'
import { makeDb, tally, RELAY_SECRET, SITE } from './pg.mjs'
import { makeBroker } from './mock-realtime.mjs'
import { makeClock, openPage, onClock } from './page.mjs'
import { makeRelay, makeGuard, stamp, newSender, route, isState } from '../relay.mjs'
const T = tally('bridge-relay'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const x = await makeDb({ security: true }), uid = () => crypto.randomUUID()
const acct = async h => { const id = uid(); await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok) values ($1, $2)`, [id, h]); return id }
const rpc = async (fn, args) => { await x.as(x.user, 'anon'); return x.rpc(x.user, fn, args) }
const A = await acct('alpha')
const mk = async caps => { await x.as(x.user, 'authenticated', A); return x.rpc(x.user, 'create_access_key', { p_caps: `{${caps.join(',')}}`, p_label: null }) }
const pair = async () => { await x.as(x.user, 'authenticated', A); const code = (await x.rpc(x.user, 'create_pair_code', {})).code; return rpc('bridge_pair', { p_code: code, p_install: uid(), p_name: 'pc', p_platform: 'darwin', p_version: '3.4.0' }) }
const Av = await mk(['view']), Ac = await mk(['control', 'view']), Ah = await mk(['view', 'report']); let D = await pair()
const clock = makeClock(), broker = makeBroker({ secret: RELAY_SECRET, now: () => clock.t }), net = { down: false }
const heard = [], legacy = []
const relay = makeRelay({ client: broker.client(), now: () => clock.t, timers: { set: (f, ms) => clock.set(f, ms), clear: id => clock.clear(id) }, onLegacy: on => legacy.push(on), onMessage: (m, ch) => heard.push({ ...m, ch }),
  getToken: async () => { if (net.down) throw new Error('offline'); return D ? onClock(clock, await rpc('relay_token_device', { p_device: D.device_id, p_secret: D.secret })) : null } })
relay.start(); await clock.advance(10); await sleep(80)
ok(relay.ready() && legacy[0] === true, 'a linked Bridge joins its account\'s private room (and is told the old room is still served)')
const view = openPage({ url: 'https://livelobbi.com/play/hangon/?u=alpha#k=' + Av.key, broker, clock, rpc }), ctl = openPage({ url: 'https://livelobbi.com/play/hangon/control.html?u=alpha#k=' + Ac.key, broker, clock, rpc })
const hostP = openPage({ url: 'https://livelobbi.com/play/hangon/?u=alpha#k=' + Ah.key, broker, clock, rpc })
const vws = view.connect(), cws = ctl.connect(), hws = hostP.connect(); await sleep(180)

relay.send({ type: 'gift', coins: 30, user: { handle: 'fan' } }); await sleep(30)
ok(view.got.some(m => m.type === 'gift' && m.coins === 30 && m.sim === undefined), 'a real gift from the Bridge reaches a phone or second computer as a real gift')
relay.send({ type: 'hangon', cmd: 'start', sim: true }); relay.send({ type: 'hangonstate', round: 2, sim: true }); await sleep(30)
ok(view.got.some(m => m.cmd === 'start' && m.sim === true) && ctl.got.some(m => m.type === 'hangonstate'), 'commands and state from pages on the streaming computer are passed on as commands and state, never as real events')
// likes over the relay: 10,000 taps from 1,500 viewers in one two-second bundle reach a phone whole, in parts the relay accepts
{ const { makeLikeBundler } = await import('../likes.mjs'); const before = view.got.length
  const LB = makeLikeBundler({ emit: b => relay.send(b), now: () => clock.t, timers: { set: (f, ms) => clock.set(f, ms), clear: id => clock.clear(id) } })
  let taps = 0, total = 40000, k = 0; const who = new Set()
  while (taps < 10000) { const i = k++ % 1500; who.add(i); const n = Math.min(10000 - taps, 1 + (k % 15)); taps += n; total += n
    LB.add({ type: 'like', user: { id: String(6900000000000000000n + BigInt(i)), handle: 'viewer.handle_' + i, name: 'Viewer With A Longer Name ' + i, avatar: 'https://p16.tiktokcdn.com/' + 'y'.repeat(200) }, count: n, total }) }
  await clock.advance(2100); await sleep(60)
  const got = view.got.slice(before).filter(m => m.type === 'like'), sum = got.reduce((a, b) => a + b.count, 0), named = got.reduce((a, b) => a + b.by.reduce((x, y) => x + y.count, 0), 0)
  const ids = new Set(got.flatMap(m => m.by.map(v => v.id)))
  ok(got.length >= 2 && sum === 10000 && named === 10000 && ids.size === who.size && !got.some(m => m.others) && got.every(m => m.total === total && m.by.every(v => Array.isArray(v.m))), `10,000 taps from ${who.size} viewers arrive over the relay in ${got.length} parts: every viewer by name with their tap times, every tap accounted for, with the room total`) }
cws.send(JSON.stringify({ type: 'sim', event: { type: 'songs', cmd: 'skip' } })); await sleep(30)
ok(heard.some(m => m.type === 'songs' && m.cmd === 'skip' && m.sim === true && m.ch === 'cmd'), 'a command from a phone reaches the Bridge (and from there the pages and tools on the streaming computer)')
vws.send(JSON.stringify({ type: 'sim', event: { type: 'llwin', name: 'Fake', game: 'hangon' } })); vws.send(JSON.stringify({ type: 'sim', event: { type: 'livesrcstate', game: 'x' } })); vws.send(JSON.stringify({ type: 'sim', event: { type: 'reconnect' } })); await sleep(30)
ok(!heard.some(m => m.type === 'llwin' || m.type === 'livesrcstate' || m.type === 'reconnect'), 'QA-029 a view-only link cannot put a winner into the LIVE recap, cannot report tool state, and cannot make the Bridge do anything')
hws.send(JSON.stringify({ type: 'sim', event: { type: 'llwin', name: 'fan', game: 'hangon', what: 'won' } })); hws.send(JSON.stringify({ type: 'sim', event: { type: 'reconnect' } })); await sleep(30)
ok(heard.some(m => m.type === 'llwin' && m.name === 'fan' && m.ch === 'res') && !heard.some(m => m.type === 'reconnect'), 'a game host link (a second computer running the game) can report a winner, and still cannot command the Bridge')
vws.send(JSON.stringify({ type: 'sim', event: { type: 'liveTop?', inject: 'x' } })); await sleep(30)
ok(heard.some(m => m.type === 'liveTop?' && m.ch === 'ask' && !('inject' in m)), 'a view-only link may ask for the top gifters; only the question arrives')
cws.send(JSON.stringify({ type: 'sim', event: { type: 'gift', coins: 9999 } })); await sleep(30)
ok(heard.filter(m => m.type === 'gift').every(m => m.sim === true), 'a "gift" from a control page reaches the Bridge marked as a test (so it never counts toward the LIVE\'s totals)')
// a leaked overlay key used with custom code, writing a command onto the state channel
const leakT = onClock(clock, await rpc('relay_token', { p_key: Av.key })), leak = broker.client(); await leak.realtime.setAuth(leakT.token)
const lch = leak.channel('ask:' + leakT.room, { config: { private: true } }); await new Promise(r => lch.subscribe(r))
await lch.send({ type: 'broadcast', event: 'm', payload: stamp({ type: 'reconnect' }, newSender(), clock.t) }); await lch.send({ type: 'broadcast', event: 'm', payload: stamp({ type: 'songs', cmd: 'clear' }, newSender(), clock.t) }); await lch.send({ type: 'broadcast', event: 'm', payload: stamp({ type: 'llwin', name: 'Leak' }, newSender(), clock.t) }); await sleep(30)
ok(!heard.some(m => m.type === 'reconnect' || m.cmd === 'clear' || m.name === 'Leak'), 'a leaked view-only link with custom code cannot command the Bridge or add winners')
const dupe = broker.log.filter(l => l.payload.cmd === 'skip')[0]; broker.inject(dupe.topic, dupe.payload); broker.inject(dupe.topic, dupe.payload); await sleep(20)
ok(heard.filter(m => m.cmd === 'skip').length === 1, 'a duplicated or replayed command reaches the Bridge once')

// the two copies of the relay rules (site and Bridge) must agree
const g1 = makeGuard(), g2 = view.core.guard(), now = clock.t, s = { s: 'x', n: 0 }; let same = true
for (const [m, ch] of [[stamp({ type: 'chat' }, s, now), 'ev'], [stamp({ type: 'xx', cmd: 1 }, s, now), 'cmd'], [stamp({ type: 'xx', cmd: 1 }, s, now), 'res'], [stamp({ type: 'xx', cmd: 1 }, s, now), 'ask'], [stamp({ type: 'xxstate', big: 'y'.repeat(70000) }, s, now), 'res'], [stamp({ type: 'xxstate', a: 1 }, s, now), 'res'], [stamp({ type: 'xxstate' }, s, now), 'ask'], [stamp({ type: 'liveTop?', q: 1 }, s, now), 'ask'], [stamp({ type: 'llwin', name: 'n', avatar: 'http://x', z: 1 }, s, now), 'res'], [stamp({ type: 'llwin', name: 'n' }, s, now), 'cmd'], [stamp({ type: 'llwin', name: 'n' }, s, now), 'ask'], [{ type: 'bare' }, 'cmd'], [{ ...stamp({ type: 'old' }, s, now), _t: now - 200000 }, 'cmd'], [stamp({ type: 'gift', sim: false }, s, now), 'cmd'], [stamp({ type: 'gift', sim: true }, s, now), 'ev']])
  if (JSON.stringify(g1.accept(m, ch, now)) !== JSON.stringify(g2.accept(m, ch, now))) same = false
for (const t of ['hangon', 'hangonstate', 'hangonhello', 'liveTop?', 'bridgeHello?', 'llwin', 'livesrc', 'livesrcstate', 'gift', 'reconnect', 'x'.repeat(50) + 'state']) if (isState(t) !== view.core.isState(t) || route({ type: t, sim: true }) !== view.core.route(t)) same = false
ok(same && route({ type: 'gift' }) === 'ev' && route({ type: 'gift', sim: true }) === 'cmd', 'the Bridge and the site apply the same rules to the same messages')

// ---------- renewal, outage, removal while connected, relink ----------
net.down = true; await clock.advance(200000); broker.tick(); await sleep(40)
ok(relay.ready() && relay.send({ type: 'chat', text: 'still here' }), 'LiveLobbi unreachable at renewal time: the relay stays up while its token lasts')
net.down = false; await clock.advance(25000); broker.tick(); await sleep(40)
await clock.advance(200000); broker.tick(); await sleep(40)
ok(relay.ready(), 'and renews when LiveLobbi is back')
await x.as(x.user, 'authenticated', A); await x.rpc(x.user, 'revoke_device', { p_id: D.device_id })
await clock.advance(310000); broker.tick(); await sleep(60); await clock.advance(20000); await sleep(60)
ok(!relay.ready() && relay.send({ type: 'gift', coins: 1 }) === false && relay.status().error === 'revoked', 'a computer removed from the account while connected stops publishing within 5 minutes')
D = await pair(); relay.restart(); await clock.advance(10); await sleep(100)
ok(relay.ready(), 'linking the computer again brings the relay back')
D = null; relay.restart(); await clock.advance(10); await sleep(60)
ok(!relay.ready() && relay.status().error === 'not linked', 'no linked account: no private relay (the local connection does not depend on it)')
await x.run(SITE + 'supabase/migrations/2026-12-security-lockdown.sql'); D = await pair(); relay.restart(); await clock.advance(10); await sleep(100)
ok(relay.ready() && legacy[legacy.length - 1] === false, 'after the lockdown the Bridge is told to leave the old public room')
const { fail } = T.done(); await x.close(); process.exit(fail ? 1 : 0)
