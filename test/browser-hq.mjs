// Browser QA (local): Founder Headquarters (site /hq/) in headless Chrome, against the local stand-in server over the
// Supabase-like test database with 2026-12-capabilities.sql and 2026-12-founder-hq.sql applied and made-up creators, activity
// and reports. Every address outside this computer is refused by the browser (supabase.co, livelobbi.com included), and the
// site is served with the stand-in's address. Checks: signed out and non-founder accounts see only a short message and the
// page never asks for data; the founder sees every section; search, filters, the creator profile; giving, undoing and taking
// away access through the confirmation dialog (and the audit rows the server writes); the Inbox; the Features list matches
// the Bridge's own table; phone width (390 px: no sideways scrolling, the dialog fits and closes); text contrast; no dashes
// or emoji. LL_SHOTS=<folder> also saves a screenshot of each section at desktop and phone width.
process.env.LL_TIKTOK_OFF = '1'
import { chromium } from 'playwright-core'
import fs from 'fs'; import path from 'path'
import { tally, makeDb, SITE } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, launch, localContext, watch, until, sleep, cleanup, contrast } from './browser-kit.mjs'
import { FEATURES, NEEDS } from '../features.mjs'
const T = tally('browser-hq'), ok = T.ok
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
const SHOTS = process.env.LL_SHOTS || ''
const x = await makeDb({ security: true })
await x.run(SITE + 'supabase/migrations/2026-12-capabilities.sql')
await x.run(SITE + 'supabase/migrations/2026-12-founder-hq.sql')
const cloud = await startCloud({ x, port: 8962 }), site = startSite({ port: 8961, cloud: cloud.url, lockdown: false }), S = site.url
const q = (s, p) => x.q(s, p)

// ---- made-up data ----
const BOSS = await cloud.addUser('boss@test.local', 'boss-pass-123', 'miloxor')
await q(`update public.profiles set is_admin = true where id = $1`, [BOSS]); await q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [BOSS])
const PLAIN = await cloud.addUser('plain@test.local', 'plain-pass-123', 'justacreator')
const ADMIN = await cloud.addUser('admin@test.local', 'admin-pass-123', 'helperadmin'); await q(`update public.profiles set is_admin = true where id = $1`, [ADMIN])
const names = ['glowqueen', 'chatking', 'nightowlgames', 'trivia_tess', 'battleboss', 'cozycorner', 'livewithlex', 'dancedan', 'mochimae', 'gamergrace', 'tapattack', 'karaokekat', 'sunnysid', 'pixelpat', 'loudlou', 'quietquinn', 'zoomzara', 'wheelwill', 'feudfran', 'drawdrew']
const ids = {}
for (const [i, n] of names.entries()) { ids[n] = await cloud.addUser(n + '@test.local', 'pw-' + n + '-123', n, i % 5 === 0 ? 'pro' : 'free'); await q(`update public.profiles set created_at = now() - ($2 || ' days')::interval where id = $1`, [ids[n], String((i * 7) % 40)]) }
await q(`insert into public.entitlements (profile_id, kind) values ($1, 'premium_lifetime'), ($2, 'premium_lifetime'), ($3, 'early:voice'), ($4, 'early:moments')`, [ids.cozycorner, ids.mochimae, ids.trivia_tess, ids.gamergrace])
await q(`insert into public.entitlements (profile_id, kind, ends_at) values ($1, 'premium_gift', now() + interval '20 days'), ($2, 'premium_gift', now() + interval '5 days')`, [ids.dancedan, ids.pixelpat])
await q(`insert into public.app_daily (day, profile_id, opens, live_beats, conn_ok, conn_fail, diags)
  select current_date - d, p.id, 1, case when (abs(hashtext(p.id::text || d)) % 3) = 0 then 30 + d else 0 end, 2, (abs(hashtext(p.id::text || d)) % 7 = 0)::int, (abs(hashtext(p.id::text || d)) % 11 = 0)::int
  from generate_series(0, 29) d, public.profiles p where abs(hashtext(p.id::text || d)) % 4 <> 0 and p.tiktok <> 'justacreator'`)
