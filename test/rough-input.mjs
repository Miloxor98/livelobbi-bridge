// Browser QA (local): every overlay a viewer's stream can show, started for real through the Bridge, then given the awkward
// things real chats contain: very long names, emoji made of several parts, right-to-left names, code pasted as a name or a
// message, missing pictures, missing viewers, gift values that are not numbers, and a flood of all of it at once.
// Per overlay: no script errors, nothing a viewer typed becomes part of the page, no text runs off the 1080 x 1920 picture,
// and the game still answers its controls afterwards. LL_ROUGH=<id> runs one; LL_ROUGH_SHOTS=<folder> keeps pictures.
// Run under the port lock: flock /tmp/ll-8787.lock node test/rough-input.mjs
process.env.LL_TIKTOK_OFF = '1'
import fs from 'fs'
import path from 'path'
import { chromium } from 'playwright-core'
import { tally, makeDb, SITE } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, watch, probe, until, sleep, B, cleanup } from './browser-kit.mjs'
import { MAIN } from '../actions.mjs'
const T = tally('rough-input'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const x = await makeDb({ security: true }), cloud = await startCloud({ x, port: 8994 }), site = startSite({ port: 8993, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', 'miloxor', 'premium')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor', env: { LL_ACCESS_TTL: '4000', LL_FEATURE_TICK: '300' } })
const J = async (p, body) => { const r = await fetch(B + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify(body) } : {}); return r.json().catch(() => null) }
await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
await J('/api/account/link', { code })
ok(br.up && await until(async () => (await J('/api/state')).features?.essentials === true, 15000, 400), 'local: the Bridge runs as the founder account')
const BAD = '<img src=x onerror="window.__hit=1">', LONG = 'W'.repeat(80), WORDS = 'the quick brown fox jumps over the lazy dog '.repeat(12)
const NAMES = [LONG, 'Zoë 👩‍👩‍👧‍👦🏳️‍🌈👨🏽‍🚀', 'مرحبا بكم في البث المباشر', BAD, '', '   ', 'a', '名前がとても長い視聴者のアカウント名です', '"quoted" & <b>bold</b>', 'Line\nbreak', '𝕱𝖆𝖓𝖈𝖞 𝕹𝖆𝖒𝖊 ꧁༺ད༻꧂', '-1e999']
const user = i => ({ id: 'r' + i, handle: ['w'.repeat(24), 'user.name_' + i, '', null][i % 4], name: NAMES[i % NAMES.length], avatar: ['', 'http://localhost:1/none.png', null, 'javascript:window.__hit=1'][i % 4], lvl: i % 5 ? 3 : 'x' })
const TEXTS = ['A', 'b', '1', '2', '7', 'left', 'CLAIM', 'PASS', 'join', '!trivia', '50', '-5', '99999999999999999999', 'NaN', BAD, WORDS, '', ' ', '👍🏽👍🏽👍🏽', 'مرحبا', 'FACT', 'cap', 'red', 'BLUE', 'apple', '4.5', '/me', '\u202Eevil', '٣', 'Ａ']
const EVENTS = []
TEXTS.forEach((text, i) => EVENTS.push({ type: 'chat', user: user(i), text }))
for (let i = 0; i < 24; i++) EVENTS.push({ type: 'gift', user: user(i), gift: ['Rose', LONG, BAD, '', null, 'Galaxy'][i % 6], giftId: i % 3 ? 5655 : null, coinsEach: [1, 1000, 'x', -5, null, 29999][i % 6], count: [1, 99999, 'many', 0, -3, 5][i % 6], coins: [1, 9e15, NaN, -9, null, 149995][i % 6], image: ['', 'http://localhost:1/none.png', null][i % 3] })
for (let i = 0; i < 12; i++) EVENTS.push({ type: 'like', user: user(i), count: [1, 1e9, 'x', -4][i % 4], total: [1, 2e12, null, 'y'][i % 4] }, { type: i % 2 ? 'follow' : 'share', user: user(i) }, { type: 'join', user: user(i + 3) })
EVENTS.push({ type: 'chat' }, { type: 'chat', user: null, text: null }, { type: 'gift' }, { type: 'gift', user: {} }, { type: 'like' }, { type: 'follow' }, { type: 'viewers', count: 'lots' }, { type: 'viewers' }, { type: 'battleStart' }, { type: 'battleScore' }, { type: 'battleEnd' })
const IDS = fs.readdirSync(path.join(SITE, 'play')).filter(d => fs.existsSync(path.join(SITE, 'play', d, 'index.html')) && !['live', 'setup'].includes(d)).filter(d => !process.env.LL_ROUGH || process.env.LL_ROUGH.split(',').includes(d))
const browser = await launch(chromium), ctx = await localContext(browser, { viewport: { width: 1080, height: 1920 } }), P = await probe(ctx, S)
const inside = () => { const bad = [], seen = new Set(), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode(); n; n = w.nextNode()) { const e = n.parentElement; if (!e || seen.has(e) || !n.textContent.trim() || /^(SCRIPT|STYLE|TEMPLATE)$/.test(e.tagName)) continue; seen.add(e)
    let show = true, clip = false; for (let a = e; a && a !== document.documentElement; a = a.parentElement) { const s = getComputedStyle(a); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity < .05 || a.hidden) show = false; if (a !== document.body && /(hidden|clip)/.test(s.overflowX)) clip = true }
    if (!show || clip) continue; const g = document.createRange(); g.selectNodeContents(n); for (const r of g.getClientRects()) if (r.width > 2 && r.bottom > 0 && r.top < 1920 && (r.right > 1084 || r.left < -4)) { bad.push(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + '.' + String(e.className).split(' ')[0] + ' ' + Math.round(r.left) + '..' + Math.round(r.right) + ' "' + n.textContent.trim().slice(0, 24) + '"'); break } }
  return { bad, hit: window.__hit, tags: document.querySelectorAll('img[src="x"]').length } }
