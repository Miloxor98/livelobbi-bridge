// Test database: a real PostgreSQL server (15+) set up the way hosted Supabase is.
//  - superuser "supabase_admin" owns the cluster; migrations run as "postgres", which (as on Supabase) is NOT a superuser
//  - pgcrypto lives in the "extensions" schema only; the database search_path is "$user", public, extensions
//  - API roles anon / authenticated / service_role, switched into by "authenticator" the way PostgREST does
//  - Supabase's default grants: every new table, sequence and function in public is granted to the API roles
//  - auth.uid() / auth.role() read request.jwt.claims (JSON) exactly as Supabase's versions do
//  - pg_cron is loaded, so the nightly cleanup schedule can be checked
// Needs pg_ctl / initdb (set LL_PG_BIN to their folder). Runs as the "postgres" OS user when started as root.
import './no-net.mjs'   // default deny: no test reaches anything but this computer
import { fileURLToPath } from 'url'
import { execSync } from 'child_process'
import fs from 'fs'; import os from 'os'; import path from 'path'
import pg from 'pg'
export const SITE = (process.env.LL_SITE_REPO || fileURLToPath(new URL('../../ll-repo/', import.meta.url))).replace(/\/?$/, '/')
const BIN = process.env.LL_PG_BIN || ['/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin', '/opt/homebrew/bin', '/usr/local/bin'].find(d => fs.existsSync(d + '/pg_ctl'))
const root = process.getuid && process.getuid() === 0
const sh = c => execSync(root ? `runuser -u postgres -- ${c}` : c, { stdio: 'pipe' }).toString()

let server = null, cronOn = false
export const hasCron = () => cronOn
export async function startServer() {
  if (server) return server
  if (!BIN) throw new Error('PostgreSQL not found. Install PostgreSQL 15+ or set LL_PG_BIN.')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llpg-')); fs.chmodSync(dir, 0o777)
  const port = 55000 + Math.floor(Math.random() * 4000)
  sh(`${BIN}/initdb -D ${dir}/data -U supabase_admin --auth=trust -E UTF8 --no-locale`)
  // the hosted database runs in UTC, so the test database does too: on a computer in another time zone "today" in SQL was
  // the local day, and tests about days and weeks failed for a few hours around the UTC week change (TEST-TZ-1)
  let conf = `\nport = ${port}\nunix_socket_directories = '${dir}'\nlisten_addresses = ''\nmax_connections = 60\ntimezone = 'UTC'\n`
  if (fs.existsSync(path.join(BIN, '..', 'lib', 'pg_cron.so'))) conf += `shared_preload_libraries = 'pg_cron'\ncron.database_name = 'postgres'\n`
  fs.appendFileSync(`${dir}/data/postgresql.conf`, conf)
  sh(`${BIN}/pg_ctl -D ${dir}/data -l ${dir}/log -w start`)
  server = { dir, port, stop: () => { try { sh(`${BIN}/pg_ctl -D ${dir}/data -m immediate stop`) } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} } }
  process.on('exit', server.stop); for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { server.stop(); process.exit(130) })
  return server
}
export const conn = async (db, user) => { const c = new pg.Client({ host: server.dir, port: server.port, database: db, user }); await c.connect(); c.on('error', () => {}); return c }

