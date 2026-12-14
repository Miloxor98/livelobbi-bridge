// Browser QA (local): capabilities on real game pages (site assets/caps.js, premium.js, plan.js) in headless Chrome, against
// the local stand-in server over the Supabase-like test database with 2026-12-capabilities.sql applied. Every address outside
// this computer is refused by the browser (supabase.co included), and the site is served with the stand-in's address.
// Checks the Premium card on a Premium game, the LiveLobbi tag on a free game, and the controls' theme lock, for: a free @,
// a Premium @ found the old way (by @), and private links of accounts whose capabilities differ from the Premium yes or no.
process.env.LL_TIKTOK_OFF = '1'
import { chromium } from 'playwright-core'
import { tally, makeDb, SITE } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, bridgeFree, launch, localContext, until, sleep, cleanup } from './browser-kit.mjs'
const T = tally('browser-caps'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const x = await makeDb({ security: true })
await x.run(SITE + 'supabase/migrations/2026-12-capabilities.sql')
const cloud = await startCloud({ x, port: 8946 }), site = startSite({ port: 8945, cloud: cloud.url, lockdown: false }), S = site.url
const acct = async (handle, plan = 'free') => { const id = (await x.q(`select gen_random_uuid() v`))[0].v; await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, $3)`, [id, handle, plan]); return id }
const keyFor = async id => { await x.as(x.user, 'authenticated', id); const k = (await x.rpc(x.user, 'create_access_key', { p_caps: '{view}', p_label: 'caps test' })).key; await x.as(x.user, 'anon'); return k }
const Free = await acct('capsfree'), Paid = await acct('capspaid', 'pro'), Plus = await acct('capsplus'), Feud = await acct('capsfeud'), Life = await acct('capslife')
await x.q(`insert into public.capability_grants (profile_id, plan_id, source) values ($1, 'plus', 'gift')`, [Plus])
await x.q(`insert into public.capability_grants (profile_id, capability_id, source) values ($1, 'game.feud', 'individual')`, [Feud])
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'premium_lifetime')`, [Life])
const keys = { plus: await keyFor(Plus), feud: await keyFor(Feud), life: await keyFor(Life), free: await keyFor(Free) }

const browser = await launch(chromium), ctx = await localContext(browser, { viewport: { width: 540, height: 960 } })
// what an overlay shows once it has its answer: the Premium card, the LiveLobbi tag, the capability list it used
async function overlay(game, handle, key) {
  const page = await ctx.newPage()
  await page.goto(`${S}/play/${game}/?u=${handle}${key ? '#k=' + key : ''}`, { waitUntil: 'load' })
  await until(() => page.evaluate(() => window.LL_PREMIUM && window.LL_PREMIUM.status() !== null), 8000, 150)
  await sleep(3200)   // the tag is placed 600 ms after load and every 2.5 s; the card 400 ms after load
  const r = await page.evaluate(() => ({ gate: !!document.getElementById('llgate'), tag: !!document.getElementById('lltag'), caps: window.LL_PREMIUM.caps(), shared: window.LL_CAPS ? window.LL_CAPS.list() : null, prem: window.LL_PREMIUM.status() }))
  await page.close(); return r
}
const freeList = (await x.q(`select public.ll_caps(null) v`))[0].v

let r = await overlay('feud', 'capsfree')
ok(r.gate === true && r.prem === false && JSON.stringify(r.caps) === JSON.stringify(freeList), 'free @: the Premium game shows the Premium card, as before')
r = await overlay('trivia', 'capsfree')
ok(r.gate === false && r.tag === true, 'free @: a free game runs and carries the LiveLobbi tag, as before')
r = await overlay('feud', 'capspaid')
ok(r.gate === false && r.prem === true && r.caps.includes('game.feud') && !r.caps.includes('lobbiview'), 'Premium found by @ (old server answer, no list): the game opens, worked out from the yes or no')
r = await overlay('trivia', 'capspaid')
ok(r.tag === false, 'Premium found by @: no tag, as before')
r = await overlay('feud', 'capslife', keys.life)
ok(r.gate === false && r.caps.includes('lobbiview') && r.caps.includes('game.feud'), 'Lifetime by private link: the server\'s list arrives and the game opens')
r = await overlay('feud', 'capsplus', keys.plus)
ok(r.gate === true && r.prem === false, 'Plus by private link: Chat Feud is not in Plus, so the card shows')
r = await overlay('trivia', 'capsplus', keys.plus)
ok(r.tag === false && r.caps.includes('no_watermark') && JSON.stringify(r.shared) === JSON.stringify(r.caps), 'Plus by private link: no tag (Plus has no_watermark, even though it is not Premium)')
r = await overlay('feud', 'capsfeud', keys.feud)
ok(r.gate === false && r.prem === false, 'one capability granted on its own (Chat Feud) opens that game without Premium')
r = await overlay('draw', 'capsfeud', keys.feud)
ok(r.gate === true, 'and only that game')
r = await overlay('trivia', 'capsfeud', keys.feud)
ok(r.tag === true, 'and the tag stays (no_watermark was not granted)')
r = await overlay('feud', 'capsfree', keys.life)
ok(r.gate === true, 'a private link for another account than the @ in the address gives nothing (unchanged rule)')

// controls: the theme picker's lock follows the same list
async function control(handle, key) {
  const page = await ctx.newPage()
  await page.goto(`${S}/play/trivia/control.html?u=${handle}${key ? '#k=' + key : ''}`, { waitUntil: 'load' })
  await until(() => page.evaluate(() => window.LL_PLAN && (window.LL_PLAN.caps() !== null || window.LL_PLAN.isPro())), 8000, 150)
  await sleep(500)
  const v = await page.evaluate(() => { const sel = document.querySelector('select#theme'); return { caps: window.LL_PLAN.caps(), labels: sel ? [...sel.options].map(o => o.textContent) : [] } })
  await page.close(); return v
}
let c = await control('capsfree')
ok(c.labels.some(l => / \(Premium\)$/.test(l)), 'controls, free @: Premium themes are marked (Premium), as before')
c = await control('capslife', keys.life)
ok(c.labels.length > 3 && !c.labels.some(l => / \(Premium\)$/.test(l)) && c.caps.includes('themes.premium'), 'controls, Lifetime: every theme unlocked')
c = await control('capsplus', keys.plus)
ok(c.labels.some(l => / \(Premium\)$/.test(l)), 'controls, Plus: Premium themes stay locked (no Plus theme set chosen yet)')
{ const pg = await ctx.newPage(); await pg.goto(S + '/play/trivia/?u=capsfree'); const u = await pg.evaluate(() => window.LL_CONFIG.supabaseUrl); await pg.close()
  ok(/^http:\/\/localhost:\d+$/.test(u) && site.served.includes('/assets/caps.js'), 'pages used the local stand-in, never the hosted database, and loaded caps.js (' + ctx.blocked.length + ' outside requests refused by the browser)') }

const { fail } = T.done(); cleanup(); await x.close().catch(() => {}); process.exit(fail ? 1 : 0)
