// LobbiFlow catalog: ready-made flows a creator sets up by answering a few plain questions, with no code and no editor.
// Each template asks only its own questions (which gift, which game, what to do when something else is already on, which
// layout to put back afterwards) and turns the answers into an ordinary LobbiFlow rule (flow.mjs), which is checked and
// saved the same way as any other rule. A template only uses actions that exist: when one of its actions is not
// registered, or belongs to a feature this account does not have, the template is listed as unavailable with the reason,
// never left out without a word.
//   const K = makeCatalog({ actions: A, flow: F, can: () => feature 'flow' on })
//   K.list()                                   // categories, templates (with ok / why), and a plain summary of each rule
//   K.build('gift-wheel', { gift: 'Rose' })    // the rule it would make (not saved), and its summary
//   K.route(url, req, res, cors)               // GET /api/flow/catalog
//   K.ops                                      // POST /api/flow {op: 'fromTemplate' | 'describe'}, given to F.route
import { GAMES, MAIN } from './actions.mjs'

export const CATS = [['gifts', 'Gifts'], ['battles', 'Battles'], ['games', 'Games'], ['chat', 'Chat'], ['community', 'Community'], ['moments', 'Moments'], ['stream', 'Stream management']]
// the names creators know the games by (the site's assets/games.json)
export const GAME_NAMES = { hangon: 'Hang On!', trivia: 'Trivia Rush', wordrace: 'Word Race', scramble: 'Word Scramble', higher: 'Higher or Lower', draw: 'Draw It!', nameit: 'Name It', puzzle: 'Picture Puzzle', zoom: 'Zoomed In', wordchain: 'Word Chain', hottakes: 'Hot Takes', describe: 'Describe It', tug: 'Tug of War', wheel: 'Spin the Wheel', feud: 'Chat Feud', battle: 'Battle Tools', scoreboard: 'Battle Scoreboard', battlegames: 'Battle Games', texthooks: 'TextHooks', tts: 'Chat Voices', overlays: 'Stream Overlays', sounds: 'Gift Sounds', gamenight: 'Game Night', minority: 'Minority Rules', capfact: 'Cap or Fact', emoji: 'Emoji Decoder', doors: 'Pick a Door', price: 'Name That Price', memory: 'Memory Rush', knowme: 'Know Your Streamer', crack: 'Crack the Code', treasure: 'Treasure Hunt', vschat: 'Streamer vs. Chat', choose: 'Chat Chooses', lyric: 'Finish the Lyric', likely: 'Most Likely To', hotseat: 'Hot Seat', truths: 'Two Truths and a Lie', guessme: 'Guess My Answer', dares: 'Dare Roulette', dontmove: 'Don\'t Move', passbomb: 'Pass the Bomb', king: 'King of the Lobbi', connect4: 'Connect Four', tictactoe: 'Tic-Tac-Toe', decides: 'Chat Decides' }
// what an action belongs to, in words, for "needs ..." when it is not there
const PART = { es: 'Essentials', fx: 'Overlay FX', moment: 'Lobbi Moments', set: 'Layout sets', game: 'LobbiPlay games', tool: 'LobbiPlay games and tools', screen: 'the stream source', voice: 'LobbiVoice', arcade: 'LobbiArcade' }
const partOf = id => PART[String(id).split('.')[0]] || id
const NEXTGAME = 'gamenight-nextgame'   // 'gift-next': Game Night's own "next game in the plan", not the next question of the game on now
const gname = id => GAME_NAMES[id] || id
const bad = (msg, code = 400) => { const e = new Error(msg); e.code = code; return e }

