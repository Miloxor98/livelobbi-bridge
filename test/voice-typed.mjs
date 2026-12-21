// LobbiVoice commands, Assignment 02 task 10: a command typed in the voice page runs through the shared actions; the built-in
// phrases (play a game, spin the wheel, punishment wheel, next game, clear and bring back the screen, Arcade, an MVP's set)
// find the right action; the voice page is told what is on stream; and the new actions do what they say.
import './no-net.mjs'
import fs from 'fs'; import os from 'os'; import path from 'path'; import { EventEmitter } from 'events'
import { tally } from './tally.mjs'
import { makeActions, registerMain } from '../actions.mjs'
import { makeVoice, builtIn, compound } from '../voice.mjs'
const T = tally('voice-typed'), ok = T.ok
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llvt-'))
let clock = 5_000_000, onAir = { game: 'trivia', extra: [] }
const sent = [], act = makeActions({ now: () => clock, send: () => {} })
registerMain(act, e => sent.push(e))
for (const [id, msg] of [['screen.hide', { type: 'livesrc', cmd: 'clear', on: true }], ['screen.show', { type: 'livesrc', cmd: 'clear', on: false }], ['fx.mvpset', null]]) act.register(id, { name: id, cooldown: 0 }, a => { sent.push(msg || { type: 'fx', cmd: 'set', who: a.who }) })
const V = makeVoice({ HOME, act, pickMs: 0, now: () => clock, onAir: () => onAir, modelsDir: path.join(HOME, 'none') })
const post = (pth, body) => new Promise(res => { const req = Object.assign(new EventEmitter(), { method: 'POST', headers: {} }); V.route(new URL('http://x/api/voice' + pth), req, { writeHead: () => {}, end: b => res(JSON.parse(b)) }, {}, {}); setImmediate(() => { req.emit('data', JSON.stringify(body)); req.emit('end') }) })
const get = () => new Promise(res => V.route(new URL('http://x/api/voice'), { method: 'GET', headers: {} }, { writeHead: () => {}, end: b => res(JSON.parse(b)) }, {}, {}))
const tick = ms => { clock += ms }

// built-in phrases
const B = t => builtIn(t) || {}
ok(B('play hang on').id === 'game.play' && B('play hang on').args.id === 'hangon', '"play hang on": show Hang On and start it')
ok(B('Play Trivia Rush please').args.id === 'trivia' && B('start word race').args.id === 'wordrace' && B('play the treasure hunt').args.id === 'treasure', 'game names are found however they are said')
ok(B('go back').id === 'game.back' && B('put it back').id === 'game.back' && B('okay go back to before').id === 'game.back', '"go back", "put it back": what was on before comes back (FLOW-BACK-1)')
ok(B('spin the wheel').id === 'game.play' && B('spin the wheel').args.id === 'wheel', '"spin the wheel": show the wheel and spin it')
ok(B('spin punishment wheel').id === 'tool.battle' && B('spin the punishment wheel').id === 'tool.battle', '"spin punishment wheel": the punishment wheel, not the giveaway wheel')
ok(B('next game').id === 'gn.nextgame', '"next game": Game Night')
ok(B('clear the screen').id === 'screen.hide' && B('bring the screen back').id === 'screen.show' && B('bring back the screen').id === 'screen.show', 'Clear screen and Bring screen back are two separate commands')
ok(B('start the arcade').id === 'arcade.start' && B('pause the arcade').id === 'arcade.pause' && B('resume the arcade').id === 'arcade.resume', 'Arcade start, pause and resume')
ok(B('margie set').id === 'fx.mvpset' && B('margie set').args.who === 'margie' && B('play bubba overlays').args.who === 'bubba', 'an MVP\'s set by their name (any name)')
ok(!builtIn('play something that is not a game') && !builtIn('hello there'), 'anything else is not guessed at')
// said the way people say it (A02-10A)
ok(B('can you play hang on for me').args.id === 'hangon' && B("let's play trivia").args.id === 'trivia' && B('lets play a round of word race').args.id === 'wordrace' && B('could you please clear the screen').id === 'screen.hide', 'polite words and lead-ins are dropped')
ok(B('put on hang on').args.id === 'hangon' && B('switch to trivia rush').args.id === 'trivia' && B('open the wheel').args.id === 'wheel' && B('go to chat feud').args.id === 'feud', '"put on", "switch to", "open", "go to" mean play')
ok(!builtIn('can you tell me a joke') && !builtIn('open the pod bay doors') && !builtIn('go to bed'), 'still nothing is guessed at')
// more than one command in a sentence
{
  const C = t => (compound(t, builtIn) || []).map(x => x.id + (x.args && x.args.id ? ':' + x.args.id : '')).join()
  ok(C('play hang on then clear the screen') === 'game.play:hangon,screen.hide', '"play hang on then clear the screen" is two commands in order')
  ok(C('clear the screen and then spin the punishment wheel') === 'screen.hide,tool.battle' && C('bring the screen back and play trivia') === 'screen.show,game.play:trivia', '"and then" and "and" join commands too')
  ok(C('play hang on then next game after that clear the screen') === 'game.play:hangon,gn.nextgame,screen.hide', 'up to three in a row')
  ok(C('play hang on then do a backflip') === '' && C('play hang on') === '' && C('play trivia then play hang on then go back then clear the screen') === '', 'a part that is not a command, one command alone, or more than three: not split')
  ok(B('play streamer versus chat').args.id === 'vschat' && C('play two truths and a lie') === '', 'a game with "and" in its name is still one command')
}

