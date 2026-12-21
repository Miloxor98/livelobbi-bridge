// LobbiFlow catalog: ready-made flows from a few answers, unavailable ones shown with the reason, plain summaries, the
// catalog API behind its own dev-only feature, and a template's flow running end to end (gifts sent together take turns).
import fs from 'fs'
import { makeActions, registerMain } from '../actions.mjs'
import { makeFlow } from '../flow.mjs'
import { makeCatalog, TEMPLATES, CATS, describe } from '../flowcat.mjs'
import { tally } from './tally.mjs'
const T = tally('flowcat'), ok = T.ok

// a clock and timers the test moves by hand (as in flow.mjs)
let t = 1000; const q = []; let tid = 0
const later = (fn, ms) => { const h = ++tid; q.push({ h, at: t + ms, fn }); return h }
const clear = h => { const i = q.findIndex(x => x.h === h); if (i >= 0) q.splice(i, 1) }
const advance = ms => { const end = t + ms; for (;;) { q.sort((a, b) => a.at - b.at); const n = q[0]; if (!n || n.at > end) break; q.shift(); t = Math.max(t, n.at); n.fn() } t = end }

// the Bridge's actions, as stand-ins that write down what they were asked to do. feats: the features this account has.
function bridge(feats = { essentials: true, moments: true, fx: true }, skip = [], air = null) {
  const said = []
  const A = makeActions({ now: () => t, can: f => !!feats[f] })
  // air: what the one LiveLobbi source last said is on stream (null: it never reported). Our own changes are written into it
  // like the source would report them.
  registerMain(A, ev => { said.push(ev.type + ':' + ev.cmd + (ev.game ? ':' + ev.game : '')); if (air && ev.type === 'livesrc' && ev.cmd === 'game') air.v = { game: ev.game } }, { onAir: () => air && air.v, now: () => t })
  const reg = (id, meta, fn) => { if (!skip.includes(id)) A.register(id, meta, fn) }
  for (const id of ['es.flash', 'es.intermission', 'es.show']) reg(id, { name: id, group: 'Essentials' }, a => { said.push(id + (a && a.text ? ':' + a.text : '') + (a && typeof a.on === 'boolean' ? ':' + a.on : '')) })
  reg('fx.random', { name: 'Play a random Overlay FX effect', feature: 'fx' }, () => { said.push('fx.random') })
  reg('moment.save', { name: 'Save a moment', cooldown: 3000 }, () => { said.push('moment.save') })
  reg('screen.hide', { name: 'Clear screen' }, () => { said.push('screen.hide') }); reg('screen.show', { name: 'Bring screen back' }, () => { said.push('screen.show') })
  for (let n = 1; n <= 9; n++) reg('set.' + n, { name: 'Layout set ' + n }, () => { said.push('set.' + n) })
  reg('danger.reset', { name: 'Reset everything', sensitive: true }, () => {})
  let flowOn = true
  const F = makeFlow({ actions: A, now: () => t, later, clear })
  const K = makeCatalog({ actions: A, flow: F, can: () => flowOn })
  return { A, F, K, said, off: v => { flowOn = !v } }
}

// ---- the catalog itself ----
ok(TEMPLATES.length >= 12, 'at least 12 ready-made flows (' + TEMPLATES.length + ')')
ok(CATS.every(([c]) => TEMPLATES.some(x => x.cat === c)) && TEMPLATES.every(x => CATS.some(([c]) => c === x.cat)), 'every category has flows, and every flow is in a category: ' + CATS.map(c => c[1]).join(', '))
ok(new Set(TEMPLATES.map(x => x.id)).size === TEMPLATES.length && TEMPLATES.every(x => /^[a-z][a-z0-9-]{0,30}$/.test(x.id)), 'template ids are unique and make valid rule ids')
for (const want of ['gift-wheel', 'battle-punish', 'gift-moment', 'follow-thanks', 'battle-win', 'chat-game', 'intermission']) ok(TEMPLATES.some(x => x.id === want), 'the catalog has ' + want)

