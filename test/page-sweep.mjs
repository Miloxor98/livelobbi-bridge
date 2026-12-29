// Browser QA (local): EVERY page a streamer can open (control pages of every game and tool, LobbiView, Guided Setup, the
// Learning Center, the arcade, the account pages), on a phone and on a desktop, with every tab of the page opened and every
// folded part unfolded, as the founder account so developer-only tools are covered too. browser-mobile measures 13 pages in
// depth at three sizes; this one makes sure no page is left out. Per page and tab: no script errors, no sideways scroll, nothing
// past the edge, no broken picture, no button without a name, readable contrast, and tap targets of at least 44 px on a phone.
// LL_SWEEP_SHOTS=<folder> keeps a picture of every view.
// LL_SWEEP=<text> runs only the pages whose address has that text; LL_SWEEP_OUT=<file> writes everything found as JSON.
// Run under the port lock: flock /tmp/ll-8787.lock node test/page-sweep.mjs
process.env.LL_TIKTOK_OFF = '1'
import fs from 'fs'
import path from 'path'
import { chromium } from 'playwright-core'
import { tally, makeDb, SITE } from './pg.mjs'
import { measure } from './_measure.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, watch, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('page-sweep'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const x = await makeDb({ security: true }), cloud = await startCloud({ x, port: 8996 }), site = startSite({ port: 8995, cloud: cloud.url }), S = site.url
const F = await cloud.addUser('founder@test.local', 'founder-pass-123', 'miloxor', 'free')
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [F])
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor', env: { LL_ACCESS_TTL: '4000', LL_FEATURE_TICK: '300' } })
await x.as(x.user, 'authenticated', F); const code = (await x.rpc(x.user, 'create_pair_code', {})).code
await fetch(B + '/api/account/link', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify({ code }) })
ok(br.up && await until(async () => (await (await fetch(B + '/api/state')).json()).features?.fx === true, 15000, 400), 'local: the Bridge runs as the founder account, so every tool is on')
// the pages: every control page there is, so a new game is swept without being added here
const ctl = fs.readdirSync(path.join(SITE, 'play')).filter(d => fs.existsSync(path.join(SITE, 'play', d, 'control.html'))).map(d => `/play/${d}/control.html?u=miloxor`)
const PAGES = ['/', '/app/', '/bridge/', '/learn/?u=miloxor', '/lobbiview/?u=miloxor', '/play/setup/?u=miloxor', '/arcade/?u=miloxor', '/playground/', '/showcase/', '/commission/', '/invite/', '/beta/', '/terms/', '/privacy/', '/404.html', ...ctl, 'CC'].filter(p => !process.env.LL_SWEEP || p.includes(process.env.LL_SWEEP))
const extra = () => {
  const shown = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > .05 }
  const nm = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/)[0] : '')
  const o = { words: document.body.innerText.trim().length, broken: [], noname: [], cut: [], lost: [], spill: [], tall: [] }
  for (const i of document.images) if (shown(i) && i.complete && !i.naturalWidth && i.getAttribute('src')) o.broken.push(nm(i) + ' ' + i.getAttribute('src').slice(0, 90))
  for (const b of document.querySelectorAll('button,[role=button],a[href],input:not([type=hidden]),select,textarea')) { if (!shown(b)) continue
    const t = (b.innerText || '').trim() || b.getAttribute('aria-label') || b.title || (b.labels && [...b.labels].map(l => l.innerText).join('').trim()) || b.getAttribute('aria-labelledby') || [...b.querySelectorAll('img[alt]')].map(i => i.alt).join('') || (b.type === 'submit' || b.type === 'button' ? b.value : '') || b.placeholder
    if (!t) o.noname.push(nm(b) + (b.name ? '[' + b.name + ']' : '') + (b.dataset ? ' ' + JSON.stringify(b.dataset).slice(0, 60) : '')) }
  // a button or label whose words are cut off with nothing to show it (no dots, no scrolling)
  for (const e of document.querySelectorAll('button,label,h1,h2,h3,.ll-btn,summary')) { if (!shown(e) || !e.innerText.trim()) continue; const s = getComputedStyle(e)
    if ((s.overflowX === 'hidden' || s.overflowX === 'clip') && s.textOverflow !== 'ellipsis' && e.scrollWidth > e.clientWidth + 3) o.cut.push(nm(e) + ' "' + e.innerText.trim().slice(0, 40) + '"') }
  // a button pushed past the edge by the card it is in, where nobody can reach it (a strip made to scroll sideways is fine)
  for (const b of document.querySelectorAll('button,a[href],input,select')) { if (!shown(b)) continue; const r = b.getBoundingClientRect(); if (r.right <= innerWidth + 3 || r.left < 0) continue
    let strip = false; for (let a = b.parentElement; a && a !== document.body; a = a.parentElement) { const s = getComputedStyle(a); if (s.position === 'fixed' || (/(auto|scroll)/.test(s.overflowX) && a.clientHeight < 130) || (s.transform !== 'none' && a.getBoundingClientRect().left >= innerWidth - 3)) strip = true } if (!strip) o.lost.push(nm(b) + ' "' + (b.innerText || b.placeholder || '').trim().slice(0, 30) + '" to ' + Math.round(r.right)) }
  // words that run out of their own button (squeezed by the row they are in)
  for (const b of document.querySelectorAll('button:not(.fab),a.btn,a.ll-btn')) { if (!shown(b) || !b.innerText.trim() || b.closest('[inert]')) continue; const r = b.getBoundingClientRect(), g = document.createRange(); g.selectNodeContents(b); const w = [...g.getClientRects()].filter(q => q.width > 1); if (w.length && getComputedStyle(b).overflowX === 'visible' && (Math.max(...w.map(q => q.right)) > r.right + 3 || Math.min(...w.map(q => q.left)) < r.left - 3)) o.spill.push(nm(b) + ' "' + b.innerText.trim().slice(0, 30) + '"') }
  // a popup taller than the screen that cannot be scrolled
  for (const e of document.querySelectorAll('[role=dialog],dialog[open]')) { if (!shown(e)) continue; const r = e.getBoundingClientRect(); if (r.bottom <= innerHeight + 2 && r.top >= -2) continue
    let sc = false; for (let a = e; a && a !== document.documentElement; a = a.parentElement) if (/(auto|scroll)/.test(getComputedStyle(a).overflowY)) sc = true
    if (!sc) o.tall.push(nm(e) + ' ' + Math.round(r.top) + '..' + Math.round(r.bottom) + ' of ' + innerHeight) }
  return o
}
const browser = await launch(chromium), all = []
const SIZES = [[390, 844, 44, true], [1280, 800, 40, false]]
for (const [w, h, min, touch] of SIZES) {
  const ctx = await localContext(browser, touch ? { viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' } : { viewport: { width: w, height: h } })
  await ctx.addInitScript(() => { try { localStorage.setItem('ll-tour-done', '1') } catch {} })
  for (const p of PAGES) {
    const page = await ctx.newPage(), st = watch(page, { missing: [/\/dev-art\/\w+-next\/(dark|light)\/set\.json/] }), views = {}   // the new theme art lives only on the team's computers, never in the repo: a page may ask for it, is told no, and keeps the published look
    try {
      await page.goto(p === 'CC' ? B + '/control' : S + p, { waitUntil: 'load' }); await sleep(1600)
      for (const t of ['Skip', 'Got it', 'Not now', 'Skip the tour']) { const b = page.getByRole('button', { name: t, exact: true }); if (await b.count()) await b.first().click({ timeout: 700 }).catch(() => {}) }
      const look = async name => { await page.evaluate(() => { for (const d of document.querySelectorAll('details')) d.open = true }); await sleep(250); if (process.env.LL_SWEEP_SHOTS) await page.screenshot({ path: path.join(process.env.LL_SWEEP_SHOTS, (p + '_' + name + '_' + w).replace(/\W+/g, '_') + '.png') }).catch(() => {}); views[name] = Object.assign(await page.evaluate(measure, [w, min]), await page.evaluate(extra)) }
      await look('')
      const tabs = await page.evaluate(() => [...document.querySelectorAll('[role=tab]')].filter(t => t.getBoundingClientRect().width && t.getAttribute('aria-selected') !== 'true').map((t, i) => { t.dataset.sweep = i; return (t.innerText || '').trim().slice(0, 24) }))
      for (let i = 0; i < Math.min(tabs.length, 12); i++) { const ok1 = await page.evaluate(i => { const t = document.querySelector(`[data-sweep="${i}"]`); if (!t || !t.getBoundingClientRect().width) return false; t.click(); return true }, i); if (ok1) { await sleep(350); await look(tabs[i]) } }
    } catch (e) { views['did not finish: ' + String(e.message).split('\n')[0].slice(0, 100)] = null }
    all.push({ p, w, min, views, clean: st.clean(), why: st.why() }); await page.close()
  }
  await ctx.close()
}
if (process.env.LL_SWEEP_OUT) fs.writeFileSync(process.env.LL_SWEEP_OUT, JSON.stringify(all, null, 1))
for (const r of all) {
  const at = `${r.p === 'CC' ? 'Control Center' : r.p.replace('?u=miloxor', '')} at ${r.w} px`, V = Object.entries(r.views), dead = V.filter(([, v]) => !v).map(([k]) => k)
  const sum = k => { const s = new Map(); for (const [t, v] of V) if (v) for (const z of v[k]) if (!s.has(z)) s.set(z, t); return [...s].map(([z, t]) => (t ? '[' + t + '] ' : '') + z) }
  const say = (k, what) => { const L = sum(k); ok(!L.length, `${at}: ${what}` + (L.length ? ` (${L.length}: ${L.slice(0, 4).join(' | ')})` : '')) }
  ok(!dead.length, `${at}: opens, with its ${V.length} view${V.length === 1 ? '' : 's'}` + (dead.length ? ' (' + dead[0] + ')' : ''))
  const empty = V.filter(([, v]) => v && v.words < 40).map(([t]) => t || 'first view'); ok(!empty.length, `${at}: the page is not empty` + (empty.length ? ' (' + empty.join(', ') + ')' : ''))
  ok(r.clean, `${at}: no script errors, console errors or failed requests` + (r.clean ? '' : ': ' + r.why))
  const wide = V.filter(([, v]) => v && v.scrollW > v.W + 1); ok(!wide.length, `${at}: no sideways scrolling` + (wide.length ? ` (${wide.map(([t, v]) => (t || 'first view') + ' ' + v.scrollW).join(', ')})` : ''))
  say('off', 'nothing sticks out past the edges'); say('broken', 'no broken pictures'); say('noname', 'every button and field has a name'); say('cut', 'no words cut off'); say('lost', 'no button is pushed off the screen'); say('spill', 'no words spill out of a button'); say('tall', 'every popup fits or scrolls'); say('low', 'text contrasts with its background'); say('small', `buttons and fields at least ${r.min} px`)
}
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
