// The autonomous workflow layer (scripts/ll/tasks.mjs, workflow.mjs, handoff.mjs): the task queue in QA/tasks.json, leases
// and recovery of an interrupted session, three failures then blocked, two writer processes at once, the credential filter,
// the PROGRESS.md handoff block, STATUS.json and the choice of suites after a change. Works in a temporary site folder only.
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn, spawnSync } from 'child_process'; import { fileURLToPath, pathToFileURL } from 'url'
import { tally } from './pg.mjs'
const T = tally('tasks'), ok = T.ok
const here = path.dirname(fileURLToPath(import.meta.url)), LLD = path.join(here, '..', 'scripts', 'll')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lltasks-')); process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
process.env.LL_HOME = path.join(tmp, 'home'); process.env.LL_SECRETS_FILE = path.join(tmp, 'secrets.json')
const { openTasks, findCycle, localScrub, cleanText, MAX_ATTEMPTS } = await import('../scripts/ll/tasks.mjs')
const W = await import('../scripts/ll/workflow.mjs'), H = await import('../scripts/ll/handoff.mjs'), { scanText } = await import('../scripts/ll/secret-scan.mjs')
let n = 0
const site = () => { const d = path.join(tmp, 'site' + (++n)); fs.mkdirSync(path.join(d, 'QA', 'reports'), { recursive: true }); return d }
const raw = s => fs.readFileSync(path.join(s, 'QA', 'tasks.json'), 'utf8')
const throwsMsg = fn => { try { fn(); return '' } catch (e) { return e.message } }
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid
// fake secrets in the shapes the filter must catch (built at run time so this file itself holds none)
const FAKE = { sbp: 'sbp_' + 'a1B2c3D4'.repeat(5), secret: 'sb_secret_' + 'Zz9_'.repeat(6), llk: 'llk_' + 'Q'.repeat(43), pat: 'github_pat_' + '11ABCDEFG0'.repeat(6),
  jwt: 'eyJ' + 'hbGciOiJIUzI1NiJ9' + '.eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIn0' + '.' + 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV', db: 'postgresql://postgres.abc:' + 'S3cretPassw0rd' + '@db.example.com:5432/postgres',
  link: 'https://livelobbi.com/overlay#k=' + 'llk_' + 'w'.repeat(43), ghp: 'ghp_' + 'x'.repeat(36) }
const leaks = text => Object.values(FAKE).filter(v => text.includes(v)).length + scanText(text).length

// ---------- 1. add, next() in dependency order, founder tasks never returned ----------
{
  const s = site(), q = openTasks(s)
  q.add({ id: 'A', title: 'first', workstream: 'w1', tests: ['ll'] })
  q.add({ id: 'B', title: 'needs A', dependsOn: ['A'], workstream: 'w1' })
  q.add({ id: 'F', title: 'founder thing', needsFounder: true, founderReason: 'physical phone', workstream: 'founder' })
  q.add({ id: 'C', title: 'needs F', dependsOn: ['F'] })
  q.add({ title: 'auto id' })
  ok(q.get('T-001') && q.get('T-001').status === 'todo', 'an added task without an id gets T-001')
  ok(q.next().id === 'A', 'next() is the first task whose dependencies are done')
  ok(!q.runnable(10).some(t => t.id === 'B' || t.id === 'F' || t.id === 'C'), 'tasks waiting on dependencies or the founder are not runnable')
  ok(/waits for A/.test(q.start('B', 's1').reason), 'start refuses a task whose dependency is not done')
  ok(q.start('A', 's1').ok && q.next().id === 'T-001', 'a claimed task is skipped by next()')
  q.finish('A', { commit: 'abc1234' })
  ok(q.get('A').status === 'done' && q.get('A').commit === 'abc1234' && q.get('A').finishedAt && !q.get('A').owner, 'finish records done, the commit and the time, and frees the owner')
  ok(q.next().id === 'B', 'after A is done, B is next (file order)')
  q.finish('B'); q.finish('T-001')
  ok(q.next() === null, 'nothing runnable when only founder work and what waits for it remain')
  ok(/needs the founder/.test(q.start('F', 's1').reason), 'start refuses a founder task for a session')
  ok(q.start('F', 'milo', { founder: true }).ok, 'a founder task can be started explicitly as the founder')
  q.finish('F'); ok(q.next().id === 'C', 'once the founder task is done, what waited on it is runnable')
  const w = W.claimNext(q, 's9'); ok(w.ok && w.task.id === 'C' && q.get('C').owner === 's9', 'claimNext claims the next runnable task')
  ok(/nothing runnable/.test(W.claimNext(q, 's9').reason), 'claimNext explains when there is nothing to do')
  ok(/already exists/.test(throwsMsg(() => q.add({ id: 'A', title: 'dup' }))), 'a duplicate id is refused')
  ok(/unknown task/.test(throwsMsg(() => q.add({ id: 'X', title: 'x', dependsOn: ['nope'] }))), 'a dependency on an unknown task is refused')
  ok(/letters, digits/.test(throwsMsg(() => q.add({ id: 'bad id!', title: 'x' }))), 'an id with spaces or symbols is refused')
  const j = JSON.parse(raw(s)); ok(j.version === 1 && Array.isArray(j.tasks) && j.tasks.every(t => ['id', 'title', 'workstream', 'status', 'dependsOn', 'needsFounder', 'founderReason', 'tests', 'attempts', 'lastError', 'owner', 'startedAt', 'finishedAt', 'commit'].every(k => k in t)), 'every task in the file carries every documented field')
  ok(q.list({ status: 'done' }).length === 4 && q.list({ workstream: 'w1' }).length === 2 && q.list({ founder: true }).length === 1, 'list filters by status, workstream and founder')
  ok(/needed by/.test(throwsMsg(() => q.remove('A'))) && q.add({ id: 'R', title: 'removable' }) && q.remove('R') && !q.get('R'), 'remove refuses a task others depend on, and removes one nobody needs')
}

