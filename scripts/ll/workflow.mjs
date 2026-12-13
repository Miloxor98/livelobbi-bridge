// The loop glue the ll command calls while an AI session works through the task queue. Pure functions with injected
// dependencies (no network, no git writes), so every decision here is tested without running a real suite.
//   afterImplementation(changedFiles)  the smallest set of suites that covers what changed
//   runTask(task, deps)                runs the task's suites, decides done or failed, records it, returns a repair hint
//   spawnSuites(bridge)                a runSuites that runs test/<name>.mjs in child processes and reads their tally
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'
import { localScrub } from './tasks.mjs'

export const QUICK = ['ll', 'relay-wire', 'bridge-relay', 'relay-client', 'sqltest']
// suite order used for output (matches the order ll check runs them in)
export const ORDER = ['ll', 'tasks', 'sqltest', 'qa-phase1', 'qa-review2', 'e2e', 'compat-330', 'local-api', 'security', 'relay-wire', 'relay-client', 'bridge-relay', 'bridge-access', 'voice-function', 'compat-pages', 'staging-isolation', 'preflight', 'hosted-grants', 'hosted-realtime']
const RULES = [
  [/(^|\/)scripts\/ll\/(tasks|workflow|handoff)\.mjs$|(^|\/)scripts\/ll\/tasks-seed\.json$/, ['tasks', 'll'], 'task queue'],
  [/(^|\/)scripts\/ll(\.mjs$|\/)/, ['ll'], 'developer tools'],
  [/(^|\/)relay[^/]*$/, ['relay-wire', 'relay-client', 'bridge-relay'], 'relay'],
  [/(^|\/)supabase(\/.*)?\.sql$|(^|\/)supabase\.sql$/, ['sqltest', 'qa-phase1', 'security'], 'database'],
  [/(^|\/)assets\//, ['compat-pages'], 'site pages'],
]
const sortSuites = s => [...new Set(s)].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b))

