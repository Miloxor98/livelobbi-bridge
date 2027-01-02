#!/usr/bin/env node
// ll: one command for the LiveLobbi developer workflow on the founder's Mac. Staging only. `ll help` lists the words.
// Output is kept to a screen so an AI session can read it cheaply; full logs go to ~/.livelobbi-dev/logs.
import fs from 'fs'; import os from 'os'; import path from 'path'; import readline from 'readline'
import { spawn, spawnSync, execFileSync } from 'child_process'; import { fileURLToPath, pathToFileURL } from 'url'
import { PROD_REF, LL_HOME, stagingRef as storedRef } from './ll/guard.mjs'
import * as S from './ll/state.mjs'; import * as secrets from './ll/secrets.mjs'; import * as safe from './ll/safe.mjs'
import * as remotes from './ll/remotes.mjs'; import * as obs from './ll/obs.mjs'; import * as diagMod from './ll/diag.mjs'; import * as migrate from './ll/migrate.mjs'; import * as accounts from './ll/accounts.mjs'; import * as nettrap from './ll/nettrap.mjs'; import { openTasks } from './ll/tasks.mjs'; import * as workflow from './ll/workflow.mjs'; import * as handoffMod from './ll/handoff.mjs'; import * as verify from './ll/verify.mjs'; import * as hosted from './ll/hosted.mjs'; import { writeReport } from './ll/report.mjs'

const BRIDGE = path.resolve(fileURLToPath(new URL('..', import.meta.url))), LLDIR = path.join(BRIDGE, 'scripts', 'll')
const isSite = d => fs.existsSync(path.join(d, 'supabase.sql')) && fs.existsSync(path.join(d, 'assets', 'config.js'))
const SITE = (() => { const c = [process.env.LL_SITE_REPO, S.getState().site, ...['site', 'll-repo', 'LiveLobbi', 'livelobbi'].map(n => path.join(path.dirname(BRIDGE), n))].filter(Boolean).map(p => path.resolve(p)); return c.find(isSite) || '' })()
const say = (...a) => console.log(...a), sleep = ms => new Promise(r => setTimeout(r, ms))
const git = (cwd, args) => { try { return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim() } catch (e) { return null } }
const which = n => { const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [n], { stdio: ['ignore', 'pipe', 'ignore'] }); return r.status === 0 ? r.stdout.toString().trim().split('\n')[0] : '' }
const TTY = process.stdin.isTTY && process.stdout.isTTY
async function ask(q, hidden = false) {
  if (!TTY) return null
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
  if (hidden) { let shown = false; rl._writeToOutput = s => { if (!shown) { process.stdout.write(q); shown = true } else if (/[\r\n]/.test(s)) process.stdout.write('\n') } }
  return new Promise(res => rl.question(q, a => { rl.close(); res(a.trim()) }))
}
const PG_BIN = process.env.LL_PG_BIN || ['/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin', '/opt/homebrew/opt/postgresql@15/bin', '/usr/local/opt/postgresql@16/bin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin', '/Applications/Postgres.app/Contents/Versions/latest/bin'].find(d => fs.existsSync(path.join(d, 'pg_ctl'))) || ''
const CHROME = process.env.LL_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => fs.existsSync(p)) || ''
const nodeOk = () => { const m = +process.versions.node.split('.')[0]; return m >= 20 && m < 25 }

// ---------- what may run ----------
// "off": nothing hosted runs. "guarded": staging proven separate from production; the local guards protect main.
// "full": ALSO verified, today, by reading and probing (not assumed): (1) GitHub refuses changes to main in both repositories,
// (2) the work folders use deploy keys that cannot change those settings, (3) the database certificate is verified.
function autonomy() {
  const st = S.getState(), v = st.verified || {}, iso = v.isolation
  if (!iso || !iso.ok) return { level: 'off', why: 'staging has not been proven separate from production yet (ll verify)' }
  const fp = verify.fingerprint(secrets.get('SUPABASE_TOKEN') + '|' + secrets.refOf(secrets.get('STAGING_URL')) + '|' + secrets.get('STAGING_KEY'))
  if (fp !== iso.tokenFp) return { level: 'off', why: 'the stored credentials changed since they were verified (ll verify)' }
  const gh = v.github || [], miss = []
  if (!(gh.length === 2 && gh.every(g => g.enforced))) miss.push('GitHub does not enforce protection of main in both repositories (ll protect)')
  if (!(v.remotes && v.remotes.ok)) miss.push('the work folders are not yet proven to use deploy keys that cannot change settings (ll keys)')
  if (st.dbTls !== 'verified') miss.push('the database connection has not been fully verified (certificate and host name) (ll setup, then ll check hosted)')
  return miss.length ? { level: 'guarded', why: miss.join('; ') } : { level: 'full', why: '' }
}
const needHosted = () => { const a = autonomy(); if (a.level === 'off') { say('Not run: ' + a.why + '.'); process.exit(3) } }

// ---------- guards ----------
function guardFiles() {
  const parent = path.dirname(BRIDGE), together = !(process.env.LL_TEST === '1' && process.env.LL_NO_PARENT === '1') && SITE && path.dirname(SITE) === parent && ![os.homedir(), '/', path.parse(parent).root].includes(parent)
  const tpl = n => fs.readFileSync(path.join(LLDIR, n)), out = []
  for (const root of [BRIDGE, SITE, together ? parent : ''].filter(Boolean)) {
    out.push([path.join(root, '.claude', 'hooks', 'll-guard.mjs'), tpl('guard.mjs')], [path.join(root, '.claude', 'settings.json'), tpl('claude-settings.json')], [path.join(root, 'CLAUDE.md'), tpl('CLAUDE.template.md')])
  }
  for (const root of [BRIDGE, SITE].filter(Boolean)) {
    out.push([path.join(root, '.githooks', 'pre-commit'), tpl('githooks/pre-commit'), 0o755], [path.join(root, '.githooks', 'pre-push'), tpl('githooks/pre-push'), 0o755])
    if (root === SITE) out.push([path.join(root, '.githooks', 'secret-scan.mjs'), tpl('secret-scan.mjs')])
  }
  return out
}
const guardState = () => guardFiles().map(([f, want]) => ({ f, state: !fs.existsSync(f) ? 'missing' : fs.readFileSync(f).equals(want) ? 'ok' : 'differs' }))
async function guardInstall() {
  const st = guardState(), changed = st.filter(x => x.state === 'differs')
  if (changed.length) {   // replacing a guard that is already in place is the founder's decision, typed at a keyboard
    say('These guard files differ from the reviewed source in scripts/ll:\n' + changed.map(x => '  ' + x.f).join('\n'))
    const a = await ask('Type  install  to replace them (anything else leaves them as they are): ')
    if (a !== 'install') { say(TTY ? 'Left as they are.' : 'Left as they are: replacing a guard needs the founder at the keyboard (ll guard install).'); return false }
  }
  for (const [f, want, mode] of guardFiles()) { fs.mkdirSync(path.dirname(f), { recursive: true }); if (!fs.existsSync(f) || !fs.readFileSync(f).equals(want)) fs.writeFileSync(f, want); if (mode) fs.chmodSync(f, mode) }
  for (const root of [BRIDGE, SITE].filter(Boolean)) if (git(root, ['rev-parse', '--git-dir']) !== null) spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root })
  return true
}
const hooksOn = root => git(root, ['config', '--get', 'core.hooksPath']) === '.githooks'

