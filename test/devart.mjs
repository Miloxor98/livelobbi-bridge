// The unreleased theme art route (devart.mjs): the team only, this computer only, and never a file outside the art folder.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { makeDevArt } from '../devart.mjs'
const T = tally('devart'), ok = T.ok
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llda-')), d = path.join(HOME, 'dev-art', 'gold-next', 'dark')
fs.mkdirSync(path.join(d, 'rig'), { recursive: true }); fs.writeFileSync(path.join(d, 'set.json'), '{}'); fs.writeFileSync(path.join(d, 'rig', 'base.webp'), 'pic'); fs.writeFileSync(path.join(HOME, 'account.json'), 'SECRET'); fs.writeFileSync(path.join(d, 'notes.txt'), 'no')
let team = true
const art = makeDevArt({ HOME, can: () => { if (team === 'throw') throw new Error('x'); return team }, dirs: [path.join(HOME, 'dev-art'), path.join(HOME, 'second')] })
const get = (p, local = true) => { const r = { code: 0, body: null, type: '' }, took = art(p, { writeHead: (c, h) => { r.code = c; r.type = h['Content-Type'] || '' }, end: b => { r.body = b == null ? '' : String(b) } }, {}, local); return took ? r : null }
ok(get('/play/hangon/') === null && get('/assets/themes/gold/x.webp') === null, 'other addresses are left alone')
ok(get('/dev-art/gold-next/dark/set.json').code === 200 && get('/dev-art/gold-next/dark/rig/base.webp').body === 'pic' && /webp/.test(get('/dev-art/gold-next/dark/rig/base.webp').type), 'team account: pictures and the set list')
for (const p of ['/dev-art/', '/dev-art/gold-next/dark/', '/dev-art/gold-next/dark/notes.txt', '/dev-art/../account.json', '/dev-art/gold-next/dark/../../../account.json', '/dev-art/gold-next/dark/rig/../../../../account.json', '/dev-art/..%2faccount.json', '/dev-art/gold/dark/set.json', '/dev-art/gold-next/dark/rig/gone.webp', '/dev-art/gold-next/dark/a\\b.webp']) { const r = get(p); ok(r && r.code === 404 && !/SECRET/.test(r.body), p + ' answers 404') }
ok(get('/dev-art/gold-next/dark/set.json', false).code === 404, 'another device on the network gets nothing')
team = false; ok(get('/dev-art/gold-next/dark/set.json').code === 404, 'an ordinary account gets nothing')
team = 'yes'; ok(get('/dev-art/gold-next/dark/set.json').code === 404, 'only a real yes counts')
team = 'throw'; ok(get('/dev-art/gold-next/dark/set.json').code === 404, 'an access check that fails gives nothing')
fs.rmSync(HOME, { recursive: true, force: true }); T.done ? T.done() : process.exit(T.fail ? 1 : 0)
