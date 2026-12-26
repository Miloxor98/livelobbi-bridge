// What a dropped TikTok connection may not do to a LIVE (found by the ChatGPT review of 2026-12-25, reproduced here on the real Bridge
// with the stand-in for TikTok). After a drop TikTok sends the last messages again, and says nothing about the battle that is on.
//   DROP-1  the opponent's gifts stay the opponent's when the connection drops in the middle of a battle
//   DROP-2  a follow, a share, a comment or a battle result sent again is not counted again
//   DROP-3  a finished combo sent again is not counted again, however busy the LIVE was in between
import WebSocket from 'ws'
import { tally } from './tally.mjs'
import { startBridge, bridgeFree, sleep, until, cleanup, B } from './browser-kit.mjs'
import { makeGiftCombos } from '../gifts.mjs'
const T = tally('live-drop'), ok = (c, m, x) => { T.ok(c, m); if (!c && x !== undefined) console.log('     ', JSON.stringify(x).slice(0, 500)) }

// ---------- DROP-3: the combo memory by itself (a clock moved by hand) ----------
{ let t = 1e6; const out = [], C = makeGiftCombos({ send: e => { if (e.type === 'gift') out.push(e) }, now: () => t, later: () => 0, clear: () => {} })
  const g = (id, n, end, msg, gid) => C.take({ common: { msgId: msg }, repeatCount: n, repeatEnd: end, groupId: gid, giftDetails: { giftType: 1 } }, { user: { id }, giftId: 9101, gift: 'Corn', coinsEach: 1 })
  g('matt', 8, true, 'm1', 'g1'); let k = 0
  for (let i = 0; i < 9000; i++) { t += 30; g('v' + i, 1, true, 'x' + ++k, 'gg' + i) }   // 4 and a half minutes of a very busy LIVE
  const n = out.length; g('matt', 8, true, 'm1', 'g1'); g('matt', 8, true, 'm1-again', 'g1')
  ok(out.length === n, 'DROP-3 a combo of 8 sent again after 9,000 other gifts is not counted again', out.slice(n))
  g('matt', 3, true, 'm2', 'g2'); ok(out.length === n + 1, 'and a new combo from the same viewer counts')
  const R = []; let u = 5e6; const C2 = makeGiftCombos({ send: e => { if (e.type === 'gift') R.push(e) }, now: () => u, later: () => 0, clear: () => {} }), g2 = (id, n, msg, gid) => C2.take({ common: { msgId: msg }, repeatCount: n, repeatEnd: true, groupId: gid, giftDetails: { giftType: 1 } }, { user: { id }, giftId: 9101, gift: 'Corn', coinsEach: 1 })
  g2('matt', 5, 'a1', 'z1'); for (let i = 0; i < 20000; i++) { u += 20; g2('q' + i, 1, 'b' + i, 'zz' + i) } g2('matt', 5, 'a1-again', 'z1'); ok(R.filter(e => e.user.id === 'matt').length === 1, 'QA-03 the same after 20,000 other combos in 400 seconds')
  { const Q = []; let v = 9e6; const C3 = makeGiftCombos({ send: e => { if (e.type === 'gift') Q.push(e) }, now: () => v, later: () => 0, clear: () => {} }), g3 = (id, msg, gid) => C3.take({ common: { msgId: msg }, repeatCount: 5, repeatEnd: true, groupId: gid, giftDetails: { giftType: 1 } }, { user: { id }, giftId: 9101, gift: 'Corn', coinsEach: 1 }); g3('matt', 'a', 'z'); for (let i = 0; i < 60000; i++) { v += 5; g3('q' + i, 'b' + i, 'zz' + i) } g3('matt', 'again', 'z'); ok(Q.filter(e => e.user.id === 'matt').length === 1, 'QA-19 and after 60,000, as documented') }
  { const Q = [], C4 = makeGiftCombos({ send: e => { if (e.type === 'gift') Q.push(e) }, later: () => 0, clear: () => {} }); C4.take({ common: { msgId: 'f1' }, repeatCount: 8, repeatEnd: false, groupId: 'g9', giftDetails: { giftType: 1 } }, { user: { id: 'x' }, giftId: 1, gift: 'Corn', coinsEach: 1 }); C4.flush(); ok(Q.length === 1 && Q[0].count === 8 && Q[0].late === true && C4.open() === 0, 'QA-16 a combo still open when another LIVE begins is counted at once, marked late', Q)
    C4.take({ common: { msgId: 'f2' }, repeatCount: 11, repeatEnd: true, groupId: 'g9', giftDetails: { giftType: 1 } }, { user: { id: 'x' }, giftId: 1, gift: 'Corn', coinsEach: 1 }); ok(Q.length === 1, 'QA-23 when that combo goes on, the new LIVE counts none of it', Q) }
  const t0 = Date.now(); for (let i = 0; i < 60000; i++) { t += 5; g('w' + i, 1, true, 'y' + i, 'h' + i) }
  ok(Date.now() - t0 < 4000, 'DROP-3 remembering costs nothing you can notice (60,000 gifts in ' + (Date.now() - t0) + ' ms)'); ok(C.stats().kept <= 67000, 'and the memory has a ceiling', C.stats()) }