const SETUP = `
do $$ begin if not exists (select 1 from pg_roles where rolname = 'postgres') then create role postgres login createrole createdb bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit; create role authenticated nologin noinherit; create role service_role nologin noinherit bypassrls;
    create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator; grant anon, authenticated, service_role to postgres;
  end if; end $$;
create schema extensions; grant usage on schema extensions to postgres, anon, authenticated, service_role;
create extension pgcrypto with schema extensions;
create schema auth; create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
grant usage on schema auth to postgres, anon, authenticated, service_role; grant execute on all functions in schema auth to postgres, anon, authenticated, service_role;
grant all on auth.users to postgres;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
grant execute on function auth.jwt() to postgres, anon, authenticated, service_role;
-- Realtime's table and helper, as far as authorization goes: policies on realtime.messages are evaluated with realtime.topic() set to the channel
do $$ begin if not exists (select 1 from pg_roles where rolname = 'supabase_realtime_admin') then create role supabase_realtime_admin nologin; end if; end $$;
create schema realtime;
-- as on hosted Supabase: a uuid id (no sequence), split into daily partitions by the time a message was inserted
create table realtime.messages (topic text not null, extension text not null, payload jsonb, event text, private boolean default false, updated_at timestamp default now() not null, inserted_at timestamp default now() not null, id uuid default gen_random_uuid() not null, primary key (id, inserted_at)) partition by range (inserted_at);
create table realtime.messages_today partition of realtime.messages for values from (current_date - 1) to (current_date + 3);
create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
-- Hosted Supabase: realtime.messages belongs to the internal role supabase_realtime_admin (postgres is not a member and not a superuser),
-- row security is already on, and postgres holds plain privileges without grant option. The only thing postgres may do to the table
-- without owning it is create, alter and drop POLICIES (the supautils extension allows that for a fixed list of tables). Every other
-- statement is refused by Postgres's own owner check, and a GRANT by a non-owner without grant option does nothing but warn.
alter table realtime.messages owner to supabase_realtime_admin; alter table realtime.messages_today owner to supabase_realtime_admin; alter table realtime.messages enable row level security;
alter schema realtime owner to supabase_admin;
grant usage on schema realtime to postgres, anon, authenticated, service_role; grant select, insert on realtime.messages to anon, authenticated, service_role; grant all on realtime.messages to postgres;

-- stand-in for supautils: for the length of a policy statement on realtime.messages the table is handed to postgres, then handed back
create schema zz_harness;
create function zz_harness.zz_supautils_start() returns event_trigger language plpgsql security definer set search_path = pg_catalog as $$
begin if session_user = 'postgres' and current_query() ~* 'realtime"?\."?messages' then execute 'alter table realtime.messages owner to postgres'; end if; end $$;
create function zz_harness.zz_supautils_end() returns event_trigger language plpgsql security definer set search_path = pg_catalog as $$
begin if (select relowner from pg_class where oid = 'realtime.messages'::regclass) = (select oid from pg_roles where rolname = 'postgres') then execute 'alter table realtime.messages owner to supabase_realtime_admin'; end if; end $$;
create event trigger zz_supautils_start on ddl_command_start when tag in ('CREATE POLICY', 'ALTER POLICY', 'DROP POLICY') execute function zz_harness.zz_supautils_start();
create event trigger zz_supautils_end on ddl_command_end when tag in ('CREATE POLICY', 'ALTER POLICY', 'DROP POLICY') execute function zz_harness.zz_supautils_end();
-- Supabase Vault, as far as reading a named secret goes
create schema vault; create table vault.secrets (name text primary key, decrypted_secret text); create view vault.decrypted_secrets as select * from vault.secrets;
grant usage on schema vault to postgres; grant all on vault.secrets, vault.decrypted_secrets to postgres;
create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit int, allowed_mime_types text[]);
create table storage.objects (id serial, bucket_id text, name text);
create function storage.foldername(n text) returns text[] language sql as $$ select string_to_array(n, '/') $$;
grant usage on schema storage to postgres, anon, authenticated; alter table storage.buckets owner to postgres; alter table storage.objects owner to postgres; grant execute on all functions in schema storage to postgres, anon, authenticated;
alter schema public owner to postgres; grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated, service_role;
`
let dbn = 0
// a fresh database. migration: false | true | a path to a migration file. pgcryptoIn: 'extensions' (hosted Supabase) or 'public'
export const RELAY_SECRET = 'test-relay-secret-0123456789abcdef0123456789abcdef'
// defaultGrants: false reproduces a newly created hosted project that no longer hands anon / authenticated / service_role every new
// table and sequence by default (the Data API only reaches what a script grants explicitly). LL_NO_DEFAULT_GRANTS=1 does it for any test.
// realtime: 'hosted' (default) = realtime.messages belongs to supabase_realtime_admin as on hosted Supabase; 'open' = the postgres role owns it
// (self-hosted style: rights can be given, row security can be switched on). LL_REALTIME_OPEN=1 selects 'open' for any suite.
export async function makeDb({ migration = true, pgcryptoIn = 'extensions', name, security = false, defaultGrants = process.env.LL_NO_DEFAULT_GRANTS !== '1', realtime = process.env.LL_REALTIME_OPEN === '1' ? 'open' : 'hosted' } = {}) {
  await startServer()
  const db = name || `t${process.pid}_${++dbn}`
  if (!name) { const a = await conn('postgres', 'supabase_admin'); await a.query(`create database ${db}`); await a.end() }
  const su = await conn(db, 'supabase_admin')
  let setup = SETUP.replace('create extension pgcrypto with schema extensions', `create extension pgcrypto with schema ${pgcryptoIn}`)
  if (!defaultGrants) setup = setup.split('\n').filter(l => !/^alter default privileges for role postgres in schema public grant (all on tables|all on sequences)/.test(l)).join('\n')
  await su.query(setup)
  if (realtime === 'open') await su.query(`drop event trigger zz_supautils_start; drop event trigger zz_supautils_end; drop function zz_harness.zz_supautils_start(); drop function zz_harness.zz_supautils_end(); drop table realtime.messages; create table realtime.messages (id bigserial primary key, topic text not null, extension text not null, payload jsonb, event text, private boolean default true, inserted_at timestamptz default now()); alter table realtime.messages owner to postgres; alter sequence realtime.messages_id_seq owner to postgres; grant select, insert on realtime.messages to anon, authenticated, service_role; grant usage on sequence realtime.messages_id_seq to anon, authenticated; alter schema realtime owner to postgres`)
  await su.query(`alter database ${db} set search_path = "$user", public, extensions; grant all on database ${db} to postgres`)
  // pg_cron is a separate package (Homebrew's PostgreSQL does not include it): load it only where it exists, and say so
  if (db === 'postgres') { cronOn = (await su.query(`select 1 from pg_available_extensions where name = 'pg_cron'`)).rows.length > 0
    if (cronOn) await su.query(`create extension if not exists pg_cron; grant usage on schema cron to postgres; grant execute on all functions in schema cron to postgres`) }
  await su.end()
  const admin = await conn(db, 'postgres')   // the Supabase SQL Editor
  // like the SQL Editor: a script that fails is rolled back and the connection is usable again
  const sql = async text => { try { return await admin.query(text) } catch (e) { await admin.query('rollback').catch(() => {}); throw e } }
  const run = f => sql(fs.readFileSync(f, 'utf8'))
  await run(SITE + 'supabase.sql')
  if (migration) await run(migration === true ? SITE + 'supabase/migrations/2026-12-phase1.sql' : migration)
  if (security) { await admin.query(`insert into vault.secrets values ('ll_relay_jwt_secret', $1) on conflict (name) do nothing`, [RELAY_SECRET]); await run(SITE + 'supabase/migrations/2026-12-security.sql') }
  const clients = []
  const api = async () => { const c = await conn(db, 'authenticator'); clients.push(c); return c }
  // act as an API caller on client c: role anon / authenticated (with uid) / service_role, the way PostgREST does
  const as = async (c, role, uid) => { await c.query(`reset role`); await c.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ role, sub: uid || undefined })]); await c.query(`set role ${role}`) }
  const user = await api()
  return {
    db, admin, user, api, as, run, sql,
    // a connection that holds row locks for lock-timeout tests: the table owner, since the API roles are not meant to touch these tables directly
    realtime,
    locker: async () => { const c = await conn(db, 'postgres'); clients.push(c); return c },
    q: async (s, p, c = admin) => (await c.query(s, p)).rows,
    rpc: async (c, fn, args) => { const k = Object.keys(args); return (await c.query(`select public.${fn}(${k.map((x, i) => x + ' => $' + (i + 1)).join(',')}) v`, k.map(x => args[x] !== null && typeof args[x] === 'object' ? JSON.stringify(args[x]) : args[x]))).rows[0].v },
    close: async () => { for (const c of clients) await c.end().catch(() => {}); await admin.end().catch(() => {}) }
  }
}
export function tally(label) {
  let pass = 0, fail = 0, skipped = 0
  return { ok: (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m) } }, skip: m => { skipped++; console.log('  SKIP', m) }, done: () => { console.log(`${label}: passed ${pass}, failed ${fail}` + (skipped ? `, skipped ${skipped}` : '')); return { pass, fail, skipped } } }
}
export async function throws(p) { try { await p; return null } catch (e) { return e } }
