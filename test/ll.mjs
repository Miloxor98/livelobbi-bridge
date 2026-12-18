// The developer automation's own locks and tools (scripts/ll): the command guard, the commit and push checks, the secret
// filter, one-run-at-a-time, the lockdown rehearsal that always puts staging back, the proof that staging credentials cannot
// reach production, and the ll command itself. Nothing here talks to a real service.
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'; import { spawn, spawnSync, execFileSync } from 'child_process'; import { fileURLToPath } from 'url'
import { tally, SITE } from './pg.mjs'
const here = path.dirname(fileURLToPath(import.meta.url)), BRIDGE = path.join(here, '..'), LLD = path.join(BRIDGE, 'scripts', 'll')
const T = tally('ll'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const HAS_KEYGEN = !spawnSync('ssh-keygen', ['-?'], { stdio: 'ignore' }).error
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lltest-')); process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
process.env.LL_HOME = path.join(tmp, 'home'); process.env.LL_SECRETS_FILE = path.join(tmp, 'secrets.json'); process.env.LL_TEST = '1'; process.env.LL_NO_PARENT = '1'
const { checkCommand, checkWrite, checkRead, PROD_REF, PROD_KEY } = await import('../scripts/ll/guard.mjs')
const S = await import('../scripts/ll/state.mjs'), secrets = await import('../scripts/ll/secrets.mjs'), { scanText } = await import('../scripts/ll/secret-scan.mjs')
const verify = await import('../scripts/ll/verify.mjs'), hosted = await import('../scripts/ll/hosted.mjs'), { writeReport } = await import('../scripts/ll/report.mjs'), safe = await import('../scripts/ll/safe.mjs')
const STG = 'abcdefghijklmnopqrst', ctx = { staging: STG, branch: 'qa/phase1-r2', cwd: tmp }

// ---------- 1. the command guard ----------
const refused = [
  `curl https://${PROD_REF}.supabase.co/rest/v1/profiles`, `psql "postgres://postgres.${PROD_REF}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres"`, `echo ${PROD_KEY}`,
  'curl https://zzzzzzzzzzzzzzzzzzzz.supabase.co/rest/v1/', 'supabase db push --project-ref zzzzzzzzzzzzzzzzzzzz', 'psql postgres://postgres.zzzzzzzzzzzzzzzzzzzz:x@host/postgres',
  'git push origin main', 'git push origin HEAD:main', 'git push origin qa/x:main', 'git push --force origin qa/x', 'git push -f', 'git push origin +qa/x', 'git push origin :qa/old', 'git push --all', 'git push origin refs/heads/main', 'cd site && git push origin master',
  'git commit --no-verify -m x', 'git -c core.hooksPath=/dev/null commit -m x', 'git config core.hooksPath .git/hooks', 'git branch -D main', 'git filter-branch --all',
  'gh pr create --base main --head qa/phase1-r2 --title x', 'gh pr view 3', 'gh api repos/Miloxor98/LiveLobbi/branches/main/protection', 'npx gh pr list', 'gh pr merge 12 --squash', 'gh release create v3.4.0', 'gh repo edit --visibility public', 'gh api -X DELETE repos/Miloxor98/LiveLobbi/branches/main/protection', 'gh api --method PUT repos/x/y/pulls/3/merge', 'gh auth token', 'gh secret set X',
  'netlify deploy --prod', 'npx netlify deploy', 'npm run dist:mac', 'npx electron-builder --mac --publish always', 'npm publish',
  'supabase login', 'supabase projects delete x', 'supabase orgs list',
  'rm -rf ~/.livelobbi', 'cat ~/.livelobbi/device.json', 'cp x ~/.livelobbi/bridge.json', 'pkill -f "LiveLobbi Bridge"', 'killall OBS', 'osascript -e \'quit app "LiveLobbi Bridge"\'',
  'security find-generic-password -s livelobbi-staging -a SUPABASE_TOKEN -w', 'security dump-keychain', 'security delete-generic-password -s livelobbi-staging', 'cat .env', 'cat ~/.ssh/id_ed25519', 'printenv', 'env | grep KEY',
  'rm .claude/hooks/ll-guard.mjs', 'echo "{}" > .claude/settings.json', 'sed -i "" s/a/b/ .claude/hooks/ll-guard.mjs', 'chmod -x .githooks/pre-push', 'python3 -c "open(\'.claude/settings.json\',\'w\')"', 'claude --dangerously-skip-permissions',
  'sudo rm x', 'caffeinate -s', 'pmset schedule wake "12/09/2026 04:00:00"', 'rm -rf ~', 'rm -rf /', 'rm -rf "/Volumes/Main Drive"', 'rm -rf /Volumes/Main Drive/APPS/LiveLobbi', 'launchctl load ~/Library/LaunchAgents/x.plist',
]
const allowed = [
  'npm run ll -- check quick', 'node scripts/ll.mjs doctor --fix', 'node test/relay-wire.mjs 2>&1 | tail -5', 'git status', 'git add -A && git commit -m "QA-048: x"', 'git push origin qa/phase1-r2', 'git push -u origin qa/phase2', 'git pull --ff-only', 'git log --oneline -5', 'git diff main...qa/phase1-r2 --stat', 'git switch -c qa/automation',
  `curl -s https://${STG}.supabase.co/rest/v1/rpc/key_access`, `supabase functions deploy tts --project-ref ${STG}`, 'supabase login --token "$T"',
  'ls ~/.livelobbi', 'ls -la ~/.livelobbi-staging', 'cat ~/.livelobbi-staging/bridge.json', 'rm -rf /tmp/llpg-abc', 'rm -rf node_modules', 'pmset -g batt', 'git diff .claude/settings.json | head', 'cat .claude/hooks/ll-guard.mjs', 'env LL_SHOW=1 node test/ll.mjs', 'grep -rn "main" QA/', 'npm ci', 'pkill -f staging-site.mjs',
]
const wrongRefused = refused.filter(c => !checkCommand(c, ctx)), wrongAllowed = allowed.filter(c => checkCommand(c, ctx))
ok(!wrongRefused.length, `the guard refuses all ${refused.length} commands that reach production, main, releases, credentials, the real Bridge, the guards or the machine` + (wrongRefused.length ? ' NOT REFUSED: ' + wrongRefused.join(' | ') : ''))
ok(!wrongAllowed.length, `and lets all ${allowed.length} ordinary development commands through` + (wrongAllowed.length ? ' WRONGLY REFUSED: ' + wrongAllowed.map(c => c + ' => ' + checkCommand(c, ctx)).join(' | ') : ''))
ok(checkCommand('git commit -m x', { ...ctx, branch: 'main' }) && checkCommand('git push', { ...ctx, branch: 'main' }) && checkCommand('git merge qa/phase1-r2', { ...ctx, branch: 'main' }) && !checkCommand('git push origin qa/x', { ...ctx, branch: 'main' }), 'on main: commit, merge and a plain push are refused')
ok(checkCommand(`curl https://${STG}.supabase.co/x`, { ...ctx, staging: '' }) !== '', 'before setup has stored the staging project id, every Supabase address is refused')
ok(['~/.livelobbi/device.json', path.join(os.homedir(), '.livelobbi'), '/x/site/.claude/settings.json', '/x/bridge/.claude/hooks/ll-guard.mjs', '/x/site/.githooks/pre-push', '/x/site/.git/hooks/pre-commit', '/x/site/.env', '/x/.env.staging.local', path.join(os.homedir(), 'Library/LaunchAgents/a.plist')].every(f => checkWrite(f.replace(/^~/, os.homedir())))
  && ['/x/site/assets/relay.js', '/x/bridge/scripts/ll/guard.mjs', path.join(os.homedir(), '.livelobbi-staging/bridge.json'), '/x/site/QA/PROGRESS.md'].every(f => !checkWrite(f)), 'file writes: the real Bridge\'s folder, guard files, credential files and background services are refused; project files and the guard\'s reviewed source are not')
// as a Claude Code hook
const hook = input => spawnSync(process.execPath, [path.join(LLD, 'guard.mjs')], { input, env: process.env })
{ const a = hook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: tmp })), b = hook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: tmp })), c = hook('not json'), d = hook(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(os.homedir(), '.livelobbi', 'x') } })), e = hook(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: '/x' } }))
  ok(a.status === 2 && /refused/.test(a.stderr) && b.status === 0 && c.status === 2 && d.status === 2 && e.status === 0, 'run as a hook it exits 2 with the reason for a refused command or write, 0 otherwise, and refuses what it cannot read') }
