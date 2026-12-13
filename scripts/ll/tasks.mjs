// Persistent task queue for long autonomous assignments: the site repo's QA/tasks.json (committed, so a reviewer can read
// it on GitHub). An AI session takes the next runnable task, holds it with a lease, records the result, and a session that
// was interrupted is recovered by the next one. Never contains a credential: every text field is filtered on every write.
//
//   status   todo | doing | blocked | done | failed      (failed = failed fewer than 3 times, will be retried)
//   next()   first todo or failed task, in file order, whose dependsOn are all done and that does not need the founder;
//            a doing task whose lease can be reclaimed counts too (recovery from an interrupted session)
//   lease    start(id, session) claims a task. It can be taken over when it is older than leaseMinutes and its session is
//            not provably alive, or at once when its session is provably dead (a pid recorded on this computer that is gone).
//            A short-lived CLI call should NOT record its pid (it ends at once); renew long work with heartbeat().
//
// Writes: whole file or nothing (temp file + rename) under a lock file kept in LL_HOME (never inside a repo). A lock whose
// process is gone is taken over; a live one is waited for, never broken unless it is older than a minute (a stuck writer).
import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto'
import { scanText } from './secret-scan.mjs'

export const STATUSES = ['todo', 'doing', 'blocked', 'done', 'failed']
export const MAX_ATTEMPTS = 3
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/, SUITE = /^[a-z0-9][a-z0-9._-]{0,47}$/
export const taskFile = site => path.join(site, 'QA', 'tasks.json')
const LL_HOME = () => process.env.LL_HOME || path.join(os.homedir(), '.livelobbi-dev')
const hostTag = () => crypto.createHash('sha256').update(os.hostname()).digest('hex').slice(0, 10)   // which computer, without naming it
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
export const pidAlive = pid => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

