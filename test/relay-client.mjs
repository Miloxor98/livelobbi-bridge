// The site's real relay script (assets/relay.js + config.js) against the test database and the Realtime stand-in.
// Covers what the reviewer asked for: separate channels, no fabricated TikTok events from control clients, server-side
// decisions, token renewal, removal while connected, replays, reconnects, sender restarts, duplicates, cross-account isolation,
// outages. Hosted Realtime itself is checked by supabase/tests/relay-check.mjs on a staging project.
import crypto from 'crypto'
import { makeDb, tally, RELAY_SECRET } from './pg.mjs'
import { makeBroker } from './mock-realtime.mjs'
import { makeClock, openPage, onClock } from './page.mjs'
const T = tally('relay-client'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const x = await makeDb({ security: true })
const uid = () => crypto.randomUUID()
const acct = async (h, plan = 'free') => { const id = uid(); await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, $3)`, [id, h, plan]); return id }
const A = await acct('alpha', 'premium'), B = await acct('bravo')
const mkAcct = acct
const mk = async (who, caps) => { await x.as(x.user, 'authenticated', who); return x.rpc(x.user, 'create_access_key', { p_caps: `{${caps.join(',')}}`, p_label: null }) }
const rpc = async (fn, args) => { await x.as(x.user, 'anon'); return x.rpc(x.user, fn, args) }
const Av = await mk(A, ['view']), Ac = await mk(A, ['control', 'view']), Ah = await mk(A, ['view', 'report']), Bc = await mk(B, ['control'])
await x.as(x.user, 'authenticated', A); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
const DA = await rpc('bridge_pair', { p_code: code, p_install: uid(), p_name: 'pc', p_platform: 'darwin', p_version: '3.4.0' })
const clock = makeClock(), broker = makeBroker({ secret: RELAY_SECRET, now: () => clock.t }), net = { down: false }
const page = (url, extra = {}) => openPage({ url, broker, clock, rpc, net, ...extra })
const site = 'https://livelobbi.com/play/hangon/'

// ---------- which connection a page picks ----------
ok(page(site + '?u=alpha').relay === 'cloud:alpha', 'an older link (no key) still uses the old room before the lockdown')
ok(page(site + '?u=alpha', { config: { legacyRelay: false } }).relay === 'ws://localhost:8787', 'after the lockdown an older link uses the Bridge on this computer')
ok(page(site + '?u=alpha&relay=local#k=' + Av.key).relay === 'ws://localhost:8787', 'relay=local always means this computer')
const view = page(site + '?u=alpha#k=' + Av.key), ctl = page(site + 'control.html?u=alpha#k=' + Ac.key)
ok(view.relay === 'cloud:' && ctl.relay === 'cloud:', 'a private link uses the private room')

// ---------- a stand-in for the linked computer (the Bridge has its own tests) ----------
const dtok = onClock(clock, await rpc('relay_token_device', { p_device: DA.device_id, p_secret: DA.secret })), room = dtok.room
const dev = broker.client(); await dev.realtime.setAuth(dtok.token); const dsnd = view.core.sender(), dch = {}
for (const n of ['ev', 'cmd', 'res', 'ask']) { dch[n] = dev.channel(n + ':' + room, { config: { private: true, broadcast: { self: false } } }); dch[n].subscribe(() => {}) }
const bridgeSays = (n, m) => dch[n].send({ type: 'broadcast', event: 'm', payload: view.core.stamp(m, dsnd, clock.t) })

const host = page(site + '?u=alpha#k=' + Ah.key)
const vws = view.connect(), cws = ctl.connect(), hws = host.connect(); await sleep(150)
ok(view.state.open && ctl.state.open && host.state.open, 'a view-only page, a game host page and a control page all connect')
ok(broker.listeners('ev:' + room) === 4 && broker.listeners('room:alpha', false) === 0, 'they are in the private room, not the old public one')

// ---------- real events ----------
await bridgeSays('ev', { type: 'chat', user: { handle: 'fan' }, text: 'hi' }); await sleep(30)
const chat = view.got.find(m => m.type === 'chat')
ok(chat && chat.sim === undefined && ctl.got.some(m => m.type === 'chat'), 'a real TikTok event from the linked computer reaches every page, not marked as a test')

// ---------- commands ----------
cws.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'start' } })); await sleep(30)
ok(view.got.some(m => m.type === 'hangon' && m.cmd === 'start' && m.sim === true), 'a command from the control page reaches the overlay')
const before = broker.log.length
vws.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'reset' } })); await sleep(30)
ok(broker.log.length === before && !ctl.got.some(m => m.cmd === 'reset'), 'an overlay link cannot send commands (nothing even leaves the page)')
// ---------- state and winners: only pages that run the game may report (QA-029) ----------
const logN = broker.log.length
vws.send(JSON.stringify({ type: 'sim', event: { type: 'hangonstate', round: 99 } })); vws.send(JSON.stringify({ type: 'sim', event: { type: 'llwin', name: 'Fake Winner', game: 'hangon' } })); await sleep(30)
ok(broker.log.length === logN && !ctl.got.some(m => m.round === 99 || m.type === 'llwin'), 'a view-only link cannot publish game state or winners (nothing leaves the page)')
hws.send(JSON.stringify({ type: 'sim', event: { type: 'hangonstate', round: 3 } })); hws.send(JSON.stringify({ type: 'sim', event: { type: 'llwin', name: 'Real Winner', game: 'hangon', avatar: 'javascript:alert(1)', what: 'w'.repeat(500), extra: { admin: true } } })); await sleep(30)
const win = ctl.got.find(m => m.type === 'llwin')
ok(ctl.got.some(m => m.type === 'hangonstate' && m.round === 3) && win && win.name === 'Real Winner', 'a game host link (view + report) reports state and winners to the control page')
ok(win && win.avatar === '' && win.what.length === 80 && !('extra' in win) && Object.keys(win).sort().join() === 'avatar,game,name,sim,time,type,what', 'a winner report has a fixed shape: unknown fields, unsafe links and oversized text are removed')
hws.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'host-cmd' } })); await sleep(30)
ok(!view.got.some(m => m.cmd === 'host-cmd'), 'a game host link still cannot send commands')
vws.send(JSON.stringify({ type: 'sim', event: { type: 'hangonhello', secret: 'x', cmd: 'start' } })); await sleep(30)
const hello = ctl.got.find(m => m.type === 'hangonhello')
ok(hello && Object.keys(hello).sort().join() === 'sim,time,type', 'a view-only link may ask "who is there?": only the question itself arrives, whatever else was attached is gone')

// ---------- nobody but the linked computer can make a TikTok event look real ----------
cws.send(JSON.stringify({ type: 'sim', event: { type: 'gift', coins: 99999, user: { handle: 'whale' } } })); await sleep(30)
const fake = view.got.filter(m => m.type === 'gift')
ok(fake.length === 1 && fake[0].sim === true, 'a gift sent from a control page arrives marked as a test, never as a real gift')
const raw = async key => { const t = onClock(clock, await rpc('relay_token', { p_key: key })); const c = broker.client(); await c.realtime.setAuth(t.token); return { c, t } }
const join = (c, topic) => new Promise(r => { const ch = c.channel(topic, { config: { private: true, broadcast: { self: false } } }); ch.subscribe(st => r({ ch, st })) })
const evil = await raw(Ac.key), snd = view.core.sender()
const eEv = await join(evil.c, 'ev:' + room)
await eEv.ch.send({ type: 'broadcast', event: 'm', payload: view.core.stamp({ type: 'gift', coins: 5000 }, snd, clock.t) }); await sleep(30)
ok(eEv.st === 'SUBSCRIBED' && broker.refused.some(r => r.topic === 'ev:' + room) && view.got.filter(m => m.type === 'gift').length === 1, 'a control link writing straight to the event channel is refused by the server')
// a leaked overlay link, used with custom code: it can write only to the state channel, and pages never take commands from there
const leak = await raw(Av.key), lsnd = view.core.sender()
const lCmd = await join(leak.c, 'cmd:' + room), lSt = await join(leak.c, 'ask:' + room), lRes = await join(leak.c, 'res:' + room), nRef = broker.refused.length, nWin = ctl.got.filter(m => m.type === 'llwin').length
await lCmd.ch.send({ type: 'broadcast', event: 'm', payload: view.core.stamp({ type: 'hangon', cmd: 'wipe' }, lsnd, clock.t) })
await lSt.ch.send({ type: 'broadcast', event: 'm', payload: view.core.stamp({ type: 'hangon', cmd: 'wipe2' }, lsnd, clock.t) })
await lSt.ch.send({ type: 'broadcast', event: 'm', payload: view.core.stamp({ type: 'gift', coins: 1 }, lsnd, clock.t) })
await lSt.ch.send({ type: 'broadcast', event: 'm', payload: view.core.stamp({ type: 'llwin', name: 'Leak' }, lsnd, clock.t) }); await lSt.ch.send({ type: 'broadcast', event: 'm', payload: view.core.stamp({ type: 'hangonstate', round: 77 }, lsnd, clock.t) })
await lRes.ch.send({ type: 'broadcast', event: 'm', payload: view.core.stamp({ type: 'llwin', name: 'Leak2' }, lsnd, clock.t) }); await sleep(30)
ok(broker.refused.length === nRef + 2 && !view.got.some(m => /wipe/.test(m.cmd || '')) && view.got.filter(m => m.type === 'gift').length === 1 && ctl.got.filter(m => m.type === 'llwin').length === nWin && !ctl.got.some(m => m.round === 77), 'a leaked view-only link, used with custom code, changes nothing anyone sees: the server refuses its commands and its results, and pages accept only questions on the question channel (no commands, events, state or winners)')

// ---------- replays, duplicates, unstamped and old messages ----------
const cmdMsg = broker.log.filter(l => l.topic === 'cmd:' + room && l.payload.cmd === 'start')[0].payload
broker.inject('cmd:' + room, cmdMsg); broker.inject('cmd:' + room, cmdMsg); await sleep(20)
ok(view.got.filter(m => m.cmd === 'start').length === 1, 'the same command arriving again (duplicate or replay) is acted on once')
broker.inject('cmd:' + room, { type: 'hangon', cmd: 'nostamp' }); broker.inject('cmd:' + room, { ...cmdMsg, _n: 9999, _t: clock.t - 130000, cmd: 'old' }); await sleep(20)
ok(!view.got.some(m => m.cmd === 'nostamp' || m.cmd === 'old'), 'a message without a sender stamp, or older than two minutes, is dropped')
await clock.advance(125000); broker.inject('cmd:' + room, { ...cmdMsg, _s: 'someone-new' }); await sleep(20)
ok(view.got.filter(m => m.cmd === 'start').length === 1, 'a captured command replayed later under another sender id is too old to count')

// ---------- sender restart and reconnect ----------
const ctl2 = page(site + 'control.html?u=alpha#k=' + Ac.key), c2 = ctl2.connect(); await sleep(120)
c2.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'again' } })); await sleep(30)
ok(view.got.filter(m => m.cmd === 'again').length === 1, 'a control page that was reloaded (new sender, counter back at 1) is heard')
c2.close(); const c3 = ctl2.connect(); await sleep(120)
c3.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'reconnected' } })); await sleep(30)
ok(view.got.filter(m => m.cmd === 'reconnected').length === 1 && ctl2.state.closes === 1, 'a control page that reconnects is heard')

// ---------- cross-account ----------
const other = page(site + 'control.html?u=bravo#k=' + Bc.key), ows = other.connect(); await sleep(120)
const nA = view.got.length; ows.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'from-b' } })); await sleep(30)
const bRaw = await raw(Bc.key), bJoin = await join(bRaw.c, 'cmd:' + room)
ok(other.state.open && view.got.length === nA && bJoin.st === 'CHANNEL_ERROR' && other.got.every(m => m.type !== 'chat'), 'another account\'s control page is in its own room: it cannot reach, join or hear account A')
const wrongU = page(site + '?u=alpha#k=' + Bc.key)
ok((await wrongU.access()).premium === false, 'account B\'s key on a link for @alpha unlocks nothing')

// ---------- renewal, and removal while connected ----------
const callsBefore = view.fetched.filter(f => f.url.includes('relay_token')).length
await clock.advance(200000); broker.tick(); await sleep(50)
ok(view.fetched.filter(f => f.url.includes('relay_token')).length > callsBefore && view.state.open && ctl.state.open, 'tokens are renewed before their 5 minutes are up and the pages stay connected')
await x.as(x.user, 'authenticated', A); await x.rpc(x.user, 'revoke_access_key', { p_id: Ac.id })
cws.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'still-valid-token' } })); await sleep(30)
const sentBeforeExpiry = view.got.some(m => m.cmd === 'still-valid-token')
await clock.advance(310000); broker.tick(); await sleep(80)
ok(ctl.state.open === false && ctl.state.closes >= 1, `a control link removed while connected is cut off within 5 minutes (it could still send during that time: ${sentBeforeExpiry})`)
const again = ctl.connect(); await sleep(150)
ok(ctl.state.open === false && again.readyState === 3, 'and it cannot come back')
ok(view.state.open === true, 'the account\'s other pages stay connected')
await bridgeSays('ev', { type: 'chat', text: 'after' }).catch(() => {})
// ---------- outages ----------
net.down = true
const off = page(site + '?u=alpha#k=' + Av.key), offWs = off.connect(); await sleep(80)
ok(off.state.closes === 1 && offWs.readyState === 3, 'cloud unreachable: the page gets a normal "closed" and will retry, nothing throws')
const local = page(site + '?u=alpha&relay=local'); local.connect()
ok(local.sockets.length === 1 && local.sockets[0].url === 'ws://localhost:8787' && local.fetched.length === 0, 'a page on the streaming computer talks only to the local Bridge: a cloud outage cannot touch it')
await clock.advance(200000); broker.tick(); await sleep(50)
const stillOpen = view.state.open
net.down = false; await clock.advance(25000); await sleep(50)
ok(stillOpen && view.state.open, 'a renewal that fails for a moment is retried while the old token lasts')

// ---------- QA-011 as it is today, and why the old rooms must be closed ----------
const old = page(site + '?u=alpha'), ows2 = old.connect(); await sleep(60)
const stranger = broker.client(), sj = await new Promise(r => { const ch = stranger.channel('room:alpha', { config: { broadcast: { self: false } } }); ch.subscribe(st => r({ ch, st })) })
await sj.ch.send({ type: 'broadcast', event: 'm', payload: { type: 'gift', coins: 50000, user: { handle: 'nobody' } } }); await sleep(30)
ok(sj.st === 'SUBSCRIBED' && old.got.some(m => m.type === 'gift' && m.coins === 50000 && !m.sim), 'QA-011 reproduced on the old public room: a stranger with no key injects a gift and the overlay takes it as real')
broker.publicAllowed = false
const old2 = page(site + '?u=alpha'), o2 = old2.connect(); await sleep(60)
ok(old2.state.open === false && view.state.open === true, 'with public rooms switched off, the old room cannot be joined at all, and private rooms are unaffected')
broker.publicAllowed = true

// ---------- what a page may show (QA-012) ----------
let a = await view.access(); ok(a.via === 'key' && a.premium === true && a.handle === 'alpha', 'a private link shows its own account\'s Premium')
a = await page(site + '?u=alpha', { bridge: { ok: true, handle: 'alpha', premium: true, early: [] }, config: { legacyAccess: false } }).access()
ok(a.via === 'bridge' && a.premium === true, 'no key, on the streaming computer: the linked Bridge vouches for its own account')
a = await page(site + '?u=alpha', { bridge: { ok: true, handle: 'bravo', premium: true }, config: { legacyAccess: false } }).access()
ok(a.premium === false, 'a Bridge linked to another account vouches for nothing on @alpha')
a = await page(site + '?u=alpha', { config: { legacyAccess: false } }).access()
ok(a.premium === false && a.via === '', 'after the lockdown, typing a Premium streamer\'s @ into a link unlocks nothing')
a = await page(site + '?u=alpha').access(); ok(a.via === 'legacy' && a.premium === true, '(before the lockdown the old lookup still answers, so nothing breaks on the day the site is updated)')

// ---------- what a page remembers, for whom, and for how long (QA-028) ----------
{
  const P = await acct('cachey', 'premium'), Q = await acct('other.acct', 'free')
  const pk = await mk(P, ['view']), qk = await mk(Q, ['view']), store = {}, url = k => 'https://livelobbi.com/play/hangon/?u=cachey' + (k ? '#k=' + k : '')
  const load = (k, extra = {}) => page(url(k), { storage: store, config: { legacyAccess: false }, ...extra }).access()
  let a = await load(pk.key); const slots = Object.keys(store).filter(k => k.startsWith('llAcc:'))
  ok(a.premium === true && slots.length === 1 && !slots[0].includes('cachey') && !JSON.stringify(store).includes(pk.key), 'a confirmed answer is remembered under the link it came from, not under the @, and the key itself is not stored')
  net.down = true
  a = await load(pk.key); ok(a.premium === true && a.cached === true, 'LiveLobbi unreachable: the same link keeps its last confirmed answer')
  a = await load(qk.key); ok(a.premium === false, 'another link on the same browser and the same @ gets nothing from that memory')
  a = await load(''); ok(a.premium === false, 'and neither does a link with no key')
  const old = { ...store }; for (const k of slots) store[k] = JSON.stringify({ ...JSON.parse(store[k]), t: Date.now() - 13 * 3600000 })
  a = await load(pk.key); ok(a.premium === false, 'after 12 hours without confirmation the remembered answer is dropped')
  Object.assign(store, old); net.down = false
  await x.as(x.user, 'authenticated', P); await x.rpc(x.user, 'revoke_access_key', { p_id: pk.id })
  a = await load(pk.key); ok(a.premium === false && Object.keys(store).filter(k => k.startsWith('llAcc:k:')).length === 0, 'a removed link is refused on the next check and its memory is erased')
  net.down = true; a = await load(pk.key); net.down = false; ok(a.premium === false, 'so it cannot come back while offline')
  // what older versions kept: a day-long "yes" under the @ that survived failed checks
  store['llPrem_cachey'] = JSON.stringify({ ok: true, t: Date.now() }); store['llPremC_cachey'] = JSON.stringify({ ids: ['c_x_abc'], t: Date.now() })
  a = await load(''); ok(a.premium === false && !('llPrem_cachey' in store) && !('llPremC_cachey' in store), 'a "yes" kept under the @ by older versions is ignored and cleaned up')
  // a membership that ends while a page stays open
  const pk2 = await mk(P, ['view']), pg = page(url(pk2.key), { storage: store, config: { legacyAccess: false } }); let heard = 0; pg.ctx.dispatchEvent = () => { heard++ }; pg.ctx.Event = class { constructor(t) { this.type = t } }
  a = await pg.access(); await x.q(`update public.profiles set plan = 'free' where id = $1`, [P]); await clock.advance(31 * 60000); await sleep(60)
  if (process.env.LL_DEBUG) console.log('DBG', a.premium, JSON.stringify(await pg.access()).slice(0, 200), heard)
  ok(a.premium === true && (await pg.access()).premium === false && heard === 1, 'a page left open is re-checked every 30 minutes: a membership that ended is noticed without a reload')
  await x.q(`update public.profiles set plan = 'premium' where id = $1`, [P])
  // the Bridge on this computer
  let b = { ok: true, handle: 'cachey', premium: true, themes: [] }
  a = await load('', { bridge: () => b }); ok(a.premium === true && a.via === 'bridge', 'no key: the linked Bridge answers and that is remembered for this computer')
  b = null; a = await load('', { bridge: () => b }); ok(a.premium === true && a.cached === true, 'the Bridge is not running for a moment: remembered')
  b = { ok: false, offline: true }; a = await load('', { bridge: () => b }); ok(a.premium === true && a.cached === true, 'the Bridge cannot reach LiveLobbi: remembered')
  b = { ok: false }; a = await load('', { bridge: () => b }); ok(a.premium === false && !Object.keys(store).some(k => k.startsWith('llAcc:b:')), 'the Bridge says this computer is no longer linked: dropped at once')
  b = null; a = await load('', { bridge: () => b }); ok(a.premium === false, 'and it stays dropped')
}

// ---------- the key stays out of sight ----------
const everything = JSON.stringify(broker.log) + JSON.stringify(broker.refused) + [...view.fetched, ...ctl.fetched].map(f => f.url).join(' ')
ok(!everything.includes(Av.key) && !everything.includes(Ac.key) && !everything.includes('alpha:') && view.fetched.every(f => !f.url.includes('llk_')), 'the private key is never in a relayed message, a channel name or an address (only in the body of the two secure requests that need it)')
const { fail } = T.done(); await x.close(); process.exit(fail ? 1 : 0)
