// An update keeps what the Bridge itself saves (UPG-1): automations, layout sets, screen areas and layout mode, voice commands,
// song settings, Test mode, lessons, the Float window and this LIVE's count. The PUBLIC version's own code (its release tag,
// taken from git) writes each file; this version's code reads it, changes nothing on the way in, and can still save. Then the other
// way round: files this version wrote are opened by the public one, for a creator who goes back. The browser side of an
// update (themes, positions, lists, backups) is test/sync-upgrade.mjs. No Bridge runs, no network.
import './no-net.mjs'
import { execFileSync } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'; import { pathToFileURL, fileURLToPath } from 'url'
import { tally } from './tally.mjs'; import { publicBridge } from './public-ref.mjs'
const T = tally('upgrade-settings'), ok = (c, m, x) => { T.ok(c, m); if (!c && x !== undefined) console.log('     ', JSON.stringify(x).slice(0, 400)) }
const HERE = fileURLToPath(new URL('..', import.meta.url)), tmp = n => fs.mkdtempSync(path.join(os.tmpdir(), n)), OLD = tmp('llpubmod-'), made = [OLD]
const git = (...a) => execFileSync('git', ['-C', HERE, ...a], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 30 })
const REF = publicBridge(HERE)
try { execFileSync('tar', ['-x', '-C', OLD], { input: git('archive', REF, '--', ...git('ls-tree', '--name-only', REF).toString().split('\n').filter(f => /\.(mjs|cjs|json|html)$/.test(f))) }) }
catch { console.log('upgrade-settings: passed 0, failed 0, skipped 1  (the public version, its release tag, is not in this copy of the repository)'); process.exit(0) }
fs.symlinkSync(path.join(HERE, 'node_modules'), path.join(OLD, 'node_modules'))
const load = async dir => { const m = f => import(pathToFileURL(path.join(dir, f)).href); return { actions: await m('actions.mjs'), flow: await m('flow.mjs'), cat: await m('flowcat.mjs'), live: await m('live.mjs'), layout: await m('layout.mjs'), test: await m('testmode.mjs'), voice: await m('voice.mjs'), songs: await m('songs.mjs'), school: await m('school.mjs'), float: await m('float.mjs') } }
const PUB = await load(OLD), NEW = await load(HERE), wait = ms => new Promise(r => setTimeout(r, ms)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b), copy = x => JSON.parse(JSON.stringify(x)), read = (H, f) => JSON.parse(fs.readFileSync(path.join(H, f), 'utf8'))
// the parts of a Bridge that own a settings file, over one data folder
const open = (V, HOME) => { const send = () => {}, act = V.actions.makeActions({ send }); V.actions.registerMain(act, send)
  for (const id of ['es.flash', 'moment.save', 'fx.random', 'screen.hide', 'screen.show', 'es.intermission']) if (!act.has(id)) act.register(id, { name: id }, () => {}); for (let n = 1; n <= 9; n++) if (!act.has('set.' + n)) act.register('set.' + n, { name: 'Layout set ' + n }, () => {})
  const FF = path.join(HOME, 'flow.json'), flow = V.flow.makeFlow({ actions: act, load: () => JSON.parse(fs.readFileSync(FF, 'utf8')), save: d => fs.writeFileSync(FF, JSON.stringify(d)) }); const loaded = fs.existsSync(FF) ? flow.restore() : null
  return { flow, loaded, cat: V.cat.makeCatalog({ actions: act, flow }), live: V.live.makeLive({ HOME, send, isTest: () => false, songs: () => null }), layout: V.layout.makeLayout({ HOME, who: () => 'milo', send }), tm: V.test.makeTestMode({ HOME, send }), voice: V.voice.makeVoice({ HOME, act, allowed: () => false }), songs: V.songs.makeSongs({ HOME, send }), school: V.school.makeSchool({ HOME }), float: V.float.makeFloat({ HOME }) } }
const post = (route, p, body) => new Promise(done => { const h = {}, req = { method: 'POST', headers: { origin: 'http://localhost:8787', host: 'localhost:8787' }, on: (e, f) => { h[e] = f; if (e === 'end') setImmediate(() => { h.data && h.data(JSON.stringify(body)); f() }) }, destroy() {} }; let out = ''
  const res = { writeHead() {}, end: s => { out += s || ''; try { done(JSON.parse(out)) } catch { done(out) } } }; if (route(new URL('http://localhost:8787' + p), req, res, {}, { okOrigin: () => true, token: () => '' }) === false) done(null) })