// ---------- secret filter (local patterns; an injected scrub, e.g. secrets.scrub, runs first) ----------
const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '<private key>'],
  [/eyJ[A-Za-z0-9_-]{6,}(\.[A-Za-z0-9_-]{4,}){0,2}/g, '<token>'],
  [/\b(sbp|sb_secret|sb_publishable)_[A-Za-z0-9_-]{6,}/g, '$1_<hidden>'],
  [/llk_[A-Za-z0-9_-]{6,}/g, 'llk_<hidden>'],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}/g, 'github_pat_<hidden>'],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, 'gh_<hidden>'],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}/g, '$1_$2_<hidden>'],
  [/\bAIza[A-Za-z0-9_-]{16,}/g, '<google key>'],
  [/\b(postgres(?:ql)?|mysql|redis|amqp|mongodb(?:\+srv)?):\/\/([^:\s/@]+):[^@\s]+@/gi, '$1://$2:<hidden>@'],
  [/([?&#](?:k|key|token|access_token|refresh_token|apikey|api_key|secret|password|sig|signature)=)[^\s&#"'<>]+/gi, '$1<hidden>'],
  [/\b(service_role_key|device_secret|jwt_secret|password|passwd|secret|token|api[_-]?key)(\s*[:=]\s*)(['"]?)[^\s'"]{12,}\3/gi, '$1$2<hidden>'],
  [/\b([a-z0-9]{6})[a-z0-9]{14}(\.supabase\.(co|com|in|red))\b/g, '$1..$2'],
]
export function localScrub(text) {
  let t = String(text == null ? '' : text)
  for (const [re, to] of PATTERNS) t = t.replace(re, to)
  return t
}
// one text field: injected scrub, local patterns, then the commit hook's own scanner as the last word
export const cleanText = (v, scrub, max = 300) => {
  let t = localScrub(scrub ? scrub(String(v == null ? '' : v)) : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
  if (scanText(t).length) t = '<removed: looked like a credential>'
  return t.length > max ? t.slice(0, max - 3) + '...' : t
}

// ---------- dependency graph ----------
// returns the ids along a cycle ([a, b, a]) or null
export function findCycle(tasks) {
  const deps = new Map(tasks.map(t => [t.id, t.dependsOn || []])), mark = new Map(), stack = []
  const visit = id => {
    mark.set(id, 1); stack.push(id)
    for (const d of deps.get(id) || []) {
      if (!deps.has(d)) continue
      if (mark.get(d) === 1) return [...stack.slice(stack.indexOf(d)), d]
      if (!mark.get(d)) { const c = visit(d); if (c) return c }
    }
    mark.set(id, 2); stack.pop(); return null
  }
  for (const t of tasks) if (!mark.get(t.id)) { const c = visit(t.id); if (c) return c }
  return null
}

// ---------- the queue ----------
// opts: scrub (text => text), leaseMinutes (30), now (() => ms), alive (task => true | false | null, overrides the pid check),
//       lockDir (default LL_HOME/locks), lockWaitMs (15000)
export function openTasks(site, opts = {}) {
  const file = taskFile(site), leaseMs = (opts.leaseMinutes ?? 30) * 60000, now = opts.now || Date.now, scrub = opts.scrub
  const iso = () => new Date(now()).toISOString()
  const lockPath = path.join(opts.lockDir || path.join(LL_HOME(), 'locks'), 'tasks-' + crypto.createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 16) + '.lock')

  const read = () => {
    let raw
    try { raw = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code === 'ENOENT') return { version: 1, updated: null, tasks: [] }; throw e }
    let j; try { j = JSON.parse(raw) } catch { throw new Error(`${path.relative(site, file)} is not valid JSON; fix it by hand (nothing was changed)`) }
    if (!j || !Array.isArray(j.tasks)) throw new Error(`${path.relative(site, file)} has no tasks list; fix it by hand (nothing was changed)`)
    return j
  }
  const write = j => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    j.version = 1; j.updated = iso(); j.tasks = j.tasks.map(normalize)
    const body = JSON.stringify(j, null, 1) + '\n'
    if (scanText(body).length) throw new Error('the task file still looked like it held a credential after filtering, so it was NOT written')
    const tmp = path.join(path.dirname(file), `.tasks.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
    try { fs.writeFileSync(tmp, body); fs.renameSync(tmp, file) } finally { try { fs.unlinkSync(tmp) } catch {} }
  }

  // the lock: one writer at a time across processes
  const lockRead = p => { try { return fs.readFileSync(p, 'utf8') } catch { return null } }
  const lockAge = () => { try { return Date.now() - fs.statSync(lockPath).mtimeMs } catch { return 0 } }
  const lockStale = raw => { let l; try { l = JSON.parse(raw) } catch { return lockAge() > 5000 }   // damaged: only once it is clearly old
    if (Date.now() - (l.at || 0) > 60000) return true
    return l.host === hostTag() && !pidAlive(l.pid) }
  function withLock(fn) {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
    const me = JSON.stringify({ pid: process.pid, host: hostTag(), at: Date.now(), n: crypto.randomBytes(6).toString('hex') }), until = Date.now() + (opts.lockWaitMs ?? 15000)
    for (;;) {
      // the lock appears with its content in one step (hard link of a finished temp file), so nobody ever reads it half-written
      const pre = lockPath + '.new.' + process.pid + '.' + crypto.randomBytes(3).toString('hex')
      fs.writeFileSync(pre, me, { mode: 0o600 })
      try { fs.linkSync(pre, lockPath); break }
      catch (e) {
        if (e.code !== 'EEXIST') throw e
        const cur = lockRead(lockPath)
        if (cur !== null && lockStale(cur)) {
          // take it over by moving it aside; if what we moved was not the stale lock we saw (someone took over first), put it back
          const aside = lockPath + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex')
          try { fs.renameSync(lockPath, aside); const got = lockRead(aside)
            if (got === cur) fs.unlinkSync(aside); else { try { fs.linkSync(aside, lockPath) } catch {} fs.unlinkSync(aside) } } catch {}
          continue
        }
        if (Date.now() > until) throw new Error('the task file is locked by another process (' + (cur || '?').slice(0, 80) + ')')
        sleepSync(3 + Math.floor(Math.random() * 12))
      } finally { try { fs.unlinkSync(pre) } catch {} }
    }
    try { const j = read(), r = fn(j); if (r && r.write !== false) write(j); return r && 'value' in r ? r.value : r }
    finally { if (lockRead(lockPath) === me) try { fs.unlinkSync(lockPath) } catch {} }
  }
  const mutate = fn => withLock(j => ({ value: fn(j) }))
  const fail_ = msg => { const e = new Error(msg); e.refused = true; throw e }

  function normalize(t) {
    const s = (v, max) => v == null || v === '' ? null : cleanText(v, scrub, max)
    const out = {
      id: t.id, title: s(t.title, 160) || t.id, workstream: s(t.workstream, 40) || 'general',
      status: STATUSES.includes(t.status) ? t.status : 'todo',
      dependsOn: [...new Set((t.dependsOn || []).map(String))],
      needsFounder: !!t.needsFounder, founderReason: t.needsFounder ? s(t.founderReason, 200) : null,
      tests: [...new Set((t.tests || []).map(String).filter(x => SUITE.test(x)))],
      attempts: Number.isInteger(t.attempts) && t.attempts > 0 ? t.attempts : 0,
      lastError: s(t.lastError, 300), blockedReason: t.status === 'blocked' ? s(t.blockedReason, 200) : null,
      owner: s(t.owner, 60), ownerPid: Number.isInteger(t.ownerPid) ? t.ownerPid : null, ownerHost: t.ownerHost ? String(t.ownerHost).replace(/[^a-f0-9]/g, '').slice(0, 10) : null,
      startedAt: t.startedAt || null, leaseAt: t.leaseAt || null, finishedAt: t.finishedAt || null,
      commit: t.commit ? (/^[0-9a-f]{7,40}$/.test(String(t.commit)) ? String(t.commit) : s(t.commit, 40)) : null,
      notes: s(t.notes, 300),
    }
    if (t.reclaimedFrom) out.reclaimedFrom = s(t.reclaimedFrom, 60)
    return out
  }
  const byId = (j, id) => j.tasks.find(t => t.id === id)
  const must = (j, id) => byId(j, id) || fail_('no task ' + id)
  const depsDone = (j, t) => t.dependsOn.every(d => (byId(j, d) || {}).status === 'done')
  // is the session holding t alive? true / false / null (cannot tell)
  const ownerAlive = t => { if (opts.alive) { const a = opts.alive(t); if (a !== undefined) return a }
    if (t.ownerPid && t.ownerHost === hostTag()) return pidAlive(t.ownerPid)
    return null }
  const reclaimable = t => { if (t.status !== 'doing') return false
    const a = ownerAlive(t); if (a === false) return true; if (a === true) return false
    return now() - Date.parse(t.leaseAt || t.startedAt || 0) > leaseMs }

  function checkGraph(tasks) {
    const ids = new Set(tasks.map(t => t.id))
    for (const t of tasks) for (const d of t.dependsOn) { if (d === t.id) fail_(`${t.id} cannot depend on itself`); if (!ids.has(d)) fail_(`${t.id} depends on unknown task ${d}`) }
    const c = findCycle(tasks); if (c) fail_('refused: that would make a dependency cycle ' + c.join(' -> '))
  }
  const nextId = j => { let n = 0; for (const t of j.tasks) { const m = /^T-(\d+)$/.exec(t.id); if (m) n = Math.max(n, +m[1]) } return 'T-' + String(n + 1).padStart(3, '0') }
  const make = (j, x) => {
    const id = x.id == null ? nextId(j) : String(x.id)
    if (!ID.test(id)) fail_('a task id is letters, digits, dot, dash or underscore (max 48): ' + cleanText(id, scrub, 60))
    if (byId(j, id)) fail_('task ' + id + ' already exists')
    if (!x.title) fail_('a task needs a title')
    return normalize({ ...x, id, status: x.status && STATUSES.includes(x.status) ? x.status : 'todo', attempts: x.attempts || 0, owner: null, ownerPid: null, startedAt: null, leaseAt: null })
  }

  const api = {
    file, lockPath,
    load: () => read(),
    list: (f = {}) => read().tasks.filter(t => (!f.status || [].concat(f.status).includes(t.status)) && (!f.workstream || t.workstream === f.workstream) && (f.founder === undefined || t.needsFounder === !!f.founder)),
    get: id => read().tasks.find(t => t.id === id) || null,
    // add one task; returns it. Unknown dependencies and cycles are refused.
    add: x => mutate(j => { const t = make(j, x); const all = [...j.tasks, t]; checkGraph(all); j.tasks.push(t); return t }),
    // add several at once (they may refer to each other); existing ids are skipped when skipExisting
    addMany: (xs, { skipExisting = false } = {}) => mutate(j => {
      const added = [], skipped = []
      for (const x of xs) { if (skipExisting && x.id != null && byId(j, String(x.id))) { skipped.push(String(x.id)); continue } const t = make({ tasks: [...j.tasks, ...added] }, x); added.push(t) }
      checkGraph([...j.tasks, ...added]); j.tasks.push(...added); return { added: added.map(t => t.id), skipped }
    }),
    // change title, workstream, dependsOn, tests, needsFounder, founderReason, notes (not status: use the verbs)
    edit: (id, patch) => mutate(j => {
      const t = must(j, id), allowed = ['title', 'workstream', 'dependsOn', 'tests', 'needsFounder', 'founderReason', 'notes']
      const n = normalize({ ...t, ...Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.includes(k))) })
      checkGraph(j.tasks.map(x => x.id === id ? n : x)); Object.assign(t, n); return n
    }),
    next: ({ includeStale = true } = {}) => { const j = read()
      const t = j.tasks.find(t => !t.needsFounder && depsDone(j, t) && (t.status === 'todo' || t.status === 'failed' || (includeStale && reclaimable(t))))
      return t ? { ...t, reclaimable: t.status === 'doing' } : null },
    runnable: (max = 5) => { const j = read(); return j.tasks.filter(t => !t.needsFounder && depsDone(j, t) && (t.status === 'todo' || t.status === 'failed' || reclaimable(t))).slice(0, max) },
    stale: () => read().tasks.filter(reclaimable),
    // claim a task. Returns { ok, task, reclaimed } or { ok: false, reason }. pid: record it only from a long-lived process.
    start: (id, session, { pid = null, founder = false } = {}) => withLock(j => {
      const t = byId(j, id), no = reason => ({ write: false, value: { ok: false, reason } })
      if (!session) return no('a session id is needed')
      if (!t) return no('no task ' + id)
      if (t.needsFounder && !founder) return no(`${id} needs the founder: ${t.founderReason || 'see the task'}`)
      if (t.status === 'done') return no(id + ' is already done')
      if (t.status === 'blocked') return no(`${id} is blocked: ${t.blockedReason || ''}`)
      const waiting = t.dependsOn.filter(d => (byId(j, d) || {}).status !== 'done'); if (waiting.length) return no(`${id} waits for ${waiting.join(', ')}`)
      let reclaimed = null
      if (t.status === 'doing') {
        if (t.owner === cleanText(session, scrub, 60)) { t.leaseAt = iso(); if (pid) { t.ownerPid = pid; t.ownerHost = hostTag() } return { value: { ok: true, task: normalize(t), reclaimed: null } } }
        if (!reclaimable(t)) return no(`${id} is held by session ${t.owner} (lease from ${t.leaseAt})`)
        reclaimed = t.owner
      }
      Object.assign(t, { status: 'doing', owner: session, ownerPid: pid || null, ownerHost: pid ? hostTag() : null, startedAt: iso(), leaseAt: iso(), finishedAt: null, reclaimedFrom: reclaimed || undefined })
      if (!reclaimed) delete t.reclaimedFrom
      return { value: { ok: true, task: normalize(t), reclaimed } }
    }),
    heartbeat: (id, session) => withLock(j => { const t = byId(j, id)
      if (!t || t.status !== 'doing' || t.owner !== cleanText(session, scrub, 60)) return { write: false, value: false }
      t.leaseAt = iso(); return { value: true } }),
    finish: (id, { commit = null, notes } = {}) => mutate(j => { const t = must(j, id)
      Object.assign(t, { status: 'done', finishedAt: iso(), commit: commit || t.commit, lastError: null, owner: null, ownerPid: null, ownerHost: null, leaseAt: null, blockedReason: null })
      if (notes !== undefined) t.notes = notes; return normalize(t) }),
    // a failed attempt; after MAX_ATTEMPTS the task is blocked so no session loops on it
    fail: (id, err) => mutate(j => { const t = must(j, id), msg = cleanText(err && err.message ? err.message : err, scrub, 300) || 'failed'
      t.attempts = (t.attempts || 0) + 1; t.lastError = msg; t.finishedAt = iso(); Object.assign(t, { owner: null, ownerPid: null, ownerHost: null, leaseAt: null })
      if (t.attempts >= MAX_ATTEMPTS) { t.status = 'blocked'; t.blockedReason = `failed ${t.attempts} times; last error: ${msg}` } else t.status = 'failed'
      return normalize(t) }),
    block: (id, reason) => mutate(j => { const t = must(j, id); Object.assign(t, { status: 'blocked', blockedReason: reason || 'blocked', owner: null, ownerPid: null, ownerHost: null, leaseAt: null }); return normalize(t) }),
    // back to todo with a fresh attempt count (the last error is kept for the next session to read)
    unblock: id => mutate(j => { const t = must(j, id); Object.assign(t, { status: 'todo', blockedReason: null, attempts: 0 }); return normalize(t) }),
    remove: id => mutate(j => { must(j, id); const users = j.tasks.filter(t => t.dependsOn.includes(id)).map(t => t.id); if (users.length) fail_(`${id} is needed by ${users.join(', ')}`); j.tasks = j.tasks.filter(t => t.id !== id); return true }),
    counts: (tasks = read().tasks) => Object.fromEntries(STATUSES.map(s => [s, tasks.filter(t => t.status === s).length])),
    // a few lines for a handoff or the terminal
    summary: (maxLines = 15) => {
      const j = read(), c = api.counts(j.tasks), L = []
      L.push(`Tasks: ${j.tasks.length} (` + STATUSES.map(s => `${s} ${c[s]}`).join(', ') + ')')
      for (const t of j.tasks.filter(t => t.status === 'doing')) L.push(`doing ${t.id} ${t.title} [${t.owner}${reclaimable(t) ? ', lease expired' : ''}]`)
      for (const t of api.runnable(5).filter(t => t.status !== 'doing')) L.push(`next  ${t.id} ${t.title}${t.status === 'failed' ? ` (retry ${t.attempts + 1}/${MAX_ATTEMPTS}: ${t.lastError})` : ''}`)
      for (const t of j.tasks.filter(t => t.status === 'blocked')) L.push(`blocked ${t.id} ${t.title}: ${t.blockedReason || ''}`)
      for (const t of j.tasks.filter(t => t.needsFounder && t.status !== 'done')) L.push(`founder ${t.id} ${t.title}${t.founderReason ? ': ' + t.founderReason : ''}`)
      const out = L.map(l => l.length > 160 ? l.slice(0, 157) + '...' : l)
      if (out.length > maxLines) { const more = out.length - maxLines + 1; out.length = maxLines - 1; out.push(`(${more} more lines: ll tasks list)`) }
      return out.join('\n')
    },
    // load the seed file's tasks, keeping any already in the queue
    importSeed: seed => { const s = typeof seed === 'string' ? JSON.parse(fs.readFileSync(seed, 'utf8')) : seed; return api.addMany(Array.isArray(s) ? s : s.tasks, { skipExisting: true }) },
    reclaimable, hostTag,
  }
  return api
}
