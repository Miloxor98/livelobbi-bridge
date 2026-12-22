// Gift combos (LV-G1): the Bridge's own GIFT handler from core.mjs, fed with TikTok-shaped messages (schema v3, the shape
// the connector really hands over). A 30 Corn combo must be one gift of 30, never 30 gifts adding up to 1+2+...+30.
// GIFT_OLD=<git revision> runs the same checks against the handler of that revision (proof the checks catch the old code).
import fs from 'fs'
import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'
import path from 'path'
import { tally } from './tally.mjs'
import { user, giftMsg } from './tk-payloads.mjs'
import { badgesOf } from '../recog.mjs'
import { makeActions } from '../actions.mjs'
import { makeFlow } from '../flow.mjs'
const T = tally('gift-combos'), ok = T.ok
const DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const OLD = process.env.GIFT_OLD || ''
const src = OLD ? execFileSync('git', ['show', OLD + ':core.mjs'], { cwd: DIR, encoding: 'utf8' }) : fs.readFileSync(path.join(DIR, 'core.mjs'), 'utf8')
// the handler's body, exactly as core.mjs has it
const start = src.indexOf('on(WebcastEvent.GIFT, d => {'), stop = src.indexOf('\n  })', start)
const body = src.slice(src.indexOf('{', start) + 1, stop)
let makeGiftCombos = null; try { ({ makeGiftCombos } = await import('../gifts.mjs')) } catch {}

// a clock and timers the test moves by hand
let t = 1000; const q = []; let tid = 0
const later = (fn, ms) => { const h = ++tid; q.push({ h, at: t + ms, fn }); return h }
const clear = h => { const i = q.findIndex(x => x.h === h); if (i >= 0) q.splice(i, 1) }
const advance = ms => { const end = t + ms; for (;;) { q.sort((a, b) => a.at - b.at); const n = q[0]; if (!n || n.at > end) break; q.shift(); t = Math.max(t, n.at); n.fn() } t = end }

function rig({ opp = false } = {}) {
  const out = []
  const send = ev => out.push(ev)
  const who = u => ({ id: String(u.userId ?? u.id ?? u.uniqueId ?? ''), handle: u.displayId || u.uniqueId || '', name: u.nickname || '', ...badgesOf(u) })
  const COMBOS = makeGiftCombos ? makeGiftCombos({ send, now: () => t, later, clear }) : null
  const fn = new Function('who', 'send', 'isOpponentGift', 'meId', 'anchorsSeen', 'giftIds', 'GIFTS', 'COMBOS', 'return d => {' + body + '}')
  const h = fn(who, send, () => opp, '', {}, new Set(), [], COMBOS)
  return { h, out, gifts: type => out.filter(e => e.type === (type || 'gift')), taps: () => out.filter(e => e.type === 'giftTap') }
}
const matt = user({ id: 7001, nick: 'Matt', gifter: 12 }), ann = user({ id: 7002, nick: 'Ann' })
const corn = { name: 'Corn', id: 9101, coins: 1 }

// 1. a 30 Corn combo with TikTok's end mark: one gift of 30, 30 coins
let R = rig()
for (let i = 1; i <= 30; i++) { R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 30, groupId: '55501' })); advance(300) }
ok(R.gifts().length === 1, '30 Corn with an end mark is one gift (got ' + R.gifts().length + ')')
ok(R.gifts()[0]?.count === 30 && R.gifts()[0]?.coins === 30, '30 Corn counts 30 gifts and 30 coins (got ' + R.gifts().reduce((a, g) => a + g.coins, 0) + ' coins)')
ok(R.taps().length === 29 && R.taps()[28]?.count === 29, 'each step before the end is a live tap with the running count')
ok(R.taps().every(x => x.combo && x.combo === R.gifts()[0]?.combo), 'the taps and the final gift carry the same combo id, so a page draws one row')

// 2. the same combo where TikTok never sends the end mark and the gift type is missing: one gift once it goes quiet
R = rig()
for (let i = 1; i <= 30; i++) { R.h(giftMsg(matt, { ...corn, type: 0, repeat: i })); advance(250) }
ok(R.gifts().length === 0, 'with no end mark nothing is final while the combo runs')
advance(3500)
ok(R.gifts().length === 1 && R.gifts()[0].count === 30 && R.gifts()[0].coins === 30, 'with no end mark and no gift type, the combo ends 3 seconds after its last step as one gift of 30')

// 3. repeats: the same message twice (same id), and the same step again under a new id
R = rig()
for (let i = 1; i <= 10; i++) { const m = giftMsg(matt, { ...corn, repeat: i, end: i === 10, msgId: String(900 + i) }); if (i === 4) R.h(giftMsg(matt, { ...corn, repeat: 3, msgId: '8883' })); R.h(m); R.h(m) }
ok(R.gifts().length === 1 && R.gifts()[0].count === 10, 'repeated messages and a repeated step never add to a combo')
// 4. a reconnection replays the last messages of a combo that already ended: nothing new
const replay = []; for (let i = 6; i <= 10; i++) replay.push(giftMsg(matt, { ...corn, repeat: i, end: i === 10, msgId: String(900 + i) }))
replay.forEach(m => R.h(m))
ok(R.gifts().length === 1, 'a reconnection replay of a finished combo (same message ids) counts nothing again')
R = rig()
for (let i = 1; i <= 5; i++) R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 5, groupId: '777' }))
for (let i = 3; i <= 5; i++) R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 5, groupId: '777' }))
ok(R.gifts().length === 1 && R.gifts()[0].count === 5, 'a replay under new message ids is still caught by the combo number')

