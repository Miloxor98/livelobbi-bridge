// LIVE recap numbers: taps add up, peak viewers is the highest moment, battles and gifts are not doubled, missing stats are marked.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { makeLive } from '../live.mjs'
import { tally } from './tally.mjs'
const T = tally('live-recap')
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-'))
const L = makeLive({ HOME, send: () => {}, isTest: () => false, songs: () => null })
const ok = T.ok
L.onEvent({ type: 'like', user: { id: 'a' }, count: 15 }); L.onEvent({ type: 'like', user: { id: 'b' }, count: 5 })
L.onEvent({ type: 'viewers', count: 120, came: 400 }); L.onEvent({ type: 'viewers', count: 300, came: 900 }); L.onEvent({ type: 'viewers', count: 180, came: 950 })
for (const [id, res] of [['b1','win'],['b2','win'],['b3','lose'],['b4','win'],['b5','win'],['b6','win'],['b1','win']]) L.onEvent({ type: 'battleEnd', battleId: id, results: [{ me: true, result: res, score: 10 }, { name: 'x', result: res === 'win' ? 'lose' : 'win', score: 5 }] })
L.onEvent({ type: 'gift', user: { id: 'g', name: 'G' }, coins: 100, count: 1 })
const r = L.state ? L.state() : null
// moderation activity
L.onEvent({ type: 'chat', user: { id: 'v1', name: 'Vee' }, text: 'spam', mid: 'm1' })
L.onEvent({ type: 'mod', kind: 'delete', msgIds: ['m1'], userIds: [], by: null })
L.onEvent({ type: 'mod', kind: 'delete', msgIds: [], userIds: ['v1'], by: null })
L.onEvent({ type: 'mod', kind: 'delete', msgIds: ['zz'], userIds: [], by: null })
L.onEvent({ type: 'mod', kind: 'pin', by: { id: 'mo', name: 'Zay', mod: true }, target: { id: 'v2', name: 'Bo' }, text: 'hello' })
const R = L.recap()
ok(R.mod.length === 4 && R.mod[0].kind === 'delete' && R.mod[0].target.name === 'Vee' && R.mod[0].by === null, 'a deleted message is tied to its author by the message id, and who deleted it stays unknown')
ok(R.mod[1].all === true && R.mod[1].target.id === 'v1' && R.mod[1].target.name === 'Vee', "all of a viewer's messages removed: the viewer is known from TikTok's id")
ok(R.mod[2].target === null && R.mod[2].by === null, 'a deleted message nobody saw arrive: no viewer and no moderator are invented')
ok(R.mod[3].kind === 'pin' && R.mod[3].by.name === 'Zay' && R.mod[3].by.mod === true && R.mod[3].target.name === 'Bo', 'a pin names the moderator TikTok named')
ok(R.likes === 20 && R.seen.likes === true, 'taps add up from like events (20) and are marked available')
// TikTok skips some viewers' like messages in a busy room; its room total still counts every tap, from this recap's first tap on
{ const L6 = makeLive({ HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'lv-')), send: () => {}, isTest: () => false, songs: () => null })
  L6.onEvent({ type: 'like', user: { id: 'a' }, count: 10, total: 5010 })          // 5,000 taps happened before this recap started
  L6.onEvent({ type: 'like', user: { id: 'b' }, count: 5, total: 5400 })           // 385 taps in messages TikTok never sent
  L6.onEvent({ type: 'like', user: { id: 'c' }, count: 3, total: 5300 })           // a late message with an older total
  L6.onEvent({ type: 'like', user: { id: 'd' }, count: 2 })                        // a message with no total
  ok(L6.recap().likes === 400, 'recap taps follow the room total gained from its first tap (400): skipped messages count, late ones are not counted twice, 5,000 earlier taps are left out (got ' + L6.recap().likes + ')') }
