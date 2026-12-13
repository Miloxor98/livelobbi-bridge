// Browser QA (local): Chat Voices in headless Chrome (playwright-core chromium). The controls page configures voices (lock a
// voice to an @, mute, the chat command, hear a voice, say something on stream) and the overlay reads chat out loud through
// the voice function. The function is the real file (supabase/functions/tts/index.ts) run under Deno on this computer, as
// voice-function.mjs runs it, behind the local stand-in server (browser-kit.mjs) over the Supabase-like test database
// (makeDb( in pg.mjs). Google is NEVER called: the function's voice service address points at a local stand-in that returns
// a short silent sound and records what it was asked. The private links come from the dashboard's own Create private links.
// Not covered: real Google voices and how they sound, Supabase's function hosting (manual check M15).
// Run under the shared Bridge port lock: flock /tmp/ll-8787.lock node test/browser-voices.mjs
process.env.LL_TIKTOK_OFF = '1'   // a test Bridge never reaches TikTok or its sign service
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import http from 'http'; import fs from 'fs'; import path from 'path'
import { tally, makeDb, SITE } from './pg.mjs'
import { hasChrome, notRun, startCloud, startSite, startBridge, bridgeFree, launch, localContext, watch, probe, tmpDir, until, sleep, B, SERVICE_KEY, onExit, cleanup } from './browser-kit.mjs'
const T = tally('browser-voices'), ok = T.ok
const DENO = process.env.LL_DENO || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.bin', 'deno')
if (!hasChrome()) notRun(T, 'Google Chrome was not found (set LL_CHROME)')
if (!fs.existsSync(DENO)) notRun(T, 'Deno was not found (set LL_DENO); the voice function cannot run locally')
if (!(await bridgeFree())) { ok(false, 'port 8787 is free for this test (another Bridge is running; run under flock /tmp/ll-8787.lock)'); const { fail } = T.done(); process.exit(fail ? 1 : 0) }
const SHOTS = tmpDir('llshots-')
const x = await makeDb({ security: true }), q = (s, p) => x.q(s, p)
const cloud = await startCloud({ x, port: 8940, conns: 8 }), site = startSite({ port: 8939, cloud: cloud.url }), S = site.url
const V = await cloud.addUser('voicy@test.local', 'voicy-pass-123', 'voicy', 'premium')
// stand-in for Google's voice service: records each request, answers with a short silent sound
const google = { calls: [] }
const gsrv = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { google.calls.push({ url: req.url, body: b })
  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: Buffer.alloc(4800).toString('base64') } }] } }] })) }) }).listen(8942, '127.0.0.1')
