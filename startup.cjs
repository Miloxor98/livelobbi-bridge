// What the Bridge's window says while it starts, and when it cannot (START-1). Plain words, always a way out: before this a
// Bridge with a missing or damaged part showed "Starting the Bridge..." for ever. No Electron in here, so it is tested.
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
// a button is a link to this address; main.cjs catches it before anything is opened
const GO = 'http://bridge.invalid/'
const page = body => 'data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><meta charset="utf-8"><title>LiveLobbi Bridge</title><style>body{margin:0;background:#0d0820;color:#fff;font:600 16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}main{max-width:340px;padding:28px;text-align:center}h1{font-size:21px;margin:0 0 10px}p{margin:0 0 14px;color:#e4defa;font-weight:500}a{display:block;margin:10px 0 0;padding:13px;border-radius:12px;background:#b59dff;color:#1a1040;text-decoration:none;font-weight:700}a.q{background:#2a2150;color:#fff}small{display:block;margin-top:18px;color:#b9b0dc;font-weight:500;overflow-wrap:anywhere}</style><main>' + body + '</main>')
const starting = () => page('<h1>Starting the Bridge...</h1>')
const slow = () => page('<h1>Still starting...</h1><p>This is taking longer than usual. It can happen right after an update or when the computer is busy.</p><a href="' + GO + 'again">Start it again</a><a class="q" href="' + GO + 'quit">Turn it off</a>')
// why: the error. Its technical line is shown small, without the person's folder names.
function reason(e, home = '') { let t = String((e && e.message) || e || 'unknown').split('\n')[0]; if (home) t = t.split(home).join('~'); return t.replace(/file:\/\/\S*\/(resources|app\.asar)\//g, '').replace(/[A-Za-z0-9+/_=-]{32,}/g, '...').slice(0, 160) }
function failed(e, home) { const missing = /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|ENOENT|SyntaxError|Unexpected (token|end)/.test(String((e && (e.code + ' ' + e.name + ' ' + e.message)) || e))
  return page('<h1>The Bridge could not start</h1><p>' + (missing ? 'Part of the app is missing or damaged. Downloading it again fixes this.' : 'Something went wrong while it was starting.') + ' Your settings are safe.</p><a href="' + GO + 'again">Try again</a><a class="q" href="' + GO + 'download">Download it again</a><a class="q" href="' + GO + 'quit">Turn it off</a><small>' + esc(reason(e, home)) + '</small>') }
const pressed = url => String(url).startsWith(GO) ? String(url).slice(GO.length).replace(/[^a-z]/g, '') : ''
module.exports = { starting, slow, failed, reason, pressed, GO }
