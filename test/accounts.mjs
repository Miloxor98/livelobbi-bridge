// ll accounts: fixed test accounts A and B on staging, against the local PostgreSQL stand-in (local, never hosted).
import './no-net.mjs'   // default deny: no test reaches anything but this computer
import fs from 'fs'; import os from 'os'; import path from 'path'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llacc-'))
process.env.LL_SECRETS_FILE = path.join(tmp, 'secrets.json'); process.env.LL_TEST = '1'
const { makeDb, tally, throws } = await import('./pg.mjs')
const A = await import('../scripts/ll/accounts.mjs')
const secrets = await import('../scripts/ll/secrets.mjs')
const T = tally('accounts (local)'), ok = T.ok
const wrap = x => ({ query: async sql => { const r = await x.admin.query(sql); return Array.isArray(r) ? r : [r] } })

// before the security migration: a clear refusal
{ const x = await makeDb({ migration: true }); const e = await throws(A.ensure(wrap(x)))
  ok(!!e && /security migration/.test(e.message), 'ensure refuses with a clear message when the security migration is not installed'); await x.close() }

const x = await makeDb({ migration: true, security: true }), db = wrap(x)
// a real-looking account that must never be touched
const REAL = '7d3c1a52-9b8e-4f61-a0c2-5e4d3b2a1f00'
await x.q(`insert into auth.users (id, email) values ($1, 'streamer@example.com')`, [REAL])
await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, 'realstreamer', 'premium')`, [REAL])
await x.as(x.user, 'authenticated', REAL); const realKey = await x.rpc(x.user, 'create_access_key', { p_caps: '{view}', p_label: 'Overlays' }); await x.q('reset role', [], x.user)
await x.q(`insert into public.installs (install_id, profile_id) values (gen_random_uuid(), $1)`, [REAL])
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'founder')`, [REAL])
const snapshot = async () => JSON.stringify(await x.q(`select (select count(*) from public.profiles where id = $1) p, (select count(*) from auth.users where id = $1) u, (select count(*) from public.access_keys where profile_id = $1 and revoked_at is null) k,
  (select count(*) from public.installs where profile_id = $1) i, (select count(*) from public.entitlements where profile_id = $1) e, (select plan from public.profiles where id = $1) plan, (select tiktok from public.profiles where id = $1) t`, [REAL]))
const before = await snapshot()

// ---- create ----
const r1 = await A.ensure(db)
ok(r1.issued.length === 4 && r1.kept.length === 0 && Object.keys(r1.links).sort().join() === 'LINK_CONTROL,LINK_HOST,LINK_OTHER,LINK_VIEW', 'first run creates both accounts and issues the four links')
ok(Object.values(r1.links).every(v => /^llk_[A-Za-z0-9_-]{43}$/.test(v) && secrets.linkKey(v) === v), 'each link is a well-formed llk_ key the Keychain store accepts')
for (const n of Object.keys(r1.links)) ok(secrets.valid(n, r1.links[n]), `${n} passes the credential shape check`)
const users = await x.q(`select id::text, email from auth.users where email like 'll-test-%' order by email`)
ok(users.length === 2 && users[0].email === 'll-test-a@livelobbi.invalid' && users[1].email === 'll-test-b@livelobbi.invalid' && users[0].id === A.TEST.A.id, 'the accounts carry the test markers (fixed ids, .invalid emails)')
ok((await x.q(`select tiktok from public.profiles where id = $1`, [A.TEST.A.id]))[0].tiktok === 'll_test_a', 'the test profile has the ll_test_ @')
ok((await x.q(`select current_setting('request.jwt.claims', true) v`))[0].v === '' || (await x.q(`select current_setting('request.jwt.claims', true) v`))[0].v === null, 'the connection is left without a signed-in identity')
ok(!JSON.stringify(await A.status(db)).includes('llk_'), 'status shows counts only, never link values')

