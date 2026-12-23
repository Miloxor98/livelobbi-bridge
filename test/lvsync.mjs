// LobbiView catch-up memory (lvsync.mjs): ids, repeats, what a late page gets, chunk sizes, new LIVE, pretend events.
import './no-net.mjs'   // default deny: nothing here reaches anything but this computer
import { makeCatchup, makeAnswers } from '../lvsync.mjs'
import { tally } from './tally.mjs'
const T = tally('lvsync'), ok = T.ok
let t = 1000000; const now = () => t
const S = makeCatchup({ now, cap: 50, joinGap: 30000 })
const ev = (o) => { const e = { time: t, ...o }; S.note(e); return e }
const a = ev({ type: 'chat', user: { id: '1' }, text: 'hi' }), b = ev({ type: 'chat', user: { id: '2' }, text: 'yo' })
ok(a.eid === S.boot + '.1' && b.eid === S.boot + '.2' && S.seq === 2, 'real events get numbered ids, in order')
const sim = ev({ type: 'chat', sim: true, text: 'fake' }), tst = ev({ type: 'chat', test: true })
ok(!sim.eid && !tst.eid && S.seq === 2, 'pretend events get no id and are never kept')
ok(!ev({ type: 'like', count: 5 }).eid && !ev({ type: 'hello' }).eid, 'likes and status messages are not kept as events')
// repeats
ok(S.fresh({ type: 'join', user: { id: '9' } }) === true && S.fresh({ type: 'join', user: { id: '9' } }) === false, 'the same viewer joining twice at once is let through once')
t += 31000; ok(S.fresh({ type: 'join', user: { id: '9' } }) === true, 'and again after a while')
ok(S.fresh({ type: 'banner', kind: 'gradeEnter', user: { id: '9' } }) === true && S.fresh({ type: 'banner', kind: 'gradeEnter', user: { id: '9' } }) === false && S.fresh({ type: 'banner', kind: 'fanEnter', user: { id: '9' } }) === true, 'banners repeat per kind')
ok(S.fresh({ type: 'chat', user: { id: '9' } }) === true && S.fresh({ type: 'chat', user: { id: '9' } }) === true, 'chat is never held back')
// replay
ev({ type: 'viewers', count: 40 }); ev({ type: 'liveTop', sid: 'S1', top: [] }); ev({ type: 'connected', username: 'x' })
let R = S.replay('live').map(j => JSON.parse(j))
ok(R.length === 1 && R[0].type === 'lvSync' && R[0].last === true && R[0].boot === S.boot && R[0].seq === 2, 'a catch-up is one message with the boot, the number of the last event and "last"')
const types = R[0].events.map(e => e.type)
ok(types.slice(0, 3).join() === 'connected,liveTop,viewers' && types.slice(3).join() === 'chat,chat', 'it carries the state of the room first (connection, LIVE, viewers), then the events oldest first')
ok(R[0].events.filter(e => e.eid).map(e => e.eid).join() === S.boot + '.1,' + S.boot + '.2', 'each event keeps its id and its own time')
// chunks
for (let i = 0; i < 45; i++) ev({ type: 'gift', user: { id: 'g' + i }, gift: 'Rose', pad: 'x'.repeat(1500) })
R = S.replay('live').map(j => JSON.parse(j))
ok(R.length > 1 && R.every((m, i) => m.last === (i === R.length - 1)) && R.every(m => JSON.stringify(m).length < 60000), 'a long memory is sent in several messages, each small enough for the relay, only the last marked last (' + R.length + ')')
ok(S.size() === 47 || S.size() <= 50, 'the memory is capped (' + S.size() + ')')
t += 46 * 60000; R = S.replay('live').map(j => JSON.parse(j)); ok(R.flatMap(m => m.events).filter(e => e.eid).length === 0, 'events older than 45 minutes are not replayed')
// a new LIVE
ev({ type: 'chat', user: { id: '5' }, text: 'again' }); ev({ type: 'liveReset', sid: 'S2' })
R = S.replay('connecting').map(j => JSON.parse(j)); ok(R.length === 1 && R[0].events.every(e => e.type === 'connected') && R[0].state === 'connecting', 'a new LIVE empties the memory (only the connection state stays)')
const c = ev({ type: 'chat', user: { id: '6' } }); ok(+c.eid.split('.')[1] > 2, 'ids keep counting, so an old id is never reused')
// a busy LIVE: chat never pushes gifts out, and the totals come along (LV-LATE-1)
{ const C = makeCatchup({ now }); let coins = 0
  for (let i = 0; i < 7200; i++) { t += 250; C.note({ type: 'chat', time: t, user: { id: 'u' + i % 300 }, text: 'hi' }); if (i % 40 === 0) { C.note({ type: 'gift', time: t, user: { id: 'g' + i % 50 }, coins: 5 }); coins += 5 } if (i % 5 === 0) C.note({ type: 'join', time: t, user: { id: 'j' + i } }) }
  const users = Array.from({ length: 300 }, (_, i) => ({ id: 'g' + i, name: 'Gifter ' + i, avatar: 'https://x/' + 'a'.repeat(300), coins: 300 - i })), M = C.replay('live', { sid: 'S', coins, users }).map(j => JSON.parse(j)), E = M.flatMap(m => m.events)
  ok(E.filter(e => e.type === 'gift').length === 180 && E.filter(e => e.type === 'chat').length === 240, 'thirty busy minutes: every one of the 180 gifts is still in the memory, chat keeps its last 240 lines')
  ok(E.every((e, i) => !i || +e.eid.split('.')[1] > +E[i - 1].eid.split('.')[1]), 'and they still come oldest first')
  const L = M[M.length - 1]; ok(L.last && M.filter(m => m.last).length === 1 && L.totals.coins === 900 && L.totals.users.length > 50 && L.totals.users[0].id === 'g0' && M.every(m => JSON.stringify(m).length < 60000), 'the last message carries the totals and the biggest gifters, small enough for the relay (' + L.totals.users.length + ')') }
// QA-N5: a second screen that asks while the first is still being caught up gets a whole answer of its own, not the end of it
{ const sent = [], jobs = []; let n = 0, up = true; const at = t, ask = makeAnswers({ now, replay: () => { n++; return Array.from({ length: 27 }, (_, i) => JSON.stringify({ n, i })) }, emit: e => sent.push([t - at, e]), ready: () => up, later: (f, ms) => jobs.push([t + ms, f]) })
  const run = to => { for (;;) { jobs.sort((a, b) => a[0] - b[0]); if (!jobs.length || jobs[0][0] > at + to) break; const [w, f] = jobs.shift(); t = w; f() } t = at + to }
  up = false; ok(ask() === false && !sent.length, 'nothing is answered while the cloud is not connected'); up = true
  ask(); run(3000); ask(); ask(); run(40000)
  ok(n === 2 && sent.filter(x => x[1].n === 2).length === 27 && sent[54 - 27][0] >= 27 * 350, 'a page that asks in the middle of an answer gets one whole answer right after it, once', n)
  ask(); run(80000); ok(n === 3, 'and later questions are answered as usual') }
const beat = S.beat('live', { mode: 'live' }); ok(beat.type === 'beat' && beat.seq === S.seq && beat.boot === S.boot && beat.state === 'live', 'the beat says who, how far, and the state')
T.done(); process.exit(T.fail ? 1 : 0)