// ---------- 2. cycles refused ----------
{
  const s = site(), q = openTasks(s)
  ok(/cycle/.test(throwsMsg(() => q.addMany([{ id: 'A', title: 'a', dependsOn: ['B'] }, { id: 'B', title: 'b', dependsOn: ['A'] }]))) && q.list().length === 0, 'two tasks depending on each other are refused, and nothing is added')
  ok(/itself/.test(throwsMsg(() => q.add({ id: 'S', title: 's', dependsOn: ['S'] }))), 'a task depending on itself is refused')
  q.addMany([{ id: 'A', title: 'a' }, { id: 'B', title: 'b', dependsOn: ['A'] }, { id: 'C', title: 'c', dependsOn: ['B'] }])
  ok(q.list().length === 3, 'a batch may refer forward to tasks in the same batch')
  ok(/cycle A -> C -> B -> A|cycle/.test(throwsMsg(() => q.edit('A', { dependsOn: ['C'] }))) && q.get('A').dependsOn.length === 0, 'an edit that would close a cycle is refused and changes nothing')
  ok(q.edit('C', { dependsOn: ['A'] }).dependsOn.join() === 'A', 'an edit that keeps the graph acyclic is applied')
  ok(findCycle([{ id: 'x', dependsOn: ['y'] }, { id: 'y', dependsOn: ['z'] }, { id: 'z', dependsOn: ['x'] }]).length === 4 && findCycle([{ id: 'x', dependsOn: [] }]) === null, 'findCycle finds a three-task cycle and nothing in a clean graph')
  const r = q.importSeed(path.join(LLD, 'tasks-seed.json')), r2 = q.importSeed(path.join(LLD, 'tasks-seed.json'))
  ok(r.added.length >= 20 && r2.added.length === 0 && r2.skipped.length === r.added.length, 'the seed loads, and loading it again keeps what is there')
  const seed = JSON.parse(fs.readFileSync(path.join(LLD, 'tasks-seed.json'), 'utf8')).tasks
  ok(seed.filter(t => t.needsFounder).length >= 10 && seed.every(t => !t.needsFounder || t.founderReason), 'the seed lists the founder items, each with a reason')
  ok(q.list().filter(t => t.id.startsWith('D-') || t.id.startsWith('F-')).every(t => !t.needsFounder || !q.runnable(99).some(x => x.id === t.id)), 'no seeded founder task is runnable by a session')
}

