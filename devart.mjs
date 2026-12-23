// Unreleased theme art, for the team only. The pictures are never on the website: this Bridge hands them to LiveLobbi's own
// pages on this computer from a folder the owner put here, and only while the linked account is on the team (feature diag,
// which never opens past the team: features.mjs TEAM_ONLY). For everyone else, and without the folder, the answer is 404
// and the pages keep the current art.
//   address  /dev-art/<theme>-next/<dark|light>/<file>.webp (or set.json, and the g, q, rig and tile folders)
//   folder   dev-art in the Bridge's data folder, or "LiveLobbi Dev Art" in Downloads
import fs from 'fs'; import os from 'os'; import path from 'path'
const FILE = /^\/dev-art\/([a-z0-9_]{2,60}-next\/(?:dark|light)\/(?:set\.json|(?:(?:g|q|rig|tile)\/)?[A-Za-z0-9]{1,20}\.webp))$/
export function makeDevArt({ HOME, can, dirs = [path.join(HOME, 'dev-art'), path.join(os.homedir(), 'Downloads', 'LiveLobbi Dev Art')] }) {
  return (pathname, res, cors, local) => {
    if (!pathname.startsWith('/dev-art/')) return false
    const no = () => { res.writeHead(404, { ...cors, 'Cache-Control': 'no-store' }); res.end('Not found'); return true }
    const m = FILE.exec(pathname); if (!m || !local) return no()
    let ok = false; try { ok = can() === true } catch {}
    if (!ok) return no()
    for (const d of dirs) {
      try {
        const b = fs.readFileSync(path.join(d, m[1]))
        res.writeHead(200, { ...cors, 'Content-Type': m[1].endsWith('.json') ? 'application/json' : 'image/webp', 'Cache-Control': 'no-store' }); res.end(b); return true
      } catch {}
    }
    return no()
  }
}