// 5. two combos one after the other, and two viewers at once
R = rig()
for (let i = 1; i <= 5; i++) R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 5 }))
for (let i = 1; i <= 3; i++) R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 3 }))
ok(R.gifts().map(g => g.count).join() === '5,3', 'two combos in a row are two gifts, 5 then 3')
R = rig()
for (let i = 1; i <= 4; i++) { R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 4 })); R.h(giftMsg(ann, { ...corn, repeat: i, end: i === 4 })) }
ok(R.gifts().length === 2 && R.gifts().every(g => g.count === 4), 'two viewers sending the same gift at once are kept apart')

// 6. a gift that is never a combo (a Lion, sent once) is counted at once
R = rig()
R.h(giftMsg(ann, { name: 'Lion', id: 6369, coins: 29999, type: 2 }))
ok(R.gifts().length === 1 && R.gifts()[0].coins === 29999 && R.taps().length === 0, 'a single big gift is one gift straight away')

// 7. a step arriving out of order is not counted again
R = rig()
for (const i of [1, 2, 5, 4, 6]) R.h(giftMsg(matt, { ...corn, repeat: i }))
R.h(giftMsg(matt, { ...corn, repeat: 6, end: true }))
ok(R.gifts().length === 1 && R.gifts()[0].count === 6, 'an older step arriving late changes nothing; the end mark on the same count closes it')

// 8. a combo that went quiet and then goes on: only the new part is added, so the total stays exact
R = rig()
for (let i = 1; i <= 5; i++) R.h(giftMsg(matt, { ...corn, type: 0, repeat: i }))
advance(3500)
for (let i = 6; i <= 8; i++) R.h(giftMsg(matt, { ...corn, type: 0, repeat: i, end: i === 8 }))
ok(R.gifts().reduce((a, g) => a + g.count, 0) === 8, 'a combo that paused longer than 3 seconds still adds up to exactly 8')

// 9. a battle gift for the other host: no taps, one gift for the other side
R = rig({ opp: true })
for (let i = 1; i <= 10; i++) R.h(giftMsg(matt, { ...corn, type: 0, repeat: i, end: i === 10 }))
ok(R.gifts('oppGift').length === 1 && R.gifts('oppGift')[0].count === 10 && R.taps().length === 0 && R.gifts().length === 0, 'an opponent combo is one oppGift and never shows as ours')

// 10. LobbiFlow gets one gift per combo: a rule for every Corn runs once for a 30 Corn combo
R = rig()
const A = makeActions({ send: () => {}, now: () => t }); let ran = 0
A.register('x.go', { name: 'go', cooldown: 0 }, () => { ran++ })
const F = makeFlow({ actions: A, now: () => t, later, clear, can: () => true, save: () => {}, load: () => null })
F.set({ id: 'corn', trigger: { type: 'gift', gift: 'Corn' }, cooldown: 0, steps: [{ action: 'x.go' }] })
for (let i = 1; i <= 30; i++) R.h(giftMsg(matt, { ...corn, type: 0, repeat: i, end: i === 30 }))
R.out.forEach((ev, i) => F.tap({ ...ev, eid: 'e' + i }))
advance(5000)
ok(ran === 1, 'a LobbiFlow gift rule runs once for one 30 Corn combo (ran ' + ran + ')')

// 11. TikTok's "combo finished" message arriving late (after a dropped connection), with no combo number: not counted twice
R = rig()
for (let i = 1; i <= 7; i++) R.h(giftMsg(matt, { ...corn, repeat: i }))
advance(4000)
R.h(giftMsg(matt, { ...corn, repeat: 7, end: true }))
ok(R.gifts().reduce((a, g) => a + g.count, 0) === 7, 'a late end mark after a quiet combo adds nothing (got ' + R.gifts().reduce((a, g) => a + g.count, 0) + ')')
// ... but a new combo of the same gift right after still counts
for (let i = 1; i <= 2; i++) R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 2 }))
ok(R.gifts().reduce((a, g) => a + g.count, 0) === 9, 'a new combo straight after a quiet one still counts')

// 12. a numbered combo replayed long after it ended (a slow reconnection): still counted once
R = rig()
for (let i = 1; i <= 5; i++) R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 5, groupId: '888' }))
advance(45000)
for (let i = 4; i <= 5; i++) R.h(giftMsg(matt, { ...corn, repeat: i, end: i === 5, groupId: '888' }))
ok(R.gifts().reduce((a, g) => a + g.count, 0) === 5, 'a numbered combo replayed 45 seconds later is not counted again (got ' + R.gifts().reduce((a, g) => a + g.count, 0) + ')')

const r = T.done(); process.exit(r.fail ? 1 : 0)