// ---------- the questions ----------
// a question: { key, label, help, type: 'text' | 'number' | 'select', def, options: [{ v, label, off }], min, max, unit, need, hint: [suggestions] }
// off on an option: why it cannot be picked now (shown greyed out, never hidden)
const need = (ctx, id) => ctx.open.has(id) ? '' : 'needs ' + partOf(id) + ', which is not on for this account'
const Q = {
  gift: (label = 'Which gift?') => ({ key: 'gift', label, type: 'text', need: true, max: 60, def: '', hint: ['Rose', 'Finger Heart', 'Doughnut', 'Money Gun', 'Galaxy', 'Lion', 'Universe'], help: 'Type the gift\'s name the way TikTok shows it. Capitals do not matter.' }),
  count: () => ({ key: 'minCount', label: 'How many at once?', type: 'number', min: 1, max: 1000, def: 1, help: '1 means every one. 5 means only a combo of 5 or more.' }),
  coins: (def = 1000) => ({ key: 'minCoins', label: 'Smallest gift that counts, in coins', type: 'number', min: 1, max: 1000000, def, unit: 'coins', help: 'Any gift worth this much or more (a combo counts all of it).' }),
  game: ctx => ({ key: 'game', label: 'Which game?', type: 'select', def: 'trivia', options: [...GAMES].filter(g => g !== 'gamenight').map(g => ({ v: g, label: gname(g), off: need(ctx, 'game.play') })) }),
  word: (def, label = 'Which chat word?') => ({ key: 'word', label, type: 'text', need: true, max: 30, def, help: 'Anyone typing this word in chat sets it off.' }),
  who: (def = 'any') => ({ key: 'who', label: 'Who can set it off?', type: 'select', def, options: [{ v: 'any', label: 'Anyone' }, { v: 'follower', label: 'Followers' }, { v: 'sub', label: 'Subscribers' }, { v: 'mod', label: 'Moderators only' }] }),
  text: (def, label = 'What should it say?') => ({ key: 'text', label, type: 'text', need: true, max: 40, def }),
  busy: (def = 'wait') => ({ key: 'busy', label: 'If something else is already on', type: 'select', def, help: 'Something else means another flow that has not finished yet, like a wheel still spinning.', options: [{ v: 'wait', label: 'Wait for it to finish, then go' }, { v: 'interrupt', label: 'Stop it and go now' }, { v: 'skip', label: 'Skip this one' }] }),
  secs: (def, label = 'How long does it stay on stream?') => ({ key: 'secs', label, type: 'number', min: 3, max: 3600, def, unit: 'seconds' }),
  back: ctx => ({ key: 'back', label: 'Afterwards', type: 'select', def: 'none', help: 'Layout sets are saved in the Control Center under Layout sets.', options: [{ v: 'none', label: 'Leave things as they are' }, { v: 'before', label: 'Put back what was on before', off: need(ctx, 'game.back') }].concat([1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({ v: 'set' + n, label: 'Put layout set ' + n + ' back', off: need(ctx, 'set.' + n) }))) }),
  effect: ctx => ({ key: 'effect', label: 'Also play an effect?', type: 'select', def: 'none', options: [{ v: 'none', label: 'No' }, { v: 'random', label: 'Yes, a random Overlay FX effect', off: need(ctx, 'fx.random') }] }),
  during: () => ({ key: 'during', label: 'When is it allowed?', type: 'select', def: 'battle', help: 'A punishment usually happens just after the battle, so those 3 minutes count too.', options: [{ v: 'battle', label: 'During a battle, and 3 minutes after' }, { v: 'any', label: 'Any time' }] }),
  every: (def, label = 'At most once every') => ({ key: 'every', label, type: 'number', min: 0, max: 86400, def, unit: 'seconds', help: '0 means every time.' })
}
// read one answer, checked against its question (a missing answer takes the default)
function answer(q, a) {
  let v = a && Object.prototype.hasOwnProperty.call(a, q.key) ? a[q.key] : q.def
  if (q.type === 'number') { v = Math.round(+v); if (!Number.isFinite(v)) v = q.def; return Math.min(q.max, Math.max(q.min, v)) }
  if (q.type === 'select') { const o = q.options.find(o => o.v === String(v)); if (!o) throw bad('Pick one of the choices for "' + q.label + '"'); if (o.off) throw bad('"' + o.label + '" ' + o.off); return o.v }
  v = String(v == null ? '' : v).replace(/[<>"\\]/g, '').trim().slice(0, q.max || 60)
  if (q.need && !v) throw bad('Please answer "' + q.label + '"')
  return v
}

// ---------- pieces the templates share ----------
const backSteps = a => a.back === 'before' ? [{ action: 'game.back' }] : a.back && a.back !== 'none' ? [{ action: 'set.' + a.back.slice(3) }] : []
// something that takes over the stream for a while: it counts as "on" for that long (so the next one can wait for it),
// then the chosen layout comes back
const takeover = (a, steps) => ({ busy: a.busy, steps, temp: { ms: a.secs * 1000, undo: backSteps(a) } })
const fx = a => a.effect === 'random' ? [{ action: 'fx.random', delay: 300 }] : []
const giftTrigger = a => ({ trigger: { type: 'gift', gift: a.gift }, when: { minCount: a.minCount > 1 ? a.minCount : 0 } })

const during = (g, d) => ({ ...g, when: { ...g.when, during: d } })

// ---------- the templates ----------
// needs: the actions it always uses (it is unavailable without them); ask(ctx): its questions; make(a): the rule
export const TEMPLATES = [
  { id: 'gift-wheel', cat: 'gifts', name: 'A gift spins the wheel', about: 'Puts Spin the Wheel on stream and spins it when someone sends the gift you pick.',
    needs: ['game.play'], ask: ctx => [Q.gift(), Q.count(), Q.busy('wait'), Q.secs(20, 'How long does a spin take on stream?'), Q.back(ctx)],
    make: a => Object.assign({ name: a.gift + ' spins the wheel' }, giftTrigger(a), takeover(a, [{ action: 'game.play', args: { id: 'wheel' } }])) },
  { id: 'gift-game', cat: 'gifts', name: 'A gift starts a game', about: 'Shows the game you pick on stream and starts it when someone sends a gift.',
    needs: ['game.play'], ask: ctx => [Q.gift(), Q.game(ctx), Q.busy('wait'), Q.secs(120, 'How long does the game stay on?'), Q.back(ctx)],
    make: a => Object.assign({ name: a.gift + ' starts ' + gname(a.game) }, giftTrigger(a), takeover(a, [{ action: 'game.play', args: { id: a.game } }])) },
  { id: 'gift-thanks', cat: 'gifts', name: 'A gift flashes a thank-you', about: 'Big words on stream when a gift comes in.',
    needs: ['es.flash'], ask: ctx => [Q.gift(), Q.text('THANK YOU!'), Q.effect(ctx)],
    make: a => Object.assign({ name: a.gift + ' flashes ' + a.text, busy: 'interrupt', steps: [{ action: 'es.flash', args: { text: a.text, style: 'celebrate', sec: 4 } }].concat(fx(a)) }, giftTrigger(a)) },
  { id: 'gift-effect', cat: 'gifts', name: 'A big gift plays an effect', about: 'Any gift worth enough coins plays one of your Overlay FX effects.',
    needs: ['fx.random'], ask: () => [Q.coins(500), Q.busy('wait')],
    make: a => ({ name: a.minCoins + '+ coin gift plays an effect', trigger: { type: 'gift' }, when: { minCoins: a.minCoins }, busy: a.busy, steps: [{ action: 'fx.random' }], temp: a.busy === 'wait' ? { ms: 6000, undo: [] } : undefined }) },
  { id: 'battle-punish', cat: 'battles', name: 'A gift spins the Punishment Wheel', about: 'In a battle, a gift you pick spins the Punishment Wheel in Battle Tools.',
    needs: ['tool.battle'], ask: () => [Q.gift(), Q.during(), Q.busy('wait'), Q.secs(15, 'How long does a spin take?')],
    make: a => Object.assign({ name: a.gift + ' spins the Punishment Wheel' }, during(giftTrigger(a), a.during), { busy: a.busy, steps: [{ action: 'tool.battle' }], temp: { ms: a.secs * 1000, undo: [] } }) },
  { id: 'battle-win', cat: 'battles', name: 'Battle win celebration', about: 'When you win a battle: big words and an effect. Start it with a press (this page, a hotkey, Stream Deck or voice), or let it start by itself.',
    needs: ['es.flash'], ask: ctx => [{ key: 'how', label: 'How does it start?', type: 'select', def: 'press', help: 'By itself is new and has not been checked on a real battle yet. Try it in Test mode first.', options: [{ v: 'press', label: 'I press it (this page, a hotkey, Stream Deck or voice)' }, { v: 'auto', label: 'By itself, when I win a battle' }] }, Q.text('WE WON!'), Q.effect(ctx)],
    make: a => ({ name: 'Battle win: ' + a.text, trigger: a.how === 'auto' ? { type: 'battle', result: 'win' } : { type: 'manual' }, busy: 'interrupt', steps: [{ action: 'es.flash', args: { text: a.text, style: 'celebrate', sec: 6 } }].concat(fx(a)) }) },
  { id: 'chat-game', cat: 'games', name: 'A chat word starts a game', about: 'Someone types a word in chat and the game you pick goes on stream and starts.',
    needs: ['game.play'], ask: ctx => [Q.word('!play'), Q.who('mod'), Q.game(ctx), Q.busy('skip'), Q.secs(120, 'How long does the game stay on?'), Q.back(ctx), Q.every(60)],
    make: a => ({ name: '"' + a.word + '" starts ' + gname(a.game), trigger: { type: 'chat', word: a.word }, when: { role: a.who }, cooldown: a.every, ...takeover(a, [{ action: 'game.play', args: { id: a.game } }]) }) },
  { id: 'gift-next', cat: 'games', name: 'A gift moves the game on', about: 'A gift presses a game\'s main button for you: next question, next round, spin.',
    needs: [], ask: ctx => [Q.gift(), { key: 'tool', label: 'Which game or tool?', type: 'select', def: 'trivia', options: [{ v: NEXTGAME, label: 'Game Night: Next game in the plan', off: need(ctx, 'gn.nextgame') }].concat(Object.keys(MAIN).map(id => ({ v: id, label: gname(id) + ': ' + MAIN[id][2], off: need(ctx, 'tool.' + id) }))) }, Q.every(10)],
    make: a => a.tool === NEXTGAME ? Object.assign({ name: a.gift + ': next game in Game Night', cooldown: a.every, busy: 'interrupt', steps: [{ action: 'gn.nextgame' }] }, during(giftTrigger(a), 'gamenight')) : Object.assign({ name: a.gift + ': ' + MAIN[a.tool][2].toLowerCase() + ' in ' + gname(a.tool), cooldown: a.every, busy: 'interrupt', steps: [{ action: 'tool.' + a.tool }] }, giftTrigger(a)) },
  { id: 'chat-message', cat: 'chat', name: 'A chat command shows a message', about: 'A word in chat flashes your words on stream.',
    needs: ['es.flash'], ask: () => [Q.word('!hype'), Q.who('any'), Q.text('LET\'S GO!'), Q.every(30)],
    make: a => ({ name: '"' + a.word + '" flashes ' + a.text, trigger: { type: 'chat', word: a.word }, when: { role: a.who }, cooldown: a.every, busy: 'interrupt', steps: [{ action: 'es.flash', args: { text: a.text, style: 'power', sec: 4 } }] }) },
  { id: 'chat-skipvoice', cat: 'chat', name: 'Moderators skip the voice', about: 'A moderator types a word and Chat Voices skips the message being read.',
    needs: ['tool.tts'], ask: () => [Q.word('!skip')],
    make: a => ({ name: 'Moderators "' + a.word + '" skips the voice', trigger: { type: 'chat', word: a.word }, when: { role: 'mod' }, cooldown: 2, busy: 'interrupt', steps: [{ action: 'tool.tts' }] }) },
  { id: 'follow-thanks', cat: 'community', name: 'A follow says thanks', about: 'Big words on stream when someone follows. Several follows close together show it once.',
    needs: ['es.flash'], ask: () => [Q.text('THANKS FOR THE FOLLOW!'), Q.every(15)],
    make: a => ({ name: 'Follow: ' + a.text, trigger: { type: 'follow' }, cooldown: a.every, busy: 'interrupt', steps: [{ action: 'es.flash', args: { text: a.text, style: 'letters', sec: 4 } }] }) },
  { id: 'share-thanks', cat: 'community', name: 'A share says thanks', about: 'Big words on stream when someone shares your LIVE.',
    needs: ['es.flash'], ask: () => [Q.text('THANKS FOR SHARING!'), Q.every(15)],
    make: a => ({ name: 'Share: ' + a.text, trigger: { type: 'share' }, cooldown: a.every, busy: 'interrupt', steps: [{ action: 'es.flash', args: { text: a.text, style: 'letters', sec: 4 } }] }) },
  { id: 'sub-celebrate', cat: 'community', name: 'New subscriber celebration', about: 'Big words, and an effect if you like, when someone subscribes.',
    needs: ['es.flash'], ask: ctx => [Q.text('NEW SUB!'), Q.effect(ctx)],
    make: a => ({ name: 'New subscriber: ' + a.text, trigger: { type: 'sub' }, busy: 'interrupt', steps: [{ action: 'es.flash', args: { text: a.text, style: 'celebrate', sec: 5 } }].concat(fx(a)) }) },
  { id: 'gift-moment', cat: 'moments', name: 'A big gift saves a Moment', about: 'When a big gift comes in, the last moments of your LIVE are saved as a clip.',
    needs: ['moment.save'], ask: () => [Q.coins(1000), Q.every(30)],
    make: a => ({ name: a.minCoins + '+ coin gift saves a Moment', trigger: { type: 'gift' }, when: { minCoins: a.minCoins }, cooldown: a.every, busy: 'interrupt', steps: [{ action: 'moment.save' }] }) },
  { id: 'chat-moment', cat: 'moments', name: 'Moderators save a Moment from chat', about: 'A moderator types a word and the last moments are saved as a clip.',
    needs: ['moment.save'], ask: () => [Q.word('!clip'), Q.every(30)],
    make: a => ({ name: 'Moderators "' + a.word + '" saves a Moment', trigger: { type: 'chat', word: a.word }, when: { role: 'mod' }, cooldown: a.every, busy: 'interrupt', steps: [{ action: 'moment.save' }] }) },
  { id: 'intermission', cat: 'stream', name: 'Intermission on command', about: 'One press, or a moderator\'s word, puts your Intermission screen on; it goes off by itself after the time you pick.',
    needs: ['es.intermission'], ask: ctx => [{ key: 'how', label: 'How does it start?', type: 'select', def: 'press', options: [{ v: 'press', label: 'I press it (this page, a hotkey, Stream Deck or voice)' }, { v: 'mod', label: 'A moderator types a word in chat' }] }, Q.word('!brb', 'Chat word (if a moderator starts it)'), Q.secs(300, 'How long is the break?'), Q.back(ctx)],
    make: a => ({ name: 'Intermission for ' + Math.round(a.secs / 60 * 10) / 10 + ' min', trigger: a.how === 'mod' ? { type: 'chat', word: a.word } : { type: 'manual' }, when: { role: a.how === 'mod' ? 'mod' : 'any' }, busy: 'interrupt', steps: [{ action: 'es.intermission', args: { on: true } }], temp: { ms: a.secs * 1000, undo: [{ action: 'es.intermission', args: { on: false } }].concat(backSteps(a)) } }) },
  { id: 'clear-screen', cat: 'stream', name: 'Clear the screen for a while', about: 'One press takes everything LiveLobbi shows off stream, and brings it back after the time you pick.',
    needs: ['screen.hide', 'screen.show'], ask: () => [Q.secs(30, 'For how long?')],
    make: a => ({ name: 'Clear the screen for ' + a.secs + ' s', trigger: { type: 'manual' }, busy: 'interrupt', steps: [{ action: 'screen.hide' }], temp: { ms: a.secs * 1000, undo: [{ action: 'screen.show' }] } }) },
  { id: 'chat-layout', cat: 'stream', name: 'A chat word switches the layout', about: 'A moderator types a word and one of your layout sets goes on.',
    needs: [], ask: ctx => [Q.word('!layout'), { key: 'set', label: 'Which layout set?', type: 'select', def: 'set1', options: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({ v: 'set' + n, label: 'Layout set ' + n, off: need(ctx, 'set.' + n) })) }, Q.every(10)],
    make: a => ({ name: 'Moderators "' + a.word + '" switches to layout set ' + a.set.slice(3), trigger: { type: 'chat', word: a.word }, when: { role: 'mod' }, cooldown: a.every, busy: 'interrupt', steps: [{ action: 'set.' + a.set.slice(3) }] }) }
]

// ---------- a plain summary of any rule ----------
// "Flying Jet received -> wait if busy -> show and start Spin the Wheel -> after 20 s: put layout set 1 back"
export function describe(r, names = {}) {
  const t = r.trigger || {}, w = r.when || {}, parts = []
  const who = { follower: ' by a follower', sub: ' by a subscriber', mod: ' by a moderator' }[w.role] || ''
  const from = Array.isArray(w.users) && w.users.length ? ' from @' + w.users.slice(0, 3).join(', @') + (w.users.length > 3 ? ' and others' : '') : ''
  const when = {
    gift: () => (t.gift || 'Any gift') + (w.minCoins && !t.gift ? ' worth ' + w.minCoins + '+ coins' : w.minCoins > 1 ? ' (' + w.minCoins + '+ coins in all)' : '') + (w.minCount > 1 ? ', ' + w.minCount + ' or more at once' : '') + ' received' + ({ battle: ' during a battle (or 3 minutes after)', gamenight: ' while Game Night is on' }[w.during] || ''),
    chat: () => 'Chat says "' + (t.word || '') + '"', follow: () => 'Someone follows', share: () => 'Someone shares the LIVE', join: () => 'Someone joins',
    like: () => (t.likes ? t.likes + ' likes at once' : 'Likes come in'), sub: () => 'Someone subscribes', manual: () => 'You press it',
    battle: () => ({ win: 'You win a battle', lose: 'You lose a battle', draw: 'A battle ends in a draw' }[t.result || 'win'] || 'A battle ends')
  }[t.type]
  parts.push((when ? when() : 'Something happens') + who + from)
  if (r.cooldown) parts[0] += ' (at most once every ' + r.cooldown + ' s)'
  if (r.busy === 'wait') parts.push('wait if busy'); else if (r.busy === 'skip') parts.push('skip if busy'); else if (r.temp) parts.push('stop what is on')
  const step = s => {
    const a = s.args || {}
    const what = s.action === 'game.play' ? 'show and start ' + gname(a.id)
      : s.action === 'gn.nextgame' ? 'next game (Game Night)'
      : s.action === 'game.back' ? 'put back what was on before'
      : s.action === 'es.flash' ? 'flash "' + (a.text || '') + '"'
      : s.action === 'es.intermission' ? 'intermission ' + (a.on === false ? 'off' : 'on')
      : /^set\.[1-9]$/.test(s.action) ? 'layout set ' + s.action.slice(4)
      : /^tool\./.test(s.action) && MAIN[s.action.slice(5)] ? MAIN[s.action.slice(5)][2].toLowerCase() + ' (' + gname(s.action.slice(5)) + ')'
      : (names[s.action] || s.action).replace(/^./, c => c.toLowerCase())
    return (s.delay ? 'wait ' + Math.round(s.delay / 100) / 10 + ' s, ' : '') + what
  }
  for (const s of r.steps || []) parts.push(step(s))
  if (r.temp) {
    const undo = (r.temp.undo || []).map(s => /^set\.[1-9]$/.test(s.action) ? 'put layout set ' + s.action.slice(4) + ' back' : step(s))
    parts.push('after ' + Math.round(r.temp.ms / 1000) + ' s: ' + (undo.length ? undo.join(', ') : 'done'))
  }
  if (r.on === false) parts.push('(switched off)')
  return parts.join(' -> ')
}

export function makeCatalog({ actions, flow, can = () => true } = {}) {
  if (!actions || !flow) throw new Error('the catalog needs the action system and LobbiFlow')
  // the actions this account can use now (an action of a feature that is off is registered but not open)
  const ctx = () => { const L = actions.list().filter(a => !a.sensitive); return { open: new Set(L.map(a => a.id)), names: Object.fromEntries(L.map(a => [a.id, a.name])) } }
  const missing = (tp, c) => tp.needs.filter(id => !c.open.has(id))
  function list() {
    const c = ctx()
    const templates = TEMPLATES.map(tp => { const m = missing(tp, c); return { id: tp.id, cat: tp.cat, name: tp.name, about: tp.about, ok: !m.length, why: m.length ? 'Needs ' + [...new Set(m.map(partOf))].join(' and ') + ', which is not on for this account.' : '', ask: tp.ask(c) } })
    return { cats: CATS.map(([id, name]) => ({ id, name })), templates, rules: flow.list().map(r => ({ id: r.id, summary: describe(r, c.names) })) }
  }
  // a new id for a rule made from a template: the template's id, then -2, -3 ... if it is taken
  const freeId = base => { if (!flow.get(base)) return base; for (let n = 2; n < 100; n++) if (!flow.get(base + '-' + n)) return base + '-' + n; throw bad('too many flows from this template') }
  // the rule a template makes from these answers, checked as it would be saved (nothing is saved here)
  function build(id, answers = {}) {
    const tp = TEMPLATES.find(x => x.id === id); if (!tp) throw bad('unknown template')
    const c = ctx(), m = missing(tp, c); if (m.length) throw bad('This flow needs ' + [...new Set(m.map(partOf))].join(' and ') + ', which is not on for this account.')
    const a = {}; for (const q of tp.ask(c)) a[q.key] = answer(q, answers && typeof answers === 'object' ? answers : {})
    const raw = Object.assign({ id: freeId(tp.id), on: true }, tp.make(a))
    if (!raw.temp) delete raw.temp
    // every step a template made must be open for this account (a feature that is off would refuse it when it runs)
    for (const s of raw.steps.concat(raw.temp ? raw.temp.undo : [])) if (!c.open.has(s.action)) throw bad('This flow needs ' + partOf(s.action) + ', which is not on for this account.')
    const rule = flow.check(raw)
    return { rule, summary: describe(rule, c.names) }
  }
  const gate = () => { if (!can()) throw bad('off', 403) }
  const ops = {
    // {op: 'fromTemplate', id, answers, preview}: preview gives the rule and its summary without saving
    fromTemplate: j => { gate(); const b = build(String(j.id || ''), j.answers); if (j.preview) return { ok: true, preview: true, rule: b.rule, summary: b.summary }; const rule = flow.set(b.rule); return { ok: true, rule, summary: describe(rule, ctx().names) } },
    // {op: 'describe', rule}: the Advanced editor's check: the rule as it would be saved and its summary, or the reason
    describe: j => { gate(); const rule = flow.check(j.rule); return { ok: true, rule, summary: describe(rule, ctx().names) } }
  }
  function route(url, req, res, cors) {
    if (url.pathname !== '/api/flow/catalog') return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (!can()) { json({ ok: false, why: 'off' }, 403); return true }
    if (req.method !== 'GET') { json({ ok: false, why: 'use GET' }, 405); return true }
    json(Object.assign({ ok: true }, list())); return true
  }
  return { list, build, route, ops, describe: r => describe(r, ctx().names) }
}
