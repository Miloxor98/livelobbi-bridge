// Likes from TikTok's message to the pages: the ledger (repeats, late totals, unnamed taps, what share TikTok named) and the
// cloud relay's bundles (every viewer kept or summed, never handed to someone else; a relay outage holds them).
// Volumes 100, 500, 1,000 and 10,000 taps, many viewers at once, TikTok skipping part of the messages as it does in busy rooms.
import { makeLikeLedger, makeLikeBundler } from '../likes.mjs'
import { tally } from './tally.mjs'
const T = tally('likes'), ok = T.ok
const who = u => ({ id: String(u?.userId ?? ''), handle: u?.uniqueId || '', name: u?.nickname || '' })
const user = i => ({ userId: String(7000000 + i), uniqueId: 'viewer' + i, nickname: 'Viewer ' + i })
let msgN = 0
// one viewer's group of taps as TikTok's v3 message carries it
const v3 = (i, count, total, extra = {}) => ({ common: { msgId: String(++msgN) }, count, total: String(total), user: user(i), roomMessageHeatLevel: '2', ...extra })
// a seeded random so a run is the same every time
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }

// ---------- field mapping ----------
{ const L = makeLikeLedger(), a = L.take(v3(1, 15, 1015), who), b = L.take({ likeCount: 3, totalLikeCount: 1018, user: user(2) }, who)
  ok(a.count === 15 && a.total === 1015 && a.user.id === '7000001', 'v3 message: count, total and the viewer are read')
  ok(b.count === 3 && b.total === 1018, 'older field names (likeCount, totalLikeCount) are still read')
  const r = L.report(); ok(r.fields.count === 1 && r.fields.likeCount === 1 && r.fields.userId === 2 && r.fields.total === 1, 'the diagnostic shows which fields TikTok sent (names only)') }

// ---------- repeats, late totals, unnamed taps ----------
{ const L = makeLikeLedger(), m = v3(1, 5, 105)
  ok(!!L.take(m, who) && L.take(m, who) === null && L.report().repeatsDropped === 1, 'the same message (same id) twice counts once')
  const late = L.take(v3(2, 4, 90), who)
  ok(late.total === 105 && L.report().lateTotals === 1, 'an older message arriving late does not move the room total back (105, not 90)')
  const anon = L.take({ common: { msgId: 'x9' }, count: 6, total: '120' }, who)
  ok(anon.user.id === '' && L.report().unnamedTaps === 6 && L.report().namedTaps === 9, 'a message with no viewer is counted as unnamed, never given to anyone')
  const noTot = L.take({ common: { msgId: 'x10' }, count: 2, user: user(3) }, who)
  ok(noTot.total === 122 && L.report().messagesWithoutTotal === 1, 'a message without a room total adds its own taps to the last total') }

// ---------- volumes: TikTok names only part of a busy room ----------
for (const [taps, viewers, share] of [[100, 5, 1], [500, 20, 0.8], [1000, 60, 0.5], [10000, 400, 0.3]]) {
  const L = makeLikeLedger(); let total = 50000, sent = 0, delivered = 0, lastSeen = 0
  while (sent < taps) {
    const i = Math.floor(rnd() * viewers), n = Math.min(taps - sent, 1 + Math.floor(rnd() * 15)); sent += n; total += n
    if (rnd() < share || sent >= taps) { L.take(v3(i, n, total), who); delivered += n; lastSeen = total }   // (the last group always arrives, so the room total can be checked exactly)   // TikTok sends this group, or folds it away
  }
  const r = L.report()
  ok(r.namedTaps === delivered && r.roomTotal === total, `${taps} taps from ${viewers} viewers: every tap TikTok named is counted (${r.namedTaps}) and the room total is exact (${total})`)
  ok(r.roomGain <= taps && r.roomGain >= delivered && r.namedShare === +(delivered / r.roomGain).toFixed(3), `${taps} taps: the diagnostic shows the share TikTok named (${Math.round(r.namedShare * 100)}%)`)
}

