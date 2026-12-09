// Song Requests: a song handed to Spotify must not sit in the line forever. Uses a stubbed fetch; nothing here contacts Spotify.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { makeSongs } from '../songs.mjs'
const T = tally('songs-queue'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const trk = (id, name, artist, extra = {}) => ({ type: 'track', id, uri: 'spotify:track:' + id, name, artists: [{ name: artist }], duration_ms: 200000, ...extra })
const who = { id: 'x', name: 'viewer' }
const entry = (id, name, artist, sentAgoMs, key) => ({ id, uri: 'spotify:track:' + id, name, artist, art: '', ms: 200000, key, by: who, at: Date.now() - 99999, ok: true, sent: true, sentAt: Date.now() - sentAgoMs })

async function run(list, { playing, queue, search, opts }) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'songsq-'))
  fs.writeFileSync(path.join(HOME, 'songs.json'), JSON.stringify({ clientId: 'abcdef123456', refresh: 'r', list, opts }))
  const real = globalThis.fetch
  globalThis.fetch = async (url, o = {}) => {
    const u = String(url), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
    if (u.includes('accounts.spotify.com')) return json({ access_token: 't', expires_in: 3600 })
    if (u.includes('/search?')) return json({ tracks: { items: typeof search === 'function' ? search(decodeURIComponent(u.split('q=')[1].split('&')[0].replace(/\+/g, ' '))) : search || [] } })
    if (u.endsWith('/me/player/queue') && (o.method || 'GET') === 'GET') return json({ currently_playing: playing, queue })
    if (u.endsWith('/me/player')) return json({ is_playing: true, item: playing, progress_ms: 1000 })
    if (u.endsWith('/me')) return json({ display_name: 'streamer' })
    return new Response(null, { status: 204 })
  }
  const S = makeSongs({ HOME, send: () => {}, live: () => null })
  await sleep(2300)
  const out = { S, list: () => S.state().list.map(r => r.name), restore: () => { globalThis.fetch = real } }
  return out
}
const cur = trk('cur1', 'Current Song', 'Someone')

let r = await run([entry('gh1', 'golden hour', 'JVKE', 120000, 'k1')], { playing: cur, queue: [] })
ok(r.list().length === 0, 'handed to Spotify, but no longer playing or queued: dropped from the line'); r.restore()

r = await run([entry('gh1', 'golden hour', 'JVKE', 120000, 'k1')], { playing: cur, queue: [trk('gh1', 'golden hour', 'JVKE')] })
ok(r.list().length === 1, 'still in Spotify\'s queue: kept'); r.restore()

r = await run([entry('gh1', 'golden hour', 'JVKE', 5000, 'k1')], { playing: cur, queue: [] })
ok(r.list().length === 1, 'handed over a few seconds ago: kept (Spotify may not show it yet)'); r.restore()

r = await run([entry('gh1', 'golden hour', 'JVKE', 120000, 'k1')], { playing: cur, queue: Array.from({ length: 20 }, (_, n) => trk('q' + n, 'Q' + n, 'A')) })
ok(r.list().length === 1, 'a full 20 song queue (a playlist playing): a song handed over 2 minutes ago is kept'); r.restore()
r = await run([entry('gh1', 'golden hour', 'JVKE', 11 * 60000, 'k1')], { playing: cur, queue: Array.from({ length: 20 }, (_, n) => trk('q' + n, 'Q' + n, 'A')) })
ok(r.list().length === 0, 'a full 20 song queue (a playlist playing): a song unseen for over 10 minutes is dropped (the stuck golden hour case)'); r.restore()
{ const old = entry('gh1', 'golden hour', 'JVKE', 0, 'k1'); delete old.sentAt
  r = await run([old], { playing: cur, queue: [trk('gh1', 'golden hour', 'JVKE')] })
  ok(typeof r.S.state().list[0]?.sentAt === 'number', 'a song handed over by an older Bridge (no hand-over time) gets one, so Forget shows for it'); r.restore() }

r = await run([entry('gh1', 'golden hour', 'JVKE', 120000, 'k1')], { playing: trk('gh9', 'Golden Hour', 'JVKE', { linked_from: { id: 'gh1' } }), queue: [] })
ok(r.list().length === 0, 'Spotify plays it under another id (relinked): matched, moved out of the line when it starts'); r.restore()

r = await run([entry('gh1', 'golden hour', 'JVKE', 120000, 'k1')], { playing: trk('gh2', 'Golden Hour!', 'JVKE'), queue: [] })
ok(r.list().length === 0, 'same song and artist under a different id and spelling: matched'); r.restore()