for (const id of IDS) {
  const pg = await ctx.newPage(), st = watch(pg, { ignore: [/none\.png/, /ERR_CONNECTION_REFUSED/, /ERR_UNSAFE_PORT/, /favicon/] })
  try {
    await pg.goto(`${S}/play/${id}/?u=miloxor`, { waitUntil: 'load' }); await sleep(1300)
    const start = async () => MAIN[id] ? J('/api/act', { id: 'tool.' + id, src: 'test' }) : null
    const r0 = await start(); await sleep(900)
    await P.page.evaluate(L => { for (const e of L) window.ws.send(JSON.stringify({ type: 'sim', event: e })) }, EVENTS)
    await sleep(900); const a = await pg.evaluate(inside); if (process.env.LL_ROUGH_SHOTS) await pg.screenshot({ path: path.join(process.env.LL_ROUGH_SHOTS, id + '.png') })
    // the flood: everything three times over, with no pause
    await P.page.evaluate(L => { for (let k = 0; k < 3; k++) for (const e of L) window.ws.send(JSON.stringify({ type: 'sim', event: e })) }, EVENTS); await sleep(1500)
    // a very long name on the last word (by chance alone it needs a word that fits the random starting word)
    if (id === 'wordchain') await pg.evaluate(n => { S.phase = 'live'; document.body.classList.remove('idle', 'broke'); S.chain = [{ w: 'zebra' }, { w: 'apple', name: n }]; render() }, LONG)
    const b = await pg.evaluate(inside); await start(); await sleep(500)
    const alive = await Promise.race([pg.evaluate(() => 1), sleep(3000)])
    const bad = [...new Set(a.bad.concat(b.bad))]
    ok(!st.errors.length, `${id}: no script errors` + (st.errors.length ? ` (${st.errors.length}: ${[...new Set(st.errors)].slice(0, 3).join(' | ')})` : ''))
    ok(!a.hit && !b.hit && !a.tags && !b.tags, `${id}: nothing a viewer typed becomes part of the page`)
    ok(!bad.length, `${id}: no text runs off the picture` + (bad.length ? ` (${bad.length}: ${bad.slice(0, 3).join(' | ')})` : ''))
    ok(alive === 1, `${id}: still answers after the flood`)
    if (MAIN[id] && !(r0 && r0.ok)) console.log('  note: ' + id + ' was not started: ' + JSON.stringify(r0).slice(0, 120))
  } catch (e) { ok(false, `${id}: the run finished: ${String(e.message).split('\n')[0].slice(0, 160)}`) }
  await pg.close()
}
// a free account's overlays carry a small LiveLobbi tag: it never sits on the words that tell viewers how to play (QA-N8)
const FREE = IDS.filter(id => MAIN[id] && !['battle', 'draw', 'feud', 'tug', 'wordrace', 'fx', 'overlays', 'tts', 'sounds'].includes(id)); let tags = 0
for (const id of FREE) { const pg = await ctx.newPage()
  try { await pg.goto(`${S}/play/${id}/?u=nobody_here`, { waitUntil: 'load' }); await sleep(900); await J('/api/act', { id: 'tool.' + id, src: 'test' }); await sleep(3600)
    const r = await pg.evaluate(() => { const t = document.getElementById('lltag'); if (!t) return null; const R = t.getBoundingClientRect(), out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n; n = w.nextNode()) { const e = n.parentElement; if (!n.data.trim() || t.contains(n) || /^(SCRIPT|STYLE)$/.test(e.tagName) || !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue; const g = document.createRange(); g.selectNodeContents(n); for (const q of g.getClientRects()) if (Math.min(q.right, R.right) - Math.max(q.left, R.left) > 4 && Math.min(q.bottom, R.bottom) - Math.max(q.top, R.top) > 4) out.push(n.data.trim().slice(0, 30)) }
      return { out: [...new Set(out)], seen: R.width > 40 && R.left >= 0 && R.right <= 1080, at: t.dataset.at } })
    if (process.env.LL_ROUGH_SHOTS) await pg.screenshot({ path: path.join(process.env.LL_ROUGH_SHOTS, 'free_' + id + '.png') })
    if (r) { tags++; ok(r.seen && !r.out.length, `${id}, free: the LiveLobbi tag shows and covers no words` + (r.out.length ? ` (${r.at}: ${r.out.join(' | ')})` : '')) }
  } catch (e) { ok(false, `${id}, free: ${String(e.message).split('\n')[0].slice(0, 140)}`) } await pg.close() }
ok(process.env.LL_ROUGH || tags > 20, 'the tag was checked on the free games (' + tags + ')')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
