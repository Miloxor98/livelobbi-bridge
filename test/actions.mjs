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
T.done(); process.exit(T.fail ? 1 : 0)
