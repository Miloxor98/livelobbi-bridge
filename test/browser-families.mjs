// Browser QA (local): product families and LobbiPlay in the Control Center, through a real Bridge.
//   - the sidebar is grouped by family (LobbiPlay, Stream tools, Streaming utilities, LobbiSchool), not by the old categories
//   - a family of several tools opens with tabs and remembers the last one; a LobbiPlay game shows its group and the way back
//   - the LobbiPlay launcher: groups, favorites (sidebar too, kept by LobbiSync across a cleared browser), search with
//     Enter (open) and Shift+Enter (put on stream), put on stream from a card, the launcher comes back after a reload
//   - old ways in still work: a pinned tool id, #tool in the address, every old overlay link
//   - an account without the team features sees only the public families and tools
//   - narrow windows: All tools lists the families
//   - the website dashboard, Learning Center and Playground use the same families
// Run under the port lock: flock /tmp/ll-8787.lock node test/browser-families.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import fs from 'fs'
import path from 'path'
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-families'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const SITE = process.env.LL_SITE_REPO || path.resolve('../livelobbi')
const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8972 }), site = startSite({ port: 8971, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', 'miloxor', 'free')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor', env: { LL_ACCESS_TTL: '4000', LL_FEATURE_TICK: '300' } })
ok(br.up, 'local: the Bridge starts')
const J = async (p, body) => { const r = await fetch(B + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify(body) } : {}); return { status: r.status, j: await r.json().catch(() => null) } }
const browser = await launch(chromium), errs = []
const ctl = async (w = 1400, h = 900, init) => {
  const ctx = await localContext(browser, { viewport: { width: w, height: h } }), pg = await ctx.newPage()
  pg.on('pageerror', e => errs.push(String(e).slice(0, 200)))
  await pg.addInitScript(i => { try { localStorage.setItem('ll-tour-done', '1'); if (i) for (const [k, v] of Object.entries(i)) localStorage.setItem(k, v) } catch {} }, init || null)
  await pg.goto(`${B}/control`); await sleep(3000)
  for (const t of ['Skip', 'Close', 'Got it', 'Not now']) { const b = pg.getByRole('button', { name: t }); if (await b.count()) await b.first().click({ timeout: 800 }).catch(() => {}) }
  return { ctx, pg }
}
const secs = pg => pg.evaluate(() => [...document.querySelectorAll('#list .sec')].map(s => s.textContent.trim().toUpperCase()))
const tabs = pg => pg.evaluate(() => [...document.querySelectorAll('#famtabs .ft')].map(b => b.textContent.trim()))
try {
  // ---------- an account without the team features ----------
  { const { ctx, pg } = await ctl()
    const sc = await secs(pg)
    ok(sc.includes('LOBBIPLAY') && sc.includes('STREAM TOOLS') && !sc.some(s => /CHAT GAMES|TEAM GAMES|STREAM OVERLAYS|YOUR TOOLS/.test(s)), 'public: the sidebar is grouped by family (' + sc.join(', ') + ')')
    const rows = await pg.evaluate(() => [...document.querySelectorAll('#list [data-fam]')].map(b => b.dataset.fam))
    // Essentials has one public tool (Coin and Dice), which shows as itself; the team-only tools stay hidden
    ok(rows.join() === 'battle,fx' && await pg.evaluate(() => !!document.querySelector('#list .it[data-id=dice]') && !document.querySelector('#list .it[data-id=texthooks],#list .it[data-id=essentials],#list .it[data-id=songs]')), 'public: Stream tools shows Battle Tools, Overlay FX and Coin and Dice; team-only tools stay hidden (' + rows.join() + ')')
    await pg.click('#list [data-fam=fx]'); await sleep(600)
    const t = await tabs(pg)
    ok(t.length === 2 && t.some(s => /Gift Sounds/.test(s)) && t.some(s => /Gift alerts/.test(s)) && !t.some(s => /Animations/.test(s)), 'public: Overlay FX opens with Gift Sounds and Gift alerts, without the team-only animations (' + t.join(' | ') + ')')
    ok(!(await pg.evaluate(() => !!document.querySelector('#list [data-id="lobbiview"],#list [data-id="moments"],#list [data-id="voice"],#list [data-fam="school"]'))), 'public: LobbiView, Moments, LobbiVoice and LobbiSchool stay hidden')
    await ctx.close() }

  // ---------- the founder account ----------
  await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
  await J('/api/account/link', { code })
  ok(await until(async () => (await J('/api/state')).j?.features?.fx === true, 15000, 400), 'local: founder: the team features turn on')
  { const { ctx, pg } = await ctl(1400, 900, { 'llcc.pins': '["scoreboard"]' })
    const sc = await secs(pg)
    ok(sc.includes('LOBBISCHOOL') && sc.includes('PINNED'), 'founder: LobbiSchool and Pinned show (' + sc.join(', ') + ')')
    const rows = await pg.evaluate(() => [...document.querySelectorAll('#list [data-fam]')].map(b => b.dataset.fam))
    ok(['battle', 'essentials', 'fx', 'school'].every(f => rows.includes(f)) && await pg.evaluate(() => !!document.querySelector('#list [data-id="lobbiview"]') && !!document.querySelector('#list [data-id="arcade"]')), 'founder: family rows for Battle Tools, Essentials, Overlay FX and LobbiSchool; LobbiView and LobbiArcade one tap away')
    // pinned by its old id: still opens
    await pg.click('#list .it[data-id=scoreboard]'); await sleep(900)
    ok(await pg.evaluate(() => cur === 'scoreboard' && document.getElementById('ttl').textContent === 'Battle Tools'), 'a tool pinned by its old id (Battle Scoreboard) still opens, now inside Battle Tools')
    // Battle Tools: three tabs, remembers the last
    let t = await tabs(pg)
    ok(t.join('|') === 'Battle overlay|Scoreboard|Battle Games', 'Battle Tools has tabs for the overlay, the scoreboard and battle games (' + t.join(' | ') + ')')
    await pg.click('#famtabs .ft:has-text("Battle Games")'); await sleep(900)
    ok(await pg.evaluate(() => cur === 'battlegames' && !!frames.battlegames && !frames.battlegames.hidden), 'Battle Games opens from its tab, with its own controls')
    await pg.click('#list [data-id=""]'); await sleep(400); await pg.click('#list [data-fam=battle]'); await sleep(700)
    ok(await pg.evaluate(() => cur === 'battlegames'), 'Battle Tools reopens on the tab used last')
    // Essentials: layers, TextHooks, Coin and Dice
    await pg.click('#list [data-fam=essentials]'); await sleep(800); t = await tabs(pg)
    ok(t.join('|') === 'Your layers|TextHooks|Coin and Dice', 'Essentials has tabs for your layers, TextHooks and Coin and Dice (' + t.join(' | ') + ')')
    await pg.click('#famtabs .ft:has-text("Coin and Dice")'); await sleep(900)
    ok(await pg.evaluate(() => cur === 'dice' && frames.dice && /\/play\/dice\/control\.html/.test(frames.dice.src)), 'Coin and Dice keeps its own controls page inside Essentials')
    // Overlay FX: animations, gift sounds, gift alerts
    await pg.click('#list [data-fam=fx]'); await sleep(800); t = await tabs(pg)
    ok(t.length === 3 && t.some(s => /Animations/.test(s)) && t.some(s => /Gift Sounds/.test(s)), 'founder: Overlay FX has tabs for animations, gift sounds and gift alerts (' + t.join(' | ') + ')')
    await pg.click('#famtabs .ft:has-text("Gift Sounds")'); await sleep(900)
    ok(await pg.evaluate(() => cur === 'sounds' && /\/play\/sounds\/control\.html/.test(frames.sounds.src) && !document.getElementById('add').hidden && /stream/.test(document.getElementById('add').textContent)), 'Gift Sounds keeps its own controls and its on-stream switch inside Overlay FX')
    // ---------- LobbiPlay ----------
    await pg.click('#list [data-id="@play"]'); await sleep(900)
    const groups = await pg.evaluate(() => [...document.querySelectorAll('#playv .lp-grp .lp-sec b')].map(b => b.textContent))
    ok(['Word Challenge', 'Guess It', 'Trivia', 'Party Games', 'Tug of War', 'Hang On!', 'Giveaways'].every(n => groups.includes(n)), 'LobbiPlay shows every game family (' + groups.join(', ') + ')')
    const cnt = await pg.evaluate(() => document.querySelectorAll('#playv .lp-grp .lpt').length)
    const inCatalog = JSON.parse(fs.readFileSync(path.join(process.env.LL_SITE_REPO || '/home/claude/livelobbi', 'assets/games.json'), 'utf8')).games.filter(g => g.fam === 'play' && g.sub !== 'night').length   // Game Night has its own banner; counted from the catalog, so a new game never makes this stale
    ok(cnt === inCatalog, 'LobbiPlay lists every audience game in the catalog (' + cnt + ' of ' + inCatalog + ')')
    const word = await pg.evaluate(() => [...document.querySelectorAll('#playv .lp-grp')].find(g => /Word Challenge/.test(g.textContent)).querySelectorAll('.lpt b').length)
    ok(word === 3, 'Word Challenge holds Word Race, Word Scramble and Word Chain')
    // favorites: star, sidebar, account copy, survives a cleared browser
    await pg.click('#playv .lp-grp [data-fav=zoom]'); await sleep(500); await pg.click('#playv .lp-grp [data-fav=feud]'); await sleep(500)
    ok(await pg.evaluate(() => favs.join() === 'zoom,feud' && [...document.querySelectorAll('#playv .lpt')].slice(0, 2).map(c => c.querySelector('[data-tile]').dataset.id).join() === 'zoom,feud'), 'tapping the star puts a game in Favorites at the top of LobbiPlay')
    ok(await pg.evaluate(() => !!document.querySelector('#list .it[data-id=zoom]') && !!document.querySelector('#list .it[data-id=feud]')), 'favorite games show in the sidebar under LobbiPlay')
    const sy = await J('/api/sync?k=' + encodeURIComponent('llcc_miloxor:opts'))
    ok(sy.status === 200 && sy.j && sy.j.v && sy.j.v.favs.join() === 'zoom,feud' && sy.j.v.pins.join() === 'scoreboard', 'favorites and pins are kept by LobbiSync for the account')
    // search: Enter opens, Shift+Enter puts on stream
    await pg.fill('#lpq', 'scram'); await sleep(300)
    ok(await pg.evaluate(() => [...document.querySelectorAll('#playv .lpt:not([hidden])')].length === 1), 'typing in LobbiPlay narrows the games')
    await pg.press('#lpq', 'Enter'); await sleep(900)
    ok(await pg.evaluate(() => cur === 'scramble'), 'Enter opens the game found')
    t = await tabs(pg)
    ok(t[0] === 'LobbiPlay' && t.slice(1).join('|') === 'Word Race|Word Scramble|Word Chain', 'a LobbiPlay game shows the way back and the other games of its group (' + t.join(' | ') + ')')
    await pg.click('#famtabs .ft.back'); await sleep(700)
    ok(await pg.evaluate(() => cur === '@play' && !document.getElementById('playv').hidden), 'LobbiPlay is one tap back')
    await pg.fill('#lpq', 'higher'); await sleep(200); await pg.press('#lpq', 'Shift+Enter'); await sleep(700)
    ok(await pg.evaluate(() => onAir === 'higher'), 'Shift+Enter puts the game found on stream without leaving LobbiPlay')
    await pg.fill('#lpq', ''); await sleep(200)
    await pg.hover('#playv .lp-grp .lpt:has([data-id=tug])'); await pg.click('#playv .lp-grp [data-go=tug]'); await sleep(700)
    ok(await pg.evaluate(() => onAir === 'tug' && /On stream/.test(document.querySelector('#playv .lp-grp [data-go=tug]').textContent)), 'Put on stream on a card puts that game on, and the card says so')
    await pg.click('#playv .lp-grp [data-go=tug]'); await sleep(600)
    ok(await pg.evaluate(() => onAir === ''), 'tapping it again takes it off')
    // reload: LobbiPlay comes back; a cleared browser gets favorites back from LobbiSync
    await pg.reload(); await sleep(3500)
    ok(await pg.evaluate(() => cur === '@play' && !document.getElementById('playv').hidden), 'after a reload the Control Center reopens LobbiPlay')
    await pg.evaluate(() => { localStorage.removeItem('llcc.favs'); localStorage.removeItem('llcc.favat'); localStorage.removeItem('llcc.pins') }); await pg.reload(); await sleep(4000)
    ok(await pg.evaluate(() => favs.join() === 'zoom,feud' && pins.join() === 'scoreboard'), 'a cleared browser gets favorites and pins back from LobbiSync')
    // the address can still name a tool
    await pg.goto(`${B}/control#texthooks`); await sleep(3500)
    ok(await pg.evaluate(() => cur === 'texthooks' && document.getElementById('ttl').textContent === 'Essentials'), '#texthooks in the address still opens TextHooks, inside Essentials')
    await ctx.close() }
  // ---------- narrow window ----------
  { const { ctx, pg } = await ctl(720, 1280)
    await pg.click('#railO'); await sleep(500)
    ok(await pg.evaluate(() => document.body.classList.contains('railopen') && !!document.querySelector('#list [data-id="@play"]') && !!document.querySelector('#list [data-fam=battle]')), 'narrow: All tools lists LobbiPlay and the families')
    await pg.click('#list [data-fam=battle]'); await sleep(800)
    ok(await pg.evaluate(() => !document.body.classList.contains('railopen') && cur === 'battlegames' && !document.getElementById('famtabs').hidden), 'narrow: picking a family closes the drawer and shows its tabs')
    await ctx.close() }
  // ---------- old overlay links still load ----------
  for (const id of ['battle', 'scoreboard', 'battlegames', 'texthooks', 'dice', 'sounds', 'overlays', 'essentials', 'songs', 'tts']) {
    const r = await fetch(`${S}/play/${id}/?u=miloxor`); ok(r.status === 200, `the old overlay link /play/${id}/ still loads`)
  }
  // ---------- the website and LobbiSchool use the same families ----------
  { const app = fs.readFileSync(path.join(SITE, 'app/index.html'), 'utf8'), games = JSON.parse(fs.readFileSync(path.join(SITE, 'assets/games.json'), 'utf8'))
    const ids = [...app.matchAll(/^  \{ id: '([a-z0-9]+)', cat:/gm)].map(m => m[1]), fam = (app.match(/const FAMCAT = (\{[^\n]+\})/) || [])[1]
    const FC = fam ? Function('return ' + fam)() : {}
    ok(ids.length > 20 && ids.every(id => FC[id]), 'the website dashboard puts every game and tool in a family group (' + ids.filter(id => !FC[id]).join(',') + ')')
    ok(games.games.concat(games.tools).every(g => g.fam) && games.games.filter(g => g.fam === 'play').every(g => g.sub), 'every entry in games.json has a family, every LobbiPlay game a group')
    const ctx = await localContext(browser, { viewport: { width: 1200, height: 900 } }), pg = await ctx.newPage(); pg.on('pageerror', e => errs.push('learn: ' + String(e).slice(0, 160)))
    await pg.goto(`${S}/learn/?u=miloxor`)
    await until(async () => pg.evaluate(() => [...document.querySelectorAll('#out section.grp h2')].some(h => /LobbiPlay/.test(h.textContent))), 20000, 300)   // its lessons arrive with the list of games, after the first drawing
    const lg = await pg.evaluate(() => [...document.querySelectorAll('#out section.grp h2')].map(h => h.firstChild.textContent.trim()))
    ok(lg.includes('LobbiPlay') && lg.includes('Battle Tools') && lg.includes('Essentials') && !lg.includes('Run a game'), 'the Learning Center groups lessons by family (' + lg.join(', ') + ')')
    await pg.goto(`${S}/playground/?u=miloxor`); await sleep(2500)
    const og = await pg.evaluate(() => [...document.querySelectorAll('#tool optgroup')].map(o => o.label))
    ok(og.includes('LobbiPlay: Word Challenge') && og.includes('Battle Tools') && og.includes('Essentials'), 'the Playground picker is grouped by family (' + og.join(', ') + ')')
    await ctx.close() }
  ok(!errs.length, 'no script errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' / ') : ''))
} catch (e) { ok(false, 'local: the suite stopped early: ' + String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')) }
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