// ---------- staging up / down ----------
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const upPids = () => Object.entries(S.getState().up || {}).filter(([, p]) => alive(p))
async function up() {
  if (!SITE) return say('The website folder was not found next to the Bridge folder.') || 1
  const miss = ['STAGING_URL', 'STAGING_KEY'].filter(n => !secrets.valid(n, secrets.get(n))); if (miss.length) return say('Not started: run ll setup first (missing ' + miss.join(', ') + ').') || 1
  if (upPids().length) return say('Staging is already running (ll down stops it).') || 0
  const rb = await safe.realBridge(); if (rb.running) return say(rb.staging ? 'A staging Bridge that ll did not start is already running. Close it, then ll up.' : 'The real LiveLobbi Bridge is running. Quit it first (ll never closes it for you), then ll up.') || 1
  const env = { ...process.env, LL_STAGING_URL: secrets.get('STAGING_URL'), LL_STAGING_KEY: secrets.get('STAGING_KEY'), LL_NO_OPEN: process.env.LL_NO_OPEN || '' }
  const start = (name, file, cwd) => { const log = fs.openSync(S.logFile('up-' + name + '.log'), 'w'); const p = spawn(process.execPath, [file], { cwd, env, detached: true, stdio: ['ignore', log, log] }); p.unref(); return p.pid }
  const pids = { site: start('site', path.join(SITE, 'scripts', 'staging-site.mjs'), SITE), bridge: start('bridge', path.join(BRIDGE, 'scripts', 'staging.mjs'), BRIDGE) }
  S.setState({ up: pids })
  let ok = false; for (let i = 0; i < 40 && !ok; i++) { await sleep(250); try { ok = (await fetch('http://localhost:8091/assets/config.js')).ok && (await fetch('http://localhost:8787/api/state')).ok } catch {} }
  say(ok ? 'Staging is up: site http://localhost:8091  Bridge http://localhost:8787' : 'Staging did not come up. See ' + S.logFile('up-site.log') + ' and up-bridge.log (ll doctor).'); return ok ? 0 : 1
}
function down(quiet) {
  const pids = S.getState().up || {}; let n = 0
  for (const [, pid] of Object.entries(pids)) if (alive(pid)) { try { process.kill(-pid, 'SIGTERM') } catch { try { process.kill(pid, 'SIGTERM') } catch {} } n++ }   // only what ll started
  S.setState({ up: {} }); if (!quiet) say(n ? 'Staging stopped.' : 'Staging was not running.'); return n
}

// ---------- update ----------
async function update() {
  let bad = 0
  for (const [name, root] of [['site', SITE], ['Bridge', BRIDGE]]) {
    if (!root) { say(name + ': folder not found'); bad++; continue }
    const dirty = git(root, ['status', '--porcelain']); if (dirty) { say(`${name}: not updated, it has changes that are not committed:\n` + dirty.split('\n').slice(0, 8).map(l => '  ' + l).join('\n')); bad++; continue }
    const br = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']), before = git(root, ['rev-parse', '--short', 'HEAD'])
    const r = spawnSync('git', ['pull', '--ff-only'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }), after = git(root, ['rev-parse', '--short', 'HEAD'])
    if (r.status !== 0) { say(`${name}: git pull failed (${String(r.stderr).trim().split('\n').pop().slice(0, 140)})`); bad++; continue }
    say(`${name}: ${br} ${before === after ? 'already up to date at ' + after : before + ' -> ' + after}`)
    if (root === BRIDGE && before !== after && (git(root, ['diff', '--name-only', before, after]) || '').match(/package(-lock)?\.json/)) { say('Bridge: installing packages...'); const i = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] }); if (i.status !== 0) { say('Bridge: npm ci failed (' + String(i.stderr).trim().split('\n').pop().slice(0, 140) + ')'); bad++ } }
  }
  if (!bad && guardState().some(x => x.state !== 'ok')) say('Guard files changed with this update: the founder runs  ll guard install  to accept them.')
  if (!bad && autonomy().level !== 'off') { try { const db = await hosted.connect(); try { const p = await migrate.plan(db, SITE, { stagingRef: storedRef(), runPreflight: false }); const n = (p.pending || []).length; if (n || (p.drift || []).length) say(`Staging SQL: ${n} file(s) to apply${(p.drift || []).length ? ', ' + p.drift.length + ' CHANGED after being applied (refused)' : ''}. Run  ll migrate plan.`) } finally { await db.end() } } catch (e) { say('Staging SQL not checked: ' + secrets.scrub(e.message).slice(0, 160)) } }
  return bad ? 1 : 0
}

