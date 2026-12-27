// What a page inside a Bridge window may do. The rules only, no Electron in here, so test/winguard.mjs can check them.
//   own page: this computer's Bridge (http://localhost:<port>) or livelobbi.com
//   any other page can appear only inside a frame of ours (the Essentials browser panel's live view, YouTube) and gets nothing
const SITE = 'https://livelobbi.com'
const originOf = u => { try { return new URL(String(u)).origin } catch { return '' } }
// may a window go to this address? By its real origin: http://localhost:8787@evil.example/ starts with the right letters and is not ours
const isBridge = (u, port) => !!port && originOf(u) === 'http://localhost:' + port
const isOwn = (u, port) => isBridge(u, port) || originOf(u) === SITE
// links that leave for the normal browser: https only, and no page can open them by the dozen (at most 3 in 10 seconds)
function makeOpener(open, { now = Date.now, max = 3, per = 10000 } = {}) {
  let at = []
  return u => { let p; try { p = new URL(String(u)) } catch { return false } if (p.protocol !== 'https:') return false
    const t = now(); at = at.filter(x => t - x < per); if (at.length >= max) return false; at.push(t); open(p.href); return true }
}
// what our own pages use: copy buttons, the microphone and camera, LobbiView's full screen and keeping the screen awake
const ALLOWED = ['clipboard-sanitized-write', 'clipboard-read', 'media', 'notifications', 'fullscreen', 'screen-wake-lock']
const mayAsk = (perm, from, port) => ALLOWED.includes(perm) && isOwn(from, port)
module.exports = { SITE, isBridge, isOwn, makeOpener, mayAsk, ALLOWED }
