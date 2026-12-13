// Keyboard shortcuts: the 13 built-in ones, plus your own shortcut for any shared action on Ctrl+Alt+Shift (Cmd+Option+Shift
// on a Mac) and a letter, number or F1 to F12. Only real actions and allowed keys are kept, and a key is used once.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { makeLive } from '../live.mjs'
import { makeActions } from '../actions.mjs'
import { tally } from './tally.mjs'
const T = tally('hotkeys'), ok = T.ok
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llkeys-')), ran = []
const act = makeActions({ now: () => Date.now() })
act.register('tool.trivia', { name: 'Trivia: next question', cooldown: 0 }, () => { ran.push('trivia'); return true })
act.register('es.toggle', { name: 'Show or hide an element', cooldown: 0, args: { name: 'element' } }, a => { ran.push('toggle:' + a.name); return true })
let group = null
globalThis.LLD = { setKeyGroup: (g, list, run) => { group = { g, list, run } } }
const L = makeLive({ HOME, send: () => {}, isTest: () => false, songs: () => null, act })
const { EventEmitter } = await import('events')
const call = (p, body) => new Promise(resolve => {
  const req = new EventEmitter(); req.method = 'POST'; req.headers = { origin: 'http://localhost:8787' }
  const res = { writeHead() {}, end: d => resolve(JSON.parse(d)) }
  L.route(new URL('http://localhost:8787' + p), req, res, {}); req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end')
})
await new Promise(r => setTimeout(r, 1700))
ok(group && group.g === 'live' && group.list.length === 13 && group.list.every(k => /^CommandOrControl\+Alt\+[A-Z0-9]$/.test(k.key)), 'the 13 built-in shortcuts are registered on Ctrl+Alt (' + (group ? group.list.length : 0) + ')')
const r = await call('/api/live/keys', { custom: [
  { key: 't', act: 'tool.trivia' },
  { key: 'F5', act: 'es.toggle', args: { name: 'Webcam frame' } },
  { key: 'T', act: 'es.toggle', args: { name: 'twice' } },            // the same key twice: the first one stays
  { key: 'F13', act: 'tool.trivia' },                                  // not an allowed key
  { key: 'Q', act: 'account.reset' },                                  // not a registered action
  { key: 'W', act: 'tool.trivia', args: { 'bad key!': 1 } }
] })
ok(r.ok && r.keys.custom.length === 3 && r.keys.custom.map(c => c.key).join() === 'T,F5,W', 'only allowed keys and real actions are kept, each key once (' + r.keys.custom.map(c => c.key + '=' + c.act).join(', ') + ')')
ok(!('bad key!' in r.keys.custom[2].args), 'odd option names are dropped')
const own = group.list.filter(k => k.id.startsWith('c:'))
ok(own.length === 3 && own.every(k => /^CommandOrControl\+Alt\+Shift\+/.test(k.key)), 'your shortcuts use Ctrl+Alt+Shift so they never clash with the built-in ones')
group.run('c:T'); group.run('c:F5')
ok(ran.join() === 'trivia,toggle:Webcam frame', 'pressing them runs the action with its options (' + ran.join() + ')')
const L2 = makeLive({ HOME, send: () => {}, isTest: () => false, songs: () => null, act }); await new Promise(r => setTimeout(r, 1700))
ok(group.list.filter(k => k.id.startsWith('c:')).length === 3, 'your shortcuts are still there after the Bridge restarts')
await call('/api/live/keys', { on: false }); ok(group.list.length === 0, 'switching shortcuts off removes them all')
await call('/api/live/keys', { on: true }); ok(group.list.length === 16, 'and switching on brings back all 16')
void L2
// without access to shared actions (they are team-only while new): your shortcuts are kept but not registered, and none can be saved
let allowed = false; const L3 = makeLive({ HOME, send: () => {}, isTest: () => false, songs: () => null, act, actsOk: () => allowed }); await new Promise(r => setTimeout(r, 1700))
ok(group.list.length === 13 && !group.list.some(k => k.id.startsWith('c:')), 'without shared-action access only the 13 built-in shortcuts are registered')
allowed = true; L3.syncKeys(); ok(group.list.filter(k => k.id.startsWith('c:')).length === 3, 'and your shortcuts come back when the access does')
T.done(); process.exit(T.fail ? 1 : 0)
