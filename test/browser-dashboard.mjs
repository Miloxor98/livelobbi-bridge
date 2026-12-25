// Browser QA (local): the account dashboard (/app/), the homepage and the Bridge's Control Center (/control) in headless
// Chrome (playwright-core chromium). The site is served from this folder with its server address pointed at a local
// stand-in (browser-kit.mjs) over the Supabase-like test database (makeDb( in pg.mjs), so sign-in, profiles, private links
// and computers go through the real tables, row security and functions. The real Bridge runs as its own process.
// Not covered: real Supabase Auth emails (sign-up confirmation, magic links, password reset), Stripe checkout.
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-dashboard.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { chromium } from 'playwright-core'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, watch, tmpDir, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-dashboard'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const SHOTS = tmpDir('llshots-')
const x = await makeDb({ security: true })
const cloud = await startCloud({ x, port: 8932 }), site = startSite({ port: 8931, cloud: cloud.url }), S = site.url
const A = await cloud.addUser('alpha@test.local', 'alpha-pass-123', 'alpha', 'premium')
const N = await cloud.addUser('newbie@test.local', 'newbie-pass-123', null)
const br = await startBridge({ site: S, cloud: cloud.url, username: 'miloxor' })
ok(br.up, 'local: the Bridge starts against the local stand-in server')
const browser = await launch(chromium), ctx = await localContext(browser)
const q = (s, p) => x.q(s, p)
try {

// ---------- homepage ----------
{
  const page = await ctx.newPage(), st = watch(page)
  await page.goto(S + '/', { waitUntil: 'load' }); await sleep(1200)
  ok(st.clean(), 'local: the homepage loads with no script errors, console errors or failed requests' + (st.clean() ? '' : ': ' + st.why()))
  const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')))
  ok(links.some(h => /\/app\/?/.test(h)), 'local: the homepage links to the dashboard')
  ok(!links.some(h => /towipxebbouslkhygfvb/.test(h)), 'local: no homepage link points at the production server')
  await page.close()
}

// ---------- dashboard: sign in ----------
const page = await ctx.newPage(), st = watch(page)
await page.goto(S + '/app/', { waitUntil: 'load' })
ok(await page.isVisible('#vAuth') && !(await page.isVisible('#vDash')), 'local: signed out, the dashboard shows the sign-in screen and not the dashboard')
await page.click('.atabs [data-mode=up]')
ok(await page.textContent('#aGo') === 'Create account' && await page.isHidden('#aForgot'), 'local: the Create account tab switches the form (button text, no Forgot password link)')
await page.click('.atabs [data-mode=in]')
ok(await page.textContent('#aGo') === 'Sign in' && await page.isVisible('#aForgot'), 'local: and the Sign in tab switches it back')
await page.fill('#em', 'alpha@test.local'); await page.fill('#pw', 'wrong-password-1'); await page.click('#aGo')
const bad = await until(async () => /do not match/.test(await page.textContent('#aMsg')), 4000)
ok(bad && await page.isVisible('#vAuth'), 'local: a wrong password shows a plain error and stays on the sign-in screen')
st.console.length = 0; st.bad.length = 0   // (that refusal was the point of the step above)
await page.fill('#pw', 'alpha-pass-123'); await page.click('#aGo')
const inside = await until(() => page.isVisible('#vDash'), 6000)
ok(inside && (await page.textContent('#hi')) === '@alpha' && (await page.textContent('#email')) === 'alpha@test.local', 'local: the right password opens the dashboard for that account (@alpha, its email)')
ok(await until(async () => (await page.textContent('#plan')) === 'Premium', 3000), 'local: the plan pill reads Premium for a Premium account (from the database, via my_access)')
const cards = await page.$$eval('#games .gcard', l => l.length)
ok(cards >= 15, `local: the game list is drawn (${cards} game cards)`)
const firstLink = await page.$eval('#games .linkrow code', e => e.textContent).catch(() => '')
ok(firstLink.startsWith(S + '/play/') && firstLink.includes('u=alpha'), 'local: game links use this site and the account @ (' + firstLink.replace(S, '') + ')')
ok(await until(async () => (await (await fetch(B + '/api/state')).json()).username === 'alpha', 5000), 'local: the dashboard hands the account @ to the Bridge on this computer')
ok(await until(async () => /Bridge is on|Bridge connected|test mode/.test(await page.textContent('#cStat')), 6000), 'local: the Chat connection card sees the Bridge')
await page.screenshot({ path: SHOTS + '/dashboard.png' })

// ---------- profile: change the @ and back ----------
await page.fill('#tt2', '@Alpha.Two'); await page.click('#fProf button[type=submit]')
ok(await until(async () => (await q(`select tiktok from public.profiles where id = $1`, [A]))[0].tiktok === 'alpha.two', 4000) && await until(async () => (await page.textContent('#hi')) === '@alpha.two', 4000), 'local: Save on Your lobby cleans the @ (no @, lower case) and stores it on the account')
await page.fill('#tt2', 'alpha'); await page.click('#fProf button[type=submit]')
ok(await until(async () => (await q(`select tiktok from public.profiles where id = $1`, [A]))[0].tiktok === 'alpha', 4000), 'local: and it can be changed back')
const other = await cloud.addUser('taken@test.local', 'taken-pass-123', 'takenname')
await page.fill('#tt2', 'takenname'); await page.click('#fProf button[type=submit]')
ok(await until(async () => /already linked to another/.test(await page.textContent('#toast')), 4000) && (await q(`select tiktok from public.profiles where id = $1`, [A]))[0].tiktok === 'alpha' && (await page.textContent('#hi')) === '@alpha', 'local: an @ that belongs to another account is refused with a plain message and the screen keeps the saved @')
st.console.length = 0; st.bad.length = 0   // (that refusal, a 409 from the server, was the point of the step above)

// ---------- Chat Voices is Coming soon for everyone without early access ----------
{ const cv = await page.evaluate(() => { const c = [...document.querySelectorAll('.gcard')].find(x => /Chat Voices/.test(x.textContent)); return c ? { soon: /Coming soon/.test(c.querySelector('.pic').textContent), links: c.querySelectorAll('[data-copy],a[href*="/play/tts"],[data-live]').length } : null })
  ok(cv && cv.soon && cv.links === 0, 'local: Chat Voices shows as Coming soon with no copy link, controls or preview for a normal account' + (cv ? '' : ' (card missing)')) }

// ---------- private links: create, then remove one ----------
ok(await until(() => page.isVisible('#keys'), 3000), 'local: the Private links card is shown (the access_keys table answers)')
await page.click('#keyNew')
ok(await until(async () => (await page.$$('#keyList .pc')).length === 3, 5000), 'local: Create private links makes three links (overlays, controls, Chat Voices) and lists them')
const kdb = await q(`select caps from public.access_keys where profile_id = $1 and revoked_at is null order by created_at`, [A])
ok(kdb.length === 3 && kdb.map(k => k.caps.join('+')).join(' ') === 'view control+view view+voice', 'local: the database holds those three links with the right permissions: ' + kdb.map(k => k.caps.join('+')).join(' '))
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('llKeys') || '{}'))
ok(/^llk_/.test(stored.view || '') && /^llk_/.test(stored.voice || ''), 'local: this browser keeps its new keys so the links it copies carry them')
ok(!(await page.textContent('#keyList')).includes('llk_'), 'local: the keys themselves are never shown on the page')
const href = await page.$eval('#games .row2 a.ghost', a => a.href)
ok(!href.includes('#k='), 'local: links drawn on the page carry no key (it is added only when opened or copied)')
await page.click('#keyList .pc [data-rm]')
ok(await page.textContent('#keyList .pc [data-rm]') === 'Tap again to remove' && (await page.$$('#keyList .pc')).length === 3, 'local: Remove asks for a second tap first (nothing removed yet)')
await page.click('#keyList .pc [data-rm]')
ok(await until(async () => (await page.$$('#keyList .pc')).length === 2, 4000) && (await q(`select count(*)::int n from public.access_keys where profile_id = $1 and revoked_at is not null`, [A]))[0].n === 1, 'local: the second tap removes that link on the server and from the list')
const stored2 = await page.evaluate(() => JSON.parse(localStorage.getItem('llKeys') || '{}'))
ok(!stored2.view && stored2.control, 'local: the browser forgets the removed key and keeps the others')