// ---------- the LIVE recap by itself ----------
{ const fs = await import('fs'), os = await import('os'), path = await import('path'), { makeLive } = await import('../live.mjs'), HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lllive-'))
  let practice = false; const L = makeLive({ HOME, send: () => {}, isTest: () => practice, songs: () => null }), gift = (c, x) => L.onEvent({ type: 'gift', user: { id: 'a', name: 'A' }, gift: 'Rose', coins: c, count: 1, ...x })
  for (let i = 0; i < 24; i++) { gift(1); await sleep(100) }   // a gift every tenth of a second: never 0.8 s of quiet
  let saved = 0; try { saved = JSON.parse(fs.readFileSync(path.join(HOME, 'live.json'), 'utf8')).total } catch {} ok(saved >= 12, 'SAVE-1 a busy LIVE is saved while it goes on (' + saved + ' of 24 coins on disk)')
  practice = true; gift(5); gift(100, { test: true }); ok(L.info().total === 29 || L.info().recap?.total === 29 || (L.recap && L.recap().total === 29), 'PRAC-1 with Practice on, a real gift counts and a pretend one does not', L.info())
  // LIVE-1: one recap per LIVE
  practice = false; const tot = X => X.totals() ? X.totals().coins : 0, sent = []; ok(L.room('r1') === false && tot(L) === 29, 'LIVE-1 the first connection keeps what was counted'); ok(L.room('r1') === false && tot(L) === 29, 'LIVE-1 the same LIVE after a drop goes on')
  await sleep(1000); let order = 0, wiped = 0; const L2 = makeLive({ HOME, send: e => sent.push(e), isTest: () => false, songs: () => ({ newLive: () => order++, fresh: () => wiped++ }) }); ok(L2.room('r1') === false && tot(L2) === 29, 'LIVE-1 the Bridge closed and opened during one LIVE: the recap goes on')
  ok(L2.room('r2') === true && tot(L2) === 0 && sent.some(e => e.type === 'liveReset'), 'LIVE-1 another LIVE starts its own recap at once'); L2.onEvent({ type: 'gift', user: { id: 'b', name: 'B' }, gift: 'Rose', coins: 7, count: 1 }); ok(tot(L2) === 7, 'LIVE-1 and counts from nothing')
  ok(order === 1 && wiped === 0, 'LIVE-1 the song order starts over, credits viewers earned stay')
  // QA-17, QA-20: the order they were fought, and the whole record for a LobbiView that opens late
  { const be = (id, res, late) => L2.onEvent({ type: 'battleEnd', battleId: id, late, results: [{ me: true, userId: '1', result: res, score: 1 }, { userId: '2', result: 'x', score: 0 }] }), bs = id => L2.onEvent({ type: 'battleStart', battleId: id })
    bs('A'); bs('B'); be('B', 'lose'); be('A', 'win', true); bs('C'); be('C', 'win'); const b = L2.info().recap ? L2.info().recap.battles : L2.info().battles; ok(L2.totals().bt.streak === 1 && L2.totals().bt.w === 2 && L2.totals().bt.l === 1, 'QA-17 the recap: won A (told late), lost B, won C is a streak of 1', L2.totals().bt); void b
    for (let i = 0; i < 230; i++) { bs('w' + i); be('w' + i, 'win') } ok(L2.totals().bt.w === 232 && L2.totals().bt.streak === 231, 'QA-20 the totals carry every battle, not the last 200', L2.totals().bt) }
  // QA-26: short LIVEs, a reset by hand, a LIVE that goes on after an end
  { const HM = fs.mkdtempSync(path.join(os.tmpdir(), 'lllive2-')), L3 = makeLive({ HOME: HM, send: () => {}, isTest: () => false, songs: () => null }), g3 = c => L3.onEvent({ type: 'gift', user: { id: 'c', name: 'C' }, gift: 'Rose', coins: c, count: 1 }), rec = () => L3.info().recap || L3.info()
    L3.room('a'); L3.onEvent({ type: 'battleEnd', battleId: 'z', results: [{ me: true, userId: '1', result: 'win', score: 1 }, { userId: '2', result: 'lose', score: 0 }] }); L3.room('b'); await sleep(50); const h = JSON.parse(fs.readFileSync(path.join(HM, 'live_history.json'), 'utf8')); ok(h.length === 1 && h[0].battles.w === 1, 'QA-26 a short LIVE with only a battle is kept in the history', h.length)
    g3(5); await new Promise(r => L3.route({ pathname: '/api/live/reset' }, { method: 'POST', headers: {}, on(e, f) { if (e === 'end') setTimeout(f, 1) } }, { writeHead() {}, end() { r() } }, {})); g3(3); ok(tot(L3) === 3 && L3.room('c') === true && tot(L3) === 0, 'QA-26 started over by hand, then another LIVE: it starts from nothing', tot(L3))
    g3(9); L3.onEvent({ type: 'streamEnd' }); const e1 = !!L3.info().ended; L3.room('c'); g3(2); ok(e1 && !L3.info().ended && tot(L3) === 11, 'QA-26 the same LIVE goes on after an end: not marked ended any more', L3.info()); await sleep(1000); fs.rmSync(HM, { recursive: true, force: true }) }
  await sleep(1000); const H = JSON.parse(fs.readFileSync(path.join(HOME, 'live_history.json'), 'utf8')); ok(H.length === 1 && H[0].total === 29, 'LIVE-1 the LIVE before is kept in the history', H.map(h => h.total))
  fs.rmSync(HOME, { recursive: true, force: true }) }

