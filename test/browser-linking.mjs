// Browser QA (local): linking a computer to an account and removing it again, end to end, in headless Chrome
// (playwright-core chromium). The dashboard (/app/) issues the code, the real Bridge process takes it, the Bridge then
// vouches for the account to pages on this computer (/api/access), and removing the computer on the dashboard takes that
// away again. The server is the local stand-in (browser-kit.mjs) over the Supabase-like test database (makeDb( in pg.mjs)
// with the real migrations. bridge-access.mjs covers the Bridge side without a browser (offline memory, restarts).
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-linking.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { chromium } from 'playwright-core'
import fs from 'fs'; import path from 'path'
import { tally, makeDb } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, watch, tmpDir, until, sleep, B, cleanup } from './browser-kit.mjs'
const T = tally('browser-linking'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const SHOTS = tmpDir('llshots-')
const x = await makeDb({ security: true }), q = (s, p) => x.q(s, p)
const cloud = await startCloud({ x, port: 8938 }), site = startSite({ port: 8937, cloud: cloud.url }), S = site.url
const A = await cloud.addUser('alpha@test.local', 'alpha-pass-123', 'alpha', 'premium')
await q(`update public.profiles set theme_addon = true where id = $1`, [A]).catch(() => {})
// the Bridge re-asks LiveLobbi every 400 ms here instead of every 5 minutes, so a removal shows up at once
const br = await startBridge({ site: S, cloud: cloud.url, username: 'alpha', env: { LL_ACCESS_TTL: '400', LL_ACCESS_GRACE: '60000' } })
ok(br.up, 'local: the Bridge starts against the local stand-in server')
const access = async () => (await fetch(B + '/api/access')).json()
const acct = async () => (await fetch(B + '/api/account')).json()
const browser = await launch(chromium), ctx = await localContext(browser)
// a stream page served through the Bridge, asking what it may show (no key: the Bridge on this computer decides)
const pageAccess = async () => { const p = await ctx.newPage(); await p.goto(B + '/play/hangon/?u=alpha&theme=onyx', { waitUntil: 'domcontentloaded' }); const a = await p.evaluate(() => window.LL_ACCESS()); await p.close(); return a }
try {
  ok((await access()).ok === false && (await acct()).linked !== true, 'local: before linking, the Bridge vouches for nothing')
  let a = await pageAccess()
  ok(a.premium === false && a.via === '', 'local: and a stream page on this computer gets no Premium (' + JSON.stringify({ via: a.via, premium: a.premium }) + ')')

  // ---------- sign in and link this computer ----------
  const page = await ctx.newPage(), st = watch(page)
  await page.goto(S + '/app/', { waitUntil: 'load' })
  await page.fill('#em', 'alpha@test.local'); await page.fill('#pw', 'alpha-pass-123'); await page.click('#aGo')
  ok(await until(() => page.isVisible('#vDash'), 6000), 'local: signed in to the dashboard')
  await page.click('#pcLink')
  const code1 = await until(async () => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.exec((await page.textContent('#pcode .code').catch(() => '')) || ''), 4000)
  ok(!!code1, 'local: Link a computer shows a code in the form ABCD-EFGH')
  ok(await until(async () => /^\d:\d\d$/.test(await page.textContent('#pcLeft')) && (await page.textContent('#pcLeft')) !== '10:00', 3000), 'local: with a countdown that is running (' + await page.textContent('#pcLeft').catch(() => '') + ')')
  ok((await q(`select count(*)::int n from public.pair_codes where profile_id = $1 and used_at is null and expires_at > now()`, [A]))[0].n === 1, 'local: the server holds one unused code for this account (only its hash is stored)')
  ok(!(await q(`select code_hash from public.pair_codes where profile_id = $1`, [A]))[0].code_hash.includes(code1[0].replace('-', '')), 'local: the code itself is not what is stored')
  await page.click('#pcHere')
  ok(await until(async () => /This computer is linked/.test(await page.textContent('#toast')), 6000), 'local: Link this one: the Bridge takes the code and the dashboard says This computer is linked')
  ok(await until(async () => (await page.$$('#pcList .pc')).length === 1, 4000) && await page.isHidden('#pcode'), 'local: the code box closes and the computer is listed')
  const dev = (await q(`select id, name, revoked_at from public.devices where profile_id = $1`, [A]))
  ok(dev.length === 1 && !dev[0].revoked_at, 'local: the server has one linked computer for the account')
  ok((await q(`select count(*)::int n from public.pair_codes where profile_id = $1 and used_at is not null`, [A]))[0].n === 1, 'local: the code is used up')
  const s1 = await acct()
  ok(s1.linked === true && s1.handle === 'alpha', 'local: the Bridge reports itself linked to @alpha')
  ok(!JSON.stringify(s1).match(/secret/i), 'local: and its status answer carries no secret')
  a = await until(async () => { const v = await access(); return v.ok ? v : null }, 4000) || {}
  ok(a.ok && a.handle === 'alpha' && a.premium === true && !a.cached, 'local: the Bridge now vouches for @alpha with Premium')
  a = await pageAccess()
  ok(a.via === 'bridge' && a.premium === true && a.handle === 'alpha', 'local: a stream page on this computer is recognised through the Bridge (via bridge, Premium)')
  const other = await ctx.newPage(); await other.goto(B + '/play/hangon/?u=someoneelse', { waitUntil: 'domcontentloaded' })
  ok((await other.evaluate(() => window.LL_ACCESS())).premium === false, 'local: a page for another @ on the same computer gets nothing from that link'); await other.close()
  // a used code cannot be used again
  const again = await (await fetch(B + '/api/account/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code1[0].replace('-', '') }) })).json()
  ok(again.ok === false, 'local: the same code typed again is refused')
  await sleep(300); ok((await acct()).linked === true && (await access()).ok === true, 'local: and the refusal does not unlink the computer that used it')
  ok(await until(async () => (await q(`select count(*)::int n from public.devices where profile_id = $1 and revoked_at is null`, [A]))[0].n === 1, 2000), 'local: still one linked computer')
  await page.screenshot({ path: SHOTS + '/linked.png' })

  // ---------- rename it ----------
  await page.click('#pcList .pc [data-ren]'); await page.fill('#pcList .pc .nm input', 'Stream PC'); await page.press('#pcList .pc .nm input', 'Enter')
  ok(await until(async () => (await q(`select name from public.devices where profile_id = $1`, [A]))[0].name === 'Stream PC', 4000) && await until(async () => /Stream PC/.test(await page.textContent('#pcList')), 3000), 'local: Rename changes the computer\'s name on the server and in the list')

  // ---------- remove it: the Bridge and the page lose access ----------
  await page.click('#pcList .pc [data-rm]')
  ok(/Tap again/.test(await page.textContent('#pcList .pc [data-rm]')) && !(await q(`select revoked_at from public.devices where profile_id = $1`, [A]))[0].revoked_at, 'local: Remove asks for a second tap and removes nothing yet')
  await page.click('#pcList .pc [data-rm]')
  ok(await until(async () => /Computer removed/.test(await page.textContent('#toast')), 4000) && await until(async () => /No computers linked yet/.test(await page.textContent('#pcList')), 3000), 'local: the second tap removes it: Computer removed, and the list is empty')
  ok(!!(await q(`select revoked_at from public.devices where profile_id = $1`, [A]))[0].revoked_at, 'local: the server marks it removed')
  a = await until(async () => { const v = await access(); return v.ok === false ? v : null }, 4000) || { ok: true }
  ok(a.ok === false && !a.offline, 'local: the Bridge stops vouching for the account right away (a definite no, not offline)')
  ok(!fs.existsSync(path.join(br.HOME, '.livelobbi', 'access.json')), 'local: and erases what it remembered, so going offline cannot bring it back')
  a = await pageAccess()
  ok(a.premium === false && a.via !== 'bridge', 'local: a stream page loaded now gets no Premium through the Bridge')
  const p2 = await ctx.newPage(); await p2.goto(B + '/play/hangon/?u=alpha', { waitUntil: 'domcontentloaded' }); await p2.evaluate(() => window.LL_ACCESS())
  ok(await p2.evaluate(() => !localStorage.getItem('llAcc:b:alpha')), 'local: the page also drops what it remembered for this computer'); await p2.close()

  // ---------- link again (the undo) ----------
  await page.click('#pcLink')
  const code2 = await until(async () => { const m = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.exec((await page.textContent('#pcode .code').catch(() => '')) || ''); return m && m[0] !== code1[0] && await page.isVisible('#pcode') ? m : null }, 4000)   // (the box keeps the old code while hidden)
  ok(!!code2 && code2[0] !== code1[0], 'local: a new code can be made after a removal, and it is a different code' + (code2 ? '' : ': ' + await page.textContent('#pcode').catch(() => '') + ' / ' + await page.textContent('#toast')))
  // this time the code is typed on "another computer": the Bridge gets it directly and the dashboard notices by itself
  const r = await (await fetch(B + '/api/account/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code2[0].replace('-', '') }) })).json()
  ok(r.ok === true, 'local: the Bridge links with the new code')
  ok(await until(async () => /Computer linked/.test(await page.textContent('#toast')) || (await page.isHidden('#pcode') && (await page.$$('#pcList .pc')).length === 1), 7000), 'local: the dashboard notices on its own (within a few seconds), closes the code box and lists the computer')
  a = await until(async () => { const v = await access(); return v.ok ? v : null }, 4000) || {}
  ok(a.ok && a.premium === true, 'local: Premium through the Bridge is back')
  ok((await q(`select count(*)::int n from public.devices where profile_id = $1 and revoked_at is null`, [A]))[0].n === 1 && (await q(`select count(*)::int n from public.devices where profile_id = $1`, [A]))[0].n === 2, 'local: the server shows one linked computer and the earlier removed one kept as removed')

  // ---------- unlink from the Bridge side ----------
  const u = await (await fetch(B + '/api/account/unlink', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()
  ok(u.ok !== false && (await acct()).linked !== true, 'local: Unlink on the Bridge unlinks it')
  ok(await until(async () => (await q(`select count(*)::int n from public.devices where profile_id = $1 and revoked_at is null`, [A]))[0].n === 0, 4000), 'local: and the server marks that computer removed too')
  await page.reload({ waitUntil: 'load' }); await until(() => page.isVisible('#vDash'), 6000)
  ok(await until(async () => /No computers linked yet/.test(await page.textContent('#pcList')), 4000), 'local: the dashboard no longer lists it')
  ok((await access()).ok === false, 'local: the Bridge vouches for nothing after unlinking')
  // a different website cannot link the Bridge (the account endpoint checks where the request comes from)
  const evil = await fetch(B + '/api/account/link', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ code: 'ABCDEFGH' }) })
  ok(evil.status === 403, 'local: a request from another website to link the Bridge is refused (403)')
  ok(st.clean(), 'local: the dashboard ran the whole flow with no script errors, console errors or failed requests' + (st.clean() ? '' : ': ' + st.why()))
} catch (e) { ok(false, 'local: the suite stopped early: ' + String(e.message).split('\n')[0] + ' (' + (String(e.stack).match(/browser-linking.mjs:(\d+)/) || [])[1] + ')') }
ok(!cloud.calls.some(c => /towipxebbouslkhygfvb/.test(c.path)) && !ctx.blocked.some(u => /towipxebbouslkhygfvb/.test(u)), 'local: nothing tried to reach the production server')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
