// LobbiSync: an older copy never overwrites a newer one, each key keeps past versions, restore points are made before a new
// version runs and can be restored whole or for chosen tools, a damaged store comes back from the newest restore point,
// and odd keys or oversized values are refused.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { makeSync } from '../sync.mjs'
import { tally } from './tally.mjs'
const T = tally('sync'), ok = T.ok
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-')), got = []
let Y = makeSync({ HOME, version: '3.3.5', send: e => got.push(e) })
ok(Y.put('lldc_milo:opts', { theme: 'gold', vol: 40 }, 1000).ok && Y.get('lldc_milo:opts').v.theme === 'gold', 'a setting is saved')
const st = Y.put('lldc_milo:opts', { theme: 'onyx' }, 500)
ok(st.stale && Y.get('lldc_milo:opts').v.theme === 'gold', 'an older copy (a fresh page with defaults) cannot overwrite a newer one')
Y.put('lldc_milo:opts', { theme: 'red', vol: 40 }, 2000)
ok(got.some(e => e.type === 'llsync' && e.k === 'lldc_milo:opts'), 'every open copy is told there is a newer one')
ok(Y.undo('lldc_milo:opts').ok && Y.get('lldc_milo:opts').v.theme === 'gold', 'one tool can go back to its previous settings')
ok(Y.put('bad key', 1).error && Y.put('lldc_milo:opts', 'x'.repeat(300000), 9e12).error, 'odd keys and values over 256 KB are refused')
Y.put('llbt_milo:layout', { w: { x: 1 } }, 3000); Y.flush()
await new Promise(r => setTimeout(r, 400))
// a new Bridge version: a restore point is made first
Y = makeSync({ HOME, version: '3.4.0' })
const pts = Y.points(); ok(pts.some(p => /before 3\.4\.0/.test(p.file)), 'a restore point is made before a new Bridge version runs')
Y.put('lldc_milo:opts', { theme: 'blue' }, 9e12); Y.put('llbt_milo:layout', { w: { x: 99 } }, 9e12)
const pf = pts.find(p => /before 3\.4\.0/.test(p.file)).file
ok(Y.restore(pf, ['lldc_milo:opts']).restored === 1 && Y.get('lldc_milo:opts').v.theme === 'gold' && Y.get('llbt_milo:layout').v.w.x === 99, 'a restore can bring back one tool and leave the rest')
Y.flush(); await new Promise(r => setTimeout(r, 400))
fs.writeFileSync(path.join(HOME, 'sync', 'store.json'), '{ broken')
Y = makeSync({ HOME, version: '3.4.0' })
ok(Y.keys().length >= 2, 'a damaged store comes back from the newest restore point, not empty')
T.done(); process.exit(T.fail ? 1 : 0)