// ---- the links work with the site's own key checks ----
const anon = await x.api(); await x.as(anon, 'anon')
const ka = async k => x.rpc(anon, 'key_access', { p_key: k }), rt = async k => x.rpc(anon, 'relay_token', { p_key: k })
const v = await ka(r1.links.LINK_VIEW), c = await ka(r1.links.LINK_CONTROL), h = await ka(r1.links.LINK_HOST), o = await ka(r1.links.LINK_OTHER)
ok(v.ok && v.caps.join() === 'view', 'overlay link: key_access accepts it with view only')
ok(c.ok && c.caps.sort().join() === 'control,view' && h.ok && h.caps.sort().join() === 'report,view' && o.ok && o.caps.sort().join() === 'control,view', 'control, game host and account B links have the site\'s permission sets')
const tv = await rt(r1.links.LINK_VIEW), tc = await rt(r1.links.LINK_CONTROL), th = await rt(r1.links.LINK_HOST), to = await rt(r1.links.LINK_OTHER)
ok(tv.ok && tc.ok && th.ok && to.ok, 'relay_token issues a relay token for every link')
ok(tv.room === tc.room && tv.room === th.room && to.room !== tv.room, 'A\'s links share one relay room; B\'s link is in another')
ok(tc.send.includes('cmd') && !tv.send.includes('cmd') && th.send.includes('res') && !th.send.includes('cmd'), 'only the control links may send commands; the game host link may report')
ok(tv.handle === 'll_test_a' && to.handle === 'll_test_b', 'the tokens name the test @s')