// ---------- checks ----------
const LOCAL = ['sqltest', 'qa-phase1', 'qa-review2', 'e2e', 'compat-330', 'local-api', 'security', 'relay-client', 'relay-cost', 'relay-cost-live', 'bridge-relay', 'bridge-access', 'voice-function', 'compat-pages', 'staging-isolation', 'preflight', 'hosted-grants', 'hosted-realtime', 'relay-wire', 'll', 'tasks', 'migrate', 'accounts', 'keychain', 'obs', 'reconnect', 'bridge-reliability', 'songs-queue', 'songs-queue-p1', 'package-files', 'live-recap', 'tkmap', 'media', 'moments', 'gift-target', 'gift-target-p1', 'live-drop', 'digit-names', 'bridge-compat', 'diag', 'browser-dashboard', 'browser-mobile', 'browser-games', 'browser-linking', 'browser-voices', 'source-late-bridge', 'sync', 'sync-files', 'cloud-sync', 'sync-protect', 'browser-sync-protect', 'browser-sync-pages', 'capabilities', 'caps-bridge', 'browser-caps', 'release-gate', 'prod-guard', 'founder-hq', 'browser-hq', 'beta-sql', 'browser-beta', 'hqplus-sql', 'feature-stages', 'browser-hqplus', 'rollback-keep', 'stripe-unit', 'stripe-deno', 'rollout-sql', 'rollback-equiv', 'layoutguide-unit', 'layout-setup', 'essentials-media-unit', 'essentials-simple', 'essentials-s01', 'onboarding', 'net-isolation', 'net-guard', 'recog', 'lvsync', 'lobbiview-s02', 'testmode', 'browser-testmode', 'battlegames-a01', 'mvp-a01', 'gamenight-a01', 'offstream', 'no-reload-live', 'home-beta', 'winner-name', 'battle-order', 'late-result', 'lobbiview-room', 'game-size', 'composition', 'hosting', 'next-art', 'lockdown-rehearsal', 'theme-owned-e2e', 'rehearsal', 'rehearsal-imm', 'themes-controls-a01', 'lessons-a01', 'actions', 'voice-typed', 'voice-a02', 'treasure-a02', 'memory-a02', 'feud-a02', 'ttt-a02', 'c4-a02', 'decide-a02', 'controls-a02', 'fairness-a02', 'moments-a02', 'moments-replay-a02', 'presentation-a02', 'immersive-a03', 'immersive-b01', 'arcade-cam-a01', 'fx-commission-sql', 'fx-commission-browser', 'thumbs-a02', 'decide-unit', 'boardrules-unit', 'privacy', 'winguard', 'flow', 'flowcat', 'flow-page', 'hotkeys', 'calm-a03', 'touch-targets', 'membership-overlap', 'capture', 'moments-source', 'moments-auto', 'moments-retry', 'layout-unit', 'layout-place', 'theme-owned', 'layout-browser', 'gift-combos', 'entrances', 'lobbiview-gifts-g1', 'bridge-window', 'cc-capture', 'wheel-stuck', 'safefile', 'trivia-guide', 'account-o09', 'setup', 'setup-reliability', 'guided-setup', 'safezone-e2e', 'layout-games', 'phone-text', 'layout-coverage', 'battletools', 'setup-wiring', 'stream-reliability', 'upgrade-settings', 'sync-upgrade', 'packaged-app', 'game-lists', 'browser-families', 'page-sweep', 'rough-input', 'long-live', 'account-delete', 'devart']
const QUICK = ['ll', 'tasks', 'flow', 'flowcat', 'stream-reliability', 'gift-combos', 'game-lists', 'devart', 'theme-owned', 'package-files', 'relay-wire', 'bridge-relay', 'relay-client', 'sqltest']
const needs = n => { const src = fs.readFileSync(path.join(BRIDGE, 'test', n + '.mjs'), 'utf8'); return { db: /makeDb\(/.test(src) && n !== 'll', chrome: /chromium/.test(src), port: /8787/.test(src) || /staging\.mjs|core\.mjs/.test(src) } }
async function runLocal(name, stamp) {
  const nd = needs(name)
  if (nd.db && !PG_BIN) return { name, where: 'local', pass: 0, fail: 0, skip: 1, note: 'not run: PostgreSQL is not installed on this computer (ll doctor says how)' }
  if (nd.chrome && !CHROME) return { name, where: 'local', pass: 0, fail: 0, skip: 1, note: 'not run: Google Chrome was not found' }
  // every Node process a local suite starts (the test and any Bridge it launches) is refused connections to anything but this
  // computer, so no local test can reach production or any real service, whatever network the computer has (QA-051)
  // KI-NEW-3: every proxy setting points at a trap on this computer that writes down the host and refuses it, so a program
  // that ignores the Node guard (a browser, Python, curl, Deno) is caught and reported instead of reaching a real proxy
  const nonet = S.logFile(`${stamp}-${name}.nonet`), trap = await nettrap.startTrap(nonet)
  const env = { ...process.env, ...nettrap.trapEnv(trap.url), LL_SITE_REPO: SITE, ...(PG_BIN ? { LL_PG_BIN: PG_BIN } : {}), ...(CHROME ? { LL_CHROME: CHROME } : {}), NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' --import=' + pathToFileURL(path.join(BRIDGE, 'test', 'no-net.mjs')).href).trim(), LL_NONET_LOG: nonet }
  const r = await new Promise(res => { let o = ''; const p = spawn(process.execPath, [path.join(BRIDGE, 'test', name + '.mjs')], { cwd: BRIDGE, env }); // a suite that runs too long is asked to stop first, so it can close the test Bridge and browser it started (killed outright it
    // left them running, and every later suite failed on the busy port: full check of 2026-12-24); then it is killed
    const t = setTimeout(() => { o += '\nTIMED OUT after 15 minutes'; p.kill('SIGTERM'); setTimeout(() => { try { p.kill('SIGKILL') } catch {} }, 6000).unref() }, 900000); p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d); p.on('exit', code => { clearTimeout(t); res({ code, o }) }) })
  trap.close()
  fs.writeFileSync(S.logFile(`${stamp}-${name}.log`), secrets.scrub(r.o))
  const m = [...r.o.matchAll(/passed (\d+), failed (\d+)(?:, skipped (\d+))?/g)].pop(), fails = r.o.split('\n').filter(l => /^\s*FAIL\b/.test(l)).map(l => secrets.scrub(l.trim().replace(/^FAIL\s*/, '')).slice(0, 260))
  let allHosts = []; try { allHosts = [...new Set(fs.readFileSync(nonet, 'utf8').split('\n').filter(Boolean))] } catch {}
  const refusedHosts = allHosts.slice(0, 6)
  // a test that even tried production's database fails, whether the guard or the trap stopped it (KI-NEW-3)
  const prod = nettrap.prodTried(allHosts).length ? ['tried to reach the production database (refused on this computer): every test must use a local stand-in'] : []
  if (!m) return { name, where: 'local', pass: 0, fail: 1 + prod.length, fails: [...prod, 'did not finish: ' + secrets.scrub(r.o.trim().split('\n').slice(-2).join(' / ')).slice(0, 240)] }
  const fl = +m[2] + (r.code && !+m[2] ? 1 : 0)
  return { name, where: 'local', pass: +m[1], fail: fl + prod.length, skip: +(m[3] || 0), fails: [...prod, ...(fails.length ? fails : (r.code ? ['exit code ' + r.code] : []))], ...(refusedHosts.length ? { outside: refusedHosts.map(h => secrets.scrub(h)) } : {}) }
}
async function check(args) {
  const mode = ['quick', 'local', 'hosted', 'full', 'suite'].includes(args[0]) ? args[0] : 'quick', nightly = args.includes('--nightly'), startedAt = Date.now(), stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)
  if (!SITE) return say('The website folder was not found next to the Bridge folder (set LL_SITE_REPO).') || 1
  const p0 = await safe.probe(), why0 = safe.reasons(p0, { unattended: nightly })
  if (nightly && why0.length) { fs.appendFileSync(S.logFile('nightly.log'), `${new Date().toISOString()} skipped: ${why0.join('; ')}\n`); return 0 }   // silently: never during a stream, on battery or when busy
  const wantLocal = mode === 'quick' || mode === 'local' || mode === 'full' || mode === 'suite', wantHosted = mode === 'hosted' || mode === 'full'
  if (wantHosted) needHosted()
  if (wantLocal && p0.bridge.running && !p0.bridge.staging) return say('Not run: the real LiveLobbi Bridge is running and the local tests need its port. Quit it, or run  ll check hosted.') || 1
  if (wantLocal && p0.bridge.running && p0.bridge.staging && !upPids().length) return say('Not run: a staging Bridge that ll did not start is running on port 8787 (and probably a staging site on 8091), and the local tests need those ports. Close them (or run  ll up  then  ll down), then run again.') || 1
  if (wantLocal) { const o = await obsLive(); if (o) return say('Not run: ' + o + '. Tests use a lot of the computer; they wait until the stream or recording ends.') || 1 }
  const lk = S.lock('check ' + mode); if (!lk.ok) return say(`Not run: another run is in progress (${lk.held.what}, started ${Math.round((Date.now() - lk.held.at) / 1000)}s ago). One at a time, so rate-limit and lockdown tests cannot disturb each other.`) || 2
  const wasUp = wantLocal && upPids().length > 0; if (wasUp) { down(true); await sleep(800) }
  const suites = [], notes = []; let db = null, stopped = ''
  const cleanup = async () => { try { if (db && S.getJournal()) await hosted.lockdownRestore(db, SITE) } catch (e) { say('Could not put staging back: ' + e.message + '  Run: ll recover') } try { if (db) await db.end() } catch {} lk.release() }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, async () => { say('\nStopping: putting staging back first...'); await cleanup(); process.exit(130) })
  try {
    if (wantLocal) {
      const list = mode === 'suite' ? [args[1]].filter(n => LOCAL.includes(n)) : mode === 'quick' ? QUICK : LOCAL
      if (mode === 'suite' && !list.length) { say('Unknown suite. One of: ' + LOCAL.join(', ')); return 1 }
      for (const n of list) {
        if (nightly) { const w = safe.reasons(await safe.probe(), { unattended: true }); if (w.length) { stopped = w.join('; '); break } }   // a stream started: stop here
        if (!nightly) process.stdout.write(`  ${n} ... `)
        const r = await runLocal(n, stamp); suites.push(r); if (!nightly) say((r.note ? 'not run' : r.fail ? `FAIL (${r.fail})` : `ok (${r.pass})`) + (r.outside ? `  (outside connections refused: ${r.outside.join(', ')})` : '')); if (r.outside) notes.push(`${n}: outside connections refused before any packet: ${r.outside.join(', ')}`)
      }
    }
    if (wantHosted && !stopped) {
      db = await hosted.connect()
      const step = async (label, fn) => { if (!nightly) process.stdout.write(`  ${label} ... `); let r; try { r = await fn() } catch (e) { r = { name: label, where: 'hosted', pass: 0, fail: 1, fails: [secrets.scrub(e.message).slice(0, 240)] } } suites.push(r); if (r.log) fs.writeFileSync(S.logFile(`${stamp}-${label.replace(/\W+/g, '-')}.log`), r.log); if (!nightly) say(r.note ? 'skipped' : r.fail ? `FAIL (${r.fail})` : `ok (${r.pass})`); return r }
      const wait = ms => { if (!nightly) process.stdout.write(`(waiting ${Math.ceil(ms / 1000)}s for the server's per-minute limit) `) }
      await step('hosted phase1-check.sql', () => hosted.phase1(db, SITE))
      await step('hosted security facts', () => hosted.securityFacts(db))
      await step('hosted relay check', () => hosted.relay(BRIDGE, { onWait: wait }))
      if (mode === 'full') {
        await step('hosted relay check with expiry', () => hosted.relay(BRIDGE, { expiry: true, onWait: wait }))
        await step('hosted lockdown rehearsal and undo', () => hosted.lockdownRehearsal(db, SITE))
      }
    }
  } finally { await cleanup(); if (wasUp) await up() }
  if (stopped) { fs.appendFileSync(S.logFile('nightly.log'), `${new Date().toISOString()} stopped part way: ${stopped}\n`); notes.push('stopped part way: ' + stopped) }
  if (wantLocal && !PG_BIN) notes.push('PostgreSQL is not installed here, so the database suites did not run')
  if (!suites.length) return 0
  let rep; try { rep = writeReport({ site: SITE, bridge: BRIDGE, mode: mode + (nightly ? ' (nightly)' : ''), suites, notes, startedAt, env: { staging: wantHosted ? secrets.refOf(secrets.get('STAGING_URL')).slice(0, 6) + '..' : '' } }) } catch (e) { say('Report not written: ' + e.message); return 1 }
  S.setState({ lastReport: { file: rep.file, ok: rep.ok, at: new Date().toISOString(), mode } })
  if (!nightly) { say(rep.summary); for (const s of suites.filter(s => s.fail)) for (const f of (s.fails || []).slice(0, 3)) say(`  ${s.name}: ${f}`); say('Report: ' + path.relative(process.cwd(), rep.file) + '   Logs: ' + path.join(LL_HOME(), 'logs', stamp + '-*.log')) }
  return rep.ok ? 0 : 1
}

