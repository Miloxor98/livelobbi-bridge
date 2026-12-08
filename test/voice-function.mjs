// The real voice function (supabase/functions/tts/index.ts) running under Deno, exactly the file that gets deployed,
// against the test database (through the API stand-in) and a stand-in for Google's voice service. Covers QA-013, QA-026, QA-027.
// Not covered: Supabase's function hosting itself and real Google voices (manual check M15).
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import http from 'http'; import crypto from 'crypto'; import path from 'path'
import { tally, SITE } from './pg.mjs'
import { makeApi, SERVICE_KEY, sleep, until } from './api.mjs'
const T = tally('voice-function'), ok = T.ok
const DENO = process.env.LL_DENO || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.bin', 'deno')
const api = await makeApi({ port: 8895, security: true, conns: 12 }), x = api.x, uid = () => crypto.randomUUID()
const acct = async (h, plan) => { const id = uid(); await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, $3)`, [id, h, plan]); return id }
const mk = async (who, caps) => { await x.as(x.user, 'authenticated', who); return x.rpc(x.user, 'create_access_key', { p_caps: `{${caps.join(',')}}`, p_label: null }) }
const V = await acct('voicy', 'premium'), F = await acct('freebie', 'free')
const vk = await mk(V, ['view', 'voice']), plain = await mk(V, ['view']), fk = await mk(F, ['view', 'voice'])
// Google stand-in: counts what it was asked to say; can be told to fail or to be slow
const google = { calls: 0, fail: false, slow: 0 }
const gsrv = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', async () => { google.calls++; if (google.slow) await sleep(google.slow)
  if (google.fail) { res.writeHead(500); return res.end('{}') }
  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: Buffer.alloc(480).toString('base64') } }] } }] })) }) }).listen(8894)
const fn = (port, env = {}) => { const p = spawn(DENO, ['run', '--allow-net', '--allow-env', '--no-prompt', SITE + 'supabase/functions/tts/index.ts'], { env: { PATH: process.env.PATH, HOME: process.env.HOME, NO_COLOR: '1', LL_TEST_PORT: String(port), SUPABASE_URL: api.url, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, GEMINI_API_KEY: 'test', GEMINI_BASE: 'http://127.0.0.1:8894', TTS_MONTHLY_CHARS: '1000', TTS_LEGACY: 'off', ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); p.log = ''; p.stderr.on('data', d => p.log += d); p.stdout.on('data', d => p.log += d); p.stop = () => { try { process.kill(-p.pid, 'SIGKILL') } catch { try { p.kill('SIGKILL') } catch {} } }; process.on('exit', p.stop); return p }   // (the deno command is a launcher: the whole group is stopped, or the real program keeps its port and the next run talks to it)
const f1 = fn(8000), f2 = fn(8001), f3 = fn(8002, { TTS_LEGACY: 'on' })
const call = async (body, port = 8000, headers = {}) => { const r = await fetch('http://127.0.0.1:' + port, { method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close', ...headers }, body: JSON.stringify(body) }); const ct = r.headers.get('content-type') || ''; return { status: r.status, used: +r.headers.get('x-used'), ct, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) } }
const up = await until(async () => { try { return (await call({ check: true, k: vk.key }, 8000)).status === 200 && (await call({ check: true, k: vk.key }, 8001)).status === 200 && (await call({ check: true, k: vk.key }, 8002)).status === 200 } catch { return false } }, 30000, 300)
ok(up, 'the function starts under Deno (three copies, as when Supabase runs several)' + (up ? '' : ': ' + f1.log.slice(0, 300)))
const usage = async who => (await x.q(`select coalesce(sum(chars), 0)::int c from public.voice_usage where profile_id = $1`, [who]))[0].c
const say = (o = {}, port, headers) => call({ k: vk.key, u: 'voicy', text: 'x'.repeat(100), voice: 'en-US-Chirp3-HD-Aoede', ...o }, port, headers)
const reset = async () => { await x.q(`delete from public.voice_requests`); await x.q(`delete from public.voice_usage`); await x.q(`delete from public.ll_rate`); google.calls = 0 }

let r = await call({ check: true, k: vk.key, u: 'voicy' }); ok(r.status === 200 && r.body.used === 0 && r.body.cap === 1000, 'a Chat Voices link can ask how much is left')
r = await say(); ok(r.status === 200 && r.ct === 'audio/wav' && r.body.slice(0, 4).toString() === 'RIFF' && r.used === 100 && await usage(V) === 100 && google.calls === 1, 'it speaks: sound comes back and 100 characters are counted on the account')
ok((await say({ k: plain.key })).status === 403 && (await say({ k: undefined })).status === 401 && (await say({ u: 'someoneelse' })).status === 403 && (await say({ k: 'llk_' + 'q'.repeat(43) })).status === 401 && (await say({ k: fk.key, u: 'freebie' })).status === 402, 'a plain overlay link, no key, another @, an unknown key and an account without Premium are each refused')
ok(await usage(V) === 100 && google.calls === 1, 'and none of those reached Google or used any characters')
ok((await say({}, 8000, { Origin: 'https://evil.example' })).status === 403 && (await say({ voice: 'en-US-Whatever' })).status === 400 && (await say({ text: '   ' })).status === 400, 'another website, a made-up voice and an empty message are refused')
// the voice service fails: characters are given back
google.fail = true; r = await say(); google.fail = false
ok(r.status === 502 && await usage(V) === 100, 'when Google fails the characters are given back (still 100 used)')
// the same request twice
// one reservation, one voice (QA-031)
const id = uid(); google.calls = 0; const one = await say({ id }); r = await say({ id })
ok(one.status === 200 && r.status === 409 && r.body.error === 'repeat' && await usage(V) === 200 && google.calls === 1, 'the same request id again: refused, not charged, and Google is not asked a second time')
r = await say({ id, text: 'a different message', voice: 'en-GB-Chirp3-HD-Puck' }, 8001); ok(r.status === 409 && google.calls === 1 && await usage(V) === 200, 'the same id with a different message, on another copy of the function: refused, nothing made')
google.calls = 0; google.slow = 200; const sid = uid()
let racers = await Promise.all(Array.from({ length: 12 }, (_, i) => say({ id: sid, text: 'x'.repeat(50) }, 8000 + (i % 2))))
ok(racers.filter(z => z.status === 200).length === 1 && racers.filter(z => z.status === 409).length === 11 && google.calls === 1 && await usage(V) === 250, `twelve requests with one id at the same moment across two copies: one voice, one charge (Google asked ${google.calls} time, usage ${await usage(V)})`)
google.calls = 0; const fid = uid(); google.fail = true; const failed = await say({ id: fid, text: 'x'.repeat(50) }); google.fail = false
const again = await Promise.all([say({ id: fid, text: 'x'.repeat(50) }, 8000), say({ id: fid, text: 'x'.repeat(50) }, 8001)])
ok(failed.status === 502 && again.filter(z => z.status === 200).length === 1 && again.filter(z => z.status === 409).length === 1 && await usage(V) === 300 && google.calls === 2, 'a request whose voice failed (given back) can be retried with its id: one of two simultaneous retries is made and charged, the other refused')
ok((await x.q(`select count(*)::int n from public.voice_requests where profile_id = $1 and state = 'charged'`, [V]))[0].n === 4 && await usage(V) === 300, 'every voice Google made is matched by exactly one charged request, and the usage equals their total')
google.slow = 0; await x.q(`update public.voice_usage set chars = 200 where profile_id = $1`, [V])
// thirty at once with 800 left
google.calls = 0; google.slow = 150
let many = await Promise.all(Array.from({ length: 30 }, (_, i) => say({}, 8000 + (i % 2))))
ok(many.filter(z => z.status === 200).length === 8 && many.filter(z => z.status === 429 && z.body.error === 'limit').length === 22 && await usage(V) === 1000 && google.calls === 8, `QA-027 thirty requests at once across two copies of the function: exactly 8 fit, 22 are refused, usage is ${await usage(V)} of 1000, Google was asked ${google.calls} times`)
google.slow = 0; r = await call({ check: true, k: vk.key }); ok(r.body.used === 1000 && (await say({ text: 'hi' })).status === 429, 'at the limit nothing more is made')
// requests per minute, across copies
await reset(); await x.q(`update public.profiles set plan = 'premium' where id = $1`, [V])
many = await Promise.all(Array.from({ length: 50 }, (_, i) => say({ text: 'a' }, 8000 + (i % 2))))
ok(many.filter(z => z.status === 200).length <= 49 && (await say({ text: 'a' }, 8001)).body.error === 'slow', `requests per minute are limited across copies of the function (${many.filter(z => z.status === 200).length} of 50 accepted, then "slow")`)
// the database cannot be reached: nothing is made
await reset(); api.down = true; r = await say(); api.down = null
ok(r.status === 503 && google.calls === 0, 'if the allowance cannot be checked, no voice is made (accounting failures are never skipped)')
// the refund itself fails: logged loudly, never silently
api.down = (fname) => fname === 'voice_refund'; google.fail = true; r = await say(); google.fail = false; api.down = null; await sleep(200)
ok(r.status === 502 && /VOICE REFUND FAILED/.test(f1.log) && await usage(V) === 100, 'if giving characters back fails it is logged as an error (the account is short one message, never over its limit)')
// changing the @ keeps usage; the old way in
await x.as(x.user, 'authenticated', V); await x.q(`update public.profiles set tiktok = 'voicy2' where id = $1`, [V], x.user)
r = await call({ check: true, k: vk.key, u: 'voicy2' }); ok(r.body.used === 100, 'usage follows the account through a change of @')
ok((await call({ check: true, u: 'voicy2' }, 8000)).status === 401, 'after the lockdown an @ with no key gets nothing')
await reset(); r = await say({ k: undefined, u: 'voicy2' }, 8002); ok(r.status === 200 && await usage(V) === 100, 'before the lockdown the old way still works, and is counted on the account too')
ok(!f1.log.includes(vk.key) && !f1.log.includes('llk_'), 'the function never writes a private key to its log')
const { fail } = T.done(); for (const p of [f1, f2, f3]) p.stop(); gsrv.close(); await api.close().catch(() => {}); process.exit(fail ? 1 : 0)