// ---------- the cloud relay's bundles ----------
const clock = { t: 0, q: [] }, timers = { set: (f, ms) => { const h = { at: clock.t + ms, f }; clock.q.push(h); return h }, clear: h => { clock.q = clock.q.filter(x => x !== h) } }
const tick = ms => { clock.t += ms; for (;;) { const due = clock.q.filter(h => h.at <= clock.t).sort((a, b) => a.at - b.at)[0]; if (!due) break; clock.q = clock.q.filter(h => h !== due); due.f() } }
for (const [taps, viewers] of [[100, 5], [500, 50], [1000, 300], [10000, 1500]]) {
  const out = []; let up = true
  const B = makeLikeBundler({ emit: b => out.push(b), ready: () => up, now: () => clock.t, timers })
  let sent = 0, last = 0, k = 0; const seen = new Set()
  while (sent < taps) { const i = k++ % viewers; seen.add(i); const n = Math.min(taps - sent, 1 + (k % 15)); sent += n; last += n; B.add({ type: 'like', user: { id: 'v' + i, name: 'V' + i }, count: n, total: 90000 + last }) }
  tick(2000)
  const by = out.flatMap(b => b.by), named = by.reduce((a, x) => a + x.count, 0), sum = out.reduce((a, b) => a + b.count, 0), b = out[0]
  ok(sum === taps && named === taps && out.every(b => b.total === 90000 + last && !b.others) && out.every(b => JSON.stringify(b).length < 60000), `${taps} taps from ${viewers} viewers: ${out.length} part(s) under the relay limit, every tap named to its viewer (${named}), the newest room total`)
  ok(by.length === seen.size && new Set(by.map(x => x.id)).size === seen.size, `${taps} taps, ${seen.size} viewers tapping: every viewer is listed exactly once, none summed away`)
  ok(by.every(x => x.m.reduce((a, p) => a + p[1], 0) === x.count) && out.every(b => typeof b.t0 === 'number' && typeof b.sent === 'number'), `${taps} taps: each viewer carries their message times, adding up to their taps, and the bundle its start and send time`)
  ok(by.every((x, i, a) => i === 0 || a[i - 1].count >= x.count), `${taps} taps: viewers with the most taps come first`)
}
{ const out = []; let up = false
  const B = makeLikeBundler({ emit: b => out.push(b), ready: () => up, now: () => clock.t, timers })
  B.add({ type: 'like', user: { id: 'a' }, count: 10, total: 10 }); tick(2000); B.add({ type: 'like', user: { id: 'b' }, count: 5, total: 15 }); tick(6000)
  ok(out.length === 0 && B.pending() === 15, 'while the relay is down, likes wait instead of being lost')
  up = true; tick(2000)
  ok(out.length === 1 && out[0].count === 15 && out[0].by.length === 2, 'when it is back they go out in one bundle')
  up = false; B.add({ type: 'like', user: { id: 'c' }, count: 3, total: 18 }); tick(40000)
  ok(B.pending() === 0 && out.length === 1, 'an outage longer than 30 seconds lets the held likes go (the room total still has them)')
  up = true; B.add({ type: 'like', user: {}, count: 4, total: 22 }); tick(2000)
  ok(out.length === 2 && out[1].others && out[1].others.count === 4 && out[1].by.length === 0, 'taps with no viewer name travel as unnamed others') }

// a big room: 900 viewers with long names and pictures all go through the relay by name, in parts under its 60,000 limit
{ const out = []; const B = makeLikeBundler({ emit: b => out.push(b), now: () => clock.t, timers }); let taps = 0, total = 70000
  for (let i = 0; i < 900; i++) { const n = 1 + (i % 15); taps += n; total += n
    B.add({ type: 'like', user: { id: String(7000000000000000000n + BigInt(i)), handle: 'a.really.long.handle_' + i, name: 'A Very Long Display Name Number ' + i + ' xxxxxxxxxxxxxxxxxxxx', avatar: 'https://p16-sign-va.tiktokcdn.com/' + 'x'.repeat(220) }, count: n, total }) }
  tick(2000)
  const big = Math.max(...out.map(b => JSON.stringify(b).length)), sum = out.reduce((a, b) => a + b.count, 0), listed = out.reduce((a, b) => a + b.by.length, 0)
  ok(out.length > 1 && big < 60000, `a 900-viewer bundle goes out in ${out.length} parts, the largest ${big} characters (relay limit 60,000)`)
  ok(sum === taps && listed === 900 && !out.some(b => b.others) && out.every(b => b.total === total), 'the parts add up to every tap and list all 900 viewers by name, none summed as others, each part with the room total')
  ok(out.every(b => b.by.every(v => !('avatar' in v))), 'bundle entries carry id, @ and name only (no pictures)') }

// past the 5,000 cap, taps are summed as unnamed others (never handed to anyone); zero and negative counts add nothing
{ const out = []; const B = makeLikeBundler({ emit: b => out.push(b), now: () => clock.t, timers, maxBy: 3 })
  for (let i = 0; i < 5; i++) B.add({ type: 'like', user: { id: 'c' + i, name: 'C' + i }, count: 10 - i, total: 100 + i })
  B.add({ type: 'like', user: { id: 'z', name: 'Zero' }, count: 0, total: 200 }); B.add({ type: 'like', user: { id: 'n', name: 'Neg' }, count: -40, total: 201 })
  tick(2000); const by = out.flatMap(b => b.by)
  ok(by.length === 3 && out[out.length - 1].others.viewers === 2 && out[out.length - 1].others.count === 13 && !by.some(x => x.id === 'z' || x.id === 'n') && out[0].total === 201, 'over the cap: the busiest are named, the rest are unnamed others; zero and negative counts list no one but keep the room total') }
// an empty part names no one: a bundle of only unnamed taps has an empty user and an empty list
{ const out = []; const B = makeLikeBundler({ emit: b => out.push(b), now: () => clock.t, timers })
  B.add({ type: 'like', user: {}, count: 9, total: 50 }); tick(2000)
  ok(out.length === 1 && out[0].by.length === 0 && !out[0].user.id && !out[0].user.handle && out[0].others.count === 9, 'only unnamed taps: empty list, no user named, taps as others') }

T.done(); process.exit(T.fail ? 1 : 0)
