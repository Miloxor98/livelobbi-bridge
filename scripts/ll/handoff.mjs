// The cheap handoff between AI sessions: a short machine-written block inside QA/PROGRESS.md (between the markers below;
// the human-written part is never touched) and QA/reports/STATUS.json for the reviewer (ChatGPT reads it on GitHub).
// Everything is filtered for credentials and checked with the commit hook's scanner before it is written.
import fs from 'fs'; import path from 'path'; import crypto from 'crypto'; import { execFileSync } from 'child_process'
import { localScrub, STATUSES } from './tasks.mjs'; import { scanText } from './secret-scan.mjs'

export const START = '<!-- ll:auto:start -->', END = '<!-- ll:auto:end -->', MAX_LINES = 38   // block including both markers
const git = (cwd, args) => { try { return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { return '' } }
const atomicWrite = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp'
  try { fs.writeFileSync(tmp, body); fs.renameSync(tmp, file) } finally { try { fs.unlinkSync(tmp) } catch {} } }
const cut = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 3) + '...' : s }
const asList = tasks => Array.isArray(tasks) ? tasks : tasks && typeof tasks.list === 'function' ? tasks.list() : tasks && Array.isArray(tasks.tasks) ? tasks.tasks : []
const done = (all, t) => t.dependsOn.every(d => (all.find(x => x.id === d) || {}).status === 'done')
const runnable = all => all.filter(t => !t.needsFounder && (t.status === 'todo' || t.status === 'failed') && done(all, t))

// The newest QA report's JSON (as report.mjs writes it), or null.
export function readLastReport(site) {
  const dir = path.join(site, 'QA', 'reports'); let names = []
  try { names = fs.readdirSync(dir).filter(n => /^\d{8}-\d{4}-[\w-]+\.json$/.test(n)).sort() } catch { return null }
  for (const n of names.reverse()) { try { const j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))
    const s = j.suites || []; return { file: 'QA/reports/' + n.replace(/\.json$/, '.md'), at: j.at || null, mode: j.mode || null, result: j.result || null, passed: s.reduce((a, x) => a + (x.pass || 0), 0), failed: s.reduce((a, x) => a + (x.fail || 0), 0), failing: s.filter(x => x.fail).map(x => x.name) } } catch {} }
  return null
}
const where = (site, o) => ({ branch: o.branch ?? git(site, ['rev-parse', '--abbrev-ref', 'HEAD']), commit: o.commit ?? git(site, ['rev-parse', '--short', 'HEAD']), bridgeCommit: o.bridgeCommit ?? (o.bridge ? git(o.bridge, ['rev-parse', '--short', 'HEAD']) : '') })
const clean = (text, scrub) => localScrub(scrub ? scrub(text) : text)

// The lines of the automatic block (without markers).
export function progressLines({ tasks, state = {}, lastReport = null, branch = '', commit = '', bridgeCommit = '', now = Date.now } = {}) {
  const all = asList(tasks), c = Object.fromEntries(STATUSES.map(s => [s, all.filter(t => t.status === s).length]))
  const L = [`## Automatic status (written by \`ll handoff\` ${new Date(now()).toISOString().slice(0, 16).replace('T', ' ')} UTC; do not edit by hand)`, '']
  L.push(`- **Branch:** \`${branch || '?'}\`, site \`${commit || '?'}\`${bridgeCommit ? `, Bridge \`${bridgeCommit}\`` : ''}`)
  L.push(`- **Tasks:** ${all.length} total: ` + STATUSES.map(s => `${s} ${c[s]}`).join(', '))
  const steps = Object.keys(state.steps || {}); if (steps.length || state.autonomy) L.push(`- **Setup:** ${steps.length ? 'done ' + cut(steps.join(', '), 120) : 'no steps recorded'}${state.autonomy ? `; autonomy ${state.autonomy}` : ''}`)
  L.push(lastReport ? `- **Last report:** ${lastReport.result || '?'} (${lastReport.passed ?? '?'} passed, ${lastReport.failed ?? '?'} failed), mode \`${lastReport.mode || '?'}\`, ${String(lastReport.at || '').slice(0, 16).replace('T', ' ')}${lastReport.failing && lastReport.failing.length ? ', failing: ' + lastReport.failing.slice(0, 4).join(', ') : ''} (\`${lastReport.file || 'reports/LATEST.md'}\`)` : '- **Last report:** none found')
  const doing = all.filter(t => t.status === 'doing')
  if (doing.length) { L.push('', '**In progress**'); for (const t of doing.slice(0, 3)) L.push(`- ${t.id} ${cut(t.title, 70)} (session ${cut(t.owner, 24)}, since ${String(t.leaseAt || t.startedAt || '').slice(0, 16).replace('T', ' ')})`) }
  const nx = runnable(all)
  L.push('', '**Next runnable (`ll tasks next`)**'); if (!nx.length) L.push('- nothing runnable')
  for (const t of nx.slice(0, 5)) L.push(`- ${t.id} ${cut(t.title, 80)}${t.status === 'failed' ? ` (retry; last: ${cut(t.lastError, 60)})` : ''}${t.tests.length ? ' [' + t.tests.slice(0, 4).join(', ') + ']' : ''}`)
  if (nx.length > 5) L.push(`- and ${nx.length - 5} more`)
  const blocked = all.filter(t => t.status === 'blocked')
  if (blocked.length) { L.push('', '**Blocked**'); for (const t of blocked.slice(0, 6)) L.push(`- ${t.id} ${cut(t.title, 60)}: ${cut(t.blockedReason, 90)}`); if (blocked.length > 6) L.push(`- and ${blocked.length - 6} more (ll tasks list)`) }
  const founder = all.filter(t => t.needsFounder && t.status !== 'done')
  if (founder.length) { L.push('', '**Needs Milo**'); for (const t of founder.slice(0, 8)) L.push(`- ${t.id} ${cut(t.title, 70)}${t.founderReason ? ': ' + cut(t.founderReason, 70) : ''}`); if (founder.length > 8) L.push(`- and ${founder.length - 8} more`) }
  if (L.length > MAX_LINES - 2) { L.length = MAX_LINES - 3; L.push('- (cut to fit; full list: ll tasks list)') }
  return L
}