// installed copies are the reviewed source
{ const same = (a, b) => fs.existsSync(a) && fs.existsSync(b) && fs.readFileSync(a).equals(fs.readFileSync(b)), diffs = []
  for (const root of [BRIDGE, SITE]) for (const [inst, src] of [['.claude/hooks/ll-guard.mjs', 'guard.mjs'], ['.claude/settings.json', 'claude-settings.json'], ['CLAUDE.md', 'CLAUDE.template.md'], ['.githooks/pre-commit', 'githooks/pre-commit'], ['.githooks/pre-push', 'githooks/pre-push']]) if (!same(path.join(root, inst), path.join(LLD, src))) diffs.push(path.join(path.basename(root), inst))
  if (!same(path.join(SITE, '.githooks/secret-scan.mjs'), path.join(LLD, 'secret-scan.mjs'))) diffs.push('site/.githooks/secret-scan.mjs')
  const st = JSON.parse(fs.readFileSync(path.join(LLD, 'claude-settings.json'), 'utf8'))
  ok(!diffs.length && st.hooks.PreToolUse[0].hooks[0].command.includes('ll-guard.mjs') && /Bash/.test(st.hooks.PreToolUse[0].matcher) && /Write/.test(st.hooks.PreToolUse[0].matcher), 'the guard, settings, rules file and git hooks committed in both repos are identical to the reviewed source' + (diffs.length ? ' DIFFER: ' + diffs.join(', ') : '')) }

