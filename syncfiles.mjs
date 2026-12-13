// Settings the Bridge keeps in files of its own, brought into LobbiSync.
// Layout sets (sets.json), Song Requests options (songs.json), Lobbi Moments preferences (moments/moments.json) and
// Float's pins (float.json) are each written by their own part of the Bridge. They were therefore missing from restore
// points, from the settings file and from what travels between a creator's computers. This keeps a copy of each in the
// settings store, under a key of its own, in both directions:
//   - the owner changed something (its file changed): the store gets the new value, as a change made now
//   - the store's copy changed (a restore, a settings file, another computer): the owner is given the new value through
//     the Bridge's own request for changing it, so its own checks and limits apply exactly as if a page had sent it
// Nothing in those parts of the Bridge is changed for this: their files are only read here.
// What stays on this computer (sync.mjs, DEVICE_ONLY): the recording folder, which recording source is used, Float's
// size and stay-on-top. What is never read at all: the OBS address and password (their own file), the Spotify sign-in,
// the Stream Deck key, the current LIVE's song line and counts, saved clips.
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { canon } from './sync.mjs'

const plain = v => !!v && typeof v === 'object' && !Array.isArray(v)
const pick = (o, fields) => Object.fromEntries(fields.filter(f => f in o).map(f => [f, o[f]]))
export const FILE_KEYS = { sets: 'llsets_local:data', songs: 'llsongs_local:opts', moments: 'llmoments_local:opts', float: 'llfloat_local:opts' }
const MOMENT_FIELDS = ['on', 'src', 'exp', 'folder', 'sec', 'big', 'mvp', 'win', 'keep', 'maxMb', 'pre', 'post', 'max']
const FLOAT_FIELDS = ['mode', 'pins', 'esBar', 'top']
// call(method, path, body): a request to this Bridge's own address, answered with the parsed answer (null if refused)
export function makeSyncFiles({ HOME, sync, call, can = () => true, now = () => Date.now(), every = 8000, timers = true }) {
  const SOURCES = [
    { key: FILE_KEYS.sets, file: path.join(HOME, 'sets.json'),
      // (a set's id and which set is current belong to this computer's session; the Stream Deck key and hotkey switch are never read)
      read: j => Array.isArray(j.list) && j.list.length ? { list: j.list.slice(0, 9).map(s => pick(s, ['name', 'onAir', 'extra', 'always', 'lay'])) } : null,
      // the list is replaced through the Bridge's own save and delete requests, one set at a time
      write: async (v, j) => { if (!Array.isArray(v.list)) return; for (const s of (j && Array.isArray(j.list) ? j.list : [])) await call('POST', '/api/live/sets/delete', { id: s.id }); for (const s of v.list.slice(0, 9)) if (plain(s)) await call('POST', '/api/live/sets/save', pick(s, ['name', 'onAir', 'extra', 'always', 'lay'])) } },
    { key: FILE_KEYS.songs, file: path.join(HOME, 'songs.json'), read: j => plain(j.opts) && Object.keys(j.opts).length ? { ...j.opts } : null, write: v => call('POST', '/api/songs/config', { opts: v }) },
    { key: FILE_KEYS.moments, file: path.join(HOME, 'moments', 'moments.json'), read: j => plain(j.cfg) ? pick(j.cfg, MOMENT_FIELDS) : null, write: v => call('POST', '/api/moments/config', pick(v, MOMENT_FIELDS)) },
    { key: FILE_KEYS.float, file: path.join(HOME, 'float.json'), read: j => plain(j) && Array.isArray(j.pins) ? pick(j, FLOAT_FIELDS) : null, write: v => call('POST', '/api/float/prefs', pick(v, FLOAT_FIELDS)) }
  ]
  const F = path.join(HOME, 'sync', 'files.json')
  // seen[key]: a fingerprint of the owner's value the last time it and the store agreed
  let seen = {}; try { const j = JSON.parse(fs.readFileSync(F, 'utf8')); if (plain(j)) seen = j } catch {}
  const save = () => { try { fs.mkdirSync(path.dirname(F), { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify(seen)); fs.renameSync(F + '.tmp', F) } catch {} }
  const hash = v => crypto.createHash('sha1').update(canon(v)).digest('hex').slice(0, 16)
  const load = s => { try { const j = JSON.parse(fs.readFileSync(s.file, 'utf8')); return { j, v: s.read(j), at: Math.min(fs.statSync(s.file).mtimeMs | 0 || now(), now()) } } catch { return { j: null, v: null, at: 0 } } }
  let busy = false
  async function tick() {
    if (busy || !can()) return { busy, off: !can() }
    busy = true; const out = { up: [], down: [] }
    try {
      for (const s of SOURCES) {
        const m = load(s), cur = sync.get(s.key), mh = m.v ? hash(m.v) : '', sh = cur ? hash(cur.v) : ''
        if (mh && mh === sh) { if (seen[s.key] !== mh) { seen[s.key] = mh; save() } continue }
        if (m.v && seen[s.key] !== mh && !String(seen[s.key] || '').startsWith(mh + '>')) {
          // the owner's value changed (or is met for the first time). The first time it carries the time its file was
          // last written, so on a computer that just joined the account's newer settings are not beaten by older ones here.
          const first = seen[s.key] === undefined
          if (first && cur) sync.merge({ [s.key]: { v: m.v, at: m.at, sc: 1 } }, { from: 'this computer before it joined', sameDevice: true })
          else sync.put(s.key, m.v, first ? m.at : now())
          const after = sync.get(s.key)
          if (after && hash(after.v) === mh) { seen[s.key] = mh; save(); out.up.push(s.key); continue }
          // (the store kept its own, newer copy: the owner is given that one just below)
        }
        const want = sync.get(s.key); if (!want || !plain(want.v)) continue
        const wh = hash(want.v)
        // (an owner that is not there for this account, or that refused this value before, is not asked again and again)
        if (seen[s.key] === (m.v ? mh + '>' + wh : wh)) continue
        // the store's copy is the one to use: hand it to the owner, then note what the owner made of it
        try { await s.write(want.v, m.j) } catch { continue }
        const back = load(s)
        if (!back.v) { seen[s.key] = wh; save(); continue }
        const bh = hash(back.v)
        // The owner may keep parts of its own (the recording folder of this computer) or tidy a value. What it holds now is
        // the truth for this computer, so the store takes it as the same change (same time). Not if a list came back shorter.
        if (bh !== wh && !(Array.isArray(want.v.list) && (!Array.isArray(back.v.list) || back.v.list.length !== Math.min(9, want.v.list.length)))) sync.put(s.key, back.v, want.at, { keep: true })
        const now2 = sync.get(s.key); seen[s.key] = now2 && hash(now2.v) === bh ? bh : bh + '>' + wh; save(); out.down.push(s.key)
      }
    } finally { busy = false }
    return out
  }
  let t = null, iv = null
  const soon = () => { if (!timers) return; clearTimeout(t); t = setTimeout(() => tick().catch(() => {}), 400); t.unref?.() }
  if (timers) { iv = setInterval(() => tick().catch(() => {}), every); iv.unref?.(); setTimeout(() => tick().catch(() => {}), 2500).unref?.() }
  // the store says one of these keys changed (a restore, a file, another computer): look now rather than at the next round
  const changed = k => { if (Object.values(FILE_KEYS).includes(k)) soon() }
  return { tick, changed, keys: () => Object.values(FILE_KEYS), stop: () => { clearTimeout(t); clearInterval(iv) } }
}
