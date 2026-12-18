// Badge entrances (LV-E1): a badged viewer walking in must reach LobbiView with their badge. TikTok-shaped member and
// banner messages (schema v3, tk-payloads.mjs) go through the Bridge's own path: recog.mjs (who and badges), then the join
// repeat filter in lvsync.mjs. Real captured data is not available yet: the shapes are TikTok's own message definitions.
import { tally } from './tally.mjs'
import { user, member, barrage, gradeParam, P, mk } from './tk-payloads.mjs'
import { badgesOf, memberOf, barrageBannerOf } from '../recog.mjs'
import { makeCatchup } from '../lvsync.mjs'
const T = tally('entrances'), ok = T.ok
let t = 1000
const who = u => ({ id: String(u.userId ?? u.id ?? u.uniqueId ?? ''), handle: u.displayId || u.uniqueId || '', name: u.nickname || '', ...badgesOf(u) })
const C = makeCatchup({ now: () => t })
const pass = d => { const ev = memberOf(d, who); return C.fresh(ev) ? ev : null }

// 1. a level 25 gifter walking in: the join carries the level
let ev = pass(member(user({ id: 8001, nick: 'Big', gifter: 25 })))
ok(ev && ev.user.lvl === 25, 'a level 25 gifter\'s join reaches the page with level 25')

// 2. TikTok sends a short join first (no badges) and the full one a moment later: the full one must not be dropped
const short = mk(P.User, { id: '8002', nickname: 'Fan', displayId: 'fan' })
ev = pass(member(short)); ok(ev && !ev.user.lvl, 'a short join with no badges goes through')
t += 1500
ev = pass(member(user({ id: 8002, nick: 'Fan', gifter: 30, fan: 12 })))
ok(ev && ev.user.lvl === 30 && ev.user.fan === 12, 'the same viewer\'s full join 1.5 s later, with level 30 and fan club 12, is not dropped as a repeat')
t += 1000
ok(pass(member(user({ id: 8002, nick: 'Fan', gifter: 30, fan: 12 }))) === null, 'an exact repeat of it is still dropped')

// 3. joined, then subscribed a few seconds later (the member message says subscribed): the subscription is not dropped
t += 1000
ok(!!pass(member(user({ id: 8003, nick: 'Sub', gifter: 5 }))), 'a join')
t += 4000
ev = pass(member(user({ id: 8003, nick: 'Sub', gifter: 5, sub: true }), { action: 3 }))
ok(ev && ev.act === 'subscribed', 'the same viewer subscribing 4 s later is not dropped as a repeat join')

// 4. the gifter badge with its level only in the badge's own text (no level field, no payGrade): the level is read
const onlyStr = mk(P.User, { id: '8004', nickname: 'Str', badgeList: [Object.assign(P.BadgeStruct.decode(new Uint8Array()), { sceneType: 8, combine: mk(P.CombineBadgeStruct, { str: '27' }) })] })
ev = pass(member(onlyStr))
ok(ev && ev.user.lvl === 27, 'a gifter badge whose level is only in its text still gives level 27 (got ' + (ev && ev.user.lvl) + ')')
ok(badgesOf(mk(P.User, { id: '1', badgeList: [Object.assign(P.BadgeStruct.decode(new Uint8Array()), { sceneType: 8, combine: mk(P.CombineBadgeStruct, { str: 'Top' }) })] })).lvl === undefined, 'badge text that is not a number is never read as a level')

// 5. TikTok's entrance banner for the same arrival passes too (its own kind), carrying the level
t += 2000
const u6 = user({ id: 8005, nick: 'Grade', gifter: 40 })
ok(!!pass(member(u6)), 'join')
const b = barrageBannerOf(barrage(9, u6, { userGradeParam: gradeParam(u6, 40) }), who)
ok(b && b.kind === 'gradeEnter' && b.level === 40 && C.fresh(b), 'the gifter entrance banner right after the join is let through with level 40')

const r = T.done(); process.exit(r.fail ? 1 : 0)
