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
