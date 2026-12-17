// Recognition mapping: real TikTok-shaped messages (made with TikTok's own definitions) read into what LobbiView shows.
// What TikTok does not send must come out as nothing.
import './no-net.mjs'   // default deny: nothing here reaches anything but this computer
import { badgesOf, memberOf, barrageBannerOf, subNotifyOf, rankTextOf, textOf, fixResults } from '../recog.mjs'
import { tally } from './tally.mjs'
import * as K from './tk-payloads.mjs'
const T = tally('recog'), ok = T.ok
const who = u => ({ id: String(u.id), handle: u.displayId || '', name: u.nickname || '', ...badgesOf(u) })

// badges: from the badge list, and from the user's own fields when the list is short
let b = badgesOf(K.user({ id: 1, gifter: 27, fan: 8, sub: true, mod: true, follow: 1 }))
ok(b.lvl === 27 && b.fan === 8 && b.sub === true && b.mod === true && b.fol === 1, 'all five recognitions are read from a full message')
b = badgesOf(K.user({ id: 2, gifter: 33, fan: 5, sub: true, mod: true, bare: true }))
ok(b.lvl === 33 && b.fan === 5 && b.sub === true && b.mod === true, 'the same, read from the user\'s own fields when the badge list is empty')
b = badgesOf(K.user({ id: 3 }))
ok(Object.keys(b).length === 0, 'a viewer with nothing yields nothing (no zero levels, no fake badges)')
b = badgesOf(K.user({ id: 4, extra: [{ scene: 6, text: 'Top 3 this hour' }, { scene: 13, icon: 'https://p16.example.com/c.png' }, { scene: 14, text: 'x' }] }))
ok(b.bx.length === 2 && b.bx[0].t === 'Top 3 this hour' && b.bx[1].i === 'https://p16.example.com/c.png', 'other TikTok badges are kept with TikTok\'s own words or picture (two at most)')
b = badgesOf(K.user({ id: 5, extra: [{ scene: 5, icon: 'http://insecure.example/x.png' }] }))
ok(!b.bx, 'a picture that is not https is dropped')
ok(badgesOf({ badges: [{ badgeSceneType: 8, level: 12 }] }).lvl === 12, 'the older field names still read')

// a join
let m = memberOf(K.member(K.user({ id: 10, nick: 'Nova', gifter: 18 })), who)
ok(m.type === 'join' && m.act === 'joined' && m.user.lvl === 18 && !('rankNo' in m) && !('note' in m), 'a plain join: who, the join, their level, nothing extra')
m = memberOf(K.member(K.user({ id: 11, nick: 'Top' }), { isTopUser: true, topUserNo: 4 }), who)
ok(m.rankNo === 4, 'TikTok\'s ranked-viewer flag and number are passed on')
m = memberOf(K.member(K.user({ id: 12 }), { isTopUser: false, topUserNo: 4 }), who)
ok(!('rankNo' in m), 'a number without the flag is not a ranking')
m = memberOf(K.member(K.user({ id: 13 }), { action: 3 }), who)
ok(m.act === 'subscribed', 'a subscription join says so')
m = memberOf(K.member(K.user({ id: 14 }), { action: 0 }), who)
ok(!m.act, 'an unknown action says nothing')
m = memberOf(K.member(K.user({ id: 15 }), { anchorDisplayText: K.text('{0:user} came in', [{ type: 11, userValue: { user: K.user({ id: 15, nick: 'Zed' }) } }]) }), who)
ok(m.note === 'Zed came in', 'TikTok\'s own join words are kept, with the name filled in')

// entrance banners
const me = K.user({ id: 20, nick: 'Halo', gifter: 30 })
let n = barrageBannerOf(K.barrage(9, me, { userGradeParam: K.gradeParam(me, 30) }), who)
ok(n.type === 'banner' && n.kind === 'gradeEnter' && n.level === 30 && n.user.name === 'Halo', 'a gifter-level entrance banner (barrage 9) carries the level and the viewer')
n = barrageBannerOf(K.barrage(11, null, { fansLevelParam: K.fansParam(K.user({ id: 21, nick: 'Fanny', fan: 9 }), 9) }), who)
ok(n.kind === 'fanEnter' && n.level === 9 && n.user.name === 'Fanny', 'a fan club entrance banner (barrage 11) takes its viewer from its parameters')
n = barrageBannerOf(K.barrage(15, K.user({ id: 22 })), who)
ok(n.kind === 'enigmaEnter' && !('level' in n), 'an enigma entrance (barrage 15) has no level unless sent')
n = barrageBannerOf(K.barrage(7, K.user({ id: 23, nick: 'G' }), { subscribeGiftParam: K.mk(K.P.BarrageTypeSubscribeGiftParam, { giftSubCount: '5' }) }), who)
ok(n.kind === 'subGift' && n.count === 5, 'gifted subscriptions carry their count')
ok(barrageBannerOf(K.barrage(3, K.user({ id: 24 })), who) === null && barrageBannerOf(K.barrage(8, K.user({ id: 24 })), who) === null, 'normal barrage and level-ups are not banners here')
ok(barrageBannerOf(K.barrage(9, null), who) === null, 'a banner with no viewer is dropped')

// subscriptions and rank notices
let s = subNotifyOf(K.subNotify(K.user({ id: 30, nick: 'Sub' }), { subMonth: '3' }), who)
ok(s.kind === 'sub' && s.months === 3 && s.user.name === 'Sub', 'a new subscription: who and how many months')
ok(subNotifyOf(K.subNotify(K.user({ id: 31 }), { messageType: 1 }), who) === null, 'a reminder is not a new subscriber')
let r = rankTextOf(K.rankText({ content: K.text('You are now number 1 this hour') }))
ok(r.kind === 'rank' && r.text === 'You are now number 1 this hour', 'a rank notice keeps TikTok\'s words')
ok(rankTextOf(K.rankText({})) === null, 'a rank message with no words says nothing')
ok(textOf(K.text('<b>x</b>\u0007 hi')) === 'x hi'.replace('x', '<b>x</b>').replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim(), 'text from TikTok is cleaned (no markup or control characters)')
// battle results: an impossible one-on-one (both "win", which is also what an empty field reads as) is decided by the scores
const R2 = (ra, sa, rb, sb) => fixResults([{ userId: 'a', result: ra, score: sa }, { userId: 'b', result: rb, score: sb }]).map(r => r.result).join()
ok(R2('win', 100, 'win', 300) === 'lose,win', 'two "wins" in a one-on-one: the higher score wins')
ok(R2('lose', 500, 'lose', 300) === 'win,lose', 'two "losses": the scores decide too')
ok(R2('win', 200, 'win', 200) === 'draw,draw', 'two "wins" with equal scores: a draw')
ok(R2('win', 100, 'lose', 300) === 'win,lose', 'a real win and loss from TikTok is kept even when the scores disagree')
ok(R2('draw', 100, 'draw', 100) === 'draw,draw', 'a real draw is kept')
ok(fixResults([{ result: 'win', score: 1 }, { result: 'win', score: 2 }, { result: 'lose', score: 0 }]).map(r => r.result).join() === 'win,win,lose', 'team battles (more than two) are left as TikTok sent them')
T.done(); process.exit(T.fail ? 1 : 0)
