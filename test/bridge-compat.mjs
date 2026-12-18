// Bridge compatibility with the site pages that use it: the local API and the WebSocket protocol, as the pages actually use them.
// What the pages need is READ FROM THE SITE'S OWN JAVASCRIPT (every /api/ path they call, every message type they send, the
// fields they read from /api/state), then checked against the real Bridge started as a process (no TikTok account, every
// non-local connection refused by test/no-net.mjs). Also a schema snapshot of /api/state, the hello message and every Test
// mode event, and parity between Test mode events and the live TikTok events (so a page tested in Test mode sees the same shape).
// Complements compat-pages.mjs (pages in Chrome), local-api.mjs (origins, network key) and compat-330.mjs (tracking update).
// Uses port 8787: run as  flock /tmp/ll-8787.lock node test/bridge-compat.mjs
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path'; import net from 'net'
import WebSocket from 'ws'
import { tally, SITE as REPO } from './pg.mjs'
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
const T = tally('bridge-compat'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const here = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(here, '..'), B = 'http://127.0.0.1:8787'

// ---------- what the site's pages use, read from their source ----------
const SKIP = /\/(vendor|node_modules|supabase|QA|scripts|ops|downloads|preview)\//
const files = []; (function walk(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (!/^\./.test(f.name) && !SKIP.test(p + '/')) walk(p) } else if (/\.(js|html)$/.test(f.name)) files.push(p) } })(REPO)
const src = Object.fromEntries(files.map(f => [path.relative(REPO, f), fs.readFileSync(f, 'utf8')]))
const all = Object.values(src).join('\n')
const endpoints = [...new Set([...all.matchAll(/\/api\/[a-zA-Z_/-]+/g)].map(m => m[0].replace(/\/$/, '')))].sort()
// every module of the Bridge itself (new ones are picked up by themselves, so this list cannot fall behind again)
const bridgeSrc = fs.readdirSync(ROOT).filter(f => /\.(mjs|cjs)$/.test(f)).map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n')
// top-level message types pages send: literal sends, plus the objects that generic senders (send(p) / rsend(p)) are given
const sentTypes = new Set([...all.matchAll(/send\(JSON\.stringify\(\{ ?type: ?['"]([A-Za-z?]+)['"]/g)].map(m => m[1]))
for (const [f, s] of Object.entries(src)) if (/(?:function (?:r?send)\(p\)|const (?:r?send) = p =>)[^\n]*ws\.send\(JSON\.stringify\(p\)\)/.test(s)) {
  for (const m of s.matchAll(/\br?send\(\{ ?type: ?['"]([A-Za-z?]+)['"]/g)) sentTypes.add(m[1])
  for (const m of s.matchAll(/=\s*\(\)\s*=>\s*\(\{\s*type:\s*['"]([A-Za-z?]+)['"]/g)) sentTypes.add(m[1]) }
// fields read from /api/state, in the files that ask for it
const STATE_KEYS = ['app', 'version', 'update', 'desk', 'fxDev', 'username', 'avatar', 'state', 'test', 'cloud', 'error', 'games', 'live', 'account']
const stateReaders = Object.entries(src).filter(([, s]) => s.includes('/api/state'))
const stateRead = new Set(stateReaders.flatMap(([, s]) => [...s.matchAll(new RegExp('\\b(?:s|j|d|st|state)\\.(' + STATE_KEYS.join('|') + ')\\b', 'g'))].map(m => m[1])))
ok(files.length > 30 && endpoints.length >= 10 && sentTypes.has('sim') && stateReaders.length >= 2, `site source read: ${files.length} files, ${endpoints.length} /api/ paths, sent types ${[...sentTypes].sort().join(' ')}, ${stateReaders.length} pages read /api/state`)

// ---------- every /api/ path the pages call exists in the Bridge ----------
const missing = endpoints.filter(e => !bridgeSrc.includes("'" + e) && !bridgeSrc.includes('`' + e) && !bridgeSrc.includes('"' + e) && !bridgeSrc.includes(e.replace(/^\/api/, '')))
ok(missing.length === 0, 'every /api/ path the site calls is handled in the Bridge source' + (missing.length ? ': missing ' + missing.join(', ') : ` (${endpoints.length})`))

// ---------- start the real Bridge, offline ----------
const free = await new Promise(r => { const s = net.createServer().once('error', () => r(false)).listen(8787, '127.0.0.1', () => s.close(() => r(true))) })
if (!free) { console.log('  port 8787 is in use (another Bridge or test). Run under: flock /tmp/ll-8787.lock node test/bridge-compat.mjs'); ok(false, 'port 8787 free'); T.done(); process.exit(1) }
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llbc-')), NONET = path.join(HOME, 'blocked.txt')
const p = spawn(process.execPath, ['--import', path.join(here, 'no-net.mjs'), path.join(ROOT, 'core.mjs')], { env: { ...process.env, HOME, USERPROFILE: HOME, LL_NO_OPEN: '1', LL_SB_URL: 'http://127.0.0.1:9', LL_SITE: 'http://127.0.0.1:9', LL_NONET_LOG: NONET }, stdio: 'ignore' })
process.on('exit', () => { try { p.kill('SIGKILL') } catch {} })
let up = false; for (let i = 0; i < 40 && !up; i++) { await sleep(250); try { up = (await fetch(B + '/api/state')).ok } catch {} }
ok(up, 'the Bridge starts (offline: every non-local connection refused)')

// ---------- /api/state: schema snapshot and the fields pages read ----------
const st = await (await fetch(B + '/api/state')).json()
const TYPES = { app: 'string', version: 'string', update: 'string', fxDev: 'boolean', username: 'string', avatar: 'string', state: 'string', test: 'boolean', cloud: 'boolean', error: 'string', games: 'number' }
const wrong = Object.entries(TYPES).filter(([k, t]) => typeof st[k] !== t)
ok(wrong.length === 0 && st.app === 'livelobbi-bridge', '/api/state keeps its schema' + (wrong.length ? ': ' + wrong.map(([k, t]) => `${k} is ${typeof st[k]}, expected ${t}`).join('; ') : ''))
ok(['desk', 'live', 'account'].every(k => k in st), '/api/state still has desk, live and account (null or an object)')
ok([...stateRead].every(k => k in st), `every /api/state field the site reads is there (${[...stateRead].sort().join(', ')})`)

// ---------- safe GET endpoints answer with JSON, not 404 ----------
for (const e of ['/api/state', '/api/gifts', '/api/access', '/api/live', '/api/account', '/api/backup?u=compat', '/api/songs', '/api/fx'].filter(e => endpoints.includes(e.split('?')[0]))) {
  const r = await fetch(B + e, { headers: { Origin: 'https://livelobbi.com' } }); let j = null; try { j = await r.json() } catch {}
  ok(r.status !== 404 && j && typeof j === 'object', `GET ${e.split('?')[0]} answers with JSON for livelobbi.com pages (${r.status})`) }
{ const g = await (await fetch(B + '/api/gifts')).json(); ok(Array.isArray(g.gifts), '/api/gifts answers { gifts: [...] }') }

// ---------- the WebSocket protocol ----------
const sock = () => new Promise((res, rej) => { const w = new WebSocket('ws://127.0.0.1:8787', { origin: 'https://livelobbi.com' }), got = []; w.got = got; w.on('message', d => { try { got.push(JSON.parse(d)) } catch {} }); w.on('open', () => res(w)); w.on('error', rej) })
const a = await sock(), b = await sock(); await sleep(300)
const hello = b.got.find(m => m.type === 'hello')
const HELLO = { type: 'string', mode: 'string', app: 'string', version: 'string', update: 'string', username: 'string', state: 'string', likeTotal: 'number', time: 'number' }
ok(hello && Object.entries(HELLO).every(([k, t]) => typeof hello[k] === t) && hello.app === 'livelobbi-bridge' && ['live', 'test'].includes(hello.mode) && ['live', 'connecting'].includes(hello.state), 'hello keeps its schema: ' + Object.keys(HELLO).join(', '))
const helloRead = new Set([...all.matchAll(/\bm\.type ?=== ?'hello'[^\n]{0,300}/g)].flatMap(x => [...x[0].matchAll(/\bm\.([a-zA-Z]+)/g)].map(y => y[1])).filter(k => k !== 'type'))
ok([...helloRead].every(k => k in hello || ['sim', 'cmd', 'event'].includes(k)), `fields pages read next to a hello check are all in it (${[...helloRead].sort().join(', ') || 'none found'})`)
// sim: what a page sends reaches every page, marked as a test, with a time
a.send(JSON.stringify({ type: 'sim', event: { type: 'hangon', cmd: 'compat', n: 1 } })); await sleep(300)
const echoed = b.got.find(m => m.type === 'hangon' && m.cmd === 'compat')
ok(echoed && echoed.sim === true && typeof echoed.time === 'number' && echoed.n === 1 && a.got.some(m => m.cmd === 'compat'), "{type:'sim', event} reaches every page (sender too) as the event itself, marked sim with a time")
a.send(JSON.stringify({ type: 'sim', event: { type: 'chat', user: { handle: 'x' }, text: 'forged' } })); await sleep(300)
ok(b.got.filter(m => m.type === 'chat' && m.text === 'forged').every(m => m.sim === true), 'a page cannot make a real-looking TikTok event: it is always marked sim')
a.send(JSON.stringify({ type: 'reconnect' })); await sleep(300)
ok((await fetch(B + '/api/state')).ok && a.readyState === 1, "{type:'reconnect'} is accepted (no TikTok account set: nothing to do) and the Bridge keeps answering")
// page-to-page messages some pages send at the top level (not wrapped in sim)
// oppWant is a request to the Bridge itself (open the opponent's room for LobbiView), handled by the Bridge, not a page-to-page message;
// so is lvsync? (LobbiView asking for what it missed: the Bridge answers that page alone, S02)
const TOP = [...sentTypes].filter(t => !['sim', 'reconnect', 'oppWant', 'lvsync?'].includes(t)).sort()
const relayed = [], dropped = []
for (const t of TOP) { const tag = 'compat-' + t; a.send(JSON.stringify({ type: t, cmd: 'hello', tag })); await sleep(250); (b.got.some(m => m.type === t && m.tag === tag) ? relayed : dropped).push(t) }
console.log(`  top-level page-to-page types the site sends: ${TOP.join(', ') || 'none'}; passed on by the Bridge to other pages: ${relayed.join(', ') || 'none'}`)
ok(dropped.length === 0, 'every top-level message type a page sends to the Bridge reaches the other pages' + (dropped.length ? ` (NOT passed on: ${dropped.join(', ')}; see the report: after the lockdown these pages talk to this Bridge instead of the public room)` : ''))
// robustness: junk does not break the connection for anyone
a.send('not json'); a.send(Buffer.from([0, 1, 2, 3])); a.send(JSON.stringify({ type: 'sim' })); a.send(JSON.stringify({ type: 'sim', event: { type: 'x'.repeat(2000) } })); a.send(JSON.stringify(null)); await sleep(300)
ok(a.readyState === 1 && b.readyState === 1 && (await fetch(B + '/api/state')).ok, 'junk frames (not JSON, binary, sim without event, null) do not break the Bridge or anyone\'s connection')

// ---------- Test mode events: schema snapshot, and the same shape as live TikTok events ----------
const m0 = b.got.length
await fetch(B + '/api/test', { method: 'POST', headers: { Origin: 'https://livelobbi.com' } })
for (let i = 0; i < 160 && !['chat', 'like'].every(t => b.got.slice(m0).some(m => m.type === t)); i++) await sleep(250)
await fetch(B + '/api/test', { method: 'POST', headers: { Origin: 'https://livelobbi.com' } })
const ev = b.got.slice(m0), byType = {}; for (const m of ev) (byType[m.type] ||= m)
const USER = ['id', 'handle', 'name', 'avatar']
const okUser = u => u && USER.every(k => typeof u[k] === 'string')
ok(byType.chat && okUser(byType.chat.user) && typeof byType.chat.text === 'string' && byType.chat.test === true && typeof byType.chat.time === 'number', 'Test mode chat: { type, user { id, handle, name, avatar }, text, test, time }')
ok(byType.like && okUser(byType.like.user) && typeof byType.like.count === 'number' && typeof byType.like.total === 'number', 'Test mode like: { user, count, total }')
if (byType.gift) ok(okUser(byType.gift.user) && ['gift', 'giftId', 'coinsEach', 'count', 'coins', 'image'].every(k => k in byType.gift), 'Test mode gift: { user, gift, giftId, coinsEach, count, coins, image }')
for (const t of ['join', 'follow', 'share']) if (byType[t]) ok(okUser(byType[t].user), `Test mode ${t}: { user }`)
// static parity: the keys of each live TikTok event (from core.mjs's handlers) are all in the Test mode version
const core = fs.readFileSync(path.join(ROOT, 'core.mjs'), 'utf8')
const keysOf = s => [...s.matchAll(/(?:^|[{,]\s*)([a-zA-Z]+)(?=\s*[:,}])/g)].map(m => m[1]).filter(k => k !== 'type')
const liveKeys = t => { const m = core.match(new RegExp("on\\(WebcastEvent\\.[A-Z_]+, d => (?:\\{[^\\n]*?)?send\\(\\{ type: '" + t + "',([^\\n]*?)\\}\\)")); return m ? keysOf(m[1]) : null }
const giftBase = (core.match(/const base = \{([^\n]*)\}/) || [])[1] || ''
// TikTok likes go through likes.mjs (the like ledger) since 3.4.0: their fields are the ones its take() returns
const likesSrc = fs.readFileSync(path.join(ROOT, 'likes.mjs'), 'utf8'), likeLive = (likesSrc.match(/return \{ type: 'like', ([^\n]*?) \}/) || [])[1]
// joins go through recog.mjs since S02: the fields every join has are the ones memberOf starts with (act, rankNo and note only when TikTok sends them)
const recogSrc = fs.readFileSync(path.join(ROOT, 'recog.mjs'), 'utf8'), joinLive = (recogSrc.match(/const o = \{ type: 'join', ([^\n]*?) \}/) || [])[1]
const live = { chat: liveKeys('chat'), like: core.includes('LIKES.take(d, who)') && likeLive ? keysOf(likeLive) : liveKeys('like'), follow: liveKeys('follow'), share: liveKeys('share'), join: joinLive ? keysOf(joinLive) : liveKeys('join'), gift: [...keysOf(giftBase.replace(/\([^)]*\)/g, '')), 'count', 'coins'] }
// Test mode lives in testmode.mjs since Assignment 01 task 3: its events go out through out({...}) (marked test there) or send({..., test: true })
const tmSrc = fs.readFileSync(path.join(ROOT, 'testmode.mjs'), 'utf8')
const testKeys = [...tmSrc.matchAll(/(?:out\(\{ type: '([a-z]+)', ([^\n]*?) \}\))|(?:send\(\{ type: '([a-z]+)', ([^\n]*?), test: true \}\))/g)].map(m => [m[0], m[1] || m[3], m[2] || m[4]]).reduce((o, m) => { (o[m[1]] ||= new Set()); for (const k of keysOf(m[2])) o[m[1]].add(k); return o }, {})
const gaps = Object.entries(live).filter(([t, ks]) => ks && testKeys[t]).map(([t, ks]) => [t, ks.filter(k => !testKeys[t].has(k))]).filter(([, g]) => g.length)
ok(Object.values(live).every(Boolean) && Object.keys(testKeys).length >= 6 && gaps.length === 0, 'every field of a live TikTok event is also in its Test mode version (chat, like, gift, join, follow, share)' + (gaps.length ? ': missing ' + gaps.map(([t, g]) => t + '.' + g.join('/')).join(', ') : ''))

// ---------- the test Bridge reached nothing outside this computer ----------
a.close(); b.close(); p.kill('SIGKILL'); await sleep(200)
const blocked = fs.existsSync(NONET) ? [...new Set(fs.readFileSync(NONET, 'utf8').split('\n').filter(Boolean))] : []
console.log('  outside connections the Bridge tried (all refused before any packet): ' + (blocked.join(', ') || 'none'))
ok(!blocked.some(h => /supabase|towipxeb/.test(h)), 'the test Bridge never tried a Supabase host (its database address is a dead local port)')
{ const probe = spawn(process.execPath, ['--import', path.join(here, 'no-net.mjs'), '-e', "fetch('http://refused.invalid/').then(() => process.exit(3), e => process.exit(e.cause && e.cause.code === 'ECONNREFUSED' ? 0 : 4))"], { env: { ...process.env, LL_NONET_LOG: NONET + '.probe' }, stdio: 'ignore' })
  const code = await new Promise(r => probe.on('exit', r))
  ok(code === 0 && fs.readFileSync(NONET + '.probe', 'utf8').includes('refused.invalid'), 'the no-network guard itself works: a fetch to an outside host is refused and recorded') }
fs.rmSync(HOME, { recursive: true, force: true })
const { fail } = T.done(); process.exit(fail ? 1 : 0)
