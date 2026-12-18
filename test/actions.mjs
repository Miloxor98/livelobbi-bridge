// The shared action system: every input runs the same action once, cooldowns and duplicate keys hold, sensitive actions
// never run from voice or a link, and there is a history for troubleshooting.
import { makeActions } from '../actions.mjs'
import { tally } from './tally.mjs'
const T = tally('actions'), ok = T.ok
let t = 1000; const sent = [], A = makeActions({ send: e => sent.push(e), now: () => t })
let n = 0; A.register('es.flash', { name: 'Flash', group: 'Essentials', cooldown: 1500 }, () => { n++ })
A.register('data.reset', { name: 'Reset everything', sensitive: true }, () => { n += 100 })
ok(A.run('es.flash', { text: 'x2' }, { src: 'voice' }).ok && n === 1, 'a voice command runs the action')
ok(A.run('es.flash', { text: 'x2' }, { src: 'hotkey' }).why === 'cooldown' && n === 1, 'the same action again inside its cooldown does not repeat (a partial phrase heard twice)')
t += 2000; ok(A.run('es.flash', { text: 'x2' }, { src: 'deck', key: 'k1' }).ok && A.run('es.flash', { text: 'x3' }, { src: 'deck', key: 'k1' }).why === 'duplicate', 'one request arriving twice (two overlays, two copies) runs once')
ok(A.run('data.reset', {}, { src: 'voice' }).ok === false && A.run('data.reset', {}, { src: 'deck' }).ok === false && n === 2, 'sensitive actions never run from voice or a Stream Deck link')
ok(A.run('data.reset', {}, { src: 'button' }).ok && n === 102, 'only from a button in the app')
ok(A.run('nope').why === 'unknown action', 'unknown actions are refused')
ok(A.history().length >= 6 && A.history()[0].id === 'nope', 'every attempt is in the history, newest first')
ok(sent.filter(e => e.type === 'llaction').length === 3, 'pages are told what ran')
ok(A.list().some(a => a.id === 'data.reset' && a.sensitive), 'the list says which ones are sensitive')
// each tool's main press, as a shared action
{
  const { MAIN, registerMain } = await import('../actions.mjs'), fs = await import('fs')
  let t2 = 5000; const out = [], B2 = makeActions({ send: e => out.push(e), now: () => t2 }), ids = registerMain(B2, e => out.push(e))
  const tools = ids.filter(id => id.startsWith('tool.'))
  ok(tools.length === 43 && tools.length === Object.keys(MAIN).length && ['minority', 'capfact', 'dares', 'dontmove', 'passbomb', 'king'].every(k => ids.includes('tool.' + k)) && ids.every(id => B2.has(id)) && B2.list().filter(a => a.id.startsWith('tool.') && a.group === 'Games and tools').length === 43, 'every tool\'s main press is registered as a shared action (' + tools.length + ')')
  ok(['gn.nextgame', 'game.play', 'arcade.start', 'arcade.pause', 'arcade.resume', 'arcade.restart'].every(id => ids.includes(id) && B2.has(id)), 'and the Game Night, compound and Arcade actions (Assignment 01 task 6, Assignment 02 task 10)')
  let r = B2.run('tool.trivia', {}, { src: 'voice' }); ok(r.ok && JSON.stringify(out[0]) === JSON.stringify({ type: 'tq', cmd: 'next' }) && out[1].type === 'llaction' && out[1].id === 'tool.trivia', 'tool.trivia sends the overlay the same message its control page sends: ' + JSON.stringify(out[0]))
  r = B2.run('tool.trivia', {}, { src: 'deck' }); ok(!r.ok && r.why === 'cooldown' && out.length === 2, 'pressed twice at once: one question is skipped, not two')
  t2 += 1300; ok(B2.run('tool.trivia', {}, { src: 'hotkey' }).ok && out.filter(e => e.type === 'tq').length === 2, 'after the short wait it runs again')
  const bad = Object.entries(MAIN).filter(([id, [type, cmd, name]]) => { out.length = 0; t2 += 2000; const x = B2.run('tool.' + id, {}, { src: 'button' }); return !(x.ok && out[0].type === type && out[0].cmd === cmd && name.length > 3 && !/[—–]/.test(name)) })
  ok(!bad.length, 'each of them sends its own tool\'s message and has a plain name' + (bad.length ? ': ' + bad.map(b => b[0]).join(', ') : ''))
  ok(!B2.list().some(a => a.id.startsWith('tool.') && a.sensitive), 'none of them is a sensitive action, so voice and Stream Deck may run them')
  // the site's list (assets/ctl.js, LLV2.MAIN) must say the same, where that file has it
  const site = (process.env.LL_SITE_REPO || '').replace(/\/?$/, '/'), f = site + 'assets/ctl.js', src = site.length > 1 && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''
  const m = /LLV2\.MAIN = \{([\s\S]*?)\n\}/.exec(src)
  if (!m) console.log('  skipped: comparing with the site\'s LLV2.MAIN (this site folder does not have it yet; it is on the control pages branch)')
  else { const theirs = {}; for (const x of m[1].matchAll(/(\w+): \['([^']+)', '([^']+)', '([^']+)'\]/g)) theirs[x[1]] = [x[2], x[3], x[4]]; ok(JSON.stringify(theirs) === JSON.stringify(MAIN), 'the Bridge\'s list and the site\'s LLV2.MAIN are the same') }
}
// O03: every way in reaches the same action with the same result, and a feature that is off is refused from every way in
{
  let c = 0, on = true; const tt = 50000
  const B = makeActions({ send: () => {}, now: () => tt, can: f => f !== 'essentials' || on })
  B.register('es.show', { name: 'Show', group: 'Essentials', cooldown: 0 }, () => { c++ })
  B.register('arcade.start', { name: 'Start', group: 'Arcade', cooldown: 0 }, () => { c++ })
  B.register('acct.delete', { name: 'Delete', sensitive: true, cooldown: 0 }, () => { c += 1000 })
  const SRC = ['button', 'hotkey', 'deck', 'voice', 'typed', 'set', 'auto', 'test']
  c = 0; const res = SRC.map(src => B.run('arcade.start', {}, { src }).ok)
  ok(res.every(Boolean) && c === SRC.length, 'one action runs from all eight ways in (button, hotkey, deck, voice, typed, set, auto, test)')
  ok(B.run('arcade.start', {}, { src: 'telepathy' }).why === 'unknown source' && c === SRC.length, 'an unknown way in is refused')
  c = 0; const sens = SRC.map(src => B.run('acct.delete', {}, { src }).ok)
  ok(JSON.stringify(sens) === JSON.stringify([true, false, false, false, false, false, false, true]) && c === 2000, 'a sensitive action runs only from a button and from the test harness')
  on = false; c = 0
  ok(SRC.every(src => B.run('es.show', {}, { src }).ok === false) && c === 0, 'a feature that is off refuses its actions from every way in')
  ok(!B.list().some(a => a.id === 'es.show') && B.list().some(a => a.id === 'arcade.start'), 'and leaves them out of the list')
  on = true; ok(B.run('es.show', {}, { src: 'deck' }).ok, 'the same action runs again when the feature comes back')
  ok(B.history().filter(h => h.id === 'es.show' && !h.ok).length === 8, 'every refusal is in the history for troubleshooting')
}
// ACT-1: through the web route, a request carrying the Stream Deck key (not from a LiveLobbi page) is always a deck press
{
  let c = 0; const R = makeActions({ send: () => {}, now: () => 90000 })
  R.register('acct.wipe', { name: 'Wipe', sensitive: true, cooldown: 0 }, () => { c++ })
  R.register('es.flash', { name: 'Flash', cooldown: 0 }, () => {})
  const call = (body, page) => new Promise(done => {
    const h = {}; const req = { method: 'POST', headers: {}, on(ev, fn) { h[ev] = fn } }
    const res = { writeHead(code) { this.code = code }, end(b) { done({ code: this.code, body: JSON.parse(b) }) } }
    R.route({ pathname: '/api/act' }, req, res, {}, { okOrigin: () => page, token: () => 'KEY' })
    h.data(JSON.stringify(body)); h.end()
  })
  const viaKey = []
  for (const src of [undefined, 'button', 'test', 'deck', 'voice']) viaKey.push((await call({ id: 'acct.wipe', k: 'KEY', src }, false)).body.ok)
  ok(viaKey.every(x => x === false) && c === 0, 'with the Stream Deck key, a sensitive action never runs, whatever source the request claims')
  ok(R.history().slice(0, 5).every(h => h.src !== 'button' && h.src !== 'test'), 'and it is written down as a deck press, never a button or a test')
  ok((await call({ id: 'es.flash', k: 'KEY' }, false)).body.ok, 'an ordinary action still runs from the deck')
  ok((await call({ id: 'acct.wipe', k: 'WRONG' }, false)).code === 403, 'a wrong key is refused')
  ok((await call({ id: 'acct.wipe' }, true)).body.ok && c === 1, 'a button pressed in a LiveLobbi page can still run it')
}
T.done(); process.exit(T.fail ? 1 : 0)
