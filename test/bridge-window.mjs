// The Bridge window (setup page): only the middle part scrolls; the logo bar and the bottom row stay in view; the
// window never scrolls as a whole; nothing sticks out sideways. Run under: flock /tmp/ll-8787.lock node test/bridge-window.mjs
process.env.LL_TIKTOK_OFF = '1'
import { chromium } from 'playwright-core'
import { tally } from './tally.mjs'
import { hasChrome, notRun, startBridge, bridgeFree, launch, sleep, until, B, cleanup } from './browser-kit.mjs'
const T = tally('bridge-window'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const br = await startBridge({ site: 'http://localhost:1', cloud: 'http://localhost:2', username: 'miloxor' })
ok(br.up, 'local: a test Bridge is running')
const browser = await launch(chromium)
try {
  for (const [w, h] of [[460, 760], [380, 560], [360, 700]]) {
    const pg = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage()
    await pg.goto(B + '/'); await until(() => pg.evaluate(() => !document.querySelector('#s2').hidden), 8000, 200); await sleep(300)
    // the desktop app shows the settings card; show it here so the page is as tall as in the app
    await pg.evaluate(() => { document.querySelector('#sets').hidden = false; for (const id of ['ccb', 'lvb', 'fltb']) document.getElementById(id).hidden = false })
    await sleep(200)
    const m = await pg.evaluate(() => { const q = s => document.querySelector(s), r = e => e.getBoundingClientRect(), mid = q('#mid'), se = document.scrollingElement
      mid.scrollTop = 1e6
      return { docScroll: se.scrollHeight - innerHeight, sideways: se.scrollWidth - innerWidth, midScrolls: mid.scrollHeight > mid.clientHeight + 1, midBottomGap: Math.round(mid.scrollHeight - mid.clientHeight - mid.scrollTop),
        topIn: r(q('.top')).top >= 0 && r(q('.top')).bottom <= innerHeight, footIn: r(q('.foot')).top >= 0 && r(q('.foot')).bottom <= innerHeight + 1, lastIn: r(q('#sets')).bottom <= r(mid).bottom + 1, y: scrollY } })
    ok(m.docScroll <= 1 && m.y === 0, `local: ${w}x${h}: the window itself never scrolls`, m)
    ok(m.sideways <= 1, `local: ${w}x${h}: nothing sideways`, m)
    ok(m.midScrolls, `local: ${w}x${h}: the middle part scrolls when it is taller than the window`, m)
    ok(m.topIn && m.footIn, `local: ${w}x${h}: the logo bar and the bottom row stay in view after scrolling to the end`, m)
    ok(m.lastIn && m.midBottomGap <= 1, `local: ${w}x${h}: the last setting can be scrolled fully into view`, m)
    await pg.close()
  }
} finally { await browser.close().catch(() => {}); cleanup() }
const { fail } = T.done(); process.exit(fail ? 1 : 0)
