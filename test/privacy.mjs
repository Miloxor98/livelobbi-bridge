// Privacy for streaming (Bridge): hide private details in the window, hide the window from screen capture.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { createRequire } from 'module'
import { tally } from './tally.mjs'
const T = tally('privacy'), ok = T.ok, require = createRequire(import.meta.url)
const { makePrivacy, DEFAULT } = require('../privacy.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llpriv-')), file = path.join(dir, 'privacy.json')
// defaults: details hidden, window not hidden from capture (it can break some capture setups, so it is the creator's choice)
let p = makePrivacy(file)
ok(p.get().hide === true && p.get().protect === false, 'default: private details hidden, window capture protection off')
ok(!fs.existsSync(file), 'nothing is written until a choice changes')
// only real yes/no values are taken
p.set({ hide: 'no', protect: 1 }); ok(p.get().hide === true && p.get().protect === false, 'text and numbers are ignored')
p.set({ protect: true }); ok(p.get().protect === true && p.get().hide === true, 'one value can change without the other')
const saved = JSON.parse(fs.readFileSync(file, 'utf8')); ok(Object.keys(saved).sort().join() === 'hide,protect', 'the file holds only the two yes/no values (no names, keys or links)')
p = makePrivacy(file); ok(p.get().protect === true, 'the choice is remembered after a restart')
fs.writeFileSync(file, '{broken'); ok(makePrivacy(file).get().hide === true, 'a damaged file falls back to the safe default')
// applies to every window, once more for each new one; a closed window is skipped without an error
const calls = []; const win = on => ({ isDestroyed: () => false, setContentProtection: v => calls.push(v) })
p = makePrivacy(file); p.set({ protect: true }); p.applyTo(win()); p.set({ protect: false }); p.applyTo(win())
ok(calls.join() === 'true,false', 'applyTo sets capture protection on a window from the current choice')
p.applyTo({ isDestroyed: () => true, setContentProtection: () => { throw new Error('closed') } }); p.applyTo(null); ok(true, 'a closed or missing window is skipped')
ok(p.undo().hide === DEFAULT.hide && p.undo().protect === false, 'undo puts the defaults back')
// the Bridge window: the private places are marked, the route is the Bridge window only, and the page script still parses
const core = fs.readFileSync(new URL('../core.mjs', import.meta.url), 'utf8')
for (const id of ['who', 'accInfo', 'lanInfo', 'lanOut']) ok(new RegExp('id="' + id + '"[^>]*data-priv').test(core), id + ' is blurred while private details are hidden')
ok(/body\.priv \[data-priv\]\{filter:blur/.test(core) && /<body class="priv">/.test(core), 'the page starts blurred (before its first answer) and the blur rule exists')
ok(/\['\/api\/install'[^\]]*'\/api\/privacy'\]/.test(core) && /LiveLobbiBridge/.test(core), 'the privacy route is in the Bridge-window-only list')
ok(/'\/api\/privacy' && DESK\.privacy\) DESK\.privacy\(\{ hide: j\.hide, protect: j\.protect \}\)/.test(core), 'the route passes only the two values on')
const m = [...core.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]).filter(s => s.includes('privPeek')); ok(m.length === 1, 'the Bridge window script has the privacy controls')
try { new Function(m[0]); ok(true, 'the Bridge window script parses') } catch (e) { ok(false, 'the Bridge window script parses: ' + e.message) }
const main = fs.readFileSync(new URL('../main.cjs', import.meta.url), 'utf8')
ok(/browser-window-created/.test(main) && /privacy: patch/.test(main), 'every new Bridge window gets the choice (main.cjs)')
ok(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).build.files.includes('privacy.cjs'), 'privacy.cjs is packaged with the app')
const { fail } = T.done(); process.exit(fail ? 1 : 0)
