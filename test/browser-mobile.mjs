// Browser QA (local): the pages people open on a phone, in headless Chrome (playwright-core chromium) at two phone sizes
// (390x844 and 360x740, pixel ratio 2, touch): the homepage, the dashboard (signed out and signed in), the download page and
// the game controls a streamer opens on their phone. For each page and size: no sideways scrolling of the page, nothing
// sticking out past the right or left edge, buttons and fields big enough to tap (at least 44 by 44 on touch screens, 40 by 40 on desktop, CSS pixels), and text
// that contrasts with what is behind it (4.5:1 for body text, 3:1 for large text) wherever the background is a plain
// colour the browser can report (text over pictures or gradients is counted as not determinable, not as a pass).
// Pages come from this site folder (browser-kit.mjs) with the local stand-in server over the test database (makeDb( in pg.mjs)
// and the real Bridge (the control pages talk to it). LL_MOBILE_REPORT=1 prints every offender.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-mobile.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
import { measure } from './_measure.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, watch, tmpDir, until, sleep, cleanup } from './browser-kit.mjs'
const T = tally('browser-mobile'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const SHOTS = tmpDir('llshots-'), REPORT = process.env.LL_MOBILE_REPORT === '1'
const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8934 }), site = startSite({ port: 8933, cloud: cloud.url }), S = site.url
await cloud.addUser('phone@test.local', 'phone-pass-123', 'phoneuser', 'premium')
const br = await startBridge({ site: S, cloud: cloud.url, username: 'phoneuser' })
ok(br.up, 'local: the Bridge starts against the local stand-in server')
const browser = await launch(chromium)
const SIZES = [[390, 844, 44, true], [360, 740, 44, true], [1280, 800, 40, false]]
const PAGES = [
  ['homepage', '/'], ['dashboard sign-in', '/app/'], ['dashboard', '/app/#signed-in'], ['Bridge download page', '/bridge/'],
  ['Hang On controls', '/play/hangon/control.html?u=phoneuser'], ['Battle Scoreboard controls', '/play/scoreboard/control.html?u=phoneuser'], ['Trivia controls', '/play/trivia/control.html?u=phoneuser'],
  ['Chat Voices controls', '/play/tts/control.html?u=phoneuser'], ['Battle Tools controls', '/play/battle/control.html?u=phoneuser'],
  ['Stream Overlays controls', '/play/overlays/control.html?u=phoneuser'], ['Overlay FX phone buttons', '/play/fx/control.html?u=phoneuser'],
  ['Spin the Wheel controls', '/play/wheel/control.html?u=phoneuser'], ['LobbiArcade controls', '/arcade/?u=phoneuser'],
]
const results = []
try {
  for (const [w, h, min, touch] of SIZES) {
    const ctx = await localContext(browser, touch ? { viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' } : { viewport: { width: w, height: h } })
    for (const [name, p] of PAGES) {
      const page = await ctx.newPage(), st = watch(page)
      await page.goto(S + p.replace('#signed-in', ''), { waitUntil: 'load' })
      if (p.endsWith('#signed-in')) {
        if (await until(() => page.isVisible('#vAuth'), 4000)) { await page.fill('#em', 'phone@test.local'); await page.fill('#pw', 'phone-pass-123'); await page.click('#aGo') }
        await until(() => page.isVisible('#vDash'), 8000)
      }
      await sleep(1500)
      const m = await page.evaluate(measure, [w, min])
      await page.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, '_')}_${w}.png`, fullPage: true }).catch(() => {})
      results.push({ name, w, min, m, clean: st.clean(), why: st.why() })
      if (REPORT) console.log(`\n${name} @${w}: scrollW ${m.scrollW}, small ${m.small.length}, off ${m.off.length}, low ${m.low.length}, unknown ${m.unknown}/${m.text}\n  small: ${m.small.join(' | ')}\n  off: ${m.off.slice(0, 8).join(' | ')}\n  low: ${m.low.slice(0, 12).join(' | ')}`)
      await page.close()
    }
    await ctx.close()
  }
} catch (e) { ok(false, 'local: the suite stopped early: ' + String(e.message).split('\n')[0] + ' (' + (String(e.stack).match(/browser-mobile.mjs:(\d+)/) || [])[1] + ')') }
for (const r of results) {
  const at = `${r.name} at ${r.w} px`
  ok(r.m.scrollW <= r.m.W + 1, `local: ${at}: no sideways scrolling (page ${r.m.scrollW} px wide on a ${r.m.W} px screen)`)
  ok(!r.m.off.length, `local: ${at}: nothing sticks out past the screen edges` + (r.m.off.length ? ` (${r.m.off.length}: ${r.m.off.slice(0, 3).join(' | ')})` : ''))
  const tiny = r.m.small.filter(z => / (\d+)x(\d+)$/.exec(z) && Math.min(...z.match(/ (\d+)x(\d+)$/).slice(1).map(Number)) < 24)
  // standard (QA/DESIGN_STANDARDS.md, approved 2026-12-08): 44 px on touch screens, 40 px on desktop; no known-issue allowance
  ok(!r.m.small.length, `local: ${at}: buttons and fields at least ${r.min} by ${r.min} px to tap` + (r.m.small.length ? ` (${r.m.small.length} smaller: ${r.m.small.slice(0, 4).join(' | ')})` : ''))
  if (tiny.length) console.log(`  note: ${at}: ${tiny.length} tap targets under 24 px: ${tiny.slice(0, 3).join(' | ')}`)
  const low = r.m.low
  ok(!low.length, `local: ${at}: text contrasts with its background (${r.m.text - r.m.unknown} of ${r.m.text} text pieces on a plain colour checked; the rest sit on pictures or gradients and are not determinable here)` + (r.m.low.length > low.length ? `` : '') + (low.length ? ` (${low.length} too faint: ${low.slice(0, 3).join(' | ')})` : ''))
  ok(r.clean, `local: ${at}: no script errors, console errors or failed requests` + (r.clean ? '' : ': ' + r.why))
}
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