ok(R.peak === 300 && R.avgViewers === 200, 'peak viewers is the highest count at one moment (300), average 200')
ok(R.came === 950, 'everyone who came in over the LIVE (950) is kept apart from peak viewers')
ok(R.battles.w + R.battles.l === 6, 'a repeated battle end is counted once (6 battles, not 7)')
ok(R.battles.bestStreak === 3, 'best win streak 3')
ok(R.total === 100, 'gift coins counted once')
// a long LIVE where TikTok never sent a like: not available, not 0
const H2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-')); fs.writeFileSync(path.join(H2, 'live.json'), JSON.stringify({ since: Date.now() - 3600000, last: Date.now(), likeN: 0, viewN: 0, viewSum: 0 }))
const L2 = makeLive({ HOME: H2, send: () => {}, isTest: () => false, songs: () => null }); L2.onEvent({ type: 'gift', user: { id: 'g' }, coins: 1, count: 1 })
const R2 = L2.recap(); ok(R2.seen.likes === false && R2.seen.viewers === false, 'an hour with no like or viewer updates: marked not available')
// an older save without the new counters: unknown, so the number is shown as before
const H3 = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-')); fs.writeFileSync(path.join(H3, 'live.json'), JSON.stringify({ since: Date.now() - 3600000, last: Date.now(), likes: 0 }))
const L3 = makeLive({ HOME: H3, send: () => {}, isTest: () => false, songs: () => null }); const R3 = L3.recap(); ok(R3.seen.likes === false, 'a save from an older Bridge with 0 taps over an hour: not available, never a fake 0')
const H4 = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-')); fs.writeFileSync(path.join(H4, 'live.json'), JSON.stringify({ since: Date.now() - 3600000, last: Date.now(), likes: 5000 }))
const R4 = makeLive({ HOME: H4, send: () => {}, isTest: () => false, songs: () => null }).recap(); ok(R4.seen.likes === undefined && R4.likes === 5000, 'an older save with real taps keeps them')
const H5 = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-')); fs.writeFileSync(path.join(H5, 'live.json'), JSON.stringify({ since: Date.now() - 3600000, last: Date.now(), likes: 0, likeN: 900 }))
const R5 = makeLive({ HOME: H5, send: () => {}, isTest: () => false, songs: () => null }).recap(); ok(R5.seen.likes === false, 'tap messages that all said 0 (the old field bug): not available')
// session history: a LIVE that ended is kept when the next one starts
const H6 = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-')); const L6 = makeLive({ HOME: H6, send: () => {}, isTest: () => false, songs: () => null })
L6.onEvent({ type: 'gift', user: { id: 'g', name: 'G' }, coins: 50, count: 1 }); const sid6 = L6.recap().sid; L6.reset()
L6.reset(); const hist = JSON.parse(fs.readFileSync(path.join(H6, 'live_history.json'), 'utf8'))
ok(hist.length === 1 && hist[0].sid === sid6 && hist[0].total === 50, 'a finished LIVE goes into history once; an empty one does not')
// pretend activity never reaches the recap (spec: simulated activity cannot affect real LIVE statistics)
{ const H7 = fs.mkdtempSync(path.join(os.tmpdir(), 'llrecap7-')); let testing = false
  const L7 = makeLive({ HOME: H7, send: () => {}, isTest: () => testing, songs: () => null })
  L7.onEvent({ type: 'gift', user: { id: 'r', name: 'Real' }, coins: 10, count: 1 })
  L7.onEvent({ type: 'llwin', game: 'Trivia', name: 'Real Winner', sim: true })                       // a real winner, reported by the game page
  L7.onEvent({ type: 'llwin', game: 'Trivia', name: 'Pretend Winner', sim: true, test: true })       // a winner who was only a pretend viewer
  testing = true; L7.onEvent({ type: 'llwin', game: 'Wheel', name: 'Test Mode Winner', sim: true }); testing = false
  L7.onEvent({ type: 'mod', kind: 'delete', msgIds: ['q1'], userIds: [], by: null, sim: true })      // a page's test button
  L7.onEvent({ type: 'gift', user: { id: 'p', name: 'Pretend' }, coins: 999, count: 1, sim: true })
  L7.onEvent({ type: 'gift', user: { id: 'p2', name: 'Pretend2' }, coins: 999, count: 1, test: true })
  L7.onEvent({ type: 'mod', kind: 'delete', msgIds: ['q2'], userIds: [], by: null })                 // a real one, from TikTok
  const r7 = L7.recap(), wins = (r7.wins || []).map(w => w.name)
  ok(wins.length === 1 && wins[0] === 'Real Winner', 'only the real winner is in the recap; pretend-viewer and Test mode winners are not (' + wins.join(', ') + ')')
  ok((r7.mod || []).length === 1, 'a moderation row from a page test button is not recorded; the real one is (' + (r7.mod || []).length + ')')
  ok(r7.total === 10, 'pretend gifts add no coins to the LIVE total (' + r7.total + ')') }
T.done(); process.exit(T.fail ? 1 : 0)