// ---------- the real Bridge ----------
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test'); T.done(); process.exit(1) }
const br = await startBridge({ site: 'http://localhost:1', cloud: 'http://localhost:2', username: 'miloxor', fakeTikTok: 8793 })
ok(br.up, 'a test Bridge is running')
const FP = 8793, tt = (p, b) => fetch('http://127.0.0.1:' + FP + p, b === undefined ? {} : { method: 'POST', body: JSON.stringify(b) }).then(r => r.json())
const got = [], ws = new WebSocket('ws://localhost:8787'); ws.on('message', m => { try { got.push(JSON.parse(m)) } catch {} }); await new Promise(r => ws.once('open', r))
const live = () => until(async () => (await (await fetch(B + '/api/state')).json()).state === 'live', 15000)
const is = (type, id) => got.filter(e => e.type === type && (!id || (e.user && e.user.id === id)))
const user = (id, n) => ({ userId: String(id), uniqueId: 'u' + id, nickname: n || 'Viewer ' + id }); let mid = 5e12
const common = m => ({ msgId: String(m || ++mid) })
const gift = (id, to, m, n = 1) => ({ event: 'gift', data: { user: user(id), toUser: to ? { userId: String(to) } : undefined, giftId: 9101, repeatCount: n, repeatEnd: true, groupId: String(8e6 + id), giftDetails: { giftName: 'Corn', diamondCount: 1, giftType: 1 }, common: common(m) } })
const { WebcastEvent: W } = await import('tiktok-live-connector'); const say = (e, data) => ({ event: e, data })
const drop = async () => { await tt('/drop', {}); await until(async () => (await tt('/state')).open === 0, 3000); await until(async () => (await tt('/state')).open === 1, 15000); await live(); await sleep(300) }
try {
  ok(await live(), 'and is reading the pretend LIVE')
  const hosts = say(W.LINK_MIC_BATTLE, { battleId: 'b1', anchorsInfo: [{ key: '1001', value: { user: { userId: '1001', nickName: 'Milo', displayId: 'miloxor' } } }, { key: '2002', value: { user: { userId: '2002', nickName: 'Rival', displayId: 'rival' } } }], common: common() })
  const scores = say(W.LINK_MIC_ARMIES, { battleId: 'b1', armies: { 1001: { anchorIdStr: '1001', hostscore: 5, userArmies: [] }, 2002: { anchorIdStr: '2002', hostscore: 9, userArmies: [] } }, common: common() })
  await tt('/emit', [hosts, scores, { ...gift(11, 2002), event: W.GIFT }, { ...gift(12, 1001), event: W.GIFT }]); await sleep(400)
  ok(is('oppGift', '11').length === 1 && !is('gift', '11').length && is('gift', '12').length === 1, 'before a drop: a gift to the opponent is theirs, a gift to me is mine')
  await drop()
  await tt('/emit', [{ ...gift(13, 2002), event: W.GIFT }]); await sleep(300)
  ok(!is('gift', '13').length && is('oppGift', '13').length === 1, 'DROP-1 straight after a drop in a battle, a gift to the opponent is still theirs', is('gift', '13'))
  await tt('/emit', [scores, { ...gift(14, 2002), event: W.GIFT }, { ...gift(15, 1001), event: W.GIFT }]); await sleep(300)
  ok(!is('gift', '14').length && is('gift', '15').length === 1, 'DROP-1 the scores come back before the hosts: theirs is theirs, mine is mine', is('gift', '14'))
  // the same messages again, as TikTok does after a drop
  const M = [say(W.FOLLOW, { user: user(21), common: common(7001) }), say(W.SHARE, { user: user(22), common: common(7002) }), say(W.CHAT, { user: user(23), comment: 'A', common: common(7003) }), { ...gift(24, 1001, 7004, 5), event: W.GIFT },
    say(W.LINK_MIC_BATTLE, { battleId: 'b1', battleResult: { 1001: { userId: '1001', result: 0, score: 50 }, 2002: { userId: '2002', result: 1, score: 9 } }, common: common(7005) })]
  await tt('/emit', M); await sleep(300); const count = () => [is('follow', '21'), is('share', '22'), is('chat', '23'), is('gift', '24'), is('battleEnd')].map(l => l.length).join()
  ok(count() === '1,1,1,1,1', 'each is counted once the first time', count()); await drop(); await tt('/emit', M); await sleep(400)
  ok(count() === '1,1,1,1,1', 'DROP-2 sent again after a drop: follow, share, comment, gift and battle result still count once', count())
  await tt('/emit', [say(W.FOLLOW, { user: user(25), common: common() }), say(W.FOLLOW, { user: user(26) }), say(W.FOLLOW, { user: user(27) })]); await sleep(300)
  ok(is('follow', '25').length === 1 && is('follow', '26').length === 1 && is('follow', '27').length === 1, 'new follows still count, also when TikTok gives the message no number')
  // the hosts of that finished battle again under a new message number: no new battle (BAT-1)
  const b4 = is('battleStart').length; await tt('/emit', [{ ...hosts, data: { ...hosts.data, common: common() } }]); await sleep(300); ok(is('battleStart').length === b4, 'BAT-1 the hosts of a finished battle do not start it again')
  // MID-0: TikTok's 0 means no number: two viewers typing the same thing are two messages
  await tt('/emit', [say(W.CHAT, { user: user(41), comment: '!go', common: { msgId: '0' } }), say(W.CHAT, { user: user(42), comment: '!go', common: { msgId: '0' } })]); await sleep(300)
  ok(is('chat', '41').length === 1 && is('chat', '42').length === 1 && [...is('chat', '41'), ...is('chat', '42')].every(e => !e.mid), 'MID-0 two messages with number 0 both arrive, without a number that would make them look the same')
  // QA-09, QA-10: B is on; a late score and then the late result of A
  const H = [{ key: '1001', value: { user: { userId: '1001', nickName: 'Milo', displayId: 'miloxor' } } }, { key: '4004', value: { user: { userId: '4004', nickName: 'Fourth', displayId: 'fourth' } } }], frame = async () => got.filter(e => e.type === 'lllayout').at(-1) || {}
  const sc = (b, o) => say(W.LINK_MIC_ARMIES, { battleId: b, armies: { 1001: { anchorIdStr: '1001', hostscore: 5, userArmies: [] }, [o]: { anchorIdStr: String(o), hostscore: 9, userArmies: [] } }, common: common() }), win = b => say(W.LINK_MIC_BATTLE, { battleId: b, battleResult: { 1001: { userId: '1001', result: 0, score: 50 } }, common: common() })
  await tt('/emit', [say(W.LINK_MIC_BATTLE, { ...hosts.data, battleId: 'qa', common: common() }), sc('qa', 2002), say(W.LINK_MIC_BATTLE, { battleId: 'qb', anchorsInfo: H, common: common() }), sc('qb', 4004)]); await sleep(300); const n0 = is('battleScore').length
  await tt('/emit', [sc('qa', 2002)]); await sleep(300); ok(is('battleScore').length === n0 && (await frame()).battleId === 'qb', 'QA-10 a late score of A during B goes nowhere: B stays on', await frame())
  await tt('/emit', [win('qa')]); await sleep(300); const le = is('battleEnd').at(-1); ok(le.battleId === 'qa' && le.late === true && (await frame()).battle === true && (await frame()).battleId === 'qb', 'QA-09 the late result of A is passed on, marked late, and B stays on', le)
  // QA-08: the connection drops without the LIVE ending, and the next one is a different LIVE
  await tt('/room', { id: '7400000000000000002' }); await drop(); const f = await frame()
  ok(!f.battle && is('battleOff').length === 1, 'QA-08 a different LIVE after a drop: no battle any more, and the pages are told', { battle: f.battle, off: is('battleOff').length })
  await tt('/emit', [say(W.LINK_MIC_BATTLE, { battleId: 'qb', anchorsInfo: H, common: common() }), sc('qb', 4004)]); await sleep(300); ok(!(await frame()).battle, 'QA-16 the hosts and scores of the old LIVE\'s battle, late: still no battle')
  await tt('/emit', [{ ...gift(32, 4004), event: W.GIFT }]); await sleep(300); { const R = (await (await fetch(B + '/api/live')).json()).recap; ok(R.total === 1, 'LIVE-1 on the real Bridge: the new LIVE has its own recap', R.total) }
  ok(is('gift', '32').length === 1 && !is('oppGift', '32').length, 'QA-08 a gift to a guest who was the opponent in the LIVE before is a normal gift')
  // a guest in my own room is not an opponent once the LIVE with that battle is over
  await tt('/end', {}); await until(async () => (await tt('/state')).open === 1, 30000); await live(); await sleep(300)
  await tt('/emit', [{ ...gift(31, 2002), event: W.GIFT }]); await sleep(300); ok(is('gift', '31').length === 1, 'a new LIVE starts with no opponent: the old one is forgotten', is('oppGift', '31'))
} catch (e) { ok(false, 'the run finished: ' + (e && e.stack || e)) }
ws.close(); cleanup(); const { fail } = T.done(); process.exit(fail ? 1 : 0)
