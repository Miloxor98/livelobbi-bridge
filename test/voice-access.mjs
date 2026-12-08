// AI voices access rule (QA-013): the real file the voice function uses (supabase/functions/tts/access.ts), with the real
// key_access answers from the test database. The function's network side (Deno, Google) is not run here.
import crypto from 'crypto'
import { makeDb, tally, SITE } from './pg.mjs'
const { voiceAccess, limiter } = await import(SITE + 'supabase/functions/tts/access.ts')
const T = tally('voice-access'), ok = T.ok
const x = await makeDb({ security: true }), uid = () => crypto.randomUUID()
const acct = async (h, plan) => { const id = uid(); await x.q(`insert into auth.users (id) values ($1)`, [id]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, $2, $3)`, [id, h, plan]); return id }
const A = await acct('alpha', 'premium'), F = await acct('freebie', 'free')
const mk = async (who, caps) => { await x.as(x.user, 'authenticated', who); return (await x.rpc(x.user, 'create_access_key', { p_caps: `{${caps.join(',')}}`, p_label: null })) }
const voiceKey = await mk(A, ['view', 'voice']), viewKey = await mk(A, ['view']), freeKey = await mk(F, ['view', 'voice'])
let asked = 0
const deps = legacy => ({ legacy, free: ['miloxor'], keyAccess: async k => { await x.as(x.user, 'service_role'); return x.rpc(x.user, 'key_access', { p_key: k }) }, hasPremium: async h => { asked++; return h === 'alpha' } })
let v = await voiceAccess({ k: voiceKey.key, u: 'alpha' }, deps(false)); ok(v.ok && v.handle === 'alpha', 'the Chat Voices link of a Premium account may use voices')
v = await voiceAccess({ k: voiceKey.key }, deps(false)); ok(v.ok && v.handle === 'alpha', 'the account comes from the key, not from what the caller typed')
v = await voiceAccess({ k: voiceKey.key, u: 'someoneelse' }, deps(false)); ok(!v.ok && v.status === 403, 'a key cannot be used under another @')
v = await voiceAccess({ k: viewKey.key, u: 'alpha' }, deps(false)); ok(!v.ok && v.error === 'caps', 'a plain overlay link (leaked or not) cannot use voices')
v = await voiceAccess({ k: freeKey.key, u: 'freebie' }, deps(false)); ok(!v.ok && v.status === 402, 'a voice link on an account without Premium: asked to upgrade')
v = await voiceAccess({ k: 'llk_' + 'z'.repeat(43), u: 'alpha' }, deps(false)); ok(!v.ok && v.status === 401, 'an unknown key is refused')
v = await voiceAccess({ k: "x' or 1=1", u: 'alpha' }, deps(true)); ok(!v.ok && v.status === 401, 'a malformed key is refused even while the old way is open')
asked = 0; v = await voiceAccess({ u: 'alpha' }, deps(false)); ok(!v.ok && v.status === 401 && asked === 0, 'after the lockdown: an @ with no key gets nothing (QA-013 closed)')
v = await voiceAccess({ u: 'alpha' }, deps(true)); ok(v.ok && v.handle === 'alpha', 'before the lockdown the old way still works, so nothing breaks on update day')
await x.as(x.user, 'authenticated', A); await x.rpc(x.user, 'revoke_access_key', { p_id: voiceKey.id })
v = await voiceAccess({ k: voiceKey.key, u: 'alpha' }, deps(false)); ok(!v.ok && v.status === 401, 'a removed Chat Voices link stops working')
let t = 0; const allow = limiter(3, 1000, () => t); const r = [allow('a'), allow('a'), allow('a'), allow('a'), allow('b')]; t = 1500
ok(r.join() === 'true,true,true,false,true' && allow('a'), 'requests are limited per account per minute')
const { fail } = T.done(); await x.close(); process.exit(fail ? 1 : 0)