// typed commands through the shared actions
let r = await post('/typed', { text: 'Lobbi play hang on' }); ok(r.ok && r.id === 'game.play' && sent.some(e => e.type === 'livesrc' && e.cmd === 'game' && e.game === 'hangon'), 'typed "Lobbi play Hang On" puts Hang On on stream (the wake word is optional)', r)
await new Promise(res => setTimeout(res, 2700))
ok(sent.some(e => e.type === 'hh' && e.cmd === 'newRound'), 'and then starts it once it has loaded')
sent.length = 0; tick(4000)
r = await post('/typed', { text: 'clear the screen' }); ok(r.ok && sent.some(e => e.cmd === 'clear' && e.on === true), 'typed "clear the screen" hides the source')
r = await post('/typed', { text: 'bring the screen back' }); ok(r.ok && sent.some(e => e.cmd === 'clear' && e.on === false), 'typed "bring the screen back" shows it again')
r = await post('/typed', { text: 'pause the arcade' }); ok(r.ok && sent.some(e => e.type === 'arcade' && e.cmd === 'pause' && e.on === true), 'Arcade pause')
tick(1000); r = await post('/typed', { text: 'resume the arcade' }); ok(r.ok && sent.some(e => e.type === 'arcade' && e.cmd === 'pause' && e.on === false), 'Arcade resume')
r = await post('/typed', { text: 'start the arcade' }); ok(r.ok && sent.some(e => e.type === 'arcade' && e.cmd === 'restart'), 'Arcade start (the game already picked)')
r = await post('/typed', { text: 'next game' }); ok(r.ok && sent.some(e => e.type === 'gn' && e.cmd === 'nextGame'), 'Next game')
r = await post('/typed', { text: 'spin the punishment wheel' }); ok(r.ok && sent.some(e => e.type === 'bt' && e.cmd === 'spinWheel'), 'the punishment wheel spins')
sent.length = 0; tick(5000)
r = await post('/typed', { text: 'Lobbi play trivia then clear the screen' }); ok(r.ok && r.steps && r.steps.join() === 'game.play,screen.hide' && sent.some(e => e.type === 'livesrc' && e.game === 'trivia') && !sent.some(e => e.cmd === 'clear'), 'typed "play trivia then clear the screen": the game goes on first', r)
await new Promise(res => setTimeout(res, 4300)); ok(sent.some(e => e.cmd === 'clear' && e.on === true) && sent.findIndex(e => e.type === 'tq') < sent.findIndex(e => e.cmd === 'clear'), 'and the second command runs after the game has loaded and started')
sent.length = 0; tick(5000)
r = await post('/typed', { text: 'play hang on then do a backflip' }); ok(!r.ok && !sent.length, 'a sentence with a part that is no command runs nothing')
r = await post('/typed', { text: 'nonsense words here' }); ok(!r.ok && /No command matches/.test(r.why), 'something that matches nothing says so, with examples')
// the creator's own commands come first
await post('/command', { op: 'add', cmd: { name: 'My hide', phrases: ['make it all go away'], action: { id: 'screen.hide', args: {} } } })
sent.length = 0; tick(2000); r = await post('/typed', { text: 'make it all go away' }); ok(r.ok && r.name === 'My hide' && sent.some(e => e.on === true), 'a typed phrase of the creator\'s own command runs that command')
// the page is told what is on stream
let s = await get(); ok(s.onAir && s.onAir.game === 'trivia', 'the voice page is told which game is on stream')
ok(['game.play', 'arcade.pause', 'gn.nextgame'].every(id => s.actions.some(a => a.id === id)), 'the new actions are offered for voice commands')
const g = s.actions.find(a => a.id === 'game.play'); ok(g && g.args && g.args.id === 'game', 'game.play asks which game')
ok(!(await post('/typed', { text: '' })).ok, 'an empty command does nothing')
fs.rmSync(HOME, { recursive: true, force: true })
const { fail } = T.done(); process.exit(fail ? 1 : 0)