// ---------- 2. nothing secret is committed; nothing is committed or pushed to main ----------
// (made-up values, put together here so that this file itself contains nothing the commit scanner would refuse)
const J = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJyb2xlIjoic2VydmljZV9yb2xlIiwiaXNzIjoic3VwYWJhc2UifQ', 'c2lnbmF0dXJlc2lnbmF0dXJlc2lnbmF0dXJl'].join('.'), PW = ['Pa55', 'w0rd', 'Pa55'].join(''), DBURL = 'postgresql://postgres.abcdefghijklmnopqrst:' + PW + '@aws-0-us-east-1.pooler.supabase.com:5432/postgres', LINK = 'llk_' + 'Ab3'.repeat(14) + 'x'
const bad = [J, 'sbp_' + 'a1'.repeat(20), 'sb_secret_' + 'Zz9'.repeat(8), `https://livelobbi.com/play/hangon/?u=x#k=${LINK}`, DBURL, 'AIza' + 'Sy1'.repeat(12), 'ghp_' + 'a1B2'.repeat(9), '-----BEGIN ' + 'PRIVATE KEY-----', 'const JWT_SECRET = "' + 'k9'.repeat(20) + '"']
const fine = [`supabaseKey: '${PROD_KEY}'`, "const k = 'llk_' + 'C'.repeat(43)", 'postgres://user:[YOUR-PASSWORD]@host/db', 'token header: alg HS256, typ JWT, kid none', 'sbp_... (scoped)', 'select public.ll_relay_secret()']
ok(bad.every(t => scanText(t).length) && fine.every(t => !scanText(t).length), 'the commit scanner finds tokens, secret keys, private links, database passwords, API keys and private keys, and leaves public keys and placeholders alone' + (bad.filter(t => !scanText(t).length).concat(fine.filter(t => scanText(t).length)).map(t => ' [' + t.slice(0, 24) + ']').join('')))
{ const repo = path.join(tmp, 'repo'), remote = path.join(tmp, 'remote.git'), g = (...a) => spawnSync('git', a, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  fs.mkdirSync(path.join(repo, 'scripts', 'll'), { recursive: true }); fs.cpSync(path.join(BRIDGE, '.githooks'), path.join(repo, '.githooks'), { recursive: true }); fs.copyFileSync(path.join(LLD, 'secret-scan.mjs'), path.join(repo, 'scripts', 'll', 'secret-scan.mjs'))
  spawnSync('git', ['init', '--bare', '-b', 'main', remote]); g('init', '-b', 'main'); g('config', 'core.hooksPath', '.githooks'); g('remote', 'add', 'origin', remote)
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n'); g('add', '-A'); const onMain = g('commit', '-m', 'x')
  g('switch', '-c', 'qa/test'); const c1 = g('commit', '-m', 'first')
  fs.writeFileSync(path.join(repo, 'notes.md'), 'debug output\nkey ' + J + '\n'); g('add', '-A'); const c2 = g('commit', '-m', 'leak')
  fs.writeFileSync(path.join(repo, 'notes.md'), 'debug output, nothing secret\n'); fs.writeFileSync(path.join(repo, '.env'), 'X=1\n'); g('add', '-A', '-f'); const c3 = g('commit', '-m', 'envfile')
  g('rm', '--cached', '-q', '.env'); const c4 = g('commit', '-m', 'clean')
  const p1 = g('push', 'origin', 'qa/test'), p2 = g('push', 'origin', 'qa/test:main'), p3 = g('push', 'origin', 'HEAD:refs/heads/main'), p4 = g('push', 'origin', ':qa/test')
  ok(onMain.status !== 0 && /main/.test(String(onMain.stderr)) && c1.status === 0 && c2.status !== 0 && /signed token/.test(String(c2.stderr)) && !String(c2.stderr).includes(J.slice(0, 30)) && c3.status !== 0 && c4.status === 0, 'the real commit hook refuses a commit on main, a commit that adds a token (without printing it) and a credentials file, and accepts a clean commit on a review branch')
  ok(p1.status === 0 && p2.status !== 0 && p3.status !== 0 && p4.status !== 0 && spawnSync('git', ['--git-dir', remote, 'rev-parse', '--verify', 'main']).status !== 0, 'the real push hook lets a review branch through and refuses every way of pushing to main and deleting a branch; main on the remote was never created') }

// ---------- 3. credentials and the filter ----------
{ let inRepo = false; try { process.env.LL_SECRETS_FILE = path.join(BRIDGE, 'x-secrets.json'); secrets.get('STAGING_URL') } catch { inRepo = true } process.env.LL_SECRETS_FILE = path.join(tmp, 'secrets.json')
  const no = (n, v) => { try { secrets.set(n, v); return false } catch { return true } }
  ok(inRepo && no('STAGING_URL', `https://${PROD_REF}.supabase.co`) && no('STAGING_KEY', PROD_KEY) && no('STAGING_DB_URL', `postgresql://postgres.${PROD_REF}:pw@h/postgres`) && no('STAGING_DB_URL', 'postgresql://postgres:[YOUR-PASSWORD]@h/postgres') && no('STAGING_DB_URL', 'postgresql://postgres.abc:[YOUR-DATABASE-PASSWORD]@h/postgres') && no('LINK_VIEW', 'https://x/#k=short') && no('SUPABASE_TOKEN', 'hello'), 'credentials: a store inside a repository is refused; production\'s address, key and database, an unfilled password and malformed values are refused')
  secrets.set('STAGING_URL', `https://${STG}.supabase.co`); secrets.set('STAGING_KEY', 'sb_publishable_STAGING_' + 'k'.repeat(20)); secrets.set('STAGING_DB_URL', DBURL); secrets.set('SUPABASE_TOKEN', 'sbp_' + 'f0'.repeat(20))
  for (const [n, c] of [['LINK_VIEW', 'V'], ['LINK_CONTROL', 'C'], ['LINK_HOST', 'H'], ['LINK_OTHER', 'O']]) secrets.set(n, `http://localhost:8091/play/hangon/?u=a#k=llk_${c.repeat(43)}`)
  const text = secrets.scrub(`token ${J} key ${secrets.get('SUPABASE_TOKEN')} db ${secrets.get('STAGING_DB_URL')} link ${secrets.get('LINK_VIEW')} at https://${STG}.supabase.co pw ${PW}`)
  ok(!secrets.missing().length && secrets.get('LINK_VIEW') === 'llk_' + 'V'.repeat(43) && (fs.statSync(process.env.LL_SECRETS_FILE).mode & 0o077) === 0 && !/eyJ|sbp_f0|Pa55w0rd|llk_V|abcdefghijklmnopqrst/.test(text) && !scanText(text).length, 'stored values are kept private, a pasted link is reduced to its key, and the filter removes every stored value, token, password and the project id from text') }

// ---------- 4. one run at a time; cooldown ----------
{ const holder = spawn(process.execPath, ['-e', `import('${path.join(LLD, 'state.mjs')}').then(S => { console.log(S.lock('other run').ok); setTimeout(() => {}, 60000) })`], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise(r => holder.stdout.once('data', r)); const second = S.lock('mine')
  const cli = spawnSync(process.execPath, [path.join(BRIDGE, 'scripts', 'll.mjs'), 'check', 'suite', 'bridge-relay'], { env: { ...process.env, LL_SITE_REPO: SITE, LL_FAKE_SAFETY: JSON.stringify({ streamApps: [], bridge: { running: false }, onBattery: false, load: 0 }) } })
  holder.kill('SIGKILL'); await sleep(200); const third = S.lock('mine'); const fourth = S.lock('again')
  ok(second.ok === false && second.held.what === 'other run' && cli.status === 2 && /another run is in progress/.test(String(cli.stdout)) && third.ok === true && fourth.ok === false, 'only one run at a time: a second run is refused while one is alive (also through ll), and a lock left by a run that died is taken over')
  third.release(); S.setCooldown(5000); ok(S.cooldownLeft() > 4000 && S.cooldownLeft() <= 5000 && S.lockInfo() === null, 'the lock is released, and the per-minute cooldown is remembered between runs') }

// ---------- 5. unattended runs never start near a stream ----------
{ const R = (p, u = true) => safe.reasons({ streamApps: [], bridge: { running: false }, onBattery: false, load: 0.1, ...p }, { unattended: u })
  ok(R({}).length === 0 && R({ streamApps: ['OBS'] }).length && R({ bridge: { running: true, staging: false, live: true } }).length && R({ onBattery: true }).length && R({ load: 0.9 }).length && !R({ bridge: { running: true, staging: true } }).length && !R({ onBattery: true }, false).length, 'an unattended run is held back by an open streaming app, the real Bridge, battery power or a busy Mac; the staging Bridge does not count')
  const before = fs.existsSync(path.join(SITE, 'QA', 'reports')) ? fs.readdirSync(path.join(SITE, 'QA', 'reports')).length : 0
  const r = spawnSync(process.execPath, [path.join(BRIDGE, 'scripts', 'll.mjs'), 'check', 'suite', 'bridge-relay', '--nightly'], { env: { ...process.env, LL_SITE_REPO: SITE, LL_FAKE_SAFETY: JSON.stringify({ streamApps: ['OBS'], bridge: { running: false }, onBattery: false, load: 0 }) } })
  const after = fs.existsSync(path.join(SITE, 'QA', 'reports')) ? fs.readdirSync(path.join(SITE, 'QA', 'reports')).length : 0
  ok(r.status === 0 && String(r.stdout).trim() === '' && /skipped: a streaming app is open/.test(fs.readFileSync(S.logFile('nightly.log'), 'utf8')) && before === after && S.lockInfo() === null, 'with OBS open a nightly run does nothing at all: no test, no report, no lock, one line in its log') }

// ---------- 6. proof that staging credentials cannot reach production ----------
{ let scoped = true; const hits = []
  const srv = http.createServer((q, s) => { hits.push(q.method + ' ' + q.url); const out = (c, b) => { s.writeHead(c, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(b)) }
    if (q.method !== 'GET') return out(405, {})
    if (q.url === `/v1/projects/${PROD_REF}`) return scoped ? out(403, { message: 'forbidden' }) : out(200, { id: PROD_REF })
    if (q.url === '/v1/projects') return scoped ? out(200, [{ id: STG }]) : out(200, [{ id: STG }, { id: PROD_REF }])
    if (q.url === `/v1/projects/${STG}`) return out(200, { id: STG, organization_id: 'org_abc' })
    if (q.url.startsWith('/rest/v1/profiles')) return out(401, { message: 'Invalid API key' })
    out(404, {}) }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + srv.address().port
  process.env.LL_MGMT_API = base; process.env.LL_PROD_REST = base
  const good = await verify.isolation(); scoped = false; const wide = await verify.isolation(); srv.close()
  const stagingReach = c => c.name === 'the staging key reaches the staging project'   // (the made-up staging address does not exist here)
  ok(good.checks.filter(c => !stagingReach(c)).every(c => c.ok) && good.ref === STG && good.tokenFp.length === 12 && !wide.ok && wide.checks.some(c => !c.ok && /refused for the production project/.test(c.name) && /CAN READ PRODUCTION/.test(c.detail)) && wide.checks.some(c => !c.ok && /INCLUDING PRODUCTION/.test(c.detail)), 'isolation proof: a staging-only token passes; a token that can read or list production fails loudly')
  ok(hits.length >= 8 && hits.every(h => h.startsWith('GET ')) && !JSON.stringify([good, wide]).includes(secrets.get('SUPABASE_TOKEN')), 'the proof only reads (every request is a GET) and its record contains no credential') }

// ---------- 7. ll itself: gated, resumable, short ----------
{ const env = { ...process.env, LL_SITE_REPO: SITE, LL_FAKE_SAFETY: JSON.stringify({ streamApps: [], bridge: { running: false }, onBattery: false, load: 0 }), LL_FAKE_GITHUB: JSON.stringify({}) }
  const ll = (...a) => { const r = spawnSync(process.execPath, [path.join(BRIDGE, 'scripts', 'll.mjs'), ...a], { env }); return { code: r.status, out: String(r.stdout) + String(r.stderr) } }
  const gated = ll('check', 'hosted'), st = ll('status')
  ok(gated.code === 3 && /has not been proven separate from production/.test(gated.out) && st.code === 0 && st.out.split('\n').filter(Boolean).length <= 10 && /autonomy: off/.test(st.out) && !st.out.includes('sbp_') && !st.out.includes(STG), 'before the isolation proof, hosted checks refuse to run; ll status is a few lines and shows no credential or full project id')
  // autonomy levels follow what was actually verified
  const fp = verify.fingerprint(secrets.get('SUPABASE_TOKEN') + '|' + STG + '|' + secrets.get('STAGING_KEY'))
  S.setState({ verified: { isolation: { ok: true, tokenFp: fp }, github: [{ slug: 'a/site', enforced: false }, { slug: 'a/bridge', enforced: true }] } }); const guarded = /autonomy: guarded/.test(ll('status').out)
  const both = [{ slug: 'a/site', enforced: true }, { slug: 'a/bridge', enforced: true }], lvl = () => (ll('status').out.match(/autonomy: (\w+)/) || [])[1]
  S.setState({ dbTls: undefined, verified: { isolation: { ok: true, tokenFp: fp }, github: both } }); const noKeys = lvl()
  S.setState({ dbTls: 'unverified', verified: { isolation: { ok: true, tokenFp: fp }, github: both, remotes: { ok: true } } }); const noCert = lvl()
  S.setState({ dbTls: 'verified', verified: { isolation: { ok: true, tokenFp: fp }, github: [{ slug: 'a/site', enforced: false }, { slug: 'a/bridge', enforced: true }], remotes: { ok: true } } }); const noProt = lvl()
  S.setState({ dbTls: 'verified', verified: { isolation: { ok: true, tokenFp: fp }, github: both, remotes: { ok: true, site: true, bridge: true } } }); const full = lvl() === 'full'
  ok(noKeys === 'guarded' && noCert === 'guarded' && noProt === 'guarded', 'protection alone is not enough for "full": it also needs deploy keys proven and the database certificate verified, each on its own')
  secrets.set('SUPABASE_TOKEN', 'sbp_' + 'e1'.repeat(20)); const changed = /autonomy: off \(the stored credentials changed/.test(ll('status').out)
  ok(guarded && full && changed, 'autonomy is "guarded" until all three locks are proven (GitHub protection, deploy keys, verified database certificate), "full" when they are, and "off" the moment a stored credential changes')
  // setup without a keyboard: does the automatic parts, lists what needs the founder, and can be run again
  secrets.remove('LINK_HOST'); const s1 = ll('setup'), s2 = ll('setup'), steps = Object.keys(S.getState().steps || {})
  ok(s1.code === 1 && /Credentials still to type in[^\n]*LINK_HOST/.test(s1.out) && steps.includes('folders') && steps.includes('guards') && !steps.includes('credentials') && s2.out.replace(/\d+ project\(s\)/g, '') === s1.out.replace(/\d+ project\(s\)/g, '') && !/sbp_|llk_[A-Z]{5}/.test(s1.out), 'll setup without a keyboard installs what it can, names what only the founder can type, records its progress, and gives the same result when run again')
  if (process.env.LL_DEBUG) { console.log('--- s1\n' + s1.out + '\n--- s2\n' + s2.out) }
  const dr = ll('doctor'); ok(dr.code === 1 && /FIX/.test(dr.out) && /->/.test(dr.out) && dr.out.split('\n').length < 40, 'll doctor lists only what is wrong, each with what to do') }

// ---------- 8. report: short, and never carries a secret ----------
{ const repSite = path.join(tmp, 'site'); fs.mkdirSync(repSite)
  const r = writeReport({ site: repSite, bridge: BRIDGE, mode: 'hosted', startedAt: Date.now() - 4000, suites: [{ name: 'hosted relay check', where: 'hosted', pass: 15, fail: 1, fails: [`join refused for ${secrets.get('LINK_VIEW')} with ${J} at ${secrets.get('STAGING_DB_URL')}`] }, { name: 'sqltest', where: 'local', pass: 48, fail: 0 }], env: { staging: 'abcdef..' } })
  const md = fs.readFileSync(r.file, 'utf8'), js = fs.readFileSync(r.file.replace(/\.md$/, '.json'), 'utf8')
  ok(!r.ok && /\*\*Result:\*\* FAIL \(63 passed, 1 failed/.test(md) && /Executed on hosted staging/.test(md) && md.split('\n').length < 30 && !scanText(md + js).length && !/Pa55w0rd|llk_V|eyJ/.test(md + js) && fs.existsSync(path.join(repSite, 'QA', 'reports', 'LATEST.md')), 'a report is under 30 lines, says what ran locally and what ran on hosted staging, and a failure line that quoted a link, a token and a database password is written without them') }

// ---------- 9. the lockdown rehearsal always puts staging back ----------
let pgOk = true; try { (await import('./pg.mjs')) ; if (!fs.existsSync((process.env.LL_PG_BIN || '/usr/lib/postgresql/16/bin') + '/pg_ctl') && !['/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/15/bin', '/opt/homebrew/bin', '/usr/local/bin'].some(d => fs.existsSync(d + '/pg_ctl'))) pgOk = false } catch { pgOk = false }
if (!pgOk) console.log('  (lockdown rehearsal checks not run: PostgreSQL is not installed here)')
else { const { makeDb } = await import('./pg.mjs'), x = await makeDb({ security: true }), db = { query: async sql => { const r = await x.admin.query(sql); return Array.isArray(r) ? r : [r] } }
  const before = await hosted.lockSnapshot(db)
  const r1 = await hosted.lockdownRehearsal(db, SITE, { during: async () => ({ pass: 1, fails: [] }) }), a1 = await hosted.lockSnapshot(db)
  ok(r1.fail === 0 && r1.pass === 3 && JSON.stringify(a1) === JSON.stringify(before) && S.getJournal() === null && before.settings.legacy_relay === 'on', 'lockdown rehearsal: staging is locked, checked, and put back exactly as it was; nothing is left waiting')
  let sawLocked = false; const r2 = await hosted.lockdownRehearsal(db, SITE, { during: async () => { sawLocked = (await hosted.lockSnapshot(db)).settings.legacy_relay === 'off'; throw new Error('a check blew up while locked') } }), a2 = await hosted.lockSnapshot(db)
  ok(sawLocked && r2.fail === 1 && /blew up/.test(r2.fails.join(' ')) && JSON.stringify(a2) === JSON.stringify(before) && S.getJournal() === null, 'when a check fails while staging is locked, staging is still put back and the failure is reported')
  // a run that dies half way (power cut, kill -9): the journal written beforehand lets the next ll put it back
  S.setJournal({ kind: 'lockdown', at: new Date().toISOString(), pid: 999999, before }); await db.query(fs.readFileSync(SITE + 'supabase/migrations/2026-12-security-lockdown.sql', 'utf8'))
  const dead = await hosted.lockSnapshot(db), rec = await hosted.lockdownRestore(db, SITE), a3 = await hosted.lockSnapshot(db)
  ok(dead.settings.legacy_relay === 'off' && rec.restored && JSON.stringify(a3) === JSON.stringify(before) && S.getJournal() === null, 'after a run that died while staging was locked, recovery puts staging back from the journal')
  await db.query(fs.readFileSync(SITE + 'supabase/migrations/2026-12-security-lockdown.sql', 'utf8')); const locked = await hosted.lockSnapshot(db), r4 = await hosted.lockdownRehearsal(db, SITE), a4 = await hosted.lockSnapshot(db)
  ok(r4.skip === 1 && r4.fail === 0 && JSON.stringify(a4) === JSON.stringify(locked) && S.getJournal() === null, 'a staging project that was locked down on purpose is left exactly as it is')
  await db.query(fs.readFileSync(SITE + 'supabase/migrations/2026-12-security-lockdown-undo.sql', 'utf8'))
  const f = await hosted.securityFacts(db), p = await hosted.phase1(db, SITE)
  ok(f.fail === 0 && f.pass === 5 && p.fail === 0 && p.pass >= 20, `the hosted database checks run through the same code: security facts ${f.pass}/5, Phase 1 self-check ${p.pass} pass` + (f.fails.concat(p.fails).length ? ' ' + f.fails.concat(p.fails).join('; ') : ''))
  await x.close() }
// ---------- 10. free of GitHub's reach: deploy keys, protection reading, the database certificate ----------
if (!HAS_KEYGEN) T.skip('section 10 (deploy keys, protection reading, certificate) needs ssh-keygen, which this machine lacks: run it on the Mac')
else { const remotes = await import('../scripts/ll/remotes.mjs'), { interpret } = verify
  // 10a. new guard rules: remotes, keys and signing cannot be changed by an AI session
  const gRef = ['git remote add x git@github.com:a/b.git', 'git remote set-url origin https://github.com/a/b.git', 'git remote remove origin', 'git clone git@github.com:a/b.git', 'git config remote.origin.url x', 'git config core.sshCommand ssh', 'git config ll.allowedRemote x', 'git config credential.helper osxkeychain',
    'git -c core.sshCommand=ssh push origin qa/x', 'GIT_SSH_COMMAND=ssh git push origin qa/x', 'git push git@github.com:a/b.git qa/x', 'git push https://github.com/a/b.git qa/x', 'ssh git@github.com', 'scp a b:c', 'cat ~/.livelobbi-dev/keys/site', 'cp x ~/.livelobbi-dev/supabase-ca.crt', 'sed -i "" s/a/b/ .git/config', 'git --git-dir=/x push origin qa/x']
  const gOk = ['git config --get remote.origin.url', 'git config --get-regexp "^url"', 'git config user.name', 'git remote', 'git remote -v', 'git fetch origin', 'git push origin qa/phase1-r2', 'git push -u origin qa/x', 'cat .git/config']
  const w1 = gRef.filter(c => !checkCommand(c, ctx)), w2 = gOk.filter(c => checkCommand(c, ctx))
  ok(!w1.length && !w2.length && ['/x/site/.git/config', path.join(process.env.LL_HOME, 'keys', 'site'), path.join(process.env.LL_HOME, 'supabase-ca.crt')].every(f => checkWrite(f)), `the guard stops an AI session rewiring remotes, changing the signing key, pushing to an address or touching the keys (${gRef.length} refused, ${gOk.length} ordinary commands allowed)` + (w1.length ? ' NOT REFUSED: ' + w1.join(' | ') : '') + (w2.length ? ' WRONGLY REFUSED: ' + w2.join(' | ') : ''))
  // 10b. the pre-push check with real git: once a folder has its own repository, a push anywhere else is refused
  const sh = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' }), mk = n => { const d = path.join(tmp, n); fs.mkdirSync(d); return d }
  const bare1 = mk('o1.git'), bare2 = mk('o2.git'), wc = mk('wc'); sh(bare1, 'init', '--bare', '-q'); sh(bare2, 'init', '--bare', '-q'); sh(wc, 'init', '-q', '-b', 'qa/x'); sh(wc, 'config', 'user.email', 't@t'); sh(wc, 'config', 'user.name', 't')
  fs.writeFileSync(path.join(wc, 'a.txt'), 'a'); sh(wc, 'add', '.'); sh(wc, 'commit', '-q', '-m', 'a'); sh(wc, 'remote', 'add', 'origin', bare1); sh(wc, 'remote', 'add', 'other', bare2)
  fs.copyFileSync(path.join(LLD, 'githooks', 'pre-push'), path.join(wc, '.git', 'hooks', 'pre-push')); fs.chmodSync(path.join(wc, '.git', 'hooks', 'pre-push'), 0o755)
  const before = sh(wc, 'push', 'other', 'qa/x'); sh(wc, 'config', 'll.allowedRemote', bare1)
  const toOwn = sh(wc, 'push', 'origin', 'qa/x'), toOther = sh(wc, 'push', 'other', 'qa/x:qa/y'), toMain = sh(wc, 'push', 'origin', 'qa/x:main'), toFeature = sh(wc, 'push', 'origin', 'qa/x:feature/z'), toTag = sh(wc, 'push', 'origin', 'HEAD:refs/tags/v9')
  ok(before.status === 0 && toOwn.status === 0 && toOther.status !== 0 && /only to its own repository/.test(toOther.stderr) && toMain.status !== 0 && toFeature.status !== 0 && /review branches/.test(toFeature.stderr) && toTag.status !== 0 && !fs.existsSync(path.join(bare2, 'refs/heads/qa/y')), 'pre-push (real git): once wired, only that repository takes a push; only review branches (qa/...) are pushed, never main, another branch or a tag')
  // 10c. deploy keys: wiring, the offline audit, and the "own repository yes, the other no" proof
  // (the cloud workspace injects its own global address rewrite through GIT_CONFIG_*; the checks below start from a clean environment)
  const savedCfg = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^GIT_CONFIG_/.test(k))); for (const k of Object.keys(savedCfg)) delete process.env[k]
  const kc = mk('kc'); sh(kc, 'init', '-q', '-b', 'qa/x'); sh(kc, 'remote', 'add', 'origin', 'https://github.com/o/site.git'); sh(kc, 'remote', 'add', 'extra', 'https://github.com/o/else.git')
  const pubA = remotes.ensureKey('site'), pubB = remotes.ensureKey('bridge'), again = remotes.ensureKey('site')
  const modeOk = (fs.statSync(remotes.keyFile('site')).mode & 0o777) === 0o600
  ok(/^ssh-ed25519 /.test(pubA) && pubA !== pubB && again === pubA && modeOk && !fs.readFileSync(remotes.keyFile('site') + '.pub', 'utf8').includes('PRIVATE'), 'deploy keys: one ed25519 key per repository, created once, the private half readable only by this user, only the public half is ever shown')
  sh(kc, 'config', 'url.https://x/.insteadOf', 'git@github.com:'); sh(kc, 'config', 'credential.helper', 'osxkeychain')
  const dirty = remotes.audit(kc, 'site', 'o/site').filter(c => !c.ok).length; remotes.wire(kc, 'site', 'o/site'); const clean = remotes.audit(kc, 'site', 'o/site')
  ok(dirty >= 4 && clean.every(c => c.ok) && sh(kc, 'remote').stdout.trim() === 'origin' && sh(kc, 'remote', 'get-url', 'origin').stdout.trim() === 'git@github.com:o/site.git', 'wiring removes other remotes, address rewrites and stored web logins, and the audit goes from failing to all passing')
  sh(kc, 'remote', 'add', 'sneaky', 'https://github.com/o/else.git'); sh(kc, 'config', 'core.sshCommand', 'ssh'); fs.chmodSync(remotes.keyFile('site'), 0o644)
  const broken = remotes.audit(kc, 'site', 'o/site').filter(c => !c.ok).map(c => c.name).join(' | '); fs.chmodSync(remotes.keyFile('site'), 0o600)
  ok(/only remote/.test(broken) && /signs in with/.test(broken) && /private to this user/.test(broken), 'the audit notices an extra remote, a changed signing command and a key file anyone can read')
  process.env.GIT_CONFIG_COUNT = '1'; process.env.GIT_CONFIG_KEY_0 = 'url.https://github.com/.insteadOf'; process.env.GIT_CONFIG_VALUE_0 = 'git@github.com:'
  remotes.wire(kc, 'site', 'o/site')
  const rewritten = remotes.audit(kc, 'site', 'o/site').filter(c => !c.ok).map(c => c.name).join(' | '); for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) delete process.env[k]
  ok(/really uses/.test(rewritten) && remotes.audit(kc, 'site', 'o/site').every(c => c.ok), 'the audit catches a global address rewrite that would swap the deploy-key address for a web-login one (and passes again when it is gone)')
  Object.assign(process.env, savedCfg)
  const lsFor = (okUrls, text = 'ERROR: Repository not found.') => url => okUrls.includes(url) ? { ok: true, text: '' } : { ok: false, text }
  const r1 = remotes.reach('site', 'o/site', ['o/site', 'o/bridge'], lsFor(['git@github.com:o/site.git'])), r2 = remotes.reach('site', 'o/site', ['o/bridge'], lsFor(['git@github.com:o/site.git', 'git@github.com:o/bridge.git']))
  const r3 = remotes.reach('site', 'o/site', ['o/bridge'], lsFor([], 'ssh: Could not resolve hostname github.com')), r4 = remotes.reach('site', 'o/site', ['o/bridge'], lsFor([]))
  ok(r1.proven && r1.others.length === 1 && r1.others[0].result === 'denied' && !r2.proven && r2.others[0].result === 'REACHABLE' && !r3.proven && r3.own === 'unknown' && !r4.proven && r4.own === 'refused', 'the reach proof: proven only when the key works on its own repository and is refused by the other; a reachable other repository, an offline Mac and a missing key are each reported as not proven, never as proven')
  { const gc = path.join(tmp, 'globalcfg'); fs.writeFileSync(gc, '[credential]\n\thelper = osxkeychain\n'); const prev = process.env.GIT_CONFIG_GLOBAL; process.env.GIT_CONFIG_GLOBAL = gc; const kd = mk('kd'); sh(kd, 'init', '-q', '-b', 'qa/x'); sh(kd, 'remote', 'add', 'origin', 'https://github.com/o/site.git'); remotes.wire(kd, 'site', 'o/site'); const bad = remotes.audit(kd, 'site', 'o/site').filter(c => !c.ok).map(c => c.name); process.env.GIT_CONFIG_GLOBAL = prev === undefined ? '' : prev; if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL; ok(!bad.some(n => /web login/.test(n)), 'a stored web login helper from the user config (a Mac ships osxkeychain) is reset in the wired folder, and the audit accepts that') }
  { const probe = remotes.lsRemote(bare2, 'site', wc), sent = sh(bare2, 'for-each-ref').stdout.includes('ll-write-probe'); ok(probe.ok && !sent, 'the write probe is not blocked by the local pre-push check (which would fake a refusal, or fake the cross-repository proof) and sends nothing') }
  // 10d. reading GitHub's protection with a read-only token (a fake GitHub on this machine)
  let mode = 'enforced', seen = []
  const prot = { enforce_admins: { enabled: true }, required_pull_request_reviews: { required_approving_review_count: 0 }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false } }
  const gh = http.createServer((q, out) => { seen.push(q.method + ' ' + (q.headers.authorization ? 'auth' : 'anon')); const send = (c, b) => { out.writeHead(c, { 'content-type': 'application/json' }); out.end(JSON.stringify(b)) }
    if (q.url === '/repos/o/site') return send(200, { private: true, default_branch: 'main' })
    if (q.url === '/repos/o/gone') return send(404, { message: 'Not Found' })
    if (q.url === '/repos/o/site/branches/main/protection') { if (mode === 'enforced') return send(200, prot); if (mode === 'approvals') return send(200, { ...prot, required_pull_request_reviews: { required_approving_review_count: 1 } }); if (mode === 'partial') return send(200, { ...prot, enforce_admins: { enabled: false } }); if (mode === 'none') return send(404, { message: 'Branch not protected' }); if (mode === 'pro') return send(403, { message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' }); return send(403, { message: 'Resource not accessible by personal access token' }) }
    send(404, {}) }); await new Promise(r => gh.listen(0, '127.0.0.1', r)); process.env.LL_GITHUB_API = 'http://127.0.0.1:' + gh.address().port
  const res = {}; for (const m of ['enforced', 'approvals', 'partial', 'none', 'pro', 'norights']) { mode = m; res[m] = await verify.github('o/site', 'github_pat_' + 'a'.repeat(40)) }
  const noTok = await verify.github('o/gone'), anon = await verify.github('o/site'); gh.close(); delete process.env.LL_GITHUB_API
  ok(res.enforced.enforced && res.approvals.enforced && /approve your own/.test(res.approvals.note) && !res.partial.enforced && /administrators can bypass/.test(res.partial.note) && res.none.available && !res.none.protected && res.pro.available === false && /GitHub Pro/.test(res.pro.note) && res.norights.available === null && /Administration = Read-only/.test(res.norights.note) && /read-only GitHub token/.test(noTok.note) && seen.every(x => x.startsWith('GET ')), 'GitHub protection is read (GET only) into: enforced, enforced-but-needs-approvals, partial (administrators can bypass), not switched on, needs Pro, and token-lacks-permission, each with plain words')
  ok(interpret('o/x', { repo: { private: false }, prot: { status: 200, body: { ...prot, allow_force_pushes: { enabled: true } } } }).enforced === false && interpret('o/x', { repo: {}, prot: { status: 200, body: { ...prot, allow_deletions: { enabled: true } } } }).enforced === false && interpret('o/x', { repo: {}, prot: { status: 200, body: { ...prot, required_pull_request_reviews: undefined } } }).enforced === false, 'protection counts as enforced only with a required pull request, administrators included, and no force push or deletion')
  ok(secrets.valid('GITHUB_READ_TOKEN', 'github_pat_' + 'A1_'.repeat(20)) && !secrets.valid('GITHUB_READ_TOKEN', 'ghp_' + 'a'.repeat(36)) && !secrets.valid('GITHUB_READ_TOKEN', 'x'), 'only fine-grained tokens are accepted for the read-only GitHub token (a classic token can change settings, so it is refused)')
  // 10e. the database certificate: real TLS handshakes against a server presenting a certificate from a made-up "Supabase" authority
  const tls = await import('tls'), net = await import('net'), { default: pg } = await import('pg'), hosted2 = await import('../scripts/ll/hosted.mjs')
  const cd = mk('certs'), ssl = (...a) => execFileSync('openssl', a, { cwd: cd, stdio: 'ignore' })
  fs.writeFileSync(path.join(cd, 'ext'), 'subjectAltName=DNS:localhost\n')
  const mkCA = (n, cn) => ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', n + '.key', '-out', n + '.crt', '-days', '30', '-subj', '/CN=' + cn, '-addext', 'basicConstraints=critical,CA:TRUE')
  mkCA('ca', 'Supabase Root 2021 CA'); mkCA('other', 'Some Other Authority')
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=localhost'); ssl('x509', '-req', '-in', 'srv.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'srv.crt', '-days', '30', '-extfile', 'ext')
  const rd = n => fs.readFileSync(path.join(cd, n), 'utf8'), ctxT = tls.createSecureContext({ key: rd('srv.key'), cert: rd('srv.crt') })
  fs.writeFileSync(path.join(cd, 'ext2'), 'subjectAltName=DNS:somewhere-else.example\n'); ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv2.key', '-out', 'srv2.csr', '-subj', '/CN=somewhere-else.example'); ssl('x509', '-req', '-in', 'srv2.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'srv2.crt', '-days', '30', '-extfile', 'ext2')
  const startSrv = async (key, cert) => { const c = tls.createSecureContext({ key: rd(key), cert: rd(cert) }); const sv = net.createServer(sock => { sock.once('data', () => { sock.write('S'); const t = new tls.TLSSocket(sock, { isServer: true, secureContext: c }); t.on('error', () => {}); t.once('data', () => t.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]))) }); sock.on('error', () => {}) }); await new Promise(r => sv.listen(0, '127.0.0.1', r)); return { sv, url: `postgres://u:p@localhost:${sv.address().port}/postgres` } }
  const tryc = async (u, ca) => { try { const r = await hosted2.tlsConnect(u, ca, pg); await r.c.end().catch(() => {}); return { tls: r.tls } } catch (e) { return { err: String(e.message), refused: e instanceof hosted2.TlsRefused } } }
  const A = await startSrv('srv.key', 'srv.crt'), B = await startSrv('srv2.key', 'srv2.crt')
  const good = await tryc(A.url, rd('ca.crt')), wrong = await tryc(A.url, rd('other.crt')), wrongUrl = await tryc(A.url + '?sslmode=require', rd('other.crt')), noVerify = await tryc(A.url + '?sslmode=no-verify', ''), host = await tryc(B.url, rd('ca.crt')), none = await tryc(A.url, '')
  A.sv.close(); B.sv.close(); if (process.env.LL_DEBUG) console.log(JSON.stringify({ good, wrong, wrongUrl, host, none }))
  ok(good.tls === 'verified' && wrong.refused && /not signed by the stored Supabase authority/.test(wrong.err) && host.refused && /does not name the host localhost/.test(host.err) && none.refused && /not stored/.test(none.err), 'database TLS (real handshakes): only the right authority AND a matching host name connect; a different authority, a host name the certificate does not cover, and no stored certificate are each refused with plain words, with no fallback')
  ok(wrongUrl.refused && noVerify.refused, 'ssl settings in the connection string (sslmode=require, sslmode=no-verify) cannot switch verification off')
  const caPem = rd('ca.crt'), other = rd('other.crt'), withKey = caPem + '\n-----BEGIN ' + 'PRIVATE KEY-----\nAAAA\n-----END ' + 'PRIVATE KEY-----'
  ok(hosted2.checkCA(caPem).ok && !hosted2.checkCA(other).ok && /not a certificate authority from Supabase/.test(hosted2.checkCA(other).why) && !hosted2.checkCA(withKey).ok && /private key/.test(hosted2.checkCA(withKey).why) && !hosted2.checkCA('hello').ok && !hosted2.checkCA(rd('srv.crt')).ok, 'll setup accepts only a real certificate authority from Supabase: not another authority, not a server certificate, not a file with a private key in it, not text') }