async function fill(o, HOME) {
  // 3.4.3 has no "Put back what was on before" yet, only a layout set to go back to
  const back = (() => { try { o.cat.ops.fromTemplate({ id: 'gift-wheel', answers: { gift: 'Doughnut', back: 'before' } }); o.flow.list().forEach(r => o.flow.remove(r.id)); return 'before' } catch { return 'set1' } })()
  for (const [id, a] of [['gift-wheel', { gift: 'Doughnut', back }], ['battle-punish', { gift: 'Galaxy' }], ['gift-next', { gift: 'Rose', tool: 'trivia' }], ['chat-game', { word: '!trivia', game: 'trivia' }], ['sub-celebrate', {}]]) o.cat.ops.fromTemplate({ id, answers: a })
  o.flow.set({ id: 'mine', name: 'My own', trigger: { type: 'gift', gift: 'Corgi' }, when: { minCoins: 100, minCount: 2, role: 'sub', users: ['ann'] }, cooldown: 9, userCooldown: 4, steps: [{ action: 'set.2', delay: 1500 }], temp: { ms: 9000, undo: [{ action: 'set.1' }] } })
  await post(o.live.route, '/api/live/sets/save', { name: 'Battle', onAir: 'scoreboard', extra: ['battle'], always: { essentials: true }, lay: { bt: { w: { x: 12, y: 34, s: 1.2 } } } }); await post(o.live.route, '/api/live/sets/save', { name: 'Chill', onAir: 'essentials' })
  await post(o.live.route, '/api/live/keys', { on: false })
  for (let i = 0; i < 5; i++) o.live.onEvent({ type: 'gift', user: { id: 'g' + i, name: 'Gifter ' + i }, coins: 100 * (i + 1), count: 1 }); o.live.onEvent({ type: 'follow', user: { id: 'f' } })
  o.layout.set({ mode: 'compact', profiles: { regular: [{ id: 'face', x: 300, y: 310, w: 400, h: 500 }], battle: [{ id: 'face', x: 10, y: 320, w: 500, h: 520 }] } })
  o.tm.configure({ level: 'busy', autoBattle: false })
  o.voice.command({ op: 'add', cmd: { name: 'Doubles', phrases: ['double points now'], action: { id: 'set.3', args: {} }, cooldown: 7 } })
  await post(o.songs.route, '/api/songs/config', { opts: { max: 7 } }); await post(o.school.route, '/api/school', { done: { lobbiview: 1 } })
  await wait(1500) }
const rules = o => o.flow.list().map(copy).sort((a, b) => a.id < b.id ? -1 : 1), files = H => Object.fromEntries(['sets.json', 'layout.json', 'songs.json', 'test.json', 'school.json', 'float.json', 'voice/config.json'].filter(f => fs.existsSync(path.join(H, f))).map(f => [f, read(H, f)]))
// every value the first one holds is still the same in the second (a newer version may add fields)
const kept = (a, b, at = '') => a && typeof a === 'object' ? (b && typeof b === 'object' ? Object.keys(a).flatMap(k => kept(a[k], b[k], at + '.' + k)) : [at]) : a === b ? [] : [at]
async function move(from, to, HOME, label, drops = /^$/) {
  const a = open(from, HOME); await fill(a, HOME); const was = { rules: rules(a), files: files(HOME), lay: copy(a.layout.get()), test: copy(a.tm.config()), cmds: copy(a.voice.state().commands), rec: copy(a.live.recap()) }
  ok(was.rules.length === 6 && Object.keys(was.files).length >= 5 && was.files['sets.json'].list.length === 2 && was.rec.total === 1500, label + ': six automations, two layout sets, screen areas, a voice command and 1,500 coins are saved first', { r: was.rules.length, f: Object.keys(was.files), t: was.rec.total })
  const b = open(to, HOME), now = rules(b)
  ok(b.loaded.loaded === 6 && b.loaded.skipped === 0 && !kept(was.rules, now).filter(k => !drops.test(k)).length, label + ': every automation is there with its gift, limits, delays and "put back"', { loaded: b.loaded, diff: kept(was.rules, now) })
  // .zones is the list of names, .defaults the areas the Bridge suggests to someone who has marked none (they changed with the layout
  // system: head in the middle), .framing the Solo or Battle button and .battleId the battle that is on, which are never saved. None of them is the creator's own.
  const L = kept(was.lay, copy(b.layout.get())).filter(k => k !== '.at' && k !== '.framing' && k !== '.battleId' && !/^\.(zones|defaults)\./.test(k))
 ; ok(!L.length, label + ': the screen areas and the layout mode', L)
  ok(!kept(was.test, copy(b.tm.config())).length, label + ': the Test mode settings', kept(was.test, copy(b.tm.config())))
  ok(!kept(was.cmds, copy(b.voice.state().commands)).length && was.cmds.some(c => c.name === 'Doubles'), label + ': the voice commands')
  const r2 = b.live.recap(); ok(r2.total === 1500 && r2.follows === 1 && r2.sid === was.rec.sid && r2.top[0].coins === 500, label + ': an update in the middle of a LIVE keeps counting from where it was', { total: r2.total, sid: r2.sid === was.rec.sid })
  // the next save by the new version loses nothing that was there
  b.flow.set({ id: 'later', trigger: { type: 'follow' }, steps: [{ action: 'es.flash', args: { text: 'hi' } }] }); await post(b.live.route, '/api/live/sets/save', { name: 'Third', onAir: 'wheel' }); b.layout.set({ on: true }); b.tm.configure({ speed: 1 }); await post(b.school.route, '/api/school', { done: { flow: 1 } }); await wait(1500)
  const f2 = files(HOME), lost = Object.keys(was.files).flatMap(f => kept(was.files[f], f2[f], f)).filter(k => !/\.(at|cur|back|speed|level)(\.|$)/.test(k)); ok(!lost.length && f2['sets.json'].list.length === 3, label + ': and after new things are saved, everything from before is still in its file', lost.slice(0, 8))
  return { a, b, was } }
const H1 = tmp('llup-'), H2 = tmp('lldown-'); made.push(H1, H2)
await move(PUB, NEW, H1, 'update')
{ // automations saved by the public version keep doing what they did
  const o = open(NEW, H1); const p = o.flow.list().find(r => r.steps[0].action === 'tool.battle'), n = o.flow.list().find(r => r.steps[0].action === 'tool.trivia')
  ok(p && !p.when.during && n && !n.when.during, 'update: an older automation gets no new limits by itself') }
// the public version does not know "only in a battle" or "only while Game Night is on": it runs those at any time, as it always did
await move(NEW, PUB, H2, 'going back', /\.when\.during$/)
for (const d of made) fs.rmSync(d, { recursive: true, force: true })
T.done(); process.exit(0)
