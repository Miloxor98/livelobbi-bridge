// Opponent chat rooms (opp.mjs): opened only during a battle and only while LobbiView asks, at most three, never the
// creator's own room, closed after the battle, and their messages only ever go out as 'oppChat'. A fake connection class
// stands in for TikTok; nothing here reaches the internet.
import { tally } from './tally.mjs'
import { makeOpp, OPP_MAX, OPP_WANT_MS, OPP_GRACE_MS } from '../opp.mjs'
const T = tally('opp'), ok = T.ok
let t = 1000000; const timers = []
const setT = (f, ms) => { const h = { at: t + ms, f, on: true }; timers.push(h); return h }, clearT = h => { if (h) h.on = false }
const advance = ms => { t += ms; for (const h of timers) if (h.on && h.at <= t) { h.on = false; h.f() } }
const Ev = { CHAT: 'chat', STREAM_END: 'end', DISCONNECTED: 'dc', MEMBER: 'member', GIFT: 'gift', ROOM_USER: 'roomUser' }
const made = []
class Fake { constructor(handle, opts) { this.handle = handle; this.opts = opts; this.h = {}; this.gone = false; made.push(this) } on(e, f) { this.h[e] = f } connect() { return Promise.resolve({}) } disconnect() { this.gone = true } emit(e, d) { this.h[e] && this.h[e](d) } }
const out = []; let can = true
const O = makeOpp({ send: e => out.push(e), who: u => ({ id: String(u.userId), name: u.nickname }), Conn: Fake, Ev, can: () => can, now: () => t, setT, clearT })
const tick = () => new Promise(r => setTimeout(r, 0))
const hosts = [{ userId: '1', handle: 'me_host', name: 'Me', me: true }, { userId: '2', handle: 'zay', name: 'Zay' }]