// ---------- 3. leases and recovery of an interrupted session ----------
{
  const s = site(); let clock = Date.parse('2026-12-08T10:00:00Z'), alive = null
  const q = openTasks(s, { now: () => clock, leaseMinutes: 30, alive: () => alive })
  q.add({ id: 'L', title: 'long task' }); q.add({ id: 'M', title: 'another' })
  ok(q.start('L', 'sess-1').ok, 'session 1 claims L')
  ok(q.start('L', 'sess-1').ok, 'the same session may start its own task again (idempotent)')
  clock += 5 * 60000; ok(/held by session sess-1/.test(q.start('L', 'sess-2').reason), 'a fresh lease is not taken over')
  clock += 26 * 60000; alive = true; ok(!q.start('L', 'sess-2').ok, 'an old lease of a session known to be alive is not taken over')
  alive = null; ok(q.next().id === 'L' && q.next().reclaimable, 'an expired lease of a session of unknown state makes the task runnable again (first in order)')
  const r = q.start('L', 'sess-2'); ok(r.ok && r.reclaimed === 'sess-1' && q.get('L').owner === 'sess-2' && q.get('L').reclaimedFrom === 'sess-1', 'an expired lease is reclaimed by the next session and the takeover is recorded')
  clock += 20 * 60000; ok(q.heartbeat('L', 'sess-2') && !q.heartbeat('L', 'sess-1'), 'only the owner can renew its lease')
  clock += 20 * 60000; ok(!q.start('L', 'sess-3').ok, 'a renewed lease is not expired 20 minutes later')
  alive = false; ok(q.start('L', 'sess-3').ok, 'a lease held by a session known to be dead is reclaimed at once')
  // default liveness: a pid recorded on this computer
  const q2 = openTasks(site(), { leaseMinutes: 30 })
  q2.add({ id: 'P', title: 'pid lease' }); q2.add({ id: 'Q', title: 'live pid lease' })
  q2.start('P', 'crashed', { pid: deadPid() }); q2.start('Q', 'running', { pid: process.pid })
  ok(q2.stale().map(t => t.id).join() === 'P', 'a lease whose recorded process is gone is reclaimable; a live one is not')
  ok(q2.start('P', 'rescuer').reclaimed === 'crashed' && !q2.start('Q', 'rescuer').ok, 'the rescuer takes the dead session\'s task, never the live one\'s')
  ok(!('ownerHost' in JSON.parse(raw(path.join(tmp, 'site' + n))).tasks[0]) || JSON.parse(raw(path.join(tmp, 'site' + n))).tasks.every(t => !t.ownerHost || /^[a-f0-9]{10}$/.test(t.ownerHost)) && !raw(path.join(tmp, 'site' + n)).includes(os.hostname()), 'the computer is recorded as a short hash, never by name')
}

// ---------- 4. three failures and the task is blocked ----------
{
  const s = site(), q = openTasks(s)
  q.add({ id: 'X', title: 'flaky', tests: ['ll'] })
  q.start('X', 's'); q.fail('X', new Error('relay-wire 2 failed'))
  ok(q.get('X').status === 'failed' && q.get('X').attempts === 1 && /relay-wire/.test(q.get('X').lastError) && !q.get('X').owner, 'a failure records the attempt and the error and frees the task')
  ok(q.next().id === 'X', 'a failed task is retried by next()')
  q.start('X', 's'); q.fail('X', 'second'); q.start('X', 's'); const t = q.fail('X', 'third time')
  ok(t.status === 'blocked' && t.attempts === MAX_ATTEMPTS && /failed 3 times/.test(t.blockedReason) && /third time/.test(t.blockedReason), 'after three failures the task is blocked with the reason')
  ok(q.next() === null && /blocked/.test(q.start('X', 's').reason), 'a blocked task is neither returned nor startable')
  q.unblock('X'); ok(q.get('X').status === 'todo' && q.get('X').attempts === 0 && q.get('X').lastError === 'third time', 'unblock returns it to todo with fresh attempts and keeps the last error')
  q.block('X', 'waiting for a design decision'); ok(q.get('X').status === 'blocked' && q.get('X').blockedReason === 'waiting for a design decision', 'block records the reason')
  q.unblock('X'); q.start('X', 's'); q.finish('X'); ok(q.get('X').lastError === null && q.get('X').blockedReason === null, 'finishing clears the old error')
}

