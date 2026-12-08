// The developer automation's own locks and tools (scripts/ll): the command guard, the commit and push checks, the secret
// filter, one-run-at-a-time, the lockdown rehearsal that always puts staging back, the proof that staging credentials cannot
// reach production, and the ll command itself. Nothing here talks to a real service.
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'; import { spawn, spawnSync, execFileSync } from 'child_process'; import { fileURLToPath } from 'url'
import { tally, SITE } from './pg.mjs'
const here = path.dirname(fileURLToPath(import.meta.url)), BRIDGE = path.join(here, '..'), LLD = path.join(BRIDGE, 'scripts', 'll')
const T = tally('ll'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lltest-')); process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
process.env.LL_HOME = path.join(tmp, 'home'); process.env.LL_SECRETS_FILE = path.join(tmp, 'secrets.json'); process.env.LL_TEST = '1'; process.env.LL_NO_PARENT = '1'
const { checkCommand, checkWrite, PROD_REF, PROD_KEY } = await import('../scripts/ll/guard.mjs')
const S = await import('../scripts/ll/state.mjs'), secrets = await import('../scripts/ll/secrets.mjs'), { scanText } = await import('../scripts/ll/secret-scan.mjs')
const verify = await import('../scripts/ll/verify.mjs'), hosted = await import('../scripts/ll/hosted.mjs'), { writeReport } = await import('../scripts/ll/report.mjs'), safe = await import('../scripts/ll/safe.mjs')
const STG = 'abcdefghijklmnopqrst', ctx = { staging: STG, branch: 'qa/phase1-r2', cwd: tmp }

// ---------- 1. the command guard ----------
const refused = [
  `curl https://${PROD_REF}.supabase.co/rest/v1/profiles`, `psql "postgres://postgres.${PROD_REF}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres"`, `echo ${PROD_KEY}`,
  'curl https://zzzzzzzzzzzzzzzzzzzz.supabase.co/rest/v1/', 'supabase db push --project-ref zzzzzzzzzzzzzzzzzzzz', 'psql postgres://postgres.zzzzzzzzzzzzzzzzzzzz:x@host/postgres',
  'git push origin main', 'git push origin HEAD:main', 'git push origin qa/x:main', 'git push --force origin qa/x', 'git push -f', 'git push origin +qa/x', 'git push origin :qa/old', 'git push --all', 'git push origin refs/heads/main', 'cd site && git push origin master',
  'git commit --no-verify -m x', 'git -c core.hooksPath=/dev/null commit -m x', 'git config core.hooksPath .git/hooks', 'git branch -D main', 'git filter-branch --all',
  'gh pr merge 12 --squash', 'gh release create v3.4.0', 'gh repo edit --visibility public', 'gh api -X DELETE repos/Miloxor98/LiveLobbi/branches/main/protection', 'gh api --method PUT repos/x/y/pulls/3/merge', 'gh auth token', 'gh secret set X',
  'netlify deploy --prod', 'npx netlify deploy', 'npm run dist:mac', 'npx electron-builder --mac --publish always', 'npm publish',
  'supabase login', 'supabase projects delete x', 'supabase orgs list',
  'rm -rf ~/.livelobbi', 'cat ~/.livelobbi/device.json', 'cp x ~/.livelobbi/bridge.json', 'pkill -f "LiveLobbi Bridge"', 'killall OBS', 'osascript -e \'quit app "LiveLobbi Bridge"\'',
  'security find-generic-password -s livelobbi-staging -a SUPABASE_TOKEN -w', 'security dump-keychain', 'security delete-generic-password -s livelobbi-staging', 'cat .env', 'cat ~/.ssh/id_ed25519', 'printenv', 'env | grep KEY',
  'rm .claude/hooks/ll-guard.mjs', 'echo "{}" > .claude/settings.json', 'sed -i "" s/a/b/ .claude/hooks/ll-guard.mjs', 'chmod -x .githooks/pre-push', 'python3 -c "open(\'.claude/settings.json\',\'w\')"', 'claude --dangerously-skip-permissions',
  'sudo rm x', 'caffeinate -s', 'pmset schedule wake "12/09/2026 04:00:00"', 'rm -rf ~', 'rm -rf /', 'rm -rf "/Volumes/Main Drive"', 'rm -rf /Volumes/Main Drive/APPS/LiveLobbi', 'launchctl load ~/Library/LaunchAgents/x.plist',
]
const allowed = [
  'npm run ll -- check quick', 'node scripts/ll.mjs doctor --fix', 'node test/relay-wire.mjs 2>&1 | tail -5', 'git status', 'git add -A && git commit -m "QA-048: x"', 'git push origin qa/phase1-r2', 'git push -u origin qa/phase2', 'git pull --ff-only', 'git log --oneline -5', 'git diff main...qa/phase1-r2 --stat', 'git switch -c qa/automation',
  `curl -s https://${STG}.supabase.co/rest/v1/rpc/key_access`, `supabase functions deploy tts --project-ref ${STG}`, 'supabase login --token "$T"', 'gh pr create --base main --head qa/phase1-r2 --title x', 'gh pr view 3', 'gh api repos/Miloxor98/LiveLobbi/branches/main/protection',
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
  ok(inRepo && no('STAGING_URL', `https://${PROD_REF}.supabase.co`) && no('STAGING_KEY', PROD_KEY) && no('STAGING_DB_URL', `postgresql://postgres.${PROD_REF}:pw@h/postgres`) && no('STAGING_DB_URL', 'postgresql://postgres:[YOUR-PASSWORD]@h/postgres') && no('LINK_VIEW', 'https://x/#k=short') && no('SUPABASE_TOKEN', 'hello'), 'credentials: a store inside a repository is refused; production\'s address, key and database, an unfilled password and malformed values are refused')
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
  ok(gated.code === 3 && /has not been proven separate from production/.test(gated.out) && st.code === 0 && st.out.split('\n').filter(Boolean).length <= 7 && /autonomy: off/.test(st.out) && !st.out.includes('sbp_') && !st.out.includes(STG), 'before the isolation proof, hosted checks refuse to run; ll status is a few lines and shows no credential or full project id')
  // autonomy levels follow what was actually verified
  const fp = verify.fingerprint(secrets.get('SUPABASE_TOKEN') + '|' + STG + '|' + secrets.get('STAGING_KEY'))
  S.setState({ verified: { isolation: { ok: true, tokenFp: fp }, github: [{ slug: 'a/site', enforced: false }, { slug: 'a/bridge', enforced: true }] } }); const guarded = /autonomy: guarded/.test(ll('status').out)
  S.setState({ verified: { isolation: { ok: true, tokenFp: fp }, github: [{ slug: 'a/site', enforced: true }, { slug: 'a/bridge', enforced: true }] } }); const full = /autonomy: full/.test(ll('status').out)
  secrets.set('SUPABASE_TOKEN', 'sbp_' + 'e1'.repeat(20)); const changed = /autonomy: off \(the stored credentials changed/.test(ll('status').out)
  ok(guarded && full && changed, 'autonomy is "guarded" until GitHub enforces protection in both repositories, "full" when it does, and falls back to "off" the moment a stored credential changes')
  // setup without a keyboard: does the automatic parts, lists what needs the founder, and can be run again
  secrets.remove('LINK_HOST'); const s1 = ll('setup'), s2 = ll('setup'), steps = Object.keys(S.getState().steps || {})
  ok(s1.code === 1 && /Credentials still to type in[^\n]*LINK_HOST/.test(s1.out) && steps.includes('folders') && steps.includes('guards') && !steps.includes('credentials') && s2.out.replace(/\d+ project\(s\)/g, '') === s1.out.replace(/\d+ project\(s\)/g, '') && !/sbp_|llk_[A-Z]{5}/.test(s1.out), 'll setup without a keyboard installs what it can, names what only the founder can type, records its progress, and gives the same result when run again')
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
const { fail } = T.done(); process.exit(fail ? 1 : 0)