r = await run([entry('gh1', 'golden hour', 'JVKE', 5000, 'k1'), entry('b2', 'Blinding Lights', 'The Weeknd', 5000, 'k2')], { playing: cur, queue: [trk('gh1', 'golden hour', 'JVKE'), trk('b2', 'Blinding Lights', 'The Weeknd')] })
await r.S.act({ do: 'forget', key: 'k1' }); await sleep(50)
ok(r.list().join() === 'Blinding Lights', 'Forget takes one handed-over song off the list and leaves the others')
await r.S.act({ do: 'clear' }); await sleep(50)
ok(r.list().length === 0, 'Clear the line empties everything, including songs already handed to Spotify'); r.restore()
// the song that matches the words typed goes first, and Swap moves to the next best match and back
const A = trk('a1', 'Golden Hour Remix', 'Other Artist'), B = trk('b1', 'golden hour', 'JVKE'), C = trk('c1', 'Gold', 'JVKE')
r = await run([], { playing: cur, queue: [], search: [A, C, B], opts: { testNow: false, explicit: true } })
await r.S.act({ do: 'test', q: 'golden hour jvke' }); await sleep(100)
ok(r.list().join() === 'golden hour', 'a request picks the song that matches the most typed words, not just the first search hit')
const key = r.S.state().list[0].key
ok(r.S.state().list[0].alts.length === 2, 'the other matches are kept for Wrong song')
await r.S.act({ do: 'swap', key }); await sleep(50)
ok(r.list().join() !== 'golden hour' && r.S.state().list[0].alts.length === 2, 'Swap moves to the next best match and keeps the old one in the rotation')
await r.S.act({ do: 'swap', key }); await r.S.act({ do: 'swap', key }); await sleep(50)
ok(r.list().join() === 'golden hour', 'swapping through the matches comes back to the first'); r.restore()
// "worthless miloxo": the right song is found first, and the explicit setting can never swap in another artist's song
const ELI = trk('e1', 'worthless', 'eli.'), MX = trk('m1', 'Worthless', 'MiloXO', { explicit: true }), MXC = trk('m2', 'Worthless (Clean)', 'MiloXO'), OTH = trk('o1', 'Worth It', 'Someone')
r = await run([], { playing: cur, queue: [], search: [ELI, MX, OTH], opts: { testNow: false, explicit: true } })
await r.S.act({ do: 'test', q: 'worthless miloxo' }); await sleep(100)
ok(r.list().join() === 'Worthless' && r.S.state().list[0].artist === 'MiloXO', 'explicit allowed: "worthless miloxo" gives Worthless by MiloXO, not the other artist'); r.restore()
r = await run([], { playing: cur, queue: [], search: [ELI, MX, OTH], opts: { testNow: false, explicit: false } })
await r.S.act({ do: 'test', q: 'worthless miloxo' }); await sleep(100)
ok(r.list().length === 0, 'explicit off and no clean version of that song: declined, no other artist swapped in'); r.restore()
r = await run([], { playing: cur, queue: [], search: [ELI, MX, MXC, OTH], opts: { testNow: false, explicit: false } })
await r.S.act({ do: 'test', q: 'worthless miloxo' }); await sleep(100)
ok(r.S.state().list[0]?.id === 'm2', 'explicit off and a clean version of the same song by the same artist exists: the clean one is used')
ok(!(r.S.state().list[0]?.alts || []).some(x => x.explicit), 'explicit off: Wrong song alternatives are clean only'); r.restore()
r = await run([], { playing: cur, queue: [], search: [ELI, MX, OTH] })
await r.S.act({ do: 'test', q: 'worthless miloxo' }); await sleep(100)
ok(r.S.state().list[0]?.id === 'm1', 'new setup with no saved settings: explicit songs are allowed by default'); r.restore()
// "worthless by miloxo": Spotify's plain search leaves MiloXO's song out; the song-and-artist search finds it
r = await run([], { playing: cur, queue: [], search: x => /^track:/.test(x) ? (/artist:miloxo/i.test(x) ? [MX] : []) : [ELI, OTH], opts: { testNow: false, explicit: true } })
await r.S.act({ do: 'test', q: 'worthless by miloxo' }); await sleep(100)
ok(r.S.state().list[0]?.id === 'm1', '"worthless by miloxo": the song-and-artist search finds MiloXO even when the plain search does not'); r.restore()
// capitals never change the answer: Spotify is asked the same thing either way
{ const asked = []
  r = await run([], { playing: cur, queue: [], search: x => { asked.push(x); return /^track:/.test(x) ? [MX] : [ELI, OTH] }, opts: { testNow: false, explicit: true } })
  await r.S.act({ do: 'test', q: 'Worthless by Miloxo' }); await sleep(100); const a1 = r.S.state().list[0]?.id
  await r.S.act({ do: 'clear' }); await sleep(50)
  await r.S.act({ do: 'test', q: 'worthless by miloxo' }); await sleep(100); const a2 = r.S.state().list[0]?.id
  ok(a1 === 'm1' && a2 === 'm1' && asked.every(x => x === x.toLowerCase()), '"Worthless by Miloxo" and "worthless by miloxo" ask Spotify the same thing and give the same song'); r.restore() }
T.done(); process.exit(T.fail ? 1 : 0)