// ---------- 5. several processes writing at once; a lock left by a dead process ----------
{
  const s = site(), q = openTasks(s), url = pathToFileURL(path.join(LLD, 'tasks.mjs')).href, N = 60, P = ['a', 'b', 'c']
  q.add({ id: 'base', title: 'shared counter target' })
  const child = p => new Promise(res => {
    const code = `const { openTasks } = await import(${JSON.stringify(url)}); const q = openTasks(${JSON.stringify(s)});
      for (let i = 0; i < ${N}; i++) { q.add({ id: '${p}' + i, title: 'from ${p} ' + i, dependsOn: ['base'] }); if (i % 2) q.finish('${p}' + (i - 1), { commit: 'abcdef1' }); q.edit('base', { notes: '${p} ' + i }) }`
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }); let err = ''
    c.stderr.on('data', d => { err += d }); c.on('close', code => res({ code, err }))
  })
  const rs = await Promise.all(P.map(child))
  ok(rs.every(r => r.code === 0), 'three writer processes at once all finished without error ' + rs.map(r => r.err).join('').slice(0, 200))
  let j = null; try { j = JSON.parse(raw(s)) } catch {}
  ok(j && j.tasks.length === 1 + P.length * N, `no lost update: ${j && j.tasks.length} of ${1 + P.length * N} tasks in the file`)
  ok(j && j.tasks.filter(t => t.status === 'done').length === P.length * N / 2, 'every finish of every process landed')
  ok(fs.readdirSync(path.join(s, 'QA')).every(f => !f.endsWith('.tmp')) && !fs.readdirSync(path.join(s, 'QA')).some(f => /lock/.test(f)), 'no temp or lock file is left in the site repo')
  ok(!fs.existsSync(q.lockPath), 'the lock is released')
  fs.writeFileSync(q.lockPath, JSON.stringify({ pid: deadPid(), host: q.hostTag(), at: Date.now() }))
  ok(q.add({ id: 'after-crash', title: 'x' }) && !fs.existsSync(q.lockPath), 'a lock left by a dead process is taken over')
  fs.writeFileSync(q.lockPath, JSON.stringify({ pid: process.ppid || 1, host: q.hostTag(), at: Date.now() }))
  const q3 = openTasks(s, { lockWaitMs: 200 }); ok(/locked by another process/.test(throwsMsg(() => q3.add({ id: 'never', title: 'x' }))) && !q3.get('never'), 'a live lock is waited for and never broken')
  fs.unlinkSync(q.lockPath)
  fs.writeFileSync(path.join(s, 'QA', 'tasks.json'), '{ broken'); ok(/not valid JSON/.test(throwsMsg(() => q.add({ id: 'z', title: 'z' }))) && raw(s) === '{ broken', 'a damaged file is reported and never overwritten')
}

// ---------- 6. credentials never land in the files ----------
{
  const s = site(), q = openTasks(s, { scrub: t => t.split('custom-secret-value-123').join('<hidden>') })
  q.add({ id: 'S1', title: `fix login ${FAKE.sbp} and ${FAKE.llk}`, workstream: 'sec ' + FAKE.secret, founderReason: 'x', notes: FAKE.link })
  q.add({ id: 'S2', title: 'founder step', needsFounder: true, founderReason: `paste ${FAKE.pat} into setup` })
  q.start('S1', 'session ' + FAKE.ghp); q.fail('S1', new Error(`connect ${FAKE.db} failed with ${FAKE.jwt} custom-secret-value-123`))
  const body = raw(s)
  ok(leaks(body) === 0, 'no token, key, link or password from titles, reasons, notes, owners or errors is in tasks.json')
  ok(!body.includes('custom-secret-value-123'), 'the injected scrub (secrets.scrub in the CLI) is applied')
  ok(/sbp_<hidden>/.test(body) && /llk_<hidden>/.test(body) && /postgres\.abc:<hidden>@/.test(body), 'the rest of the text stays readable around what was hidden')
  for (const [k, v] of Object.entries(FAKE)) ok(!localScrub('x ' + v + ' y').includes(v), 'the local filter hides a ' + k)
  ok(cleanText('a'.repeat(1000), null, 300).length === 300, 'long text is cut')
  const st = H.writeStatus(s, { branch: 'qa/x ' + FAKE.sbp, commit: 'abc1234', lastReport: null })
  const p = H.writeProgress(s, { branch: 'qa/x', commit: 'abc1234', tasks: q.list().map(t => ({ ...t, title: t.title + ' ' + FAKE.llk })), lastReport: null })
  ok(leaks(fs.readFileSync(st.file, 'utf8')) === 0 && leaks(fs.readFileSync(p.file, 'utf8')) === 0, 'STATUS.json and the PROGRESS.md block are filtered too')
}