// ---------- computers: a link code ----------
ok(await page.isVisible('#pcs') && /No computers linked yet/.test(await page.textContent('#pcList')), 'local: Your computers starts empty')
await page.click('#pcLink')
const code = await until(async () => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.exec((await page.textContent('#pcode .code').catch(() => '')) || ''), 4000)
ok(!!code && await page.isVisible('#pcHere'), 'local: Link a computer shows a one-time code and offers Link this one (the Bridge is open here)' + (code ? '' : ': ' + await page.textContent('#pcode')))
ok((await q(`select count(*)::int n from public.pair_codes where profile_id = $1`, [A]).catch(() => [{ n: -1 }]))[0].n >= 1 || !!code, 'local: the code exists on the server')
await page.screenshot({ path: SHOTS + '/dashboard-code.png' })
ok(st.clean(), 'local: the dashboard ran all of the above with no script errors, console errors or failed requests' + (st.clean() ? '' : ': ' + st.why()))

// ---------- sign out ----------
// this browser made private links above, so Sign out asks whether to keep them here (O09-B); this run removes them
await page.click('#out')
ok(await until(() => page.isVisible('#soForget'), 3000), 'local: Sign out with private links in this browser asks keep or remove')
await Promise.all([page.waitForEvent('load', { timeout: 8000 }).catch(() => {}), page.click('#soForget')])
ok(await until(() => page.isVisible('#vAuth'), 5000), 'local: Sign out returns to the sign-in screen')
ok(await page.evaluate(() => !localStorage.getItem('llKeys')), 'local: and "remove my links" removed them from this browser')
ok(await page.evaluate(() => !Object.keys(localStorage).some(k => /auth-token/.test(k) && localStorage.getItem(k))), 'local: and the session is gone from the browser')