// ---------- verify ----------
function repoSlug(root) { const u = git(root, ['remote', 'get-url', 'origin']) || '', m = u.match(/github\.com[:/]+([^/]+\/[^/\s]+?)(\.git)?$/i); return m ? m[1] : '' }
async function doVerify(quiet) {
  const miss = secrets.missing().filter(n => !/^LINK_/.test(n))
  if (miss.length) { if (!quiet) say('Cannot verify yet: these are not stored (ll setup): ' + miss.join(', ')); return false }
  const iso = await verify.isolation(), gh = await readGithub(), rem = await remotesCheck(true)
  S.setState({ stagingRef: iso.ref, verified: { isolation: iso, github: gh, remotes: rem } })
  if (!quiet) {
    say('Staging separate from production: ' + (iso.ok ? 'PROVEN' : 'NOT PROVEN'))
    for (const c of iso.checks) say(`  ${c.ok ? 'ok  ' : 'FAIL'}  ${c.name}${c.detail ? ' (' + c.detail + ')' : ''}`)
    say('GitHub protection of main:'); for (const g of gh) say(`  ${g.enforced ? 'ok  ' : 'NO  '}  ${g.slug}: ${g.note}`)
    for (const l of locks()) say('  ' + l)
    const a = autonomy(); say('Autonomous work: ' + a.level + (a.why ? ' (' + a.why + ')' : ''))
  }
  return iso.ok
}

// ---------- doctor / recover ----------
async function doctor(fix) {
  const out = [], add = (ok, what, how = '') => out.push({ ok, what, how }); let fixed = 0
  add(nodeOk(), `Node.js ${process.versions.node}`, 'use Node.js 22 (Node 26 does not unpack Electron): nvm install 22, or the installer from nodejs.org')
  add(!!SITE, 'website folder found' + (SITE ? '' : ''), 'clone it next to the Bridge folder as "site", or set LL_SITE_REPO')
  add(fs.existsSync(path.join(BRIDGE, 'node_modules', 'pg')), 'Bridge packages installed', 'npm install in the Bridge folder')
  add(!!CHROME, 'Google Chrome found (browser tests)', 'install Google Chrome')
  add(!!PG_BIN, 'PostgreSQL found (local database tests)', 'brew install postgresql@16  (a new tool: the founder approves the install). Without it only the non-database suites run.')
  add(!!secrets.get('GITHUB_READ_TOKEN'), 'read-only GitHub token stored (reads branch protection)', 'll setup asks for it (fine-grained, Administration = Read-only)')
  for (const [n, root] of [['site', SITE], ['Bridge', BRIDGE]]) if (root) { const br = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']); add(br && !/^(main|master)$/.test(br), `${n} is on a review branch (${br})`, 'git switch qa/phase1-r2'); add(hooksOn(root), `${n}: commit and push checks are on`, 'll setup (or ll doctor --fix)') }
  const gs = guardState(); add(gs.every(x => x.state === 'ok'), 'guard files are installed and match the reviewed source', gs.some(x => x.state === 'differs') ? 'the founder runs: ll guard install' : 'll setup (or ll doctor --fix)')
  const miss = secrets.missing(); add(!miss.length, 'staging credentials stored', 'll setup asks for: ' + miss.join(', '))
  const a = autonomy(); add(a.level !== 'off', 'staging proven separate from production', a.why)
  const gh0 = (S.getState().verified || {}).github || []; add(gh0.length === 2 && gh0.every(g => g.enforced), 'GitHub enforces protection of main in both repositories', 'll protect shows the exact settings and checks them')
  const rp = S.getState().repos; add(!!rp, 'work folders use per-repository deploy keys that cannot change settings', 'll keys')
  if (rp) for (const [k, root] of [['site', SITE], ['bridge', BRIDGE]]) if (root) for (const c of remotes.audit(root, k, rp[k]).filter(c => !c.ok)) add(false, `${k === 'bridge' ? 'Bridge' : 'site'}: ${c.name}`, 'll keys repairs it' + (c.detail ? ' (' + c.detail + ')' : ''))
  add(!!hosted.loadCA(), 'Supabase database certificate stored', 'download it from Supabase: Database > Settings > SSL Configuration; ll setup stores it')
  const tl = S.getState().dbTls; if (tl) add(tl === 'verified', 'last database connection: ' + (tl === 'verified' ? 'certificate and host name verified' : 'REFUSED (certificate or host name did not verify)'), 'download the current certificate (ll setup); if the host name is the problem, use the connection string whose host the certificate covers')
  const lk = S.lockInfo(); add(!lk || lk.alive, lk ? `a run is in progress (${lk.what})` : 'no run in progress', 'a run died and left its lock: ll doctor --fix clears it')
  const j = S.getJournal(); add(!j, 'no staging change is waiting to be put back', 'a lockdown rehearsal was interrupted: ll doctor --fix puts staging back')
  const rb = await safe.realBridge(); add(!(rb.running && !rb.staging), 'the real Bridge is not running (staging needs its port)', 'quit the real LiveLobbi Bridge before ll up or local tests')
  const ups = S.getState().up || {}, dead = Object.entries(ups).filter(([, p]) => !alive(p)); add(!dead.length, 'staging processes ' + (upPids().length ? 'running' : 'not started'), 'one of them stopped: ll doctor --fix cleans up, then ll up')
  const cd = S.cooldownLeft(); if (cd) add(true, `server per-minute limit active for ${Math.ceil(cd / 1000)}s more (hosted runs wait by themselves)`)
  if (fix) {
    if (S.clearStaleLock()) fixed++
    if (dead.length) { down(true); fixed++ }
    if (gs.some(x => x.state === 'missing') && !gs.some(x => x.state === 'differs')) { if (await guardInstall()) fixed++ }
    for (const root of [SITE, BRIDGE]) if (root && !hooksOn(root) && fs.existsSync(path.join(root, '.githooks', 'pre-push'))) { spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root }); fixed++ }
    if (S.getJournal()) { try { const db = await hosted.connect(); try { await hosted.lockdownRestore(db, SITE); fixed++; say('Staging was put back to its state before the interrupted lockdown rehearsal.') } finally { await db.end() } } catch (e) { say('Could NOT put staging back: ' + secrets.scrub(e.message).slice(0, 200)) } }
    if (fixed) return doctor(false)
  }
  const bad = out.filter(o => !o.ok)
  for (const o of out) if (!o.ok || process.argv.includes('--all')) say(`${o.ok ? 'ok   ' : 'FIX  '} ${o.what}${o.ok ? '' : '\n       -> ' + o.how}`)
  say(bad.length ? `${bad.length} thing(s) to fix above${fix ? '' : ' (ll doctor --fix repairs what it safely can)'}.` : `Everything is in order (${out.length} checks).`)
  return bad.length ? 1 : 0
}

// ---------- status (for a new session: read this first) ----------
async function status() {
  const st = S.getState(), a = autonomy(), miss = secrets.missing(), lk = S.lockInfo(), j = S.getJournal()
  say(`branches: site ${SITE ? git(SITE, ['rev-parse', '--abbrev-ref', 'HEAD']) + '@' + git(SITE, ['rev-parse', '--short', 'HEAD']) : 'NOT FOUND'}, Bridge ${git(BRIDGE, ['rev-parse', '--abbrev-ref', 'HEAD'])}@${git(BRIDGE, ['rev-parse', '--short', 'HEAD'])}`)
  say(`setup: ${Object.keys(st.steps || {}).join(', ') || 'not started'}${miss.length ? ' | missing credentials: ' + miss.join(', ') : ' | credentials stored'}`)
  say(`autonomy: ${a.level}${a.why ? ' (' + a.why + ')' : ''}`)
  for (const l of locks()) say('locks: ' + l)
  say(`staging: ${upPids().length ? 'running' : 'stopped'}${st.stagingRef ? ', project ' + st.stagingRef.slice(0, 6) + '..' : ''}${lk && lk.alive ? ' | run in progress: ' + lk.what : ''}${j ? ' | A LOCKDOWN REHEARSAL NEEDS UNDOING: ll doctor --fix' : ''}`)
  say(`last report: ${st.lastReport ? (st.lastReport.ok ? 'PASS ' : 'FAIL ') + st.lastReport.mode + ' ' + st.lastReport.at.slice(0, 16) + ' ' + path.basename(st.lastReport.file) : 'none yet'}`)
  say(`nightly: ${st.nightly ? 'on' : 'off'} | next: read QA/PROGRESS.md in the site folder`)
  return 0
}

