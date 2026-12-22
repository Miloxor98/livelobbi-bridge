// Test mode (testmode.mjs): settings, events sent one at a time, how often each kind happens, viewer names, pretend
// contestants answering the game on screen, and pretend battles with every result. Everything must be marked test.
import './no-net.mjs'   // default deny: nothing here reaches anything but this computer
import fs from 'fs'; import os from 'os'; import path from 'path'
import { makeTestMode, cleanCfg, LEVELS } from '../testmode.mjs'
import { tally } from './tally.mjs'
const T = tally('testmode'), ok = T.ok
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lltm-'))
const sent = [], said = []
let flips = []
const TM = makeTestMode({ HOME, send: e => sent.push(e), username: () => 'miloxor', likeTotal: () => 1000, say: s => said.push(s), onChange: (on, lv) => flips.push([on, lv]) })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const last = t => sent.filter(e => e.type === t).pop()

// settings
let c = cleanCfg({ level: 'nope', speed: 99, names: 'ana, bo\n<script>, ana', rates: { chat: -1, gift: 9 }, players: { n: 50, smart: 2 } })
ok(c.level === 'normal' && c.speed === 4 && c.rates.chat === 0 && c.rates.gift === 3, 'settings are kept inside their limits')
ok(c.names.join() === 'ana,bo,script' && c.players.n === 12 && c.players.smart === 1, 'names are cleaned and repeats dropped; contestant count and accuracy are capped')
TM.configure({ names: ['ana', 'bo'], rates: { gift: 0 } })
ok(JSON.parse(fs.readFileSync(path.join(HOME, 'test.json'), 'utf8')).names.join() === 'ana,bo', 'settings are saved in the Bridge home folder')
ok(makeTestMode({ HOME, send() {} }).config().names.join() === 'ana,bo', 'and read back by a Bridge that starts again')

// one at a time
sent.length = 0
ok(TM.fire('chat', { name: 'Typed Name', text: '  B  ' }) && last('chat').text === 'B' && last('chat').user.handle === 'Typed Name' && last('chat').test === true, 'a typed chat line goes out as that viewer, marked test')
ok(!TM.fire('chat', { text: '   ' }), 'an empty line is not sent')
TM.fire('gift', { name: 'g1', gift: 'Lion', count: 2 }); let g = last('gift')
ok(g.gift === 'Lion' && g.coinsEach === 29999 && g.count === 2 && g.coins === 59998 && g.test, 'a chosen gift has its real coin value and count')
TM.fire('gift', { gift: 'Not a gift' }); ok(last('gift').gift === 'Not a gift' && last('gift').coins === 1, 'a gift that is not in the list goes out under its own name, so a flow set to it can be tried (REL-10)')
TM.fire('gift', { gift: 'galaxy' }); ok(last('gift').gift === 'Galaxy' && last('gift').coins === 1000, 'capitals do not matter'); TM.fire('gift', {}); ok(last('gift').gift === 'Rose', 'no gift named: a Rose')
TM.fire('tap', { count: 40 }); ok(last('like').count === 40 && last('like').total === 1040 && last('like').test, 'taps add to a pretend total, never the real one')
for (const k of ['follow', 'share', 'join']) { TM.fire(k, { name: 'x' }); ok(last(k) && last(k).test && last(k).user.handle === 'x', k + ' goes out as that viewer') }
TM.fire('gradeEnter', { name: 'w', level: 33 }); ok(last('banner').kind === 'gradeEnter' && last('banner').level === 33 && last('banner').test, 'a gifter walk-in carries its level, like TikTok\'s entrance notice')
TM.fire('fanEnter', { name: 'w2', fan: 12 }); ok(last('banner').kind === 'fanEnter' && last('banner').level === 12, 'a fan club walk-in')
TM.fire('sub', { name: 's' }); ok(last('banner').kind === 'sub' && last('banner').user.sub === true, 'a new subscriber')
TM.fire('subGift', {}); ok(last('banner').kind === 'subGift' && last('banner').count === 5, 'gifted subscriptions')
TM.fire('levelup', {}); ok(last('levelup') && last('levelup').level >= 2, 'a level-up')
TM.fire('rank', { name: 'r' }); ok(last('banner').kind === 'rank' && /@r /.test(last('banner').text), 'a rank notice')
ok(!TM.fire('nonsense', {}), 'an unknown kind is refused')
ok(sent.every(e => e.test === true), 'every single event is marked test (' + sent.length + ')')