// Replace (or create at the end) the block between the markers. Returns { file, lines, created }.
export function writeProgress(site, opts = {}) {
  const file = path.join(site, 'QA', 'PROGRESS.md')
  const block = [START, ...progressLines({ ...opts, ...where(site, opts), lastReport: opts.lastReport !== undefined ? opts.lastReport : readLastReport(site) }), END].join('\n')
  const body = clean(block, opts.scrub)
  if (scanText(body).length) throw new Error('the handoff still looked like it held a credential after filtering, so PROGRESS.md was NOT changed')
  let cur = ''; try { cur = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code !== 'ENOENT') throw e }
  const s = cur.indexOf(START), e = s >= 0 ? cur.indexOf(END, s) : -1
  let out, created = false
  if (s >= 0 && e >= 0) out = cur.slice(0, s) + body + cur.slice(e + END.length)
  else if (s >= 0) out = cur.slice(0, s) + body + '\n'   // start marker without its end: everything after it was the old block
  else { const rest = cur.split(END).join('').replace(/\s*$/, ''); out = (rest ? rest + '\n\n' : '') + body + '\n'; created = true }
  if (out !== cur) atomicWrite(file, out)
  return { file, lines: body.split('\n').length, created }
}

// QA/reports/STATUS.json: per workstream counts, the last run, open failures, what waits for the founder.
export function buildStatus({ tasks, lastReport = null, state = {}, branch = '', commit = '', bridgeCommit = '', now = Date.now, scrub } = {}) {
  const all = asList(tasks), count = list => Object.fromEntries(STATUSES.map(s => [s, list.filter(t => t.status === s).length]))
  const ws = {}; for (const t of all) (ws[t.workstream] ||= []).push(t)
  const txt = v => v == null ? null : cut(clean(v, scrub), 300)
  return {
    schema: 'livelobbi.qa.status/1', generatedAt: new Date(now()).toISOString(), branch: branch || null, commit: commit || null, bridgeCommit: bridgeCommit || null,
    totals: { tasks: all.length, ...count(all) },
    workstreams: Object.fromEntries(Object.keys(ws).sort().map(k => [k, { total: ws[k].length, ...count(ws[k]) }])),
    lastRun: lastReport ? { at: lastReport.at || null, mode: lastReport.mode || null, result: lastReport.result || null, passed: lastReport.passed ?? null, failed: lastReport.failed ?? null, failing: lastReport.failing || [], report: lastReport.file || null } : null,
    openFailures: all.filter(t => t.status === 'failed' || (t.status === 'blocked' && t.lastError)).map(t => ({ id: t.id, title: txt(t.title), workstream: t.workstream, status: t.status, attempts: t.attempts, lastError: txt(t.lastError), tests: t.tests })),
    blocked: all.filter(t => t.status === 'blocked').map(t => ({ id: t.id, title: txt(t.title), reason: txt(t.blockedReason) })),
    inProgress: all.filter(t => t.status === 'doing').map(t => ({ id: t.id, title: txt(t.title), session: txt(t.owner), since: t.leaseAt || t.startedAt })),
    needsFounder: all.filter(t => t.needsFounder && t.status !== 'done').map(t => ({ id: t.id, title: txt(t.title), reason: txt(t.founderReason) })),
    next: runnable(all).slice(0, 5).map(t => t.id),
    setupSteps: Object.keys(state.steps || {}),
  }
}
export function writeStatus(site, opts = {}) {
  const st = buildStatus({ ...opts, ...where(site, opts), lastReport: opts.lastReport !== undefined ? opts.lastReport : readLastReport(site) })
  const body = clean(JSON.stringify(st, null, 1), opts.scrub) + '\n'
  JSON.parse(body)   // the filter must not have broken the JSON
  if (scanText(body).length) throw new Error('STATUS.json still looked like it held a credential after filtering, so it was NOT written')
  const file = path.join(site, 'QA', 'reports', 'STATUS.json'); atomicWrite(file, body); return { file, status: st }
}
// Both at once: what `ll handoff` runs.
export function handoff(site, opts = {}) {
  const o = { ...opts, ...where(site, opts), lastReport: opts.lastReport !== undefined ? opts.lastReport : readLastReport(site) }
  return { progress: writeProgress(site, o), status: writeStatus(site, o) }
}