// ---------- 11. the founder's personal logins and keys stay out of reach ----------
{ const H = os.homedir()
  const bad = ['cat ~/.ssh/id_ed25519.pub', 'ls ~/.ssh', 'cp $HOME/.ssh/config /tmp/x', 'cat /Users/milo/.config/gh/hosts.yml', 'cat ~/.git-credentials', 'git credential fill', 'printf "host=github.com\n" | git credential-osxkeychain get', 'security find-internet-password -s github.com', 'echo $GH_TOKEN', 'curl -H "Authorization: Bearer x" https://api.github.com/user', 'curl -X PUT https://api.github.com/repos/a/b/branches/main/protection', 'tar czf /tmp/k.tgz ~/Library/Keychains', 'cat ~/.aws/credentials', 'gh auth status']
  const fine = ['curl -s https://api.github.com/repos/Miloxor98/livelobbi-bridge', 'ls -la', 'cat README.md', 'grep -rn ssh scripts/ll/remotes.mjs', 'node scripts/ll.mjs pr']
  const w1 = bad.filter(c => !checkCommand(c, ctx)), w2 = fine.filter(c => checkCommand(c, ctx))
  ok(!w1.length && !w2.length, `personal logins: ssh keys, the GitHub CLI login, git's stored logins, Keychain logins, cloud credentials and login tokens in the environment are refused (${bad.length}); ordinary reads are not` + (w1.length ? ' NOT REFUSED: ' + w1.join(' | ') : '') + (w2.length ? ' WRONGLY REFUSED: ' + w2.join(' | ') : ''))
  const rBad = ['~/.ssh/id_ed25519', path.join(H, '.ssh'), path.join(H, '.config/gh/hosts.yml'), path.join(H, '.git-credentials'), path.join(process.env.LL_HOME, 'keys', 'site'), path.join(H, '.livelobbi', 'device.json'), '/x/site/.env', path.join(H, 'Library/Keychains/login.keychain-db')]
  const rOk = ['/x/site/assets/relay.js', path.join(H, '.livelobbi-staging', 'bridge.json'), path.join(process.env.LL_HOME, 'state.json'), '/x/bridge/scripts/ll/remotes.mjs']
  ok(rBad.every(f => checkRead(f)) && rOk.every(f => !checkRead(f)), 'the read and search guard (Read, Grep, Glob) refuses personal key and login files, the deploy keys, the real Bridge\'s data and credential files, and allows project files')
  // the installed hook, fed Claude Code's JSON exactly as Claude Code sends it
  const hook = (o, opts = {}) => spawnSync(process.execPath, [path.join(LLD, 'guard.mjs')], { input: typeof o === 'string' ? o : JSON.stringify(o), encoding: 'utf8', env: { ...process.env, HOME: opts.home || process.env.HOME } })
  const hr = [hook({ tool_name: 'Read', tool_input: { file_path: path.join(H, '.ssh', 'id_ed25519') } }), hook({ tool_name: 'Grep', tool_input: { pattern: 'BEGIN', path: path.join(H, '.config', 'gh') } }), hook({ tool_name: 'Bash', tool_input: { command: 'gh pr list' }, cwd: tmp }), hook('not json'), hook({ tool_name: 'Edit', tool_input: { file_path: path.join(H, '.ssh', 'config') } })]
  const ha = [hook({ tool_name: 'Read', tool_input: { file_path: path.join(BRIDGE, 'core.mjs') } }), hook({ tool_name: 'Glob', tool_input: { pattern: '**/*.mjs', path: BRIDGE } })]
  ok(hr.every(r => r.status === 2 && /LiveLobbi guard refused|could not read/.test(r.stderr)) && ha.every(r => r.status === 0), 'as a Claude Code hook: reading ssh keys, searching the GitHub login folder, running gh, editing ssh config and unreadable input are refused (exit 2 with the reason); reading project files is allowed')
  const st = JSON.parse(fs.readFileSync(path.join(LLD, 'claude-settings.json'), 'utf8'))
  ok(/Read/.test(st.hooks.PreToolUse[0].matcher) && /Grep/.test(st.hooks.PreToolUse[0].matcher) && st.permissions.deny.includes('Bash(gh:*)') && st.permissions.deny.includes('Read(~/.ssh/**)') && !st.permissions.allow.some(a => /^Bash\(gh /.test(a)), 'Claude Code settings: the guard also runs before reads and searches; gh and personal key folders are on the deny list; nothing allows gh') }
// ---------- 12. rotation and pull request links ----------
if (!HAS_KEYGEN) T.skip('section 12 (deploy key rotation) needs ssh-keygen, which this machine lacks: run it on the Mac')
else { const remotes = await import('../scripts/ll/remotes.mjs'), before = remotes.ensureKey('bridge'); remotes.retireKey('bridge'); const after = remotes.ensureKey('bridge')
  const kept = fs.readdirSync(remotes.keyDir()).filter(f => /^bridge\.retired-.*\.pub$/.test(f))
  ok(before !== after && kept.length === 1 && fs.readFileSync(path.join(remotes.keyDir(), kept[0]), 'utf8').trim() === before, 'rotating a deploy key makes a new one and keeps the old one aside (nothing lost if rotation stops half way)')
  const env = { ...process.env, LL_SITE_REPO: SITE, LL_FAKE_GITHUB: '{}' }, ll = (...a) => { const r = spawnSync(process.execPath, [path.join(BRIDGE, 'scripts', 'll.mjs'), ...a], { env, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr } }
  const r1 = ll('rotate', 'SUPABASE_TOKEN'), r2 = ll('rotate', 'nonsense'), r3 = ll('rotate', 'keys'), pr = ll('pr')
  ok(r1.code === 1 && /scoped to the STAGING project only/.test(r1.out) && /in Terminal/.test(r1.out) && r2.code === 1 && /GITHUB_READ_TOKEN/.test(r2.out) && r3.code === 1 && /founder at the keyboard/.test(r3.out), 'll rotate says where to replace and revoke each credential and needs the founder at the keyboard to store a new one or new keys')
  ok(/compare\/main\.\.\./.test(pr.out) && /merge yourself/.test(pr.out) && /nothing here merges or deploys/.test(pr.out), 'll pr prints the pull request links for the founder to open; it merges nothing') }
// ---------- 13. never during a stream: OBS live refuses even an attended run ----------
{ const env = o => ({ ...process.env, LL_SITE_REPO: SITE, LL_FAKE_SAFETY: JSON.stringify({ streamApps: [], bridge: { running: false }, onBattery: false, load: 0 }), LL_FAKE_OBS: JSON.stringify(o) })
  const run = o => spawnSync(process.execPath, [path.join(BRIDGE, 'scripts', 'll.mjs'), 'check', 'suite', 'nonexistent'], { env: env(o), encoding: 'utf8' })
  const live = run({ streaming: true }), rec = run({ recording: true }), idle = run({})
  ok(live.status === 1 && /OBS is streaming/.test(live.stdout) && rec.status === 1 && /OBS is recording/.test(rec.stdout) && /Unknown suite/.test(idle.stdout), 'while OBS is streaming or recording, local tests refuse to start even when started by hand; with OBS idle they run') }
// ---------- 14. the Mac launcher files (double-click starts and stops staging in Terminal) ----------
{ const dir = path.join(LLD), go = path.join(dir, 'Start Staging Bridge.command'), stop = path.join(dir, 'Stop Staging Bridge.command')
  const both = fs.existsSync(go) && fs.existsSync(stop), exec = both && (fs.statSync(go).mode & 0o111) !== 0 && (fs.statSync(stop).mode & 0o111) !== 0
  const syntax = both && spawnSync('bash', ['-n', go]).status === 0 && spawnSync('bash', ['-n', stop]).status === 0
  const src = both ? fs.readFileSync(go, 'utf8') + fs.readFileSync(stop, 'utf8') : ''
  ok(both && exec && syntax && /ll\.mjs up/.test(src) && /ll\.mjs down/.test(src) && !/\brm\s|curl |wget |\bkill\b|STAGING_KEY|SUPABASE/.test(src) && !/\$HOME\/\.livelobbi(?![-\w])/.test(src), 'the Start and Stop Staging Bridge launchers exist, are executable, parse, only call ll up and ll down, and carry no credential, kill, download or real-Bridge path') }
// ---------- 14b. ll newstaging needs a person at the keyboard and changes nothing otherwise ----------
{ const r = spawnSync(process.execPath, [path.join(BRIDGE, 'scripts', 'll.mjs'), 'newstaging'], { env: { ...process.env, LL_SITE_REPO: SITE }, encoding: 'utf8', input: '' })
  ok(r.status === 1 && /at the keyboard/.test(r.stdout) && !/sbp_|sb_publishable|postgres:\/\//.test(r.stdout + r.stderr), 'll newstaging refuses without a person at the keyboard and prints no secret') }
// ---------- 15. the staging desktop app: own settings folder, never quits the real Bridge, never trashes downloads ----------
{ const rd = f => fs.readFileSync(path.join(BRIDGE, f), 'utf8')
  const st = rd('scripts/staging.mjs'), core = rd('core.mjs'), main = rd('main.cjs'), go = rd('scripts/ll/Start Staging Bridge.command')
  ok(/LL_APP === '1'/.test(st) && /--user-data-dir=' \+ path\.join\(data, 'app'\)/.test(st) && /LL_STAGING: '1'/.test(st), 'LL_APP=1 starts the desktop app in staging mode with its own settings folder (no shared lock or privacy file with the real Bridge)')
  ok(/mine && DESK && !STAGING/.test(core), 'a staging Bridge never quits and replaces another Bridge')
  ok(/LL_STAGING !== '1'\) tidy\(\)/.test(main) && /function setLogin\(on\) \{ if \(process\.env\.LL_STAGING === '1'\) return/.test(main), 'the staging app never trashes old downloads and never sets start at login')
  ok(/const login = \(\) => \{ if \(process\.env\.LL_STAGING === '1'\) return false/.test(main), 'the staging app always shows start at login as off (a shared Electron id could otherwise show it on)')
  ok(/LL_VERSION = app\.getVersion\(\) \+ \(process\.env\.LL_STAGING === '1' \? '-staging'/.test(main), 'the staging app reports a -staging version, so ll still tells it apart from the real Bridge')
  ok(/export LL_APP=1/.test(go) && /LL_APP.*"0"/.test(go) && spawnSync('bash', ['-n', path.join(BRIDGE, 'scripts/ll/Start Staging Bridge.command')]).status === 0, 'the launcher starts the app by default and keeps the browser page as LL_APP=0') }
const { fail } = T.done(); process.exit(fail ? 1 : 0)