// running: names, rates, speed, switching off
sent.length = 0; TM.configure({ names: ['only_me'], rates: { chat: 1, gift: 0, tap: 1, like: 1, follow: 0, share: 0, join: 0, recog: 0 }, speed: 4, players: { on: false } })
TM.set(true, 'busy'); ok(flips.pop().join() === 'true,busy' && TM.on(), 'Test mode starts at the chosen level')
await sleep(900); TM.set(false)
const users = new Set(sent.filter(e => e.user).map(e => e.user.handle))
ok(sent.filter(e => e.type === 'chat').length >= 4, 'speed 4 on Busy sends chat several times a second (' + sent.filter(e => e.type === 'chat').length + ' in 0.9 s)')
ok(users.size === 1 && users.has('only_me'), 'only the chosen names are used')
ok(!sent.some(e => e.type === 'gift' || e.type === 'follow' || e.type === 'share' || e.type === 'join' || e.type === 'banner'), 'a kind set to 0 never happens')
ok(!TM.on() && said.some(s => /off/.test(s)), 'Test mode stops')
const before = sent.length; await sleep(400); ok(sent.length === before, 'nothing is sent after it stops')

// contestants
sent.length = 0; TM.configure({ names: [], rates: Object.fromEntries(['chat', 'gift', 'tap', 'like', 'follow', 'share', 'join', 'recog'].map(k => [k, 0])), players: { on: true, n: 8, smart: 1 }, speed: 1 })
TM.set(true, 'normal')
TM.heard({ type: 'tqstate', state: { phase: 'ask', n: 3, q: { q: 'Capital of France?', opts: [{ t: 'Rome' }, { t: 'Paris', ok: true }, { t: 'Oslo' }] } } })
for (let i = 0; i < 12; i++) TM._contestants(); await sleep(1000)
let ans = sent.filter(e => e.type === 'chat')
ok(ans.length >= 3 && ans.every(e => e.text === 'B'), 'Trivia: contestants answer with a letter, and when set to always right, the right one (' + ans.map(e => e.text).join('') + ')')
ok(new Set(ans.map(e => e.user.handle)).size === ans.length, 'Trivia: each contestant answers once per question')
ok(ans.every(e => e.test && /^test_p_/.test(e.user.id)), 'contestant answers are marked test')
TM.configure({ players: { on: true, n: 8, smart: 0 } }); sent.length = 0
TM.heard({ type: 'tqstate', state: { phase: 'ask', n: 4, q: { q: 'Two choices', opts: [{ t: 'Yes' }, { t: 'No', ok: true }] } } })
for (let i = 0; i < 12; i++) TM._contestants(); await sleep(1000)
ans = sent.filter(e => e.type === 'chat'); ok(ans.length && ans.every(e => /^[AB]$/.test(e.text)), 'Trivia: guesses stay within the choices shown (' + ans.map(e => e.text).join('') + ')')
TM.heard({ type: 'tqstate', state: { phase: 'reveal', n: 4 } }); sent.length = 0; for (let i = 0; i < 5; i++) TM._contestants(); await sleep(1000)
ok(!sent.length, 'no answers once the question is closed')
TM.heard({ type: 'hhstate', state: { word: 'PIZZA', guessed: ['P'], wrong: ['E', 'T'], over: false, opts: {} } }); sent.length = 0
for (let i = 0; i < 6; i++) TM._contestants(); await sleep(1000)
ans = sent.filter(e => e.type === 'chat')
ok(ans.length >= 2 && ans.every(e => /^[A-Z]$/.test(e.text) && !['P', 'E', 'T'].includes(e.text)), 'Hang On: contestants guess letters not tried yet (' + ans.map(e => e.text).join('') + ')')
ok(new Set(ans.map(e => e.text)).size === ans.length, 'Hang On: no letter is guessed twice')
TM.heard({ type: 'hhstate', state: { word: 'PIZZA', over: true } })
const party = (kind, item = {}) => { TM.heard({ type: 'doorsstate', state: { phase: 'open', kind, round: Math.random(), item } }); sent.length = 0; for (let i = 0; i < 10; i++) TM._contestants() }
party('choice', { q: 'Pick', o: ['a', 'b', 'c'] }); await sleep(1300); for (let i = 0; i < 12 && !sent.some(e => e.type === 'chat'); i++) await sleep(250); ans = sent.filter(e => e.type === 'chat');   // the pretend players answer within 0.9 s of a random moment (a loaded computer can run late): wait for all of them, then for at least one ok(ans.length && ans.every(e => /^[ABC]$/.test(e.text)), 'party choice: A to C for three choices')
party('number', { q: 'How many?' }); await sleep(1000); ans = sent.filter(e => e.type === 'chat'); ok(ans.length && ans.every(e => /^\d+$/.test(e.text)), 'party number: numbers')
party('memory', { q: 'Remember', tiles: [1, 2, 3, 4, 5] }); await sleep(1000); ans = sent.filter(e => e.type === 'chat'); ok(ans.length && ans.every(e => /^\d{5}$/.test(e.text)), 'party memory: codes of the right length')
party('text', { q: 'Guess the word' }); await sleep(1000); ans = sent.filter(e => e.type === 'chat'); ok(ans.length && ans.every(e => /^[a-z]+$/.test(e.text)), 'party text: words')
TM.heard({ type: 'doorsstate', state: { phase: 'reveal', kind: 'choice' } }); TM.heard({ type: 'tqstate', state: { phase: 'idle' } })
TM.heard({ type: 'esstate', state: { x: 1 } }); ok(TM._want().size === 0, 'a page that is not a game, or a game between rounds, gets no answers')
TM.set(false)