// changed paths (relative or absolute, either slash) -> { suites, reasons }. Documentation alone needs no suite;
// a file no rule knows gets the quick set. known: suite names that exist (a changed test file runs itself).
export function afterImplementation(changed, { known = ORDER } = {}) {
  const suites = [], reasons = []
  for (const raw of [].concat(changed || [])) {
    const f = String(raw).replace(/\\/g, '/').replace(/^\.\//, ''); if (!f) continue
    if (/\.(md|txt)$/i.test(f) || /(^|\/)QA\//.test(f) || /(^|\/)LICENSE$/.test(f)) { reasons.push(`${f}: documentation, no suite`); continue }
    const t = f.match(/(^|\/)test\/([a-z0-9-]+)\.mjs$/)
    if (t && known.includes(t[2])) { suites.push(t[2]); reasons.push(`${f}: its own suite`); continue }
    let hit = false
    for (const [re, s, why] of RULES) if (re.test(f)) { suites.push(...s); reasons.push(`${f}: ${why}`); hit = true }
    if (!hit) { suites.push(...QUICK); reasons.push(`${f}: no specific rule, quick set`) }
  }
  return { suites: sortSuites(suites), reasons }
}

// The first lines worth reading for a failing suite, filtered and short.
const firstLines = (r, n = 5) => (r.fails || []).slice(0, n).map(l => localScrub(String(l)).replace(/\s+/g, ' ').trim().slice(0, 200))
export function repairHint(results, required = []) {
  const bad = results.filter(r => !r.pass && !r.fail || r.fail > 0 || r.note), missing = required.filter(n => !results.some(r => r.name === n))
  if (!bad.length && !missing.length) return null
  const suites = [...missing.map(name => ({ name, problem: 'did not run', lines: [] })),
    ...bad.map(r => ({ name: r.name, problem: r.fail > 0 ? `${r.fail} failed` : r.note ? 'not run: ' + localScrub(r.note).slice(0, 160) : 'ran no checks', lines: firstLines(r) }))]
  const p = suites[0]
  return { suite: p.name, problem: p.problem, lines: p.lines, file: `test/${p.name}.mjs`, rerun: `npm run ll -- check suite ${p.name}`, others: suites.slice(1).map(s => ({ name: s.name, problem: s.problem })),
    text: `${p.name} ${p.problem}${p.lines.length ? ': ' + p.lines[0] : ''}${suites.length > 1 ? ` (+${suites.length - 1} more suite${suites.length > 2 ? 's' : ''})` : ''}` }
}

// Run one task's required suites and record the outcome.
//   deps.runSuites(names) -> [{ name, pass, fail, fails, note? }]   (required)
//   deps.commit           -> a commit id string, or a function returning one (called only when everything passed)
//   deps.queue            -> openTasks(...) to record the result (optional: without it nothing is written)
//   deps.now              -> () => ms, for the duration
// A task with no tests uses the quick set: done is never declared without running something.
export async function runTask(task, { runSuites, commit, queue, now = Date.now } = {}) {
  if (typeof runSuites !== 'function') throw new Error('runTask needs runSuites')
  const names = task.tests && task.tests.length ? [...task.tests] : [...QUICK], t0 = now()
  let results, hint
  try { results = await runSuites(names) } catch (e) { results = []; hint = { suite: null, problem: 'the test run itself failed', lines: [localScrub(e && e.message || e).slice(0, 200)], others: [], text: 'test run failed: ' + localScrub(e && e.message || e).slice(0, 200) } }
  results = (results || []).filter(r => r && names.includes(r.name))
  if (!hint) hint = repairHint(results, names)
  const status = hint ? 'failed' : 'done', out = { id: task.id, status, suites: results.map(r => ({ name: r.name, pass: r.pass || 0, fail: r.fail || 0 })), ms: now() - t0, hint }
  if (status === 'done') {
    let c = null; if (commit) { try { c = typeof commit === 'function' ? await commit(task, results) : commit } catch (e) { out.commitError = localScrub(e.message).slice(0, 200) } }
    out.commit = c || null
    if (queue) out.task = queue.finish(task.id, { commit: out.commit })
  } else if (queue) { out.task = queue.fail(task.id, hint.text); out.blocked = out.task.status === 'blocked' }
  return out
}

// Read a suite's output as printed by test/pg.mjs tally: "  FAIL message" lines and a final "<label>: passed N, failed M".
export function parseTally(name, text, code = 0) {
  const s = String(text || ''), m = [...s.matchAll(/^([\w .-]+): passed (\d+), failed (\d+)\s*$/gm)].pop()
  const fails = [...s.matchAll(/^\s+FAIL (.*)$/gm)].map(x => x[1])
  if (!m) return { name, where: 'local', pass: 0, fail: 1, fails: fails.length ? fails : [`no result line (exit code ${code}); last output: ${s.trim().split('\n').slice(-2).join(' / ').slice(0, 200)}`] }
  const fail = +m[3] + (code && +m[3] === 0 ? 1 : 0)
  return { name, where: 'local', pass: +m[2], fail, fails: fail > +m[3] ? [...fails, `exit code ${code}`] : fails }
}

// A runSuites for the CLI: node test/<name>.mjs one after another, each with a time limit. Output never leaves this function
// except through parseTally (failing lines are filtered by the caller's report writer and by runTask).
export function spawnSuites(bridge, { timeoutMs = 10 * 60000, env = process.env, onDone } = {}) {
  return async names => {
    const out = []
    for (const name of names) {
      const file = path.join(bridge, 'test', name + '.mjs')
      if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(file)) { out.push({ name, where: 'local', pass: 0, fail: 0, fails: [], note: 'no such suite' }); continue }
      const r = await new Promise(res => {
        const p = spawn(process.execPath, [file], { cwd: bridge, env, stdio: ['ignore', 'pipe', 'pipe'] }); let text = '', killed = false
        p.stdout.on('data', d => { text += d }); p.stderr.on('data', d => { text += d })
        const t = setTimeout(() => { killed = true; p.kill('SIGKILL') }, timeoutMs)
        p.on('close', code => { clearTimeout(t); const r = parseTally(name, text, killed ? 124 : code); if (killed) { r.fail = Math.max(1, r.fail); r.fails = [...r.fails, `timed out after ${Math.round(timeoutMs / 1000)}s`] } res(r) })
      })
      out.push(r); if (onDone) onDone(r)
    }
    return out
  }
}

// One step of the loop, for the CLI: claim the next runnable task (recovering an interrupted one), or say why there is none.
export function claimNext(queue, session, opts = {}) {
  for (let i = 0; i < 3; i++) {
    const t = queue.next(); if (!t) { const founder = queue.list({ founder: true }).filter(x => x.status !== 'done'); return { ok: false, reason: founder.length ? `nothing runnable; ${founder.length} task(s) wait for the founder` : 'nothing runnable' } }
    const r = queue.start(t.id, session, opts); if (r.ok) return r   // lost a race to another session: try the next one
  }
  return { ok: false, reason: 'other sessions took every runnable task' }
}
