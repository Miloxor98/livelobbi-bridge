// Browser QA (local): the pages people open on a phone, in headless Chrome (playwright-core chromium) at two phone sizes
// (390x844 and 360x740, pixel ratio 2, touch): the homepage, the dashboard (signed out and signed in), the download page and
// the game controls a streamer opens on their phone. For each page and size: no sideways scrolling of the page, nothing
// sticking out past the right or left edge, buttons and fields big enough to tap (at least 40 by 40 CSS pixels), and text
// that contrasts with what is behind it (4.5:1 for body text, 3:1 for large text) wherever the background is a plain
// colour the browser can report (text over pictures or gradients is counted as not determinable, not as a pass).
// Pages come from this site folder (browser-kit.mjs) with the local stand-in server over the test database (makeDb( in pg.mjs)
// and the real Bridge (the control pages talk to it). LL_MOBILE_REPORT=1 prints every offender.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-mobile.mjs
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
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
const SIZES = [[390, 844], [360, 740]]
const PAGES = [
  ['homepage', '/'], ['dashboard sign-in', '/app/'], ['dashboard', '/app/#signed-in'], ['Bridge download page', '/bridge/'],
  ['Hang On controls', '/play/hangon/control.html?u=phoneuser'], ['Battle Scoreboard controls', '/play/scoreboard/control.html?u=phoneuser'], ['Trivia controls', '/play/trivia/control.html?u=phoneuser'],
  ['Chat Voices controls', '/play/tts/control.html?u=phoneuser'], ['Battle Tools controls', '/play/battle/control.html?u=phoneuser'],
  ['Stream Overlays controls', '/play/overlays/control.html?u=phoneuser'], ['Overlay FX phone buttons', '/play/fx/control.html?u=phoneuser'],
  ['Spin the Wheel controls', '/play/wheel/control.html?u=phoneuser'], ['LobbiArcade controls', '/arcade/?u=phoneuser'],
]
// measured inside the page
const measure = W => {
  // (W is the phone's width: with a phone's browser the page's own width grows to fit what overflows, so innerWidth cannot be used)
  const out = { scrollW: Math.max(document.documentElement.scrollWidth, innerWidth), bodyW: document.body.scrollWidth, W, small: [], off: [], low: [], unknown: 0, text: 0 }
  const shown = e => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 && !e.closest('[hidden],[aria-hidden=true]') }
  const clipped = e => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) { const s = getComputedStyle(a); if (s.overflowX !== 'visible' || s.position === 'fixed') return true } return false }
  const name = e => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (e.innerText || e.value || e.getAttribute('aria-label') || e.title || '').trim().slice(0, 24) + '"')
  // tap targets: buttons, fields, and links that stand on their own (links inside a sentence are exempt, as in WCAG 2.5.8)
  for (const e of document.querySelectorAll('button, input:not([type=hidden]), select, textarea, a[href], [role=button], summary')) {
    if (!shown(e)) continue
    const r = e.getBoundingClientRect()
    if (e.tagName === 'A' && getComputedStyle(e).display === 'inline' && e.parentElement && /\S/.test((e.parentElement.innerText || '').replace(e.innerText || '', ''))) continue
    // a checkbox or radio inside a label: the label is what is tapped
    let box = r; if (e.type === 'checkbox' || e.type === 'radio' || e.type === 'range') { const l = e.closest('label'); if (l) box = l.getBoundingClientRect() }
    if (r.bottom < 0 || r.top > document.documentElement.scrollHeight) continue
    if (box.width < 40 || box.height < 40) out.small.push(name(e) + ' ' + Math.round(box.width) + 'x' + Math.round(box.height))
  }
  // sticking out sideways (not inside a container that scrolls or clips on purpose)
  for (const e of document.body.querySelectorAll('*')) {
    if (!shown(e)) continue
    const r = e.getBoundingClientRect(); if (r.right <= W + 1 && r.left >= -1) continue
    if (clipped(e) || getComputedStyle(e).position === 'fixed') continue
    // an empty decorative layer (no text, nothing to tap) a few pixels over the edge is not content sticking out; fallback fonts
    // differ between machines and move such layers slightly
    if (!e.textContent.trim() && !e.querySelector('a,button,input,select,textarea,img,svg,canvas,video') && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA|IMG|SVG|CANVAS|VIDEO)$/i.test(e.tagName) && r.right <= W + 8 && r.left >= -8) continue
    out.off.push(name(e) + ' ' + Math.round(r.left) + '..' + Math.round(r.right))
  }
  // contrast of text on a plain background
  const rgb = c => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1] }
  const lum = c => { const v = c.slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] }
  const ratio = (a, b) => { const A = lum(a), B = lum(b); return (Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05) }
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const seen = new Set()
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    const e = n.parentElement; if (!e || seen.has(e) || !n.textContent.trim() || /^(SCRIPT|STYLE|NOSCRIPT|OPTION)$/.test(e.tagName) || !shown(e)) continue
    seen.add(e); out.text++
    const s = getComputedStyle(e), fg = rgb(s.color); if (!fg || fg[3] < 0.5 || s.webkitTextFillColor === 'transparent' || /text/.test(s.backgroundClip || s.webkitBackgroundClip || '')) { out.unknown++; continue }
    let bg = null, unk = false
    for (let a = e; a; a = a.parentElement) { const st = getComputedStyle(a)
      if (st.backgroundImage !== 'none' || st.filter !== 'none' || st.backdropFilter && st.backdropFilter !== 'none' || (+st.opacity < 1 && a !== e)) { unk = true; break }
      const c = rgb(st.backgroundColor); if (c && c[3] >= 0.9) { bg = c; break } if (c && c[3] > 0.05) { unk = true; break } }
    if (!bg && !unk) { const c = rgb(getComputedStyle(document.documentElement).backgroundColor); if (c && c[3] >= 0.9) bg = c; else bg = [255, 255, 255, 1] }
    if (unk || !bg) { out.unknown++; continue }
    const size = parseFloat(s.fontSize), bold = +s.fontWeight >= 700, large = size >= 24 || (bold && size >= 18.66), need = large ? 3 : 4.5, r = ratio(fg, bg)
    if (r < need) out.low.push(name(e) + ' ' + r.toFixed(2) + ':1 (' + s.color + ' on ' + 'rgb(' + bg.slice(0, 3).join(',') + '))')
  }
  return out
}
// Known and reported on 2026-12-08, not changed here (design decisions for Milo): many buttons and tabs on these pages are 33 to
// 39 px tall, a little under the 40 px aimed for. The suite holds each page to the count found that day, so it can only get better;
// LL_MOBILE_REPORT=1 lists them. The pretend TikTok "Follow" chip in the homepage pictures is white on TikTok red (3.7:1).
const KNOWN_SMALL = { 'homepage': 2, 'dashboard sign-in': 5, 'dashboard': 14, 'Bridge download page': 2, 'Hang On controls': 34, 'Battle Scoreboard controls': 11, 'Trivia controls': 16, 'Chat Voices controls': 50, 'Battle Tools controls': 18, 'Stream Overlays controls': 26, 'Overlay FX phone buttons': 0, 'Spin the Wheel controls': 10, 'LobbiArcade controls': 1 }
const KNOWN_LOW = { 'homepage': /^em "Follow" 3\.6\d:1/ }
const results = []
try {
  for (const [w, h] of SIZES) {
    const ctx = await localContext(browser, { viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' })
    for (const [name, p] of PAGES) {
      const page = await ctx.newPage(), st = watch(page)
      await page.goto(S + p.replace('#signed-in', ''), { waitUntil: 'load' })
      if (p.endsWith('#signed-in')) {
        if (await until(() => page.isVisible('#vAuth'), 4000)) { await page.fill('#em', 'phone@test.local'); await page.fill('#pw', 'phone-pass-123'); await page.tap('#aGo') }
        await until(() => page.isVisible('#vDash'), 8000)
      }
      await sleep(1500)
      const m = await page.evaluate(measure, w)
      await page.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, '_')}_${w}.png`, fullPage: true }).catch(() => {})
      results.push({ name, w, m, clean: st.clean(), why: st.why() })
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
  const base = KNOWN_SMALL[r.name] ?? 0, tiny = r.m.small.filter(z => / (\d+)x(\d+)$/.exec(z) && Math.min(...z.match(/ (\d+)x(\d+)$/).slice(1).map(Number)) < 24)
  // pages take their fonts from Google, which tests refuse; each machine's fallback fonts move a few buttons across the 40 px line,
  // so the recorded count gets a small margin (a real regression adds many)
  const slack = base ? Math.max(3, Math.ceil(base * 0.15)) : 0
  ok(r.m.small.length <= base + slack, `local: ${at}: buttons and fields at least 40 by 40 px to tap: ${r.m.small.length} smaller` + (base ? ` (known and reported: ${base} on 2026-12-08, margin ${slack} for font differences between machines; this may not grow beyond it)` : '') + (r.m.small.length > base + slack ? `: ${r.m.small.slice(0, 4).join(' | ')}` : ''))
  if (tiny.length) console.log(`  note: ${at}: ${tiny.length} tap targets under 24 px: ${tiny.slice(0, 3).join(' | ')}`)
  const low = r.m.low.filter(z => !(KNOWN_LOW[r.name] && KNOWN_LOW[r.name].test(z)))
  ok(!low.length, `local: ${at}: text contrasts with its background (${r.m.text - r.m.unknown} of ${r.m.text} text pieces on a plain colour checked; the rest sit on pictures or gradients and are not determinable here)` + (r.m.low.length > low.length ? ` (known and reported: ${r.m.low.length - low.length} pretend TikTok Follow chips at 3.7:1)` : '') + (low.length ? ` (${low.length} too faint: ${low.slice(0, 3).join(' | ')})` : ''))
  ok(r.clean, `local: ${at}: no script errors, console errors or failed requests` + (r.clean ? '' : ': ' + r.why))
}
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
