// Privacy for streaming: what to hide while the Bridge window might be on camera or in a screen capture.
//   hide:    blur the account name, private links and keys in the Bridge window (default on; "Show for 10 seconds" peeks)
//   protect: ask the operating system to keep the Bridge's own windows out of screenshots and screen capture
//            (Windows and Mac; it does nothing on other systems, and a capture program may ignore it)
// The choice is kept in one small file next to the Bridge's other settings. Nothing here is a secret.
const fs = require('fs')
const DEFAULT = { hide: true, protect: false }
function makePrivacy(file) {
  let cur = { ...DEFAULT }
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (typeof j.hide === 'boolean') cur.hide = j.hide; if (typeof j.protect === 'boolean') cur.protect = j.protect } catch {}
  return {
    get: () => ({ ...cur }),
    // only the two known yes/no values are taken; anything else is ignored
    set(patch) { const n = { ...cur }; if (patch && typeof patch.hide === 'boolean') n.hide = patch.hide; if (patch && typeof patch.protect === 'boolean') n.protect = patch.protect
      const changed = n.hide !== cur.hide || n.protect !== cur.protect; cur = n; if (changed) { try { fs.writeFileSync(file, JSON.stringify(cur)) } catch {} } return { ...cur } },
    // applies protect to a window (and is called again for every new window)
    applyTo(win) { try { if (win && !win.isDestroyed()) win.setContentProtection(!!cur.protect) } catch {} },
    undo: () => { cur = { ...DEFAULT }; return { ...cur } }
  }
}
module.exports = { makePrivacy, DEFAULT }