// ---- every template builds a valid rule from its defaults (plus a gift name), and its summary is plain words ----
{
  const { K, F } = bridge()
  const L = K.list()
  ok(L.templates.every(x => x.ok && x.why === ''), 'with every feature on, every flow is available')
  ok(L.templates.every(x => x.ask.length >= 1 && x.ask.length <= 7), 'each flow asks a few questions (1 to 7)')
  ok(L.templates.every(x => x.ask.every(qq => qq.label && ['text', 'number', 'select'].includes(qq.type))), 'every question has a label and a plain kind (text, number or a choice)')
  for (const tp of TEMPLATES) {
    let b = null, err = ''; try { b = K.build(tp.id, { gift: 'Rose' }) } catch (e) { err = e.message }
    ok(b && b.rule.id.startsWith(tp.id) && b.rule.steps.length >= 1, tp.id + ': its defaults make a valid rule' + (err ? ' (' + err + ')' : ''))
    ok(b && !/undefined|NaN|\[object/.test(b.summary + b.rule.name), tp.id + ': summary and name are plain words: ' + (b && b.summary))
    ok(b && !F.get(b.rule.id), tp.id + ': building it saves nothing')
  }
}

// ---- the questions turn into the right rule ----
{
  const { K } = bridge()
  const b = K.build('gift-wheel', { gift: 'Flying Jet', busy: 'wait', secs: 20, back: 'set1' })
  ok(b.rule.trigger.type === 'gift' && b.rule.trigger.gift === 'Flying Jet' && b.rule.busy === 'wait' && b.rule.steps[0].action === 'game.play' && b.rule.steps[0].args.id === 'wheel', 'gift-wheel: which gift, wait if busy, show and spin the wheel')
  ok(b.rule.temp.ms === 20000 && b.rule.temp.undo.length === 1 && b.rule.temp.undo[0].action === 'set.1', 'and afterwards the chosen layout set comes back')
  ok(b.summary === 'Flying Jet received -> wait if busy -> show and start Spin the Wheel -> after 20 s: put layout set 1 back', 'its summary reads like the creator would say it', b.summary)
  const n = K.build('gift-wheel', { gift: 'Rose', back: 'none', busy: 'skip' }); ok(n.rule.temp.undo.length === 0 && n.rule.busy === 'skip' && /skip if busy/.test(n.summary) && /after 20 s: done/.test(n.summary), '"leave things as they are" puts nothing back; skip if busy')
  const g = K.build('chat-game', { word: '!Trivia', who: 'mod', game: 'trivia', every: 90 }); ok(g.rule.trigger.word === '!trivia' && g.rule.when.role === 'mod' && g.rule.cooldown === 90 && g.rule.steps[0].args.id === 'trivia', 'chat-game: the word, moderators only, the game and the cooldown')
  ok(/^Chat says "!trivia" by a moderator \(at most once every 90 s\) -> skip if busy -> show and start Trivia Rush/.test(g.summary), 'its summary', g.summary)
  const c = K.build('gift-wheel', { gift: 'Rose', minCount: 5 }); ok(c.rule.when.minCount === 5 && /5 or more at once/.test(c.summary), 'how many at once')
  const m = K.build('gift-moment', { minCoins: 2000 }); ok(m.rule.trigger.gift === '' && m.rule.when.minCoins === 2000 && /^Any gift worth 2000\+ coins received/.test(m.summary) && m.rule.steps[0].action === 'moment.save', 'big gift saves a Moment: any gift of 2000 coins or more')
  const i = K.build('intermission', { how: 'press', secs: 600 }); ok(i.rule.trigger.type === 'manual' && i.rule.temp.ms === 600000 && i.rule.temp.undo[0].action === 'es.intermission' && i.rule.temp.undo[0].args.on === false, 'intermission on command: by a press, and it goes off by itself after the break')
  ok(/^You press it -> stop what is on -> intermission on -> after 600 s: intermission off/.test(i.summary), 'its summary', i.summary)
  const im = K.build('intermission', { how: 'mod', word: '!BRB' }); ok(im.rule.trigger.type === 'chat' && im.rule.trigger.word === '!brb' && im.rule.when.role === 'mod', 'or a moderator\'s word')
  { const au = K.build('battle-win', { how: 'auto', text: 'GG', effect: 'none' })
    ok(au.rule.trigger.type === 'battle' && au.rule.trigger.result === 'win' && /^You win a battle -> /.test(au.summary), 'battle win, "by itself": the rule starts when the creator wins a battle (FLOW-BATTLE-1)', au.summary) }
  const w = K.build('battle-win', { text: 'GG', effect: 'random' }); ok(w.rule.trigger.type === 'manual' && w.rule.steps.map(s => s.action).join() === 'es.flash,fx.random', 'battle win: a press flashes the words, then an effect')
  const p = K.build('battle-punish', { gift: 'Lion' }); ok(p.rule.steps[0].action === 'tool.battle' && /spin the punishment wheel \(Battle Tools\)/.test(p.summary), 'punishment wheel: the Battle Tools wheel', p.summary)
  const nx = K.build('gift-next', { gift: 'Rose', tool: 'trivia' }); ok(nx.rule.steps[0].action === 'tool.trivia' && /next question \(Trivia Rush\)/.test(nx.summary), 'a gift moves the game on', nx.summary)
  // numbers are held to their limits, text is trimmed and cleaned
  ok(K.build('gift-wheel', { gift: 'Rose', secs: 999999 }).rule.temp.ms === 3600000 && K.build('gift-wheel', { gift: 'Rose', secs: 'abc' }).rule.temp.ms === 20000, 'a number out of range is held to the limit; a nonsense number takes the default')
  ok(K.build('gift-thanks', { gift: '  <b>Rose</b> ', text: 'HI "you"' }).rule.trigger.gift === 'bRose/b' && K.build('gift-thanks', { gift: 'Rose', text: 'HI "you"' }).rule.steps[0].args.text === 'HI you', 'text answers are trimmed and lose characters that could break a page')
  // refused, with a plain reason
  const why = (id, a) => { try { K.build(id, a); return '' } catch (e) { return e.message } }
  ok(/Please answer "Which gift\?"/.test(why('gift-wheel', {})), 'a missing gift name is asked for in plain words')
  ok(/Pick one of the choices/.test(why('gift-wheel', { gift: 'Rose', busy: 'sometimes' })), 'an answer that is not one of the choices is refused')
  ok(/Pick one of the choices/.test(why('gift-game', { gift: 'Rose', game: 'notagame' })), 'a game that does not exist is refused')
  ok(/unknown template/.test(why('nope', {})), 'an unknown template is refused')
  ok(why('gift-wheel', null) !== '' && why('gift-wheel', 'x') !== '', 'answers that are not an object do not crash (the gift is still missing)')
}

// ---- unavailable flows are listed, greyed out with the reason, never hidden ----
{
  const { K } = bridge({ essentials: true, moments: true, fx: false }, ['moment.save'])
  const L = K.list(), by = id => L.templates.find(x => x.id === id)
  ok(L.templates.length === TEMPLATES.length, 'every flow is still listed when some cannot be used')
  ok(by('gift-effect').ok === false && /Overlay FX/.test(by('gift-effect').why), 'a flow whose action belongs to a feature that is off says so (Overlay FX)', by('gift-effect').why)
  ok(by('gift-moment').ok === false && /Lobbi Moments/.test(by('gift-moment').why), 'a flow whose action is not registered says so (Lobbi Moments)')
  ok(by('gift-wheel').ok === true, 'the others stay available')
  const eff = by('battle-win').ask.find(x => x.key === 'effect').options.find(o => o.v === 'random')
  ok(!!eff && /Overlay FX/.test(eff.off), 'a choice that needs a feature that is off is shown, greyed out, with the reason')
  let e = ''; try { K.build('battle-win', { effect: 'random' }) } catch (x) { e = x.message } ok(/Overlay FX/.test(e), 'and picking it anyway is refused')
  e = ''; try { K.build('gift-moment', {}) } catch (x) { e = x.message } ok(/Lobbi Moments/.test(e), 'building an unavailable flow is refused with the reason')
  ok(K.build('battle-win', { effect: 'none' }).rule.steps.length === 1, 'without the effect it still works')
}
{
  const { K } = bridge({ essentials: false, moments: true, fx: true })
  const L = K.list(); ok(L.templates.filter(x => !x.ok).every(x => /Essentials/.test(x.why)) && !L.templates.find(x => x.id === 'follow-thanks').ok, 'with Essentials off, the flows that flash words say they need Essentials')
}

// ---- saving: ids never clash; the list shows each rule's summary ----
{
  const { K, F } = bridge()
  const a = K.ops.fromTemplate({ id: 'gift-wheel', answers: { gift: 'Rose' } }), b = K.ops.fromTemplate({ id: 'gift-wheel', answers: { gift: 'Lion' } })
  ok(a.ok && b.ok && a.rule.id === 'gift-wheel' && b.rule.id === 'gift-wheel-2' && F.get('gift-wheel').trigger.gift === 'Rose' && F.get('gift-wheel-2').trigger.gift === 'Lion', 'a second flow from the same template gets its own id; nothing is overwritten')
  const pv = K.ops.fromTemplate({ id: 'follow-thanks', answers: {}, preview: true }); ok(pv.ok && pv.preview && !F.get('follow-thanks') && /^Someone follows/.test(pv.summary), 'preview: the rule and its summary, nothing saved')
  ok(K.list().rules.length === 2 && K.list().rules[1].summary.startsWith('Lion received'), 'the list gives each saved flow\'s summary')
  F.set(Object.assign({}, F.get('gift-wheel'), { on: false })); ok(/\(switched off\)$/.test(K.describe(F.get('gift-wheel'))), 'a switched-off flow says so in its summary')
  // the Advanced editor's check
  const d = K.ops.describe({ rule: { id: 'mine', trigger: { type: 'chat', word: 'hi' }, steps: [{ action: 'es.flash', args: { text: 'HI' } }, { action: 'fx.random', delay: 1500 }] } })
  ok(d.ok && d.summary === 'Chat says "hi" -> flash "HI" -> wait 1.5 s, play a random Overlay FX effect' && !F.get('mine'), 'describe: an edited rule is checked and summarised, not saved', d.summary)
  let e = ''; try { K.ops.describe({ rule: { id: 'mine', trigger: { type: 'chat', word: 'hi' }, steps: [{ action: 'danger.reset' }] } }) } catch (x) { e = x.message } ok(/button/.test(e), 'describe refuses a sensitive action with the same reason a save gives')
  // summaries for every kind of trigger
  const s = r => describe(Object.assign({ steps: [{ action: 'x.y' }] }, r), { 'x.y': 'Do the thing' })
  ok(s({ trigger: { type: 'share' } }) === 'Someone shares the LIVE -> do the thing' && s({ trigger: { type: 'join' } }).startsWith('Someone joins') && s({ trigger: { type: 'sub' } }).startsWith('Someone subscribes') && s({ trigger: { type: 'like', likes: 50 } }).startsWith('50 likes at once'), 'share, join, sub and like read plainly')
  ok(s({ trigger: { type: 'gift', gift: 'Rose' }, when: { users: ['ann', 'bo'] } }).startsWith('Rose received from @ann, @bo'), 'named viewers read plainly')
}

// ---- "Put back what was on before" (FLOW-BACK-1): no layout set needed, the game that was on comes back ----
{
  const air = { v: { game: 'trivia' } }, { K, F, said } = bridge(undefined, [], air)
  const b = K.build('gift-wheel', { gift: 'Flying Jet', busy: 'wait', secs: 20, back: 'before' })
  ok(b.ok !== false && b.rule.temp.undo.length === 1 && b.rule.temp.undo[0].action === 'game.back', 'the answer "Put back what was on before" becomes one undo step')
  ok(b.summary === 'Flying Jet received -> wait if busy -> show and start Spin the Wheel -> after 20 s: put back what was on before', 'and the summary says so in plain words', b.summary)
  K.ops.fromTemplate({ id: 'gift-wheel', answers: { gift: 'Flying Jet', busy: 'wait', secs: 20, back: 'before' } })
  const jet = (id, user) => F.handle({ id, type: 'gift', user, gift: 'Flying Jet', coins: 1000, count: 1, role: 'viewer' })
  ok(jet('b1', 'ann').ran.join() === 'gift-wheel' && said.splice(0).join() === 'livesrc:game:wheel', 'Trivia is on; a Flying Jet puts the wheel on stream')
  jet('b2', 'bob')
  advance(20000); ok(said.splice(0).join() === 'livesrc:game:trivia,livesrc:game:wheel', 'after 20 s Trivia comes back, then the waiting spin starts', said.join())
  advance(20000); ok(said.splice(0).join() === 'livesrc:game:trivia' && air.v.game === 'trivia' && F.status().temp === null, 'and after the second spin Trivia is back again, not the wheel')
  // nothing was on before: afterwards nothing is on
  air.v = { game: '' }; t += 10000
  jet('b3', 'cat'); said.splice(0); advance(20000); ok(said.splice(0).join() === 'livesrc:game' && air.v.game === '', 'with nothing on before, the wheel is taken off again afterwards')
  // the creator picks another game by hand during the activity: that choice stands
  air.v = { game: 'trivia' }; t += 10000
  jet('b4', 'dan'); said.splice(0); t += 7000; air.v = { game: 'hangon' }; advance(13000)
  ok(said.splice(0).join() === '' && air.v.game === 'hangon', 'a game the creator switched to by hand in the meantime is left alone')
  F.stopAll()
}

// ---- end to end: two Flying Jets sent together take turns, and the layout comes back between them ----
{
  const { K, F, said } = bridge()
  K.ops.fromTemplate({ id: 'gift-wheel', answers: { gift: 'Flying Jet', busy: 'wait', secs: 20, back: 'set1' } })
  const jet = (id, user) => F.handle({ id, type: 'gift', user, gift: 'Flying Jet', coins: 1000, count: 1, role: 'viewer' })
  ok(jet('e1', 'ann').ran.join() === 'gift-wheel' && said.splice(0).join() === 'livesrc:game:wheel', 'the first Flying Jet puts the wheel on stream')
  ok(jet('e2', 'bob').ran.join() === 'gift-wheel' && said.splice(0).join() === '' && F.status().queued.length === 1, 'the second waits its turn')
  advance(20000); ok(said.splice(0).join() === 'set.1,livesrc:game:wheel', 'after 20 s layout set 1 comes back, then the second spin starts')
  advance(20000); ok(said.splice(0).join() === 'set.1' && F.status().temp === null, 'and after that one, the layout comes back again')
  F.stopAll()
}

// ---- the catalog API, dev only ----
{
  const { K, F, off } = bridge()
  const get = path => new Promise(res => { const r = { writeHead(c) { this.code = c }, end(b) { res({ code: r.code, body: JSON.parse(b) }) } }; const h = K.route({ pathname: path }, { method: 'GET' }, r, {}); if (!h) res(null) })
  const post = (body, okOrigin = () => true) => new Promise(res => {
    const rq = { method: 'POST', headers: {}, on(ev, fn) { if (ev === 'data') setTimeout(() => fn(JSON.stringify(body)), 0); if (ev === 'end') setTimeout(fn, 1) } }
    F.route({ pathname: '/api/flow' }, rq, { writeHead(c) { this.code = c }, end(b) { res({ code: this.code, body: JSON.parse(b) }) } }, {}, { okOrigin, token: () => 'k', ops: K.ops })
  })
  let a = await get('/api/flow/catalog'); ok(a.code === 200 && a.body.templates.length === TEMPLATES.length && a.body.cats.length === CATS.length, 'GET /api/flow/catalog lists the categories and flows')
  ok(await get('/api/flow') === null, 'other paths are left to the other routes')
  a = await post({ op: 'fromTemplate', id: 'gift-wheel', answers: { gift: 'Rose' } }); ok(a.code === 200 && a.body.ok && F.get('gift-wheel'), 'POST fromTemplate saves the flow')
  a = await post({ op: 'fromTemplate', id: 'gift-wheel', answers: {} }); ok(a.code === 400 && /Please answer/.test(a.body.why), 'a missing answer is refused with a plain reason')
  a = await post({ op: 'describe', rule: { id: 'x', trigger: { type: 'follow' }, steps: [{ action: 'nope.nope' }] } }); ok(a.code === 400 && /unknown action/.test(a.body.why), 'describe refuses an action that does not exist')
  a = await post({ op: 'fromTemplate', id: 'follow-thanks', answers: {} }, () => false); ok(a.code === 403 && a.body.why === 'wrong key' && !F.get('follow-thanks'), 'a page that is not LiveLobbi, without the key, cannot add a flow')
  off(true)
  a = await get('/api/flow/catalog'); ok(a.code === 403, 'with the flow feature off, the catalog says off')
  a = await post({ op: 'fromTemplate', id: 'follow-thanks', answers: {} }); ok(a.code === 403 && a.body.why === 'off' && !F.get('follow-thanks'), 'and a flow cannot be made from a template')
  a = await post({ op: 'describe', rule: { id: 'x', trigger: { type: 'follow' }, steps: [{ action: 'es.flash' }] } }); ok(a.code === 403, 'nor checked in the editor')
}

// ---- the Bridge wires it: dev-only feature 'flow', the catalog route gated, its ops behind the flow route's checks ----
{
  const core = fs.readFileSync(new URL('../core.mjs', import.meta.url), 'utf8'), feats = fs.readFileSync(new URL('../features.mjs', import.meta.url), 'utf8')
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  ok(/^\s*flow: 'dev',/m.test(feats), 'flow is a dev-only feature')
  ok(/makeCatalog\(\{ actions: ACT, flow: FLOW, can: \(\) => FEAT\.can\('flow'\) \}\)/.test(core), 'the catalog follows the flow feature')
  ok(/p === '\/api\/flow\/catalog' && !FEAT\.can\('flow'\)\) return off\(\)/.test(core), 'for an account without it, the catalog answers as if it did not exist')
  ok(core.indexOf('FLOWCAT.route(') > 0 && core.indexOf('FLOWCAT.route(') < core.indexOf('FLOW.route(') && /ops: FLOWCAT\.ops/.test(core), 'its route comes before the flow route, and its ops go through the flow route\'s origin and key check')
  ok(pkg.build.files.includes('flowcat.mjs'), 'flowcat.mjs is packed into the app')
}
T.done()