await q(`insert into public.installs (install_id, version, last_seen) select gen_random_uuid(), v, now() - interval '2 days' from unnest(array['3.6.0','3.6.0','3.6.0','3.6.0','3.6.0','3.6.0','3.5.2','3.5.2','3.5.2','3.4.1','3.3.0']) v`)
for (const n of ['glowqueen', 'chatking', 'battleboss', 'cozycorner', 'livewithlex']) await q(`insert into public.devices (profile_id, name, platform, version, secret_hash, last_seen) values ($1, $2, 'darwin', '3.6.0', 'hash-not-shown', now() - interval '3 hours')`, [ids[n], n === 'battleboss' ? 'Streaming PC' : 'MacBook Pro'])
const dev = (await q(`select id from public.devices limit 1`))[0].id
await q(`insert into public.app_events (id, profile_id, device_id, kind, detail, server_at) values (gen_random_uuid(), $1, $2, 'diag', 'TikTok connection dropped after 42 minutes, reconnected', now() - interval '3 hours'), (gen_random_uuid(), $1, $2, 'diag', 'OBS scene switch timed out', now() - interval '1 day')`, [ids.glowqueen, dev])
await q(`insert into public.feedback_reports (kind, message, page, handle, profile_id, bridge, created_at, priority) values
  ('bug', 'Snipe played at 1 minute instead of 10 seconds left in the battle.', 'https://livelobbi.com/play/battle/control.html?u=battleboss', 'battleboss', $1, '3.6.0 live', now() - interval '2 hours', 'high'),
  ('idea', 'Let chat vote on the next game when one ends.', 'https://livelobbi.com/app/', 'glowqueen', $2, null, now() - interval '1 day', 'normal'),
  ('bug', 'The wheel did not spin on my phone controller.', 'https://livelobbi.com/play/wheel/control.html', null, null, null, now() - interval '3 days', 'normal')`, [ids.battleboss, ids.glowqueen])
await q(`insert into public.capability_grants (profile_id, plan_id, source, ends_at, granted_by, note) values ($1, 'plus', 'promo', now() + interval '30 days', $2, 'launch promo')`, [ids.sunnysid, BOSS])

