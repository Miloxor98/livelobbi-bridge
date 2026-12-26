// The rules for pages inside the Bridge's windows (winguard.cjs), and that main.cjs puts them on every window before one opens.
import fs from 'fs'
import G from '../winguard.cjs'
import { tally } from './tally.mjs'
const T = tally('winguard'), ok = T.ok, P = 8787
ok(G.isBridge('http://localhost:8787/control#fx', P) && G.isBridge('http://localhost:8787', P), 'the Bridge\'s own pages stay in the window')
for (const u of ['http://localhost:8787@evil.example/', 'http://localhost:87870/', 'http://localhost:8787.evil.example/', 'https://localhost:8787/', 'http://127.0.0.1:8787/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', '', null]) ok(!G.isBridge(u, P), 'WIN-1 not the Bridge: ' + u)
ok(!G.isBridge('http://localhost:0/', 0), 'before the Bridge is up no address counts as its own')
{ let t = 0; const out = [], open = G.makeOpener(u => out.push(u), { now: () => t })
  for (const u of ['http://x.example/', 'file:///Applications', 'smb://x/y', 'ms-msdt:/id', 'javascript:1', 'nonsense']) open(u); ok(!out.length, 'only https addresses leave for the normal browser')
  for (let i = 0; i < 40; i++) open('https://spam.example/' + i); ok(out.length === 3, 'WIN-3 a page that opens 40 windows gets 3'); t = 10001; ok(open('https://livelobbi.com/app/') && out.length === 4, 'and links work again ten seconds later') }
for (const p of ['media', 'clipboard-sanitized-write', 'clipboard-read', 'notifications', 'fullscreen', 'screen-wake-lock']) ok(G.mayAsk(p, 'http://localhost:8787/lobbiview/', P) && G.mayAsk(p, 'https://livelobbi.com', P), 'our own pages may use ' + p)
ok(G.ALLOWED.every(p => !G.mayAsk(p, 'https://chat.example/box', P) && !G.mayAsk(p, 'https://livelobbi.com.evil.example', P) && !G.mayAsk(p, '', P)), 'WIN-2 a page of somebody else gets nothing, whatever it asks')
ok(['openExternal', 'geolocation', 'display-capture', 'usb', 'hid', 'serial', 'midi', 'fileSystem', 'unknown'].every(p => !G.mayAsk(p, 'http://localhost:8787/', P)), 'and nothing is given that no page of ours uses')
const m = fs.readFileSync(new URL('../main.cjs', import.meta.url), 'utf8')
ok(/app\.on\('web-contents-created'/.test(m) && (m.match(/setWindowOpenHandler/g) || []).length === 1, 'every window gets the same rule for new windows, in one place')
ok(m.indexOf('guardPermissions(session.defaultSession)') > 0 && m.indexOf('guardPermissions(session.defaultSession)') < m.indexOf('if (!hidden) create()'), 'WIN-2 permissions are guarded before the first window opens')
ok((m.match(/new BrowserWindow\(/g) || []).length === (m.match(/sandbox: true/g) || []).length && !/nodeIntegration: true|webSecurity: false|contextIsolation: false|webviewTag|enableRemoteModule/.test(m), 'every window is sandboxed, with no unsafe setting')
T.done(); process.exit(T.fail ? 1 : 0)