// battles
sent.length = 0
const b = TM.battleStart({ secs: 60, opponent: 'rival' })
ok(last('battleStart') && last('battleStart').battleId.startsWith('test') && last('battleStart').test, 'a pretend battle starts with a test battle id')
TM.battleScore(100, 0); TM.battleScore(0, 90)
const sc = last('battleScore'); ok(sc.hosts[0].score === 100 && sc.hosts[1].score === 90 && sc.hosts[0].me && sc.hosts[1].handle === 'rival', 'scores add up for each side, in the real score message shape')
TM.battleScore(5, 5, true); ok(last('battleScore').hosts[0].score === 5, 'scores can be set outright')
let r = TM.battleEnd('lose'); let be = last('battleEnd')
ok(r.result === 'lose' && be.results[0].result === 'lose' && be.results[1].result === 'win' && be.test, 'ending as a loss sends a loss for you and a win for them')
TM.battleStart({}); TM.battleScore(10, 10); r = TM.battleEnd(); be = last('battleEnd')
ok(r.result === 'draw' && be.results.every(x => x.result === 'draw'), 'equal scores end as a draw (the old pretend battle called a tie a win)')
TM.battleStart({}); TM.battleScore(10, 20); ok(TM.battleEnd().result === 'lose', 'by score: behind is a loss')
TM.battleStart({}); TM.battleScore(30, 20); ok(TM.battleEnd('win').result === 'win', 'and win when asked')
ok(TM.battleEnd() === null && TM.battleScore(1, 1) === null, 'no battle: nothing to score or end')
ok(sent.every(e => e.test === true), 'every battle message is marked test')
ok(Object.keys(LEVELS).join() === 'quiet,normal,busy,viral,stress', 'the five levels are unchanged')
fs.rmSync(HOME, { recursive: true, force: true })
const { fail } = T.done(); process.exit(fail ? 1 : 0)