const browser = await launch(chromium)
// this suite runs Headquarters WITHOUT 2026-12-hq-plus.sql (the older server): the page asks once for the revenue numbers and the feature stages,
// gets "no such function" and keeps the older card. That one expected answer is not counted as an error.
const pageFor = async (vp = { width: 1440, height: 900 }) => { const ctx = await localContext(browser, { viewport: vp }); const page = await ctx.newPage(); return { ctx, page, st: watch(page, { ignore: [/\/rpc\/hq_(revenue|feature_stages)\b/] }) } }
const signIn = async (page, email, pw) => {
  await page.goto(S + '/hq/', { waitUntil: 'load' })
  await page.evaluate(async ([e, p]) => { const c = window.supabase.createClient(window.LL_CONFIG.supabaseUrl, window.LL_CONFIG.supabaseKey); await c.auth.signInWithPassword({ email: e, password: p }) }, [email, pw])
  await page.reload({ waitUntil: 'load' })
}
const gateText = page => until(async () => { const t = await page.textContent('#gT'); return t && !/Checking/.test(t) && await page.isVisible('#gate') ? t : null }, 6000)
const hqCalls = (from = 0) => cloud.calls.slice(from).filter(c => /\/rpc\/hq_/.test(c.path)).map(c => c.path.split('/rpc/')[1])
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'hq_' + name + '.png'), fullPage: false }) } }
const noDash = t => !/[—–]/.test(t) && !/\p{Extended_Pictographic}/u.test(t)
try {

// ---- signed out, a plain account, an admin without the founder entitlement ----
{ const { ctx, page, st } = await pageFor(); const c0 = cloud.calls.length
  await page.goto(S + '/hq/', { waitUntil: 'load' })
  ok(await gateText(page) === 'Sign in first' && !(await page.$('#nav')) && !hqCalls(c0).length, 'signed out: only "Sign in first", no Headquarters and no call for data')
  ok(st.clean(), 'signed out: no script errors' + (st.clean() ? '' : ': ' + st.why()))
  await ctx.close() }
for (const [email, pw, label] of [['plain@test.local', 'plain-pass-123', 'a creator account'], ['admin@test.local', 'admin-pass-123', 'an admin without the founder entitlement']]) {
  const { ctx, page } = await pageFor(); const c0 = cloud.calls.length
  await signIn(page, email, pw)
  const t = await gateText(page), body = await page.evaluate(() => document.body.innerText)
  ok(t === 'This page is not available' && !(await page.$('#nav')) && !/Creators|Overview|glowqueen|Accounts/.test(body), label + ': only "This page is not available", nothing else shown')
  ok(hqCalls(c0).every(f => f === 'hq_me'), label + ': the page asked only the yes or no question (' + [...new Set(hqCalls(c0))].join(', ') + ')')
  // even calling the data functions by hand from that page gets nothing
  const direct = await page.evaluate(async () => { const c = window.supabase.createClient(window.LL_CONFIG.supabaseUrl, window.LL_CONFIG.supabaseKey); const r = await c.rpc('hq_creators', { p_search: null, p_filter: 'all', p_limit: 50, p_offset: 0 }); return { data: r.data, err: r.error && r.error.message } })
  ok(direct.data === null && /founder only/.test(direct.err || ''), label + ': calling the data functions directly from the browser is refused by the server')
  await ctx.close() }

// ---- the founder, desktop ----
const { ctx, page, st } = await pageFor()
await signIn(page, 'boss@test.local', 'boss-pass-123')
ok(!!(await until(() => page.$('#nav'), 6000)) && await page.isHidden('#gate'), 'the founder: Headquarters opens')
await until(() => page.$('.kpi .v'), 6000); await sleep(400)
const kpis = await page.$$eval('.kpi', els => els.map(e => e.innerText.replace(/\s+/g, ' ')))
const accounts = (await q(`select count(*)::int n from public.profiles`))[0].n
ok(/accounts/i.test(kpis[0]) && kpis[0].includes(String(accounts)), 'Overview: total accounts from the server (' + accounts + ')')
ok(/subscriptions worth per month\s*not available yet/i.test(kpis[3]) && !/\$0|: 0\b/.test(kpis[3]), 'Overview: what subscriptions are worth says "Not available yet", never 0 (A4-3 label)')
ok(await page.$$eval('#s-overview svg.chart', s => s.length) >= 3 && await page.$$eval('#s-overview .hb .r', s => s.length) >= 8, 'Overview: charts drawn inline (activity, sign-ups, health, versions, memberships)')
ok(/Founding Creators are not stored yet/.test(await page.textContent('#s-overview')), 'Overview: Founding Creators shown as not available, not as 0')
ok(/TikTok connection dropped/.test(await page.textContent('#s-overview')), 'Overview: the latest error reports from Bridges')
await shot(page, 'overview_desktop')
// creators
await page.click('#nav a[data-s=creators]'); await until(() => page.$('tr[data-id]'), 5000)
ok(await page.$$eval('tr[data-id]', r => r.length) === accounts, 'Creators: every account listed')
await page.fill('#cQ', 'GLOW'); await until(async () => (await page.$$('tr[data-id]')).length === 1, 4000)
ok((await page.textContent('#cRows')).includes('@glowqueen'), 'Creators: search by @, any case')
await page.fill('#cQ', ''); await page.click('#cF [data-f=lifetime]'); await until(async () => (await page.$$('tr[data-id]')).length === 2, 4000)
ok(/cozycorner/.test(await page.textContent('#cRows')) && /mochimae/.test(await page.textContent('#cRows')), 'Creators: the Lifetime filter')
await page.click('#cF [data-f=all]'); await until(async () => (await page.$$('tr[data-id]')).length === accounts, 4000)
await shot(page, 'creators_desktop')
await page.click(`tr[data-id="${ids.battleboss}"]`); await until(() => page.$('.phead h2'), 5000); await sleep(300)
const prof = await page.textContent('#s-creators')
ok(/@battleboss/.test(prof) && /Streaming PC/.test(prof) && /Snipe played/.test(prof) && /Battle Scoreboard/.test(prof) && !/hash-not-shown|@test\.local/.test(prof), 'Creator profile: capabilities with names, computers and Bridge version, reported problems; no keys or e-mail')
await shot(page, 'profile_desktop')
// give access from the profile: one feature, as a gift, 7 days, through the confirmation dialog
await page.click('#pGive'); await until(() => page.$('#aWho .picked'), 4000)
ok((await page.textContent('#aWho')).includes('@battleboss'), 'Give access from a profile picks that account')
await page.click('#aKind [data-k=cap]'); await page.selectOption('#aCap', 'lobbiview'); await page.selectOption('#aSrc', 'gift'); await page.selectOption('#aUntil', '7'); await page.fill('#aNote', 'thanks for testing')
await shot(page, 'access_desktop')
let g0 = (await q(`select count(*)::int n from public.capability_grants`))[0].n
await page.click('#aGo'); await until(() => page.isVisible('#dlg'), 3000)
const dlgText = await page.textContent('#dB')
ok(/@battleboss/.test(dlgText) && /LobbiView/.test(dlgText) && /gift/.test(dlgText) && /until/.test(dlgText) && (await q(`select count(*)::int n from public.capability_grants`))[0].n === g0, 'the confirmation says exactly what will happen, and nothing changed yet')
await shot(page, 'confirm_desktop')
await page.click('#dNo'); ok(await page.isHidden('#dlg') && (await q(`select count(*)::int n from public.capability_grants`))[0].n === g0, 'Cancel changes nothing')
await page.click('#aGo'); await until(() => page.isVisible('#dlg'), 3000); await page.click('#dYes')
await until(() => page.isVisible('#toast'), 4000)
let gr = (await q(`select * from public.capability_grants where profile_id = $1 and capability_id = 'lobbiview'`, [ids.battleboss]))[0]
let au = (await q(`select * from public.capability_audit where grant_id = $1 order by id`, [gr && gr.id]))
ok(gr && gr.source === 'gift' && gr.granted_by === BOSS && gr.ends_at && Math.abs(new Date(gr.ends_at) - Date.now() - 7 * 86400000) < 600000 && au.length === 1 && au[0].action === 'grant' && au[0].actor === BOSS, 'Confirm: the gift is saved with its end date and the server writes one audit row naming the founder')
await page.click('#tUndo'); await until(async () => (await q(`select revoked_at from public.capability_grants where id = $1`, [gr.id]))[0].revoked_at, 4000)
au = (await q(`select action from public.capability_audit where grant_id = $1 order by id`, [gr.id])).map(r => r.action)
ok(au.join() === 'grant,revoke', 'Undo right after giving takes it away again, also recorded (' + au.join() + ')')
await until(async () => /Took away/.test(await page.textContent('#aList')), 4000)
ok(/Took away LobbiView/.test(await page.textContent('#aList')) && /Gave LobbiView \(gift\)/.test(await page.textContent('#aList')), 'Audit history shows both changes for that account')
// take away from a profile, then undo from the profile
await page.goto(S + '/hq/#creators/' + ids.sunnysid); await until(() => page.$('[data-rev]'), 5000)
const promo = (await q(`select id from public.capability_grants where profile_id = $1 and plan_id = 'plus'`, [ids.sunnysid]))[0].id
await page.click('[data-rev]'); await until(() => page.isVisible('#dlg'), 3000)
ok(/loses/.test(await page.textContent('#dB')) && await page.getAttribute('#dYes', 'class') === 'btn danger', 'Take away asks first, with a red button')
await page.click('#dYes'); await until(async () => (await q(`select revoked_at from public.capability_grants where id = $1`, [promo]))[0].revoked_at, 4000)
await until(() => page.$('[data-res]'), 4000); await page.click('[data-res]'); await until(() => page.isVisible('#dlg'), 3000); await page.click('#dYes')
await until(async () => !(await q(`select revoked_at from public.capability_grants where id = $1`, [promo]))[0].revoked_at, 4000)
{ const acts = (await q(`select action from public.capability_audit where grant_id = $1 order by id`, [promo])).map(r => r.action).join()
  ok(acts === 'grant,revoke,restore', 'Take away and Undo take away from the profile: both recorded (' + acts + ')') }
// early access, through Access
await page.goto(S + '/hq/#access'); await until(() => page.$('#aWhoQ, #aWhoX'), 4000); if (await page.$('#aWhoX')) await page.click('#aWhoX')
await page.fill('#aWhoQ', 'quiet'); await until(() => page.$('#aSugg button'), 4000); await page.click('#aSugg button')
await page.click('#aKind [data-k=early]'); await page.selectOption('#aFeat', 'lobbiview'); await page.click('#aGo'); await until(() => page.isVisible('#dlg'), 3000); await page.click('#dYes')
await until(async () => (await q(`select count(*)::int n from public.entitlements where profile_id = $1 and kind = 'early:lobbiview'`, [ids.quietquinn]))[0].n === 1, 4000)
ok((await q(`select action from public.capability_audit where profile_id = $1`, [ids.quietquinn])).map(r => r.action).join() === 'early_grant', 'early access to a Bridge feature: saved and recorded')
// team access (A6, QA-145): its own box, the word TEAM typed in, never through ordinary early access
{ const teamN = async () => (await q(`select count(*)::int n from public.entitlements where profile_id = $1 and kind = 'early:dev' and revoked_at is null`, [ids.quietquinn]))[0].n
  await page.selectOption('#aFeat', 'dev'); await page.click('#aGo'); await until(() => page.isVisible('#teamWord'), 3000)
  ok(/does not open Headquarters/.test(await page.textContent('#dB')) && /Type TEAM/.test(await page.textContent('#dB')) && await page.getAttribute('#dYes', 'class') === 'btn danger', 'team access opens its own box: what it opens, that it does not open Headquarters, the word to type, a red button')
  await page.click('#dYes'); await until(() => page.isVisible('#toast'), 3000)
  ok(await teamN() === 0 && await page.isVisible('#teamWord') && /Type TEAM/.test(await page.textContent('#tMsg')), 'nothing typed: nothing is given, the box stays open and says what to type')
  await page.fill('#teamWord', 'team'); await page.click('#dYes'); await until(async () => await teamN() === 1, 4000)
  ok(await teamN() === 1 && (await q(`select action from public.capability_audit where profile_id = $1 order by id desc limit 1`, [ids.quietquinn]))[0].action === 'team_grant' && /team access/.test(await page.textContent('#tMsg')), 'TEAM typed: team access given and recorded as team access')
  await page.click('#tUndo'); await until(async () => await teamN() === 0, 4000)
  ok(await teamN() === 0, 'Undo right after giving ends it again') }
// features
await page.click('#nav a[data-s=features]'); await until(() => page.$('#s-features tbody tr'), 4000)
const feat = JSON.parse(fs.readFileSync(SITE + 'hq/features.json', 'utf8')).features
ok(JSON.stringify(Object.fromEntries(feat.map(f => [f.id, f.stage]))) === JSON.stringify(FEATURES) && feat.every(f => (NEEDS[f.id] || null) === f.needs), 'Features: the list matches the Bridge\'s own feature table and capabilities (features.mjs)')
ok(await page.$$eval('#s-features tbody tr', r => r.length) === feat.length && /Read only for now/.test(await page.textContent('#s-features')), 'Features: every feature with its stage, read only, with why')
ok(/1 \+|^1|1$/.test(await page.$eval('#s-features tbody tr:nth-child(1) td:nth-child(4)', td => td.textContent.trim())), 'Features: testers counted from early access (LobbiVoice: 1)')
await shot(page, 'features_desktop')
// inbox
await page.click('#nav a[data-s=inbox]'); await until(() => page.$('.rep'), 4000)
const inboxText = await page.textContent('#s-inbox')
ok(await page.$$eval('.rep', r => r.length) === 3 && /Snipe played/.test(inboxText) && !/\?u=battleboss/.test(inboxText), 'Inbox: open reports with category, priority and status; addresses shown without their query part')
await shot(page, 'inbox_desktop')
const rep = (await q(`select id from public.feedback_reports where message like 'Snipe%'`))[0].id
await page.click(`.rep[data-id="${rep}"] [data-done]`); await until(async () => (await q(`select status from public.feedback_reports where id = $1`, [rep]))[0].status === 'resolved', 4000)
ok((await q(`select count(*)::int n from public.capability_audit where action = 'report_triage' and details->>'report' = $1`, [rep]))[0].n === 1, 'Inbox: Mark resolved saves and is recorded')
await until(async () => (await page.$$('.rep')).length === 2, 4000)
await page.click('#tUndo'); await until(async () => (await q(`select status from public.feedback_reports where id = $1`, [rep]))[0].status === 'new', 4000)
ok(true, 'Inbox: Undo puts the report back')
ok(st.clean(), 'the founder\'s session: no script errors, console errors or failed requests' + (st.clean() ? '' : ': ' + st.why()))
// readability: dashes, emoji and contrast on every section
const texts = [], pairs = []
const pairsHere = () => page.evaluate(() => {
  const bg = el => { for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e), g = /gradient\((.*)\)/.exec(cs.backgroundImage || ''); if (g) { const m = (g[1].match(/rgba?\([^)]*\)|#[0-9a-f]{6}/gi) || []).find(c => !/rgba/.test(c) || +c.match(/[\d.]+/g)[3] >= .5); if (m) return m } const c = cs.backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c) && !/, 0\)$/.test(c)) return c } return 'rgb(10, 7, 22)' }
  const num = c => c.startsWith('#') ? [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)) : c.match(/[\d.]+/g).slice(0, 3).map(Number)
  return [...document.querySelectorAll('.main *')].filter(e => e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && e.offsetParent).slice(0, 300).map(e => ({ t: e.textContent.trim().slice(0, 30), fg: num(getComputedStyle(e).color), bg: num(bg(e)) }))
})
for (const s of ['overview', 'creators', 'access', 'features', 'inbox']) { await page.click(`#nav a[data-s=${s}]`); await sleep(700); texts.push(await page.evaluate(() => document.querySelector('.main').innerText)); pairs.push(...await pairsHere()) }
await page.goto(S + '/hq/#creators/' + ids.cozycorner); await until(() => page.$('.phead h2'), 4000); await sleep(300); pairs.push(...await pairsHere()); texts.push(await page.evaluate(() => document.querySelector('.main').innerText))
ok(texts.every(noDash), 'no long dashes and no emoji anywhere in Headquarters')
const low = pairs.filter(p => contrast(p.fg, p.bg) < 4.5)
ok(pairs.length > 150 && !low.length, `text contrasts with its background (${pairs.length} pieces of text checked, at least 4.5 to 1)` + (low.length ? ': low on ' + low.slice(0, 4).map(p => '"' + p.t + '" ' + contrast(p.fg, p.bg).toFixed(2)).join(', ') : ''))
ok(!ctx.blocked.some(u => /towipxebbouslkhygfvb/.test(u)) && !cloud.calls.some(c => /towipxebbouslkhygfvb/.test(c.path)), 'nothing tried to reach the production server (' + ctx.blocked.length + ' outside requests refused)')
await ctx.close()

// ---- the founder on a phone (390 px, iPhone width) ----
{ const { ctx, page, st } = await pageFor({ width: 390, height: 844 })
  await signIn(page, 'boss@test.local', 'boss-pass-123'); await until(() => page.$('.kpi .v'), 6000); await sleep(400)
  const wide = []
  for (const s of ['overview', 'creators', 'access', 'features', 'inbox']) {
    await page.click(`#nav a[data-s=${s}]`); await sleep(800)
    if (await page.evaluate(() => document.scrollingElement.scrollWidth > innerWidth + 1)) wide.push(s)
    await shot(page, s + '_phone')
  }
  ok(!wide.length, 'phone: no section scrolls sideways' + (wide.length ? ': ' + wide.join(', ') : ''))
  const nav = await page.$eval('.rail', e => { const r = e.getBoundingClientRect(); return { bottom: Math.round(r.bottom), h: r.height } })
  ok(nav.bottom === 844 && nav.h < 90, 'phone: the sections are a bar at the bottom of the screen')
  await page.click('#nav a[data-s=creators]'); await until(() => page.$('tr[data-id]'), 4000); await page.click(`tr[data-id="${ids.glowqueen}"]`); await until(() => page.$('.phead h2'), 4000)
  ok(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth + 1), 'phone: a creator profile fits the screen')
  await shot(page, 'profile_phone')
  await page.click('[data-rev]').catch(() => {}); if (!(await page.isVisible('#dlg'))) { await page.click('#pGive'); await until(() => page.$('#aGo'), 3000); await page.click('#aKind [data-k=plan]'); await page.click('#aGo') }
  await until(() => page.isVisible('#dlg'), 3000)
  const box = await page.$eval('.dbox', e => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, w: r.width, scroll: getComputedStyle(e).overflowY } })
  const x = await page.$eval('#dX', e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.right <= innerWidth })
  ok(box.top >= 0 && box.bottom <= 844 && box.w <= 390 && box.scroll === 'auto' && x, 'phone: the confirmation fits the screen, scrolls if needed, and its close button is on screen')
  await shot(page, 'confirm_phone')
  await page.keyboard.press('Escape'); ok(await page.isHidden('#dlg'), 'phone: the confirmation closes (Escape, X or Cancel) without changing anything')
  ok(st.clean(), 'phone: no script errors' + (st.clean() ? '' : ': ' + st.why()))
  await ctx.close() }

} catch (e) { ok(false, 'the test stopped: ' + String(e && e.message || e).split('\n')[0].slice(0, 240)) } finally { const { fail } = T.done(); cleanup(); await x.close().catch(() => {}); process.exit(fail ? 1 : 0) }
