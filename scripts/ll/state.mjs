// Where `ll` keeps what it knows between runs: ~/.livelobbi-dev (never inside a repo, never the real Bridge's folder).
//   state.json    setup progress and non-secret settings (staging project id, folders, what has been verified)
//   lock          one hosted or local check at a time
//   cooldown      when the server's per-minute refusal (after the made-up-keys test) is over
//   journal.json  a staging change that must be put back (the lockdown rehearsal), so a crash cannot leave it switched on
//   logs/         full output of runs (never committed); reports go to the site repo's QA/reports
import fs from 'fs'; import path from 'path'
import { LL_HOME } from './guard.mjs'
const f = n => path.join(LL_HOME(), n)
export const home = () => { fs.mkdirSync(path.join(LL_HOME(), 'logs'), { recursive: true, mode: 0o700 }); return LL_HOME() }
const readJ = (n, d) => { try { return JSON.parse(fs.readFileSync(f(n), 'utf8')) } catch { return d } }
const writeJ = (n, v) => { home(); const t = f(n) + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2), { mode: 0o600 }); fs.renameSync(t, f(n)) }   // whole file or nothing
export const getState = () => readJ('state.json', { steps: {} })
export const setState = patch => { const s = { ...getState(), ...patch }; writeJ('state.json', s); return s }
export const stepDone = (name, info = true) => { const s = getState(); s.steps = { ...s.steps, [name]: { at: new Date().toISOString(), info } }; writeJ('state.json', s) }
export const stepClear = name => { const s = getState(); if (s.steps) delete s.steps[name]; writeJ('state.json', s) }

const alive = pid => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
// One run at a time. A lock left by a run that no longer exists is taken over; a live one is never broken.
export function lock(what) {
  home()
  for (let i = 0; i < 2; i++) {
    try { const fd = fs.openSync(f('lock'), 'wx', 0o600); fs.writeSync(fd, JSON.stringify({ pid: process.pid, what, at: Date.now() })); fs.closeSync(fd)
      const release = () => { try { if (readJ('lock', {}).pid === process.pid) fs.unlinkSync(f('lock')) } catch {} }
      process.once('exit', release); return { ok: true, release } }
    catch (e) { if (e.code !== 'EEXIST') throw e
      const cur = readJ('lock', null)
      if (cur && alive(cur.pid)) return { ok: false, held: cur }
      try { fs.unlinkSync(f('lock')) } catch {} }   // stale: its process is gone
  }
  return { ok: false, held: readJ('lock', {}) }
}
export const lockInfo = () => { const cur = readJ('lock', null); return cur ? { ...cur, alive: alive(cur.pid) } : null }
export const clearStaleLock = () => { const cur = lockInfo(); if (cur && !cur.alive) { try { fs.unlinkSync(f('lock')) } catch {} return true } return false }

// The relay check's last test makes the server refuse every key call from this network for a minute.
export const setCooldown = (ms = 65000) => writeJ('cooldown', { until: Date.now() + ms })
export const cooldownLeft = () => Math.max(0, (readJ('cooldown', { until: 0 }).until || 0) - Date.now())

export const getJournal = () => readJ('journal.json', null)
export const setJournal = j => writeJ('journal.json', j)
export const clearJournal = () => { try { fs.unlinkSync(f('journal.json')) } catch {} }
export const logFile = name => path.join(home(), 'logs', name)