O.battle(hosts); ok(made.length === 0, 'no room opens while LobbiView has not asked')
O.want(true); await tick()
ok(made.length === 1 && made[0].handle === 'zay', 'asking during a battle opens the opponent room, not the creator\'s own')
ok(made[0].opts.processInitialData === false, 'no backlog of old messages is read')
await tick(); ok(O.rooms()[0].state === 'live', 'the room reports live')
made[0].emit(Ev.CHAT, { user: { userId: '99', nickname: 'Fan' }, comment: '!sr my song', common: { msgId: 'm1' } })
const e = out.filter(x => x.type === 'oppChat')
ok(e.length === 1 && e[0].room.handle === 'zay' && e[0].text === '!sr my song' && e[0].user.name === 'Fan', 'their messages arrive as oppChat, labelled with the room')
ok(!out.some(x => x.type === 'chat'), 'never as chat (games, voices, moderation, stats and automations only hear chat)')
// Opponent View: walk-ins, gifts and viewer numbers from the same one connection, never as the creator's own events
made[0].emit(Ev.MEMBER, { user: { userId: '77', nickname: 'BigFan' } })
const j = out.filter(x => x.type === 'oppEv' && x.kind === 'join')
ok(j.length === 1 && j[0].user.name === 'BigFan' && j[0].room.handle === 'zay', 'their walk-ins arrive as oppEv join, labelled with the room')
made[0].emit(Ev.GIFT, { user: { userId: '78', nickname: 'Gifter' }, giftId: 5655, repeatCount: 3, repeatEnd: false, giftDetails: { giftType: 1, giftName: 'Rose', diamondCount: 1 } })
ok(!out.some(x => x.kind === 'gift'), 'a gift streak still running is not counted yet')
made[0].emit(Ev.GIFT, { user: { userId: '78', nickname: 'Gifter' }, giftId: 5655, repeatCount: 5, repeatEnd: true, giftDetails: { giftType: 1, giftName: 'Rose', diamondCount: 1 } })
let g = out.filter(x => x.type === 'oppEv' && x.kind === 'gift')
ok(g.length === 1 && g[0].count === 5 && g[0].coins === 5 && g[0].gift === 'Rose', 'the streak counts once, at its end, with its coins')
// LV-G1: the connector's real shape (schema v3: gift.type, repeatEnd 0/1). A 10 Corn combo is one gift of 10, not ten
for (let i = 1; i <= 10; i++) made[0].emit(Ev.GIFT, { user: { userId: '81', nickname: 'Corny' }, giftId: '9101', repeatCount: i, repeatEnd: i === 10 ? 1 : 0, gift: { type: 1, name: 'Corn', diamondCount: 1 }, common: { msgId: String(5000 + i) } })
g = out.filter(x => x.type === 'oppEv' && x.kind === 'gift' && x.gift === 'Corn')
ok(g.length === 1 && g[0].count === 10 && g[0].coins === 10, 'an opponent 10 Corn combo in the real message shape counts once, 10 coins (got ' + g.length + ')')
out.splice(0, out.length, ...out.filter(x => !(x.kind === 'gift' && x.gift === 'Corn')))
made[0].emit(Ev.GIFT, { user: { userId: '79', nickname: 'X' }, toUserId: '1', giftId: 1, repeatCount: 1, giftDetails: { giftType: 0, giftName: 'Galaxy', diamondCount: 1000 } })
g = out.filter(x => x.type === 'oppEv' && x.kind === 'gift')
ok(g.length === 1, 'a gift in their room meant for another host (the creator) is not counted as theirs')
made[0].emit(Ev.ROOM_USER, { viewerCount: 812, totalUser: 2400, ranksList: [{ user: { userId: '80', nickname: 'Top1' }, coinCount: 900 }] })
const v = out.filter(x => x.type === 'oppEv' && x.kind === 'viewers')
ok(v.length === 1 && v[0].count === 812, 'their viewer count arrives as oppEv viewers (TikTok\'s number)')
ok(!out.some(x => ['join', 'gift', 'viewers', 'giftTap', 'like'].includes(x.type)), 'never as join, gift or viewers (nothing of the creator\'s own reacts)')
ok(made.length === 1, 'one connection per room serves every Opponent View panel')
// multi-host: up to three rooms
O.battle([...hosts, { userId: '3', handle: 'b', name: 'B' }, { userId: '4', handle: 'c', name: 'C' }, { userId: '5', handle: 'd', name: 'D' }])
await tick(); ok(O.rooms().length === OPP_MAX, 'at most ' + OPP_MAX + ' opponent rooms at once')
// the opponent changes: a host no longer in the battle is closed
O.battle([hosts[0], { userId: '6', handle: 'new_opp', name: 'New' }]); await tick()
ok(O.rooms().map(r => r.handle).join() === 'new_opp' && made.filter(c => !c.gone).length === 1, 'a new opponent replaces the old rooms')
// the battle ends: closed two minutes later
O.ended(); advance(OPP_GRACE_MS - 1000); ok(O.rooms().length === 1, 'the room stays a little after the battle ends')
advance(2000); ok(O.rooms().length === 0, 'and closes two minutes after')
// LobbiView closes (stops asking): rooms close at the next check
O.want(true); O.battle(hosts); await tick(); ok(O.rooms().length === 1, 'open again for the next battle')
advance(OPP_WANT_MS + 1000); O.tick(); ok(O.rooms().length === 0, 'when LobbiView stops asking, the rooms close')
// switched off by the creator
O.want(true); O.battle(hosts); await tick(); O.want(false); ok(O.rooms().length === 0 && !O.wanted(), 'turning opponent chat off closes everything at once')
// no LobbiView access: nothing opens
can = false; const n = made.length; O.want(true); O.battle(hosts); await tick(); ok(made.length === n, 'an account without LobbiView never opens a room')
// test runs: no connection at all
const made2 = made.length; const O2 = makeOpp({ send: () => {}, who: u => u, Conn: Fake, Ev, off: true, now: () => t, setT, clearT }); O2.want(true); O2.battle(hosts); await tick()
ok(made.length === made2 && O2.rooms()[0].state === 'off', 'with TikTok off (tests) no connection is made')
const { fail } = T.done(); process.exit(fail ? 1 : 0)