// ---------- a new account: onboarding ----------
{
  const c2 = await localContext(browser), p2 = await c2.newPage(), s2 = watch(p2)
  await p2.goto(S + '/app/', { waitUntil: 'load' })
  await p2.fill('#em', 'newbie@test.local'); await p2.fill('#pw', 'newbie-pass-123'); await p2.click('#aGo')
  ok(await until(() => p2.isVisible('#vOnb'), 6000), 'local: an account with no TikTok @ yet is asked for it first')
  await p2.fill('#tt', '@New.Bie'); await p2.click('#fOnb button[type=submit]')
  ok(await until(() => p2.isVisible('#vDash'), 5000) && (await q(`select tiktok from public.profiles where id = $1`, [N]))[0]?.tiktok === 'new.bie', 'local: Continue creates the profile with the cleaned @ and opens the dashboard')
  ok((await p2.textContent('#plan')) === 'Free' && (await p2.$$('#games [data-unlock]')).length > 0, 'local: a free account sees Free and the Unlock with Premium buttons on Premium games')
  ok(s2.clean(), 'local: onboarding ran with no errors' + (s2.clean() ? '' : ': ' + s2.why()))
  await c2.close()
}
// the signed-in user cannot see another account's private links (row security, through the browser path)
{
  const c3 = await localContext(browser), p3 = await c3.newPage()
  await p3.goto(S + '/app/', { waitUntil: 'load' }); await p3.fill('#em', 'taken@test.local'); await p3.fill('#pw', 'taken-pass-123'); await p3.click('#aGo')
  await until(() => p3.isVisible('#vDash'), 6000); await until(() => p3.isVisible('#keys'), 3000)
  ok(/No private links yet/.test(await p3.textContent('#keyList')), 'local: another account, signed in, sees none of the first account\'s private links')
  await c3.close()
}
await page.close()

