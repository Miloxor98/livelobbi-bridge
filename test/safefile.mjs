// Settings files are saved in one step (SAFE-1): a save that fails or is cut short leaves the old file whole, never half a
// file; and every settings file the Bridge keeps is saved this way (a new bare writeFileSync of JSON settings fails here).
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { writeAtomic, keepGood } from '../safefile.mjs'
const T = tally('safefile'), ok = T.ok
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'llsf-')), F = path.join(D, 'sets.json')
writeAtomic(F, JSON.stringify({ a: 1 })); ok(JSON.parse(fs.readFileSync(F, 'utf8')).a === 1, 'a first save writes the file')
writeAtomic(F, JSON.stringify({ a: 2 })); ok(JSON.parse(fs.readFileSync(F, 'utf8')).a === 2, 'a second save replaces it')
ok(fs.readdirSync(D).join() === 'sets.json', 'nothing is left beside it afterwards')
// a save that cannot be written (here: contents that cannot be turned into bytes) throws and leaves the old file whole
let threw = false; try { writeAtomic(F, { not: 'text' }) } catch { threw = true }
ok(threw && JSON.parse(fs.readFileSync(F, 'utf8')).a === 2 && fs.readdirSync(D).join() === 'sets.json', 'a failed save leaves the old file whole and no leftovers')
// the save is cut short after the new contents were written but before they took the file's place: the file is still the old one
{ const real = fs.renameSync; fs.renameSync = () => { throw new Error('power cut') }; let t2 = false; try { writeAtomic(F, JSON.stringify({ a: 3 })) } catch { t2 = true } fs.renameSync = real
  ok(t2 && JSON.parse(fs.readFileSync(F, 'utf8')).a === 2, 'cut short before the switch: the file still holds the old settings, readable') }
// a folder that does not exist yet is made
const G = path.join(D, 'new', 'deep', 'x.json'); writeAtomic(G, '{}'); ok(fs.readFileSync(G, 'utf8') === '{}', 'the folder is made when it is missing')
// the mode is kept (private files stay private)
if (process.platform !== 'win32') { const P = path.join(D, 'p.json'); writeAtomic(P, '{}', { mode: 0o600 }); ok((fs.statSync(P).mode & 0o777) === 0o600, 'a private file is saved private') }
// the last good copy (UPG-2)
{ const H = fs.mkdtempSync(path.join(os.tmpdir(), 'llgood-')), f = path.join(H, 'flow.json'), rd = p => fs.readFileSync(p, 'utf8'), put = (p, v) => writeAtomic(p, v, { mode: 0o600 })
  put(f, '{"rules":[1,2,3]}'); put(path.join(H, 'voice/config.json'), '{"a":1}'); ok(!keepGood(H, { restore: true }).length && rd(path.join(H, 'last-good/flow.json')) === '{"rules":[1,2,3]}' && rd(path.join(H, 'last-good/voice/config.json')) === '{"a":1}', 'readable settings are copied at start')
  fs.writeFileSync(f, ''); const r = keepGood(H, { restore: true }); ok(r.join() === 'flow.json' && rd(f) === '{"rules":[1,2,3]}' && fs.existsSync(f + '.damaged'), 'an empty file after a power cut comes back from its copy, and the damaged one is kept')
  fs.writeFileSync(f, '{"rules":[1,'); ok(!keepGood(H).length && rd(path.join(H, 'last-good/flow.json')) === '{"rules":[1,2,3]}', 'a damaged file never replaces the good copy'); keepGood(H, { restore: true })
  fs.unlinkSync(f); keepGood(H, { restore: true }); ok(!fs.existsSync(f), 'a file that was removed is not brought back')
  if (process.platform !== 'win32') ok((fs.statSync(path.join(H, 'last-good/voice/config.json')).mode & 0o777) === 0o600, 'a private file\'s copy is private too')
  fs.rmSync(H, { recursive: true, force: true }) }
// every module: JSON settings are not saved with a bare writeFileSync any more
const ROOT = new URL('../', import.meta.url), bare = []
for (const f of fs.readdirSync(ROOT).filter(f => /\.mjs$/.test(f) && f !== 'safefile.mjs')) {
  const lines = fs.readFileSync(new URL(f, ROOT), 'utf8').split('\n')
  lines.forEach((l, i) => { for (const m of l.matchAll(/fs\.writeFileSync\(([^,]+),\s*JSON\.stringify/g)) { if (/\.tmp'?\s*$|tmp$/i.test(m[1].trim()) || /\+ '\.tmp'/.test(m[1])) continue
    // a one-off export a person asked for (not settings the Bridge reads back at start) may stay as it is
    if (f === 'capture.mjs' || /renameSync/.test(l)) continue   // already written beside and switched in one step
    bare.push(f + ':' + (i + 1)) } })
}
ok(!bare.length, 'no settings file is saved with a bare writeFileSync' + (bare.length ? ': ' + bare.join(', ') : ''))
fs.rmSync(D, { recursive: true, force: true })
const { fail } = T.done(); process.exit(fail ? 1 : 0)