// ---------- 7. handoff: only inside the markers, under the line limit ----------
{
  const s = site(), f = path.join(s, 'QA', 'PROGRESS.md'), human = '# Progress (handoff between sessions)\n\nHuman notes stay.\n\n## Next\n1. something\n'
  fs.writeFileSync(f, human)
  const q = openTasks(s); for (let i = 0; i < 30; i++) q.add({ id: 'T' + i, title: 'task number ' + i + ' with a fairly long title to fill the line', workstream: 'w' + (i % 3), tests: ['ll', 'sqltest'] })
  for (let i = 0; i < 9; i++) q.add({ id: 'F' + i, title: 'founder ' + i, needsFounder: true, founderReason: 'hardware' })
  for (let i = 0; i < 8; i++) q.block('T' + i, 'reason ' + i)
  q.start('T10', 'sess-a'); q.fail('T11', 'sqltest 1 failed')
  fs.writeFileSync(path.join(s, 'QA', 'reports', '20261208-1238-abc1234.json'), JSON.stringify({ at: '2026-12-08T12:38:30Z', mode: 'local', result: 'FAIL', suites: [{ name: 'sqltest', pass: 47, fail: 1 }, { name: 'll', pass: 42, fail: 0 }] }))
  const r1 = H.writeProgress(s, { tasks: q, branch: 'qa/phase1-r2', commit: 'abc1234', state: { steps: { credentials: {}, keys: {} } } })
  const t1 = fs.readFileSync(f, 'utf8')
  ok(r1.created && t1.startsWith(human.trimEnd()) && t1.includes(H.START) && t1.includes(H.END), 'missing markers are created after the human-written part, which is kept')
  const blk = t => t.slice(t.indexOf(H.START), t.indexOf(H.END) + H.END.length)
  ok(blk(t1).split('\n').length < 40, `the automatic block is under 40 lines (${blk(t1).split('\n').length})`)
  ok(/qa\/phase1-r2/.test(blk(t1)) && /abc1234/.test(blk(t1)) && /blocked 8/.test(blk(t1)) && /\*\*Needs Milo\*\*/.test(blk(t1)) && /FAIL \(89 passed, 1 failed\)/.test(blk(t1)) && /failing: sqltest/.test(blk(t1)), 'the block has branch, commit, counts, founder tasks and the last report')
  ok(/T11 .*retry/.test(blk(t1)) && /T10 .*sess-a/.test(blk(t1)) && /reason 0/.test(blk(t1)), 'it shows retries, the session in progress and blocked reasons')
  const edited = t1.replace('Human notes stay.', 'Human notes stay, edited.') + '\n## Added below by a person\n'
  fs.writeFileSync(f, edited); q.finish('T12')
  H.writeProgress(s, { tasks: q, branch: 'qa/phase1-r2', commit: 'def5678' }); const t2 = fs.readFileSync(f, 'utf8')
  ok(t2.split(H.START)[0] === edited.split(H.START)[0] && t2.split(H.END)[1] === edited.split(H.END)[1], 'a rewrite changes only what is between the markers')
  ok(/def5678/.test(blk(t2)) && !/abc1234`/.test(blk(t2).split('\n')[2]) && t2.split(H.START).length === 2, 'the block is replaced, not duplicated')
  fs.writeFileSync(f, human + '\n' + H.START + '\nold auto text\n'); H.writeProgress(s, { tasks: q, branch: 'b', commit: 'c' })
  const t3 = fs.readFileSync(f, 'utf8'); ok(t3.startsWith(human) && !t3.includes('old auto text') && t3.split(H.END).length === 2, 'a block missing its end marker is repaired')
  const big = []; for (let i = 0; i < 200; i++) big.push({ id: 'b' + i, title: 'x'.repeat(200), workstream: 'w', status: ['todo', 'blocked', 'doing'][i % 3], dependsOn: [], needsFounder: i % 5 === 0, founderReason: 'y'.repeat(200), tests: [], attempts: 0, blockedReason: 'z'.repeat(300), owner: 'o', leaseAt: null })
  ok(H.progressLines({ tasks: big }).length <= H.MAX_LINES - 2 && H.progressLines({ tasks: big }).every(l => l.length < 260), 'even 200 long tasks fit under the limit')
  // STATUS.json
  const { status: st, file } = H.writeStatus(s, { tasks: q, branch: 'qa/phase1-r2', commit: 'abc1234' }), j = JSON.parse(fs.readFileSync(file, 'utf8'))
  ok(file.endsWith(path.join('QA', 'reports', 'STATUS.json')) && j.schema === 'livelobbi.qa.status/1', 'STATUS.json is written in QA/reports with its schema name')
  ok(['generatedAt', 'branch', 'commit', 'totals', 'workstreams', 'lastRun', 'openFailures', 'blocked', 'inProgress', 'needsFounder', 'next'].every(k => k in j), 'STATUS.json has every documented key')
  ok(j.totals.tasks === 39 && j.workstreams.w0.total === 10 && ['todo', 'doing', 'blocked', 'done', 'failed'].every(k => typeof j.workstreams.w1[k] === 'number'), 'per workstream counts by status')
  ok(j.lastRun.result === 'FAIL' && j.lastRun.failed === 1 && j.lastRun.failing[0] === 'sqltest', 'the last run is read from the newest report')
  ok(j.openFailures.some(x => x.id === 'T11' && x.lastError === 'sqltest 1 failed' && x.attempts === 1) && j.needsFounder.length === 9 && j.next.length === 5 && j.inProgress[0].id === 'T10', 'open failures, founder tasks, next and in-progress are listed')
  const both = H.handoff(s, { tasks: q, branch: 'qa/phase1-r2', commit: 'abc1234' }); ok(fs.existsSync(both.status.file) && both.progress.lines < 40, 'handoff() writes both')
  ok(st.next.every(id => !id.startsWith('F')), 'founder tasks are never in next')
  ok(q.summary(8).split('\n').length <= 8 && /Tasks: 39/.test(q.summary(8)) && /more lines/.test(q.summary(8)), 'summary(maxLines) stays within its limit')
}

// ---------- 8. afterImplementation: the smallest relevant suites ----------
{
  const pick = f => W.afterImplementation(f).suites.join(',')
  ok(pick(['scripts/ll/state.mjs']) === 'll', 'scripts/ll changes run ll')
  ok(pick(['scripts/ll.mjs']) === 'll', 'the ll command itself runs ll')
  ok(pick(['scripts/ll/tasks.mjs']) === 'll,tasks', 'the task queue runs tasks and ll')
  ok(pick(['relay.mjs']) === 'relay-wire,relay-client,bridge-relay', 'relay.mjs runs the three relay suites')
  ok(pick(['assets/relay.js']) === 'relay-wire,relay-client,bridge-relay,compat-pages', 'the site relay script runs the relay suites and the page suite')
  ok(pick(['supabase/migrations/2026-12-security.sql']) === 'sqltest,qa-phase1,security' && pick(['supabase.sql']) === 'sqltest,qa-phase1,security', 'SQL runs the database suites')
  ok(pick(['assets/dashboard.css']) === 'compat-pages', 'site assets run compat-pages')
  ok(pick(['core.mjs']) === W.QUICK.slice().sort((a, b) => W.ORDER.indexOf(a) - W.ORDER.indexOf(b)).join(','), 'an unknown file runs the quick set')
  ok(pick(['QA/PROGRESS.md', 'README.md']) === '', 'documentation alone runs nothing')
  ok(pick(['test/security.mjs', '/abs/path/llb/scripts/ll/guard.mjs', 'C:\\x\\relay.mjs']) === 'll,security,relay-wire,relay-client,bridge-relay', 'test files run themselves; absolute and Windows paths work; no duplicates')
  ok(W.afterImplementation(['core.mjs']).reasons[0].includes('quick set'), 'each choice is explained')
}

// ---------- 9. runTask: done versus failed, repair hint, recording ----------
{
  const s = site(), q = openTasks(s); q.add({ id: 'R1', title: 'relay fix', tests: ['relay-wire', 'bridge-relay'] }); q.add({ id: 'R2', title: 'no tests' })
  let asked = null
  const pass = async names => { asked = names; return names.map(name => ({ name, pass: 5, fail: 0, fails: [] })) }
  q.start('R1', 's'); const d = await W.runTask(q.get('R1'), { runSuites: pass, commit: () => 'abc1234', queue: q })
  ok(d.status === 'done' && d.commit === 'abc1234' && q.get('R1').status === 'done' && q.get('R1').commit === 'abc1234' && asked.join() === 'relay-wire,bridge-relay', 'all required suites pass: done, commit recorded')
  q.unblock('R1'); let committed = 0
  const bad = async names => names.map(name => name === 'bridge-relay' ? { name, pass: 3, fail: 2, fails: ['relay rules differ: site has 4 channels', `token ${FAKE.jwt} rejected`, 'third'] } : { name, pass: 5, fail: 0, fails: [] })
  const f = await W.runTask(q.get('R1'), { runSuites: bad, commit: () => { committed++; return 'x' }, queue: q })
  ok(f.status === 'failed' && f.hint.suite === 'bridge-relay' && f.hint.problem === '2 failed' && f.hint.lines[0].includes('4 channels') && f.hint.rerun.includes('check suite bridge-relay') && f.hint.file === 'test/bridge-relay.mjs', 'a failing suite gives a repair hint: suite, first lines, file, rerun command')
  ok(committed === 0 && q.get('R1').status === 'failed' && q.get('R1').attempts === 1 && /bridge-relay 2 failed/.test(q.get('R1').lastError), 'no commit on failure; the failure is recorded on the task')
  ok(leaks(JSON.stringify(f.hint)) === 0 && leaks(raw(s)) === 0, 'the hint and the recorded error are filtered')
  const m = await W.runTask(q.get('R1'), { runSuites: async () => [{ name: 'relay-wire', pass: 4, fail: 0 }], queue: q })
  ok(m.status === 'failed' && m.hint.suite === 'bridge-relay' && m.hint.problem === 'did not run', 'a required suite missing from the results is a failure, never a pass')
  const z = await W.runTask(q.get('R1'), { runSuites: async () => { throw new Error('spawn ENOENT') }, queue: q })
  ok(z.status === 'failed' && z.blocked && q.get('R1').status === 'blocked', 'the test runner crashing counts as a failure; the third one blocks the task')
  const e = await W.runTask(q.get('R2'), { runSuites: pass })
  ok(e.status === 'done' && asked.join() === W.QUICK.join() && q.get('R2').status === 'todo', 'a task with no tests runs the quick set; without a queue nothing is recorded')
  const n0 = await W.runTask({ id: 'n', tests: ['x'] }, { runSuites: async () => [{ name: 'x', pass: 0, fail: 0 }] })
  ok(n0.status === 'failed' && /ran no checks/.test(n0.hint.problem), 'a suite that ran no checks is not a pass')
  ok(W.parseTally('ll', '  FAIL a thing\nll: passed 41, failed 1\n', 1).fail === 1 && W.parseTally('ll', 'll: passed 42, failed 0\n', 0).fail === 0 && W.parseTally('ll', 'll: passed 42, failed 0\n', 1).fail === 1 && W.parseTally('ll', 'crash', 1).fail === 1, 'tally output is read, and a crash or a bad exit code is a failure')
  // spawnSuites against a fake bridge folder
  const fb = path.join(tmp, 'fakebridge'); fs.mkdirSync(path.join(fb, 'test'), { recursive: true })
  fs.writeFileSync(path.join(fb, 'test', 'good.mjs'), "console.log('good: passed 3, failed 0')")
  fs.writeFileSync(path.join(fb, 'test', 'bad.mjs'), "console.log('  FAIL broke'); console.log('bad: passed 1, failed 1'); process.exit(1)")
  const rs = await W.spawnSuites(fb, { timeoutMs: 20000 })(['good', 'bad', 'missing'])
  ok(rs[0].pass === 3 && !rs[0].fail && rs[1].fail === 1 && rs[1].fails[0] === 'broke' && rs[2].note === 'no such suite', 'spawnSuites runs test files and reads their result')
  const r3 = await W.runTask({ id: 'sp', tests: ['good'] }, { runSuites: W.spawnSuites(fb) }); ok(r3.status === 'done', 'runTask works with spawnSuites end to end')
}

const { fail } = T.done(); process.exit(fail ? 1 : 0)