// ---------- setup: guided, repeatable, picks up where it stopped ----------
async function setup() {
  const todo = []
  say('LiveLobbi developer setup. Safe to run again at any time: it only does what is still missing.\n')
  // 1. this computer
  if (!nodeOk()) todo.push('Node.js 22 is needed (this is ' + process.versions.node + ').')
  if (!SITE) { say('Stopped: the website folder was not found next to the Bridge folder.'); return 1 }
  S.setState({ site: SITE, bridge: BRIDGE }); S.stepDone('folders')
  // 2. guards first: nothing else runs before the locks are in place
  if (await guardInstall() && guardState().every(x => x.state === 'ok') && hooksOn(BRIDGE) && hooksOn(SITE)) { S.stepDone('guards'); say('1. Guards installed (command guard, commit and push checks, rules file).') } else { S.stepClear('guards'); todo.push('Guard files need the founder: ll guard install') }
  // 3. credentials: only what is missing, typed hidden, checked, production refused
  let miss = Object.keys(secrets.SECRETS).filter(n => !secrets.valid(n, secrets.get(n)))
  if (miss.filter(n => secrets.SECRETS[n].need).length && !TTY) todo.push('Credentials still to type in (run  ll setup  in Terminal): ' + miss.filter(n => secrets.SECRETS[n].need).join(', '))
  if (TTY && miss.length) {
    say('2. Credentials. Typing is hidden. Press Enter on an optional one to skip it. Nothing is shown, logged or saved in a file.')
    for (const n of miss) for (let tries = 0; tries < 3; tries++) {
      const v = await ask(`   ${secrets.SECRETS[n].ask}: `, true); if (!v) { if (secrets.SECRETS[n].need) say('   (skipped: setup will ask again next time)'); break }
      try { secrets.set(n, v); say('   stored.'); break } catch (e) { say('   ' + e.message + '. Try again.') }
    }
  }
  miss = secrets.missing()
  if (!miss.length) { S.stepDone('credentials'); S.setState({ stagingRef: secrets.refOf(secrets.get('STAGING_URL')) }); say('2. Credentials stored in the Keychain.') } else S.stepClear('credentials')
  // 3b. the database certificate (the trust anchor is the file the founder downloads from his own Supabase dashboard)
  if (!hosted.loadCA()) {
    if (TTY) {
      say('   Database certificate: Supabase dashboard > your staging project > Database > Settings > SSL Configuration > Download certificate.')
      const f = await ask('   Drag the downloaded file into this window and press Enter (Enter alone skips): ')
      if (f) { try { const pem = fs.readFileSync(path.resolve(f.replace(/^['"]|['"]$/g, '').replace(/\\ /g, ' ').replace(/^~/, os.homedir())), 'utf8'), r = hosted.checkCA(pem); if (!r.ok) say('   ' + r.why); else { fs.mkdirSync(LL_HOME(), { recursive: true, mode: 0o700 }); fs.writeFileSync(hosted.caFile(), pem, { mode: 0o600 }); say('   certificate stored.') } } catch { say('   that file could not be read.') } }
    }
    if (!hosted.loadCA()) todo.push('Database certificate: download it (Supabase > Database > Settings > SSL Configuration) and run ll setup; until then no staging database connection is made.')
  }
  // 4. proof that staging credentials cannot reach production, then the GitHub locks
  if (!secrets.missing().filter(n => !/^LINK_/.test(n)).length) {
    say('3. Checking that nothing stored here can reach production...'); const ok = await doVerify(false)
    if (ok) S.stepDone('isolation'); else { S.stepClear('isolation'); todo.push('Staging is not proven separate from production (see the FAIL lines above). Nothing hosted will run until it is.') }
  }
  if (!await protect()) todo.push('GitHub protection of main is not enforced in both repositories yet: ll protect')
  if (!await keysSetup()) todo.push('Deploy keys for the work folders are not proven yet: ll keys')
  // 5. staging smoke test
  if (autonomy().level !== 'off' && !secrets.missing().length) {
    try { const db = await hosted.connect(); try { const f = await hosted.securityFacts(db); if (f.fail) todo.push('Staging database: ' + f.fails.join('; ')); else { S.stepDone('staging-db'); say('4. Staging database reached; security facts hold.') } } finally { await db.end() } } catch (e) { todo.push('Staging database not reached: ' + secrets.scrub(e.message).slice(0, 160)) }
  }
  // 6. tools that widen what can be tested (never installed without the founder)
  if (!PG_BIN) todo.push('Optional: PostgreSQL for the local database tests (brew install postgresql@16).')
  if (!CHROME) todo.push('Optional: Google Chrome for the browser tests.')
  say(''); if (todo.length) { say('Still open:'); todo.forEach((t, i) => say(`  ${i + 1}. ${t}`)) } else say('Setup complete.')
  const a = autonomy(); say(`\nAutonomous work: ${a.level}${a.why ? ' (' + a.why + ')' : ''}. Next: ll up, then ll check hosted.`)
  return todo.some(t => !/^Optional/.test(t)) ? 1 : 0
}

// ---------- GitHub locks: protection of main, and keys that cannot change it ----------
const repoDefs = () => [['site', SITE], ['bridge', BRIDGE]].filter(r => r[1])
const slugOf = (k, root) => repoSlug(root) || (S.getState().repos || {})[k] || path.basename(root)
async function readGithub() { const tok = secrets.get('GITHUB_READ_TOKEN'); return Promise.all(repoDefs().map(([k, r]) => verify.github(slugOf(k, r), tok))) }
function locks() {
  const v = S.getState().verified || {}, gh = v.github || [], r = v.remotes, st = S.getState(), out = []
  out.push('GitHub main protection: ' + (gh.length ? gh.map(g => `${g.slug.split('/')[1]} ${g.enforced ? 'ENFORCED' : 'not enforced'}`).join(', ') : 'not read yet (ll protect)'))
  out.push('deploy keys (cannot change settings): ' + (r ? `site ${r.site ? 'proven' : 'NOT proven'}, Bridge ${r.bridge ? 'proven' : 'NOT proven'}` : 'not set up (ll keys)'))
  out.push('database certificate: ' + (st.dbTls || (hosted.loadCA() ? 'stored, not used yet' : 'not stored (ll setup)')))
  return out
}
// Guides the founder through the classic branch protection rule, then re-reads GitHub until it is enforced (or he skips).
async function protect() {
  if (!secrets.get('GITHUB_READ_TOKEN') && TTY) {
    say('   GitHub read-only token (lets ll CHECK the protection; it cannot change anything):\n   GitHub > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token. Repository access: only the two LiveLobbi repositories.\n   Permissions > Repository permissions > Administration: Read-only (nothing else). Expiry: 90 days.')
    const v = await ask('   Paste the token (hidden; Enter skips): ', true); if (v) { try { secrets.set('GITHUB_READ_TOKEN', v); say('   stored.') } catch (e) { say('   ' + e.message) } }
  }
  for (let round = 0; round < 8; round++) {
    const gh = await readGithub(); S.setState({ verified: { ...(S.getState().verified || {}), github: gh } })
    const bad = gh.filter(g => !g.enforced); if (!bad.length) { say('   GitHub enforces protection of main in both repositories.'); S.stepDone('protection'); return true }
    S.stepClear('protection')
    for (const g of bad) { say(`\n   ${g.slug}: ${g.note}.`); if (g.available !== null) say(`   Switch it on (about two minutes): https://github.com/${g.slug}/settings/branches
     1. "Add classic branch protection rule" (not "Add ruleset"). Branch name pattern: main
     2. Tick "Require a pull request before merging". Leave "Require approvals" UNTICKED (every commit is under your account, so you could not approve your own).
     3. Tick "Do not allow bypassing the above settings" (this includes you, the administrator).
     4. Leave "Allow force pushes" and "Allow deletions" UNTICKED. Click Create or Save changes.`) }
    if (!TTY) return false
    if ((await ask('\n   Press Enter to check again, or type s to skip for now: ')).toLowerCase() === 's') return false
  }
  return false
}
// Probes with each deploy key (a dry-run push: nothing is sent): its own repository must accept it, the other must refuse it.
async function remotesCheck(quiet) {
  const rp = S.getState().repos; if (!rp) return null
  const res = { at: new Date().toISOString(), site: false, bridge: false, ok: false, notes: [] }
  for (const [k, root] of repoDefs()) {
    const au = remotes.audit(root, k, rp[k]), rc = remotes.reach(k, rp[k], Object.values(rp), remotes.lsRemote, root); res[k] = au.every(c => c.ok) && rc.proven
    if (!quiet) { say(`${k === 'bridge' ? 'Bridge' : 'Site'} (${rp[k]}):`); for (const c of au) say(`  ${c.ok ? 'ok  ' : 'FAIL'}  ${c.name}${c.detail ? ' (' + c.detail + ')' : ''}`); say(`  ${rc.own === 'ok' ? 'ok  ' : 'FAIL'}  the deploy key can push to its own repository (${rc.own})`); for (const o of rc.others) say(`  ${o.result === 'denied' ? 'ok  ' : 'FAIL'}  the deploy key is refused by ${o.slug} (${o.result})`) }
    if (!rc.proven) res.notes.push(`${k}: ` + (rc.own !== 'ok' ? 'own repository ' + rc.own : rc.others.filter(o => o.result !== 'denied').map(o => o.slug + ' ' + o.result).join(', ')))
  }
  res.ok = res.site && res.bridge; return res
}
async function keysSetup() {
  const rp = S.getState().repos || { site: SITE && repoSlug(SITE), bridge: repoSlug(BRIDGE) }
  if (!rp.site || !rp.bridge) { say('   Could not read the two repository names (git remote get-url origin).'); return false }
  const done = async () => { const r = await remotesCheck(true); S.setState({ verified: { ...(S.getState().verified || {}), remotes: r } }); return r && r.ok }
  if (S.getState().repos && await done()) { S.stepDone('keys'); say('   Work folders use their own deploy keys (proven).'); return true }
  if (S.getState().repos) { say('   The folders are wired, but not everything is proven yet:'); await remotesCheck(false); say('   Send these lines to Claude. (To start over with new keys: ll rotate keys.)'); return false }
  let pub; try { pub = { site: remotes.ensureKey('site'), bridge: remotes.ensureKey('bridge') } } catch (e) { say('   Could not create the keys (ssh-keygen): ' + e.message); return false }
  say(`\n   Deploy keys: each work folder gets a key that works for ONE repository and cannot change its settings, so protection cannot be switched off with what an AI session holds.
   Add each key on GitHub (Settings > Deploy keys > Add deploy key; tick "Allow write access"):
     site   https://github.com/${rp.site}/settings/keys/new   title: autonomous-site
       ${pub.site}
     Bridge https://github.com/${rp.bridge}/settings/keys/new   title: autonomous-bridge
       ${pub.bridge}`)
  if (!TTY) return false
  await ask('\n   Press Enter when both keys are added: ')
  const all = Object.values(rp), pr = repoDefs().map(([k, root]) => [k, remotes.reach(k, rp[k], all, remotes.lsRemote, root)]), bad = []
  for (const [k, r] of pr) { if (r.own !== 'ok') bad.push(`${k} key cannot push to ${rp[k]} (${r.own}): is it pasted on that repository, with "Allow write access" ticked?`); for (const o of r.others.filter(o => o.result === 'REACHABLE')) bad.push(`${k} key REACHES ${o.slug}. Remove it from GitHub and stop.`) }
  if (bad.length) { bad.forEach(b => say('   ' + b)); say('   Nothing was changed. Run  ll keys  again.'); return false }
  for (const [k, root] of repoDefs()) remotes.wire(root, k, rp[k])
  S.setState({ repos: rp }); const ok = await done(); if (ok) S.stepDone('keys'); say(ok ? '   Done: the work folders now push and pull with their own deploy keys.' : '   Wired, but not fully proven. The checks:'); if (!ok) await remotesCheck(false); return ok
}
// ---------- staging database: migrations and test accounts (staging only; one run at a time) ----------
async function withStaging(what, fn) {
  needHosted(); const lk = S.lock(what); if (!lk.ok) { say(`Not run: another run is in progress (${lk.held.what}).`); return 2 }
  let db; try { db = await hosted.connect(); return await fn(db) } catch (e) { say('Stopped: ' + secrets.scrub(e.message).slice(0, 300)); return 1 } finally { if (db) await db.end(); lk.release() }
}
async function migrateCmd(sub) {
  const ref = storedRef()
  if (sub === 'apply') return withStaging('migrate apply', async db => { const r = await migrate.apply(db, SITE, { stagingRef: ref, dryRun: rest.includes('--dry-run'), adopt: rest.includes('--adopt') }); say(secrets.scrub(r.text || JSON.stringify({ applied: r.applied, failed: r.failed })).split('\n').slice(0, 30).join('\n')); return r.ok === false || r.failed ? 1 : 0 })
  if (sub === 'plan' || sub === 'status' || !sub) return withStaging('migrate ' + (sub || 'status'), async db => { const r = sub === 'plan' ? await migrate.plan(db, SITE, { stagingRef: ref }) : await migrate.status(db, SITE, { stagingRef: ref }); say(secrets.scrub(r.text || JSON.stringify(r)).split('\n').slice(0, 30).join('\n')); return r.ok === false ? 1 : 0 })
  say('ll migrate plan | apply [--dry-run] [--adopt] | status'); return 1
}
async function accountsCmd(sub) {
  if (sub === 'ensure') return withStaging('accounts ensure', async db => {
    const existing = Object.fromEntries(Object.keys(secrets.SECRETS).filter(n => /^LINK_/.test(n)).map(n => [n, secrets.get(n)]).filter(([, v]) => v))
    const r = await accounts.ensure(db, { existing, rotate: rest.includes('--rotate') }); let stored = 0
    for (const [n, v] of Object.entries(r.links || {})) { if (v && v !== existing[n]) { secrets.set(n, v); stored++ } }
    say(`Test accounts ready: ${(r.issued || []).length} link(s) issued, ${(r.kept || []).length} kept, ${(r.revoked || []).length} revoked; ${stored} stored in the Keychain (never shown).`); return 0 })
  if (sub === 'reset') return withStaging('accounts reset', async db => { const r = await accounts.reset(db); say('Test account data removed (test accounts only): ' + secrets.scrub(JSON.stringify(r)).slice(0, 200)); for (const n of Object.keys(secrets.SECRETS).filter(n => /^LINK_/.test(n))) secrets.remove(n); say('Run  ll accounts ensure  to make them again.'); return 0 })
  if (sub === 'status' || !sub) return withStaging('accounts status', async db => { say(secrets.scrub(JSON.stringify(await accounts.status(db))).slice(0, 400)); return 0 })
  if (sub === 'themes') { const h = accounts.handleArg(rest); return withStaging('accounts themes', async db => { const r = await accounts.themes(db, h, { revoke: rest.includes('--revoke'), check: rest.includes('--check') }); say(r.done ? `Staging account ${r.account}: Premium ${r.premium ? 'ON' : 'OFF'}, theme add-on ${r.addon ? 'ON' : 'OFF'}, ${r.themes} custom theme(s)${r.changed ? ' (changed now)' : ''}. Undo: ll accounts themes ${h} --revoke` : r.why); return r.done ? 0 : 1 }) }
  if (sub === 'founder') { const h = accounts.handleArg(rest); return withStaging('accounts founder', async db => { const r = await accounts.founder(db, h, { revoke: rest.includes('--revoke'), check: rest.includes('--check') }); say(r.done ? `Staging account ${r.account}: team-only tools are ${r.founder ? 'ON' : 'OFF'}${r.changed ? ' (changed now; the Bridge picks it up within a minute)' : ' (no change)'}. Undo: ll accounts founder ${h} --revoke` : r.why); return r.done ? 0 : 1 }) }
  say('ll accounts ensure [--rotate] | reset | status | founder <tiktok-handle> [--check|--revoke]'); return 1
}
// ---------- task queue and handoff (QA/tasks.json in the site repo) ----------
const queue = () => openTasks(SITE, { scrub: t => secrets.scrub(String(t)) }), session = () => process.env.LL_SESSION || ('s-' + os.hostname().split('.')[0] + '-' + process.ppid)
async function tasksCmd(sub, args) {
  if (!SITE) { say('The website folder was not found.'); return 1 }
  const q = queue(), id = args[0], show = t => `${t.id.padEnd(22)} ${t.status.padEnd(7)} ${t.needsFounder ? '[founder] ' : ''}${t.title}`.slice(0, 160)
  switch (sub || 'list') {
    case 'list': { const ts = q.list(); ts.forEach(t => say(show(t))); say(JSON.stringify(q.counts())); return 0 }
    case 'next': { const r = workflow.claimNext(q, session()); say(r.ok ? 'Started: ' + show(r.task) + (r.task.tests && r.task.tests.length ? '\n  tests: ' + r.task.tests.join(', ') : '') : r.reason); return r.ok ? 0 : 1 }
    case 'start': { const r = q.start(id, session()); say(r.ok ? 'Started ' + id : r.reason || 'not started'); return r.ok ? 0 : 1 }
    case 'heartbeat': { q.heartbeat(id, session()); return 0 }
    case 'done': { const t = q.get(id); if (!t) { say('No task ' + id); return 1 }
      const run = workflow.spawnSuites(BRIDGE, { env: { ...process.env, LL_SITE_REPO: SITE, ...(PG_BIN ? { LL_PG_BIN: PG_BIN } : {}), ...(CHROME ? { LL_CHROME: CHROME } : {}) } })
      const r = await workflow.runTask(t, { runSuites: run, commit: git(SITE, ['rev-parse', '--short', 'HEAD']) + '/' + git(BRIDGE, ['rev-parse', '--short', 'HEAD']), queue: q })
      const done = r.status === 'done'; say(done ? `Done: ${id} (tests passed: ${r.suites.map(x => x.name).join(', ')})` : `Not done: ${id}${r.blocked ? ' (now blocked after repeated failures)' : ''}. ${(r.hint && r.hint.text) || 'tests failed'}`); return done ? 0 : 1 }
    case 'fail': { q.fail(id, args.slice(1).join(' ') || 'failed'); return 0 }
    case 'block': { q.block(id, args.slice(1).join(' ') || 'blocked'); return 0 }
    case 'unblock': { q.unblock(id); return 0 }
    case 'add': { const t = q.add({ id, title: args.slice(1).join(' '), workstream: 'dev' }); say('Added ' + (t && t.id || id)); return 0 }
    case 'seed': { const r = q.importSeed(JSON.parse(fs.readFileSync(path.join(LLDIR, 'tasks-seed.json'), 'utf8')).tasks); say('Seeded: ' + JSON.stringify(r)); return 0 }
    case 'after': { const ch = (git(SITE, ['diff', '--name-only', 'HEAD']) + '\n' + git(BRIDGE, ['diff', '--name-only', 'HEAD'])).split('\n').filter(Boolean); const r = workflow.afterImplementation(ch); say('Suites for these changes: ' + (r.suites.join(', ') || 'none (documentation only)')); return 0 }
  }
  say('ll tasks list | next | start <id> | heartbeat <id> | done <id> | fail <id> <why> | block <id> <why> | unblock <id> | add <id> <title> | seed | after'); return 1
}
function handoffCmd() {
  const r = handoffMod.handoff(SITE, { tasks: queue().list(), state: { autonomy: autonomy().level, locks: locks() }, bridgeCommit: git(BRIDGE, ['rev-parse', '--short', 'HEAD']) })
  say('Handoff written: QA/PROGRESS.md (auto section) and QA/reports/STATUS.json' + (r && r.progress && r.progress.lines ? ` (${r.progress.lines} lines)` : '')); return 0
}

// ---------- OBS and diagnostics (read-only: nothing here changes OBS) ----------
const obsUrl = () => process.env.LL_OBS_URL || S.getState().obsUrl || 'ws://127.0.0.1:4455'
async function obsLive() {   // a reason not to run heavy work, or '' (OBS not running or not reachable counts as not live)
  if (process.env.LL_TEST === '1' && process.env.LL_FAKE_OBS) { const f = JSON.parse(process.env.LL_FAKE_OBS); return f.streaming ? 'OBS is streaming' : f.recording ? 'OBS is recording' : '' }
  const s = await obs.obsStatus({ url: obsUrl(), password: secrets.get('OBS_PASSWORD') || undefined, timeoutMs: 2000 })
  return s.configured && s.streaming ? 'OBS is streaming' : s.configured && s.recording ? 'OBS is recording' : ''
}
async function obsCmd(sub) {
  if (sub === 'url') { if (!rest[1] || !/^wss?:\/\/[\w.-]+(:\d+)?\/?$/.test(rest[1])) { say('ll obs url ws://127.0.0.1:4455'); return 1 } S.setState({ obsUrl: rest[1] }); say('OBS address saved.'); return 0 }
  const s = await obs.obsStatus({ url: obsUrl(), password: secrets.get('OBS_PASSWORD') || undefined, guard: sub === 'guard' })
  if (!s.ok && s.error) { say('OBS: ' + secrets.scrub(s.error)); return 1 }
  say(secrets.scrub(diagMod.format({ bridge: { kind: 'none', note: 'not checked' }, obs: { ...s, ok: true }, relay: { checked: false, note: 'not checked' }, logs: { files: 0, recent: [] } }).split('\n')[1]))
  if (s.overlays) say('LiveLobbi sources in OBS: ' + (s.overlays.length ? s.overlays.map(o => o.name || o).join(', ') : 'none found'))
  if (s.guard) say('Safe to run heavy tests now: ' + (s.guard.safe ? 'yes' : 'no (' + (s.guard.reasons || []).join('; ') + ')'))
  return 0
}
async function diagCmd() {
  const s = await diagMod.diagnose({ obs: { url: obsUrl(), password: secrets.get('OBS_PASSWORD') || undefined }, relayUrl: secrets.get('STAGING_URL') ? secrets.get('STAGING_URL') + '/realtime/v1/' : undefined, logDir: path.join(LL_HOME(), 'logs'), secrets: secrets.allValues() })
  say(secrets.scrub(diagMod.format(s))); return 0
}

// ---------- pull requests: the founder opens and merges them; ll prints the link ----------
async function prLinks() {
  for (const [k, root] of repoDefs()) {
    const slug = (S.getState().repos || {})[k] || repoSlug(root), br = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (!slug || !br || /^(main|master)$/.test(br)) { say(`${k}: not on a review branch`); continue }
    git(root, ['fetch', 'origin', '--quiet']); const ahead = git(root, ['rev-list', '--count', `origin/main..origin/${br}`]), unpushed = git(root, ['rev-list', '--count', `origin/${br}..HEAD`])
    say(`${k === 'bridge' ? 'Bridge' : 'site'}: ${ahead || '?'} commit(s) on ${br} not in main${+unpushed ? `, ${unpushed} not pushed yet` : ''}\n  open, read, then merge yourself: https://github.com/${slug}/compare/main...${encodeURIComponent(br)}?expand=1`)
  }
  const lr = S.getState().lastReport; say(`last report: ${lr ? (lr.ok ? 'PASS ' : 'FAIL ') + lr.mode + ' ' + path.basename(lr.file) : 'none'}. Merging is yours; nothing here merges or deploys.`); return 0
}
// ---------- credential rotation (founder at the keyboard) ----------
const ROTATE = {
  SUPABASE_TOKEN: 'Supabase > Account > Access Tokens: create a new token scoped to the STAGING project only, then revoke the old one there.',
  STAGING_DB_URL: 'Supabase staging > Database > Settings > Reset database password, then copy the Session pooler string with the new password.',
  STAGING_KEY: 'Supabase staging > Settings > API Keys: create a new publishable key, update the staging site config if it uses it, then disable the old key.',
  GITHUB_READ_TOKEN: 'GitHub > Settings > Developer settings > Fine-grained tokens: generate a new READ-ONLY token (Administration: Read-only, the two repositories), then delete the old one.',
  GOOGLE_TTS_KEY: 'Google Cloud console > APIs and services > Credentials: create a new key restricted to Text-to-Speech, then delete the old one.',
  LINK_VIEW: 'Test account A dashboard: regenerate the overlay link (the old one stops working).', LINK_CONTROL: 'Test account A dashboard: regenerate the control link.', LINK_HOST: 'Test account A dashboard: regenerate the game host link.', LINK_OTHER: 'Test account B dashboard: regenerate the control link.',
}
async function rotate(name) {
  if (name === 'keys') {
    if (!TTY) { say('Rotating deploy keys needs the founder at the keyboard: ll rotate keys'); return 1 }
    if ((await ask('This makes new deploy keys; you add them on GitHub and delete the old ones. Type  rotate : ')) !== 'rotate') return 1
    for (const k of ['site', 'bridge']) remotes.retireKey(k)
    S.setState({ verified: { ...(S.getState().verified || {}), remotes: null } }); S.stepClear('keys')
    say('Old keys moved aside. On GitHub delete the deploy keys titled autonomous-site and autonomous-bridge, then:'); return (await keysSetup()) ? 0 : 1
  }
  if (!ROTATE[name]) { say('ll rotate <name>: ' + Object.keys(ROTATE).join(', ') + ', keys'); return 1 }
  say('1. ' + ROTATE[name])
  if (!TTY) { say('2. Then run  ll rotate ' + name + '  in Terminal to type the new value.'); return 1 }
  const v = await ask(`2. New value for ${name} (hidden; Enter cancels and keeps the old one): `, true); if (!v) { say('Kept the old value.'); return 1 }
  try { secrets.set(name, v) } catch (e) { say(e.message); return 1 }
  say('Stored. Checking again...'); S.setState({ verified: { ...(S.getState().verified || {}), isolation: null } }); const ok = await doVerify(false)
  say(ok ? 'Done. Remember to revoke the OLD value where step 1 says, if you have not.' : 'The new value did not pass the checks above. Nothing hosted runs until it does.'); return ok ? 0 : 1
}


// ---------- point at a NEW staging project (founder at the keyboard; values typed hidden, never shown or logged) ----------
async function newStaging() {
  if (!TTY) { say('This needs you at the keyboard: run  ll newstaging  in Terminal.'); return 1 }
  say('New staging project: type the four values for the NEW project, in this order. Enter on any line cancels with nothing changed.')
  const names = ['STAGING_URL', 'STAGING_KEY', 'STAGING_DB_URL', 'SUPABASE_TOKEN'], vals = {}
  for (const n of names) {
    const v = await ask(`${n} (${secrets.SECRETS[n].ask}): `, n !== 'STAGING_URL'); if (!v) { say('Cancelled. Nothing changed.'); return 1 }
    if (!secrets.SECRETS[n].ok(v)) { say(`That does not look like a valid ${n} (or it is production's). Nothing changed.`); return 1 }
    vals[n] = v
  }
  const ref = secrets.refOf(vals.STAGING_URL)
  if (!vals.STAGING_DB_URL.includes(ref)) { say('The database connection string does not name this project. Nothing changed.'); return 1 }
  for (const n of names) { try { secrets.set(n, vals[n]) } catch (e) { say(e.message); return 1 } }
  S.setState({ stagingRef: ref, verified: { ...(S.getState().verified || {}), isolation: null } })
  say('Stored in the Keychain (never shown). Checking again...'); const ok = await doVerify(false)
  say(ok ? 'Done. Next: ll up, then ll migrate apply, then ll check hosted.' : 'The new values did not pass the checks above. Nothing hosted runs until they do.'); return ok ? 0 : 1
}

// ---------- nightly (off unless the founder switches it on) ----------
async function nightly(arg) {
  const label = 'com.livelobbi.dev.nightly', plist = path.join(os.homedir(), 'Library', 'LaunchAgents', label + '.plist')
  if (arg === 'status' || !arg) { say('Nightly run: ' + (S.getState().nightly ? 'on (04:30, only when the Mac is already awake, on power, idle, with no streaming app or real Bridge open)' : 'off')); return 0 }
  if (process.platform !== 'darwin') { say('Nightly runs are set up on the Mac only.'); return 1 }
  if (arg === 'off') { spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { stdio: 'ignore' }); try { fs.unlinkSync(plist) } catch {} S.setState({ nightly: false }); say('Nightly run switched off.'); return 0 }
  if (arg === 'on') {
    if ((await ask('Switch on a nightly test run at 04:30? It never wakes the Mac, never runs during a stream, on battery or when busy. Type  yes : ')) !== 'yes') { say(TTY ? 'Left off.' : 'Left off: switching it on is the founder\'s, at the keyboard.'); return 1 }
    // StartCalendarInterval does not wake a sleeping Mac. Low priority, background I/O.
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${label}</string>\n<key>ProgramArguments</key><array><string>${process.execPath}</string><string>${path.join(BRIDGE, 'scripts', 'll.mjs')}</string><string>check</string><string>full</string><string>--nightly</string></array>\n<key>WorkingDirectory</key><string>${BRIDGE}</string>\n<key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>30</integer></dict>\n<key>ProcessType</key><string>Background</string><key>LowPriorityIO</key><true/><key>Nice</key><integer>15</integer>\n<key>StandardOutPath</key><string>${S.logFile('nightly.out')}</string><key>StandardErrorPath</key><string>${S.logFile('nightly.out')}</string>\n</dict></plist>\n`
    fs.mkdirSync(path.dirname(plist), { recursive: true }); fs.writeFileSync(plist, xml); spawnSync('launchctl', ['bootstrap', `gui/${process.getuid()}`, plist], { stdio: 'ignore' }); S.setState({ nightly: true }); say('Nightly run switched on. ll nightly off  switches it off.'); return 0
  }
  say('ll nightly on | off | status'); return 1
}

const HELP = `ll <word>   LiveLobbi developer workflow. Staging only; production is out of reach by design.
  setup              one guided setup; run it again any time, it continues where it stopped
  status             ten lines: where things stand (a new session reads this first)
  doctor [--fix]     what is wrong on this Mac and how to fix it; --fix repairs what it safely can (also: recover)
  verify             prove staging credentials cannot reach production; read GitHub's protection of main
  newstaging         point at a NEW staging project: type its address, key, connection string and token (hidden), then verify
  up | down          start or stop the staging site and staging Bridge
  update             pull both review branches and install
  check quick|local|hosted|full|suite <name>   run tests and write a report (default quick)
  nightly on|off|status   optional nightly run (off by default)
  migrate plan|apply|status   staging SQL in order, with a record table; changed files refused
  accounts ensure|reset|status   staging test accounts and their links (stored in the Keychain)
  tasks list|next|done <id>|...  the shared task queue (QA/tasks.json); done runs the task's tests first
  handoff            rewrite the auto section of QA/PROGRESS.md and QA/reports/STATUS.json
  obs status|guard|url <ws://...>   read-only OBS check (streaming, recording, sources); tests never run while OBS is live
  diag               one screen: Bridge, OBS, relay reachability, recent errors (no secrets)
  pr                 the pull request links for both review branches (you open, read and merge)
  rotate <name>|keys replace one credential or the deploy keys, then re-verify
  protect            guide GitHub protection of main in both repositories, then check it is enforced
  keys               give each work folder a deploy key that cannot change repository settings, and prove it
  guard install      the founder accepts changed guard files
  report             path of the latest report`
const [cmd, ...rest] = process.argv.slice(2)
const run = { help: async () => (say(HELP), 0), setup, status, doctor: () => doctor(rest.includes('--fix')), recover: () => doctor(true), verify: async () => (await doVerify(false)) ? 0 : 1,
  up, down: async () => (down(), 0), update: async () => update(), check: () => check(rest), nightly: () => nightly(rest[0]),
  guard: async () => rest[0] === 'install' ? ((await guardInstall()) ? (say('Guards installed.'), 0) : 1) : (guardState().forEach(x => say(`${x.state.padEnd(8)} ${x.f}`)), 0),
  newstaging: newStaging, pr: prLinks, obs: () => obsCmd(rest[0] || 'status'), diag: diagCmd, migrate: () => migrateCmd(rest[0]), accounts: () => accountsCmd(rest[0]), tasks: () => tasksCmd(rest[0], rest.slice(1)), handoff: async () => handoffCmd(), rotate: () => rotate(rest[0]),
  protect: async () => ((await protect()) ? 0 : 1), keys: async () => ((await keysSetup()) ? 0 : 1),
  report: async () => (say((S.getState().lastReport || {}).file || 'no report yet'), 0) }[cmd || 'help']
if (!run) { say(HELP); process.exit(1) }
if (cmd !== 'doctor' && cmd !== 'recover' && cmd !== 'status' && cmd !== 'help' && S.getJournal() && !(S.lockInfo() || {}).alive) say('Note: an interrupted lockdown rehearsal left staging changed. Run  ll doctor --fix  to put it back.')
process.exit(await run() || 0)