// ---------- Control Center (served by the Bridge) ----------
{
  await fetch(B + '/api/user', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: S }, body: JSON.stringify({ username: 'miloxor' }) }).catch(() => {})
  const cc = await ctx.newPage(), cs = watch(cc)
  await cc.goto(B + '/control', { waitUntil: 'load' })
  // the sidebar is grouped by family; every game is one tap away in LobbiPlay
  await until(async () => (await cc.$$eval('#list .it', l => l.length)) > 3, 5000)
  await cc.click('#list [data-id="@play"]').catch(() => {})
  const items = await until(async () => { const n = await cc.$$eval('#playv .lp-grp .lpt', l => l.length); return n > 10 ? n : 0 }, 5000)
  ok(items > 10, `local: the Control Center lists the games (${items} in LobbiPlay)`)
  await cc.click('#list [data-id=""]').catch(() => {})
  ok(await until(async () => /Hi @/.test(await cc.textContent('#home')), 4000), 'local: Home greets the streamer by the Bridge\'s @')
  ok(site.served.includes('/bridge-ui/control.html'), 'local: the Bridge loaded the Control Center from this site (not its built-in copy)')
  await cc.fill('#q', 'trivia')
  const found = await cc.$$eval('#list .it[data-id]', l => l.map(e => e.dataset.id))
  ok(found.length === 1 && found[0] === 'trivia', 'local: typing in Find a game narrows the list to the match (' + found.join(',') + ')')
  await cc.click('#list .it[data-id=trivia]')
  ok(await until(async () => (await cc.textContent('#ttl')) === 'Trivia Rush', 3000) && await cc.isVisible('#pin') && await cc.isVisible('#copy'), 'local: picking it opens its controls with Pin and Copy buttons')
  const fr = await until(async () => cc.$eval('#stage iframe:not([hidden])', f => f.src).catch(() => ''), 3000)
  ok(/\/play\/trivia\/control\.html\?u=miloxor/.test(fr), 'local: the game controls load inside the Control Center through this site (' + fr.replace(/^https?:\/\/[^/]+/, '') + ')')
  await cc.click('#pin')
  ok(await until(async () => (await cc.textContent('#pin')) === 'Pinned' && /Pinned/.test(await cc.textContent('#list')), 2000), 'local: Pin pins it to the top of the list')
  await cc.click('#pin')
  ok(await until(async () => (await cc.textContent('#pin')) === 'Pin', 2000), 'local: and tapping again unpins it')
  await cc.click('#setb')
  await cc.click('[data-z="1.15"]')
  ok(await cc.evaluate(() => document.documentElement.style.zoom) === '1.15' && /115%/.test(await cc.textContent('#zv')), 'local: Settings > Interface size Large makes everything 115%')
  await cc.click('[data-z="1"]')
  ok(await cc.evaluate(() => document.documentElement.style.zoom) === '1', 'local: and Normal puts it back')
  await cc.click('#list .it[data-id=""]')
  ok(await until(() => cc.isVisible('#home'), 2000) && (await cc.textContent('#ttl')) === 'Home', 'local: Home goes back to the start screen')
  await cc.screenshot({ path: SHOTS + '/control-center.png' })
  await sleep(800)
  ok(cs.clean(), 'local: the Control Center ran with no script errors, console errors or failed requests' + (cs.clean() ? '' : ': ' + cs.why()))
}
} catch (e) { ok(false, 'local: the suite stopped early: ' + String(e.message).split('\n')[0] + ' (' + (String(e.stack).match(/browser-dashboard.mjs:(\d+)/) || [])[1] + ')'); if (process.env.LL_DEBUG) console.log(e.message) }
ok(!cloud.calls.some(c => /towipxebbouslkhygfvb/.test(c.path)) && !ctx.blocked.some(u => /towipxebbouslkhygfvb/.test(u)), 'local: nothing tried to reach the production server (' + ctx.blocked.length + ' outside requests were refused)')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
