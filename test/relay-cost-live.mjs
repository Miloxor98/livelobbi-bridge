// RELAY-COST, whole: a real Bridge, real pages in a real browser and the real client library, against a stand-in that speaks Realtime's own
// protocol and counts messages the way the hosted service does. Before the fix the first count was several for every event.
// Run under the port lock. LL_BEFORE=1 only prints the counts (used once on the older code).
process.env.LL_TIKTOK_OFF = '1'
import fs from 'fs'; import path from 'path'
import { chromium } from 'playwright-core'
import { makeHosted } from './wire-realtime.mjs'
import { tally } from './tally.mjs'
import { hasChrome, notRun, startSite, startBridge, bridgeFree, launch, localContext, sleep, until, tmpDir, B, ANON_KEY } from './browser-kit.mjs'
const T = tally('relay-cost-live'), OLD = process.env.LL_BEFORE === '1', ok = OLD ? () => {} : T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) notRun(T, 'port 8787 is in use')
const KEY = 'llk_' + 'D'.repeat(43), DEV = '22222222-2222-4222-8222-222222222222', room = 'b'.repeat(32)
const H = await makeHosted({ secret: 'relay-cost-secret-'.repeat(3), publishable: ANON_KEY, keys: { [KEY]: { sub: 'k', room, send: ['ask', 'res', 'cmd'] } }, devices: { [DEV]: { secret: 'devsecret', room } } }); H.legacy = true
const site = startSite({ port: 8971, cloud: H.url, lockdown: false, ...(process.env.LL_SITE_ROOT ? { root: process.env.LL_SITE_ROOT } : {}) }), home = tmpDir('llrc-')
fs.mkdirSync(path.join(home, '.livelobbi', 'track'), { recursive: true }); for (const d of ['.livelobbi', '.livelobbi/track']) fs.writeFileSync(path.join(home, d, 'device.json'), JSON.stringify({ device_id: DEV, secret: 'devsecret', handle: 'miloxor', name: 'pc' }))
const br = await startBridge({ site: site.url, cloud: H.url, username: 'miloxor', home, env: { LL_NEED_MS: '5000', LL_SECRETS: 'file' } })
ok(br.up, 'the Bridge starts')
const ready = await until(() => H.joins.filter(j => j.ok && j.topic.endsWith(room)).length >= 4 && H.joins.some(j => j.ok && j.topic === "room:miloxor"), 26000)
if (!ready) console.log('joins', JSON.stringify(H.joins))
ok(ready, 'it is in both cloud rooms, as today'); if (OLD && !ready) console.log('joins', JSON.stringify(H.joins))
const b = await launch(chromium), ctx = await localContext(b), far = await localContext(b); await far.addInitScript(() => { const W = WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(/:8787/.test(u) ? 'ws://127.0.0.1:1' : u, p) } } })
const p0 = await ctx.newPage(); await p0.goto(B + '/play/tug/?u=miloxor').catch(() => {})
const open = async (c, g, hash = '#k=' + KEY) => { const p = await c.newPage(); p.heard = 0; p.on('websocket', w => w.on('framereceived', f => { if (String(f.payload).includes('count-me')) p.heard++ })); await p.goto(`${site.url}/play/${g}${g.includes('.') ? '' : '/'}?u=miloxor${hash}`).catch(() => {}); return p }
const say = async n => { const a = H.billed; await p0.evaluate(n => new Promise(r => { const w = new WebSocket('ws://localhost:8787'); w.onopen = async () => { for (let i = 0; i < n; i++) { w.send(JSON.stringify({ type: 'sim', event: { type: 'chat', user: { id: 'v' + i, name: 'V' + i }, text: 'count-me ' + i } })); await new Promise(r => setTimeout(r, 4)) } setTimeout(() => { w.close(); r() }, 1500) } }), n); await sleep(800); return H.billed - a }
const near = []; for (const g of ['hangon', 'tug', 'trivia', 'scoreboard']) near.push(await open(ctx, g)); await sleep(7000)
const n1 = await say(200); console.log('  200 events, four overlays on this computer: ' + n1 + ' cloud messages; each overlay heard ' + near.map(p => p.heard).join(', '))
ok(near.every(p => p.heard >= 200), 'every overlay on this computer hears every event'); ok(n1 < 20, 'and almost nothing goes through the cloud (' + n1 + ')')
const phone = await open(far, 'tug'); await sleep(4000); const n2 = await say(200); console.log('  plus one page on another computer: ' + n2 + ' cloud messages; it heard ' + phone.heard)
ok(phone.heard >= 200, 'a page on another computer still hears every event through the cloud'); ok(n2 < 200 * 2 + 60, 'sent once, on its room only: one send and one listener each (' + n2 + ')')
await phone.close(); await sleep(6500); const n3 = await say(200); console.log('  that page closed again: ' + n3)
ok(n3 < 20, 'it closes: the cloud goes quiet again (' + n3 + ')')
const oldLink = await open(far, 'tug', ''); await sleep(4000); const n4 = await say(200); console.log('  an older link (no key) elsewhere: ' + n4 + '; it heard ' + oldLink.heard); ok(oldLink.heard >= 200 && n4 < 200 * 3 + 60, 'an older link still works, and only its room is used (one send, that page, and one page here that keeps an ear there) (' + n4 + ')')
await oldLink.close(); for (const p of near) await p.close(); await sleep(6500)
// older links on this computer, with a phone on an older link giving commands
const nearOld = []; for (const g of ['tug', 'hangon']) nearOld.push(await open(ctx, g, '')); await sleep(6000); const n5 = await say(200); console.log('  two overlays with older links on this computer: ' + n5 + '; they heard ' + nearOld.map(p => p.heard).join(', '))
ok(nearOld.every(p => p.heard >= 200) && n5 < 20, 'older links on this computer use the Bridge too (' + n5 + ')')
if (!OLD) { const ph = await open(far, 'tug/control.html', ''); await sleep(4000); const joined = () => nearOld[0].evaluate(() => Object.keys(S.teams.a).length + Object.keys(S.teams.b).length)
  await ph.evaluate(() => document.querySelector('#tj1').click()); await sleep(2000)
  const a = await joined(); ok(a === 1, 'a phone with an older link still gives commands, and each counts once (' + a + ')')
  const seen = await ph.evaluate(() => ST && ST.counts ? ST.counts.a + ST.counts.b : -1); ok(seen === 1, 'and the phone sees the result (' + seen + ')')
  await p0.evaluate(() => new Promise(r => { const w = new WebSocket('ws://localhost:8787'); w.onopen = () => { w.send(JSON.stringify({ type: 'sim', event: { type: 'tug', cmd: 'testJoin', n: 1 } })); setTimeout(r, 1500) } })); await sleep(800)
  const c = await joined(); ok(c === 2, 'a command given on this computer counts once too, with the phone listening (' + c + ')') }
const { fail } = T.done(); H.close(); process.exit(fail ? 1 : 0)