// ---- idempotent re-run ----
const r2 = await A.ensure(db, { existing: r1.links })
ok(r2.issued.length === 0 && r2.kept.length === 4 && JSON.stringify(r2.links) === JSON.stringify(r1.links), 're-run with the stored links keeps them and creates nothing')
ok((await x.q(`select count(*)::int n from public.access_keys where profile_id = any($1::uuid[])`, [[A.TEST.A.id, A.TEST.B.id]]))[0].n === 4 && (await x.q(`select count(*)::int n from auth.users where email like 'll-test-%'`))[0].n === 2, 'still two accounts and four links')
// a stored link that was removed (or belongs to someone else) is replaced
await x.q(`update public.access_keys set revoked_at = now() where key_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [r1.links.LINK_HOST])
const r3 = await A.ensure(db, { existing: { ...r1.links, LINK_OTHER: realKey.key } })
ok(r3.issued.sort().join() === 'LINK_HOST,LINK_OTHER' && r3.kept.length === 2 && r3.links.LINK_OTHER !== realKey.key, 'a removed link and a link of another account are replaced, the rest kept')
ok((await ka(realKey.key)).ok, 'the other account\'s link was not revoked or changed')
const r4 = await A.ensure(db, { existing: r3.links, rotate: true })
ok(r4.issued.length === 4 && r4.revoked === 4 && !(await ka(r3.links.LINK_VIEW)).ok && (await ka(r4.links.LINK_VIEW)).ok, 'rotate issues new links and revokes the old ones')
ok(await snapshot() === before, 'the real-looking account is untouched by ensure')

// ---- activity the test accounts leave behind (the kind of rows the hosted checks create) ----
await x.q(`insert into public.installs (install_id, profile_id) values (gen_random_uuid(), $1)`, [A.TEST.A.id])
await x.q(`insert into public.entitlements (profile_id, kind) values ($1, 'premium_gift')`, [A.TEST.B.id])
await x.q(`insert into public.devices (profile_id, secret_hash) values ($1, 'x')`, [A.TEST.A.id])

// ---- reset removes only test data ----
const rr = await A.reset(db)
ok(rr.removed['auth.users'] === 2 && rr.removed['public.profiles'] === 2 && rr.removed['public.access_keys'] >= 4 && rr.removed['public.installs'] === 1, 'reset removes the accounts, their links, and rows that would otherwise be left behind (installs): ' + JSON.stringify(rr.removed))
ok((await x.q(`select count(*)::int n from public.installs where profile_id is null`))[0].n === 0, 'no orphaned install rows are left')
const left = await x.q(`select (select count(*) from auth.users where email like 'll-test-%')::int u, (select count(*) from public.profiles where id = any($1::uuid[]))::int p, (select count(*) from public.access_keys where profile_id = any($1::uuid[]))::int k,
  (select count(*) from public.devices where profile_id = any($1::uuid[]))::int d, (select count(*) from public.entitlements where profile_id = any($1::uuid[]))::int e`, [[A.TEST.A.id, A.TEST.B.id]])
ok(Object.values(left[0]).every(n => n === 0), 'nothing owned by the test accounts remains')
ok(await snapshot() === before && (await ka(realKey.key)).ok, 'the real-looking account, its link, install and membership are untouched by reset')
ok(!(await ka(r4.links.LINK_VIEW)).ok, 'the test links stop working after reset')
const rr2 = await A.reset(db)
ok(Object.keys(rr2.removed).length === 0, 'reset again removes nothing')
const r5 = await A.ensure(db, { existing: r4.links })
ok(r5.issued.length === 4, 'after reset, ensure issues fresh links (the stored ones no longer work)')

// ---- markers are enforced ----
await A.reset(db)
await x.q(`insert into auth.users (id, email) values ($1, 'someone@example.com')`, [A.TEST.A.id]); await x.q(`insert into public.profiles (id, tiktok) values ($1, 'someone')`, [A.TEST.A.id])
const e1 = await throws(A.reset(db)), e2 = await throws(A.ensure(db))
ok(!!e1 && /refused/.test(e1.message) && !!e2 && /refused/.test(e2.message), 'a row holding a test id without the test markers is refused by reset and ensure')
ok((await x.q(`select count(*)::int n from public.profiles where id = $1`, [A.TEST.A.id]))[0].n === 1, 'and it was not touched')
await x.q(`delete from public.profiles where id = $1`, [A.TEST.A.id]); await x.q(`delete from auth.users where id = $1`, [A.TEST.A.id])
await x.q(`update public.profiles set tiktok = 'LL_Test_B' where id = $1`, [REAL])
const e3 = await throws(A.ensure(db))
ok(!!e3 && /test @/.test(e3.message) && (await x.q(`select count(*)::int n from auth.users where email like 'll-test-%'`))[0].n === 0, 'a non-test account using a test @ makes ensure refuse, with nothing created')
await x.q(`update public.profiles set tiktok = 'realstreamer' where id = $1`, [REAL])
ok(await snapshot() === before, 'the real-looking account is unchanged at the end')

// ---- founder: one real staging account gets (or loses) the team-only tools; nothing else changes ----
{ const F = '3a9f6e10-2b7c-4d55-8e01-9c4b7a6d2f11'
  await x.q(`insert into auth.users (id, email) values ($1, 'milo-staging@example.com')`, [F]); await x.q(`insert into public.profiles (id, tiktok, plan) values ($1, 'milostage', 'free')`, [F])
  const n0 = (await x.q(`select count(*)::int n from public.entitlements`))[0].n
  const c0 = await A.founder(db, '@MiloStage', { check: true }), g1 = await A.founder(db, 'milostage'), g2 = await A.founder(db, 'milostage'), r1 = await A.founder(db, 'milostage', { revoke: true }), r2 = await A.founder(db, 'milostage', { revoke: true })
  ok(c0.done && c0.founder === false && g1.founder === true && g1.changed === true && g2.changed === false && r1.founder === false && r1.changed === true && r2.changed === false, 'founder: check, grant, grant again (no change), revoke, revoke again (no change)')
  ok((await x.q(`select count(*)::int n from public.entitlements`))[0].n === n0 + 1 && (await x.q(`select count(*)::int n from public.entitlements where profile_id = $1 and revoked_at is not null`, [F]))[0].n === 1, 'it adds exactly one row and revoking marks it revoked (nothing deleted)')
  ok(JSON.stringify(g1).indexOf(F) < 0 && /^\.\.\.[0-9a-f]{4}$/.test(g1.account), 'the answer never shows the account id in full')
  ok((await A.founder(db, 'nobody_here')).done === false && !!(await throws(A.founder(db, 'll_test_a'))) && !!(await throws(A.founder(db, ''))), 'an unknown @ changes nothing; a test account or an empty @ is refused') }
  { const t0 = await A.themes(db, 'milostage', { check: true }), t1 = await A.themes(db, '@MiloStage'), t2 = await A.themes(db, 'milostage'), tc = await A.themes(db, 'milostage', { check: true }), t3 = await A.themes(db, 'milostage', { revoke: true })
    ok(t0.premium === false && t0.themes === 0 && t1.changed === true && t1.premium && t1.addon && t1.themes === 2 && t2.changed === false && tc.themes === 2 && t3.premium === false && t3.addon === false && t3.themes === 0, 'themes: check, grant Premium + add-on + two themes, grant again (no change), revoke puts everything back')
    ok(((await x.q(`select plan from public.profiles where lower(tiktok) = 'milostage'`))[0].plan === 'free') && (await A.themes(db, 'nobody_here')).done === false && !!(await throws(A.themes(db, 'll_test_a'))), 'themes: the plan column is never changed; an unknown @ changes nothing; a test account is refused') }
  // regression: `ll accounts founder miloxor` passes ["founder", "miloxor"]; the handle is the word after "founder", never the word "founder"
  ok(A.handleArg(['founder', 'miloxor']) === 'miloxor' && A.handleArg(['founder', '--check', 'miloxor']) === 'miloxor' && A.handleArg(['founder', 'miloxor', '--revoke']) === 'miloxor' && A.handleArg(['founder']) === undefined, 'founder: the TikTok @ is the word after "founder" (not "founder" itself)')
await x.close()

const { fail } = T.done(); process.exit(fail ? 1 : 0)
