// Saving a settings file so a crash, a power cut or quitting the Bridge half way through never leaves it cut short.
// The new contents go to a file beside it first, and only then take the old file's place in one step: at every moment the
// name holds either the whole old file or the whole new one. Before this, a save cut short left a file that could not be
// read, and at the next start the Bridge began again from nothing (layout sets, LobbiFlow rules, the clip list). (SAFE-1)
//   writeAtomic(file, text, { mode })   throws like fs.writeFileSync if it cannot be saved; the old file is untouched then
import fs from 'fs'
import path from 'path'
let n = 0
export function writeAtomic(file, data, opts) {
  const tmp = file + '.' + process.pid + '.' + (++n) + '.tmp'
  try {
    try { fs.writeFileSync(tmp, data, opts) } catch (e) { if (e && e.code === 'ENOENT') { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, data, opts) } else throw e }
    fs.renameSync(tmp, file)
  } catch (e) { try { fs.unlinkSync(tmp) } catch {} throw e }
}
// The safety net under that (UPG-2): a last good copy of every settings file, in <data>/last-good. Called once at start,
// before anything reads its settings: a file that can be read is copied there; one that cannot (a power cut, a full or failing
// disk) is put back from its copy, and the damaged one is kept beside it as <name>.damaged. Called again now and then while the
// Bridge runs, so the copy is never old. A file that is simply not there is left alone: the creator may have removed it.
export const SETTINGS = ['bridge.json', 'flow.json', 'sets.json', 'layout.json', 'songs.json', 'setup.json', 'battletools.json', 'test.json', 'float.json', 'school.json', 'live.json', 'live_history.json', 'voice/config.json', 'moments/moments.json']
export function keepGood(home, { restore = false, files = SETTINGS } = {}) {
  const back = [], good = f => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return !!j && typeof j === 'object' } catch { return false } }
  const put = (from, to) => { const mode = fs.statSync(from).mode & 0o777; writeAtomic(to, fs.readFileSync(from), { mode }) }
  for (const f of files) { const file = path.join(home, f), copy = path.join(home, 'last-good', f)
    try {
      if (!fs.existsSync(file)) continue
      if (good(file)) { if (!fs.existsSync(copy) || fs.statSync(copy).mtimeMs < fs.statSync(file).mtimeMs) put(file, copy); continue }
      if (!restore || !good(copy)) continue
      fs.copyFileSync(file, file + '.damaged'); put(copy, file); back.push(f)
    } catch {} }
  return back
}