onExit(() => gsrv.close())
const fn = spawn(DENO, ['run', '--allow-net', '--allow-env', '--no-prompt', SITE + 'supabase/functions/tts/index.ts'], { env: { PATH: process.env.PATH, HOME: process.env.HOME, NO_COLOR: '1', LL_TEST_PORT: '8941', SUPABASE_URL: cloud.url, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, GEMINI_API_KEY: 'local-test', GEMINI_BASE: 'http://127.0.0.1:8942', GOOGLE_TTS_BASE: 'http://127.0.0.1:8942', TTS_MONTHLY_CHARS: '5000', TTS_LEGACY: 'off' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
let flog = ''; fn.stdout.on('data', d => flog += d); fn.stderr.on('data', d => flog += d)
onExit(() => { try { process.kill(-fn.pid, 'SIGKILL') } catch { try { fn.kill('SIGKILL') } catch {} } })   // (the deno command is a launcher: stop the whole group)
cloud.fn = 'http://127.0.0.1:8941'
const fnUp = await until(async () => { const r = await fetch(cloud.fn, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"check":true}' }); return r.status > 0 }, 30000, 300)
ok(!!fnUp, 'local: the real voice function starts under Deno' + (fnUp ? '' : ': ' + flog.slice(0, 200)))
const br = await startBridge({ site: S, cloud: cloud.url, username: 'voicy' })
ok(br.up, 'local: the Bridge starts against the local stand-in server')
const browser = await launch(chromium), ctx = await localContext(browser)
const usage = async () => (await q(`select coalesce(sum(chars), 0)::int c from public.voice_usage where profile_id = $1`, [V]))[0].c
const fnCalls = () => cloud.calls.filter(c => c.path.startsWith('/functions/v1/tts') && c.method === 'POST')
try {
  // ---------- private links from the dashboard ----------
  const dash = await ctx.newPage()
  await dash.goto(S + '/app/', { waitUntil: 'load' }); await dash.fill('#em', 'voicy@test.local'); await dash.fill('#pw', 'voicy-pass-123'); await dash.click('#aGo')
  await until(() => dash.isVisible('#keys'), 8000); await dash.click('#keyNew')
  await until(async () => (await dash.$$('#keyList .pc')).length === 3, 5000)
  const K = await dash.evaluate(() => JSON.parse(localStorage.getItem('llKeys') || '{}'))
  ok(/^llk_/.test(K.voice || '') && /^llk_/.test(K.view || ''), 'local: the dashboard made a Chat Voices link and an overlays link')
  await dash.close()
  // the streaming computer's pages: talking to the Bridge here (relay=local), the key after # for the voices
  const ovUrl = k => `${S}/play/tts/?u=voicy&relay=local#k=${k}`, ctlUrl = `${S}/play/tts/control.html?u=voicy&relay=local#k=${K.voice}`
  const P = await probe(ctx, S)
  const ov = await ctx.newPage(), so = watch(ov); await ov.goto(ovUrl(K.voice), { waitUntil: 'load' })
  const ctl = await ctx.newPage(), sc = watch(ctl); await ctl.goto(ctlUrl, { waitUntil: 'load' })
  ok(await until(async () => !/not open/.test(await ctl.textContent('#ov')), 6000), 'local: the controls see the overlay is open (' + await ctl.textContent('#ov') + ')')
  const optsNow = async () => { const m = await P.mark(); await P.send({ type: 'ttshello' }); const f = await P.wait(z => z.type === 'ttsstate' && z.state, 3000, m); return f ? f.state : null }

  // ---------- lock a voice to an @ ----------
  await ctl.fill('#lH', '@Nova.Kid'); await ctl.selectOption('#lV', 'en-GB-Chirp3-HD-Puck'); await ctl.click('#lAdd')
  ok(await until(async () => /@nova\.kid/.test(await ctl.textContent('#locks')), 3000), 'local: Lock voice lists @nova.kid (the @ cleaned) under locked voices')
  ok(await until(async () => ((await optsNow())?.opts?.locks || {})['nova.kid'] === 'en-GB-Chirp3-HD-Puck', 4000), 'local: the overlay holds the lock: nova.kid speaks as Puck (British)')
  // ---------- chat is read in the locked voice ----------
  let u0 = await usage(), g0 = google.calls.length, f0 = fnCalls().length
  await P.send({ type: 'chat', user: { id: 'nova.kid', handle: 'nova.kid', name: 'Nova' }, text: '!tts hello there stream' })
  ok(await until(async () => google.calls.length > g0 && await usage() > u0, 6000), 'local: a chat line with !tts reaches the voice function, which asks the (stand-in) voice service and counts the characters on the account')
  const gl = google.calls[google.calls.length - 1] || { body: '' }
  ok(/Puck/.test(gl.body) && /hello there stream/.test(gl.body), 'local: it is read in the locked voice (Puck) with the message text')
  const lastFn = fnCalls().slice(f0).pop() || { body: '{}' }, lb = JSON.parse(lastFn.body)
  ok(lb.k === K.voice && lb.voice === 'en-GB-Chirp3-HD-Puck' && lb.u === 'voicy', 'local: the overlay sends its Chat Voices key, the @ and the voice id in the request body')
  ok(await until(async () => /Nova/.test(await ctl.textContent('#recent')) && /Puck \(British\), (kept|locked)( as theirs)?/.test(await ctl.textContent('#recent')), 4000), 'local: the controls show Nova under recent talkers, in Puck (British), kept as their own voice')
  ok(await until(async () => /% of this month/.test(await ctl.textContent('#useTx')), 4000), 'local: the controls show this month\'s voice use (' + (await ctl.textContent('#useTx')).slice(0, 40) + ')')
  // ---------- unlock ----------
  await ctl.click('#locks [data-un="nova.kid"]')
  ok(await until(async () => /No locked voices yet/.test(await ctl.textContent('#locks')) && !((await optsNow())?.opts?.locks || {})['nova.kid'], 4000), 'local: Unlock removes the lock on the controls and on the overlay')
  // ---------- hear a voice from the controls ----------
  g0 = google.calls.length; u0 = await usage()
  await ctl.selectOption('#lV', 'en-AU-Chirp3-HD-Kore'); await ctl.click('#lP')
  ok(await until(async () => google.calls.length > g0 && /Kore/.test(google.calls[google.calls.length - 1].body), 5000) && await usage() > u0, 'local: Hear it plays the chosen voice (Kore, Australian) through the same function, counted on the account')
  // ---------- say it on stream ----------
  g0 = google.calls.length
  await ctl.fill('#tText', 'testing from the controls'); await ctl.fill('#tName', 'Milo'); await ctl.click('#tSay')
  ok(await until(async () => google.calls.slice(g0).some(c => /testing from the controls/.test(c.body)), 6000), 'local: Say it on stream makes the overlay read the typed line')
  // ---------- mute and unmute ----------
  await sleep(500); await ctl.click('#recent [data-mute="nova.kid"]')
  ok(await until(async () => ((await optsNow())?.opts?.muted || []).includes('nova.kid') && /@nova\.kid/.test(await ctl.textContent('#muted')), 4000), 'local: Mute puts nova.kid on the muted list (controls and overlay)')
  await sleep(16000)   // (past the per-person cooldown of 15 seconds, so only the mute can stop the next line)
  g0 = google.calls.length; await P.send({ type: 'chat', user: { id: 'nova.kid', handle: 'nova.kid', name: 'Nova' }, text: '!tts am i muted' }); await sleep(2500)
  ok(!google.calls.slice(g0).some(c => /am i muted/.test(c.body)), 'local: a muted viewer is not read (nothing sent to the voice service)')
  await ctl.click('[data-tab=look]')   // the muted list and the chat command live on the Customize tab now
  await ctl.click('#muted [data-um="nova.kid"]')
  ok(await until(async () => !((await optsNow())?.opts?.muted || []).includes('nova.kid'), 4000), 'local: Unmute takes them off the list')
  // ---------- the chat command setting ----------
  await ctl.fill('[data-o=cmd]', '!say'); await ctl.dispatchEvent('[data-o=cmd]', 'change')
  ok(await until(async () => (await optsNow())?.opts?.cmd === '!say', 4000), 'local: changing the command on the controls reaches the overlay (!say)')
  g0 = google.calls.length
  await P.send({ type: 'chat', user: { id: 'other1', handle: 'other1', name: 'Other' }, text: '!tts old command' })
  await P.send({ type: 'chat', user: { id: 'other2', handle: 'other2', name: 'Other Two' }, text: '!say new command' })
  ok(await until(async () => google.calls.slice(g0).some(c => /new command/.test(c.body)), 6000) && !google.calls.slice(g0).some(c => /old command/.test(c.body)), 'local: then only !say lines are read, !tts lines are not')
  await ctl.fill('[data-o=cmd]', '!tts'); await ctl.dispatchEvent('[data-o=cmd]', 'change')
  await ctl.screenshot({ path: SHOTS + '/tts-controls.png' })
  ok(so.clean() && sc.clean(), 'local: the overlay and the controls ran with no script errors, console errors or failed requests' + (so.clean() && sc.clean() ? '' : ': ' + (so.why() || sc.why())))
  await ov.close(); await ctl.click('[data-tab=live]')   // the reason shows on the Live tab

  // ---------- an overlays link (no voice permission): nothing is made, the controls say why ----------
  const ov2 = await ctx.newPage(); await ov2.goto(ovUrl(K.view), { waitUntil: 'load' }); await sleep(1500)
  g0 = google.calls.length; u0 = await usage(); f0 = fnCalls().length
  await P.send({ type: 'chat', user: { id: 'viewer9', handle: 'viewer9', name: 'Nine' }, text: '!tts no voice for me' })
  ok(await until(async () => fnCalls().length > f0, 5000), 'local: with an overlays link the overlay still asks the voice function')
  ok(await until(async () => (await ctl.isVisible('#err')) && (await ctl.textContent('#err')).length > 5, 6000), 'local: the function refuses and the controls show the reason: "' + (await ctl.textContent('#err')).slice(0, 80) + '"')
  ok(google.calls.length === g0 && await usage() === u0, 'local: nothing reached the voice service and no characters were counted')
  await ov2.close()
  // ---------- no key at all (after the lockdown): refused too ----------
  const ov3 = await ctx.newPage(); await ov3.goto(`${B}/play/tts/?u=voicy`, { waitUntil: 'load' }); await sleep(1500)
  g0 = google.calls.length; f0 = fnCalls().length
  await P.send({ type: 'chat', user: { id: 'viewer8', handle: 'viewer8', name: 'Eight' }, text: '!tts through the bridge only' })
  ok(await until(async () => fnCalls().length > f0, 5000) && (await sleep(800), google.calls.length === g0), 'local: an overlay loaded through the Bridge with no key gets no AI voice after the lockdown (refused by the function, nothing made)')
  await ov3.close()
} catch (e) { ok(false, 'local: the suite stopped early: ' + String(e.message).split('\n')[0] + ' (' + (String(e.stack).match(/browser-voices.mjs:(\d+)/) || [])[1] + ')') }
ok(!ctx.blocked.some(u => /generativelanguage|texttospeech/.test(u)) && !ctx.blocked.some(u => /towipxebbouslkhygfvb/.test(u)), 'local: the browser never tried to reach Google\'s voice services or the production server (outside hosts refused: ' + [...new Set(ctx.blocked.map(u => new URL(u).host))].join(', ') + ')')
ok(google.calls.every(c => c.url.startsWith('/')) && !/generativelanguage\.googleapis|texttospeech\.googleapis/.test(flog), 'local: the function only spoke to the local voice stand-in')
ok(!flog.includes('llk_'), 'local: the function never wrote a private key to its log')
const { fail } = T.done(); await browser.close().catch(() => {}); await x.close().catch(() => {}); cleanup(); process.exit(fail ? 1 : 0)
