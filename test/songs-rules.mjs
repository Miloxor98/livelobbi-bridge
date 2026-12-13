// Song Requests follows what the music provider allows. With Spotify (Developer Policy III.3 and IV.2): no skipping by voice,
// and no gift perks (big gifters first, a gift to request, a gift to skip). The perks and the voice action stay in the code
// and work for a provider that allows them. Stubbed fetch and a stand-in action system; nothing here contacts Spotify.
import fs from 'fs'; import os from 'os'; import path from 'path'
import { tally } from './tally.mjs'
import { makeSongs, PROVIDERS } from '../songs.mjs'
import { makeActions } from '../actions.mjs'
const T = tally('songs-rules'), ok = T.ok, sleep = ms => new Promise(r => setTimeout(r, ms))
const trk = (id, name) => ({ type: 'track', id, uri: 'spotify:track:' + id, name, artists: [{ name: 'Artist' }], duration_ms: 200000 })
let skips = 0
globalThis.fetch = async (url, o = {}) => {
  const u = String(url), json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
  if (u.includes('accounts.spotify.com')) return json({ access_token: 't', expires_in: 3600 })
  if (u.includes('/search?')) { const q = decodeURIComponent(u.split('q=')[1].split('&')[0].replace(/\+/g, ' ')); return json({ tracks: { items: [trk('t-' + q.replace(/\W/g, ''), q)] } }) }
  if (u.endsWith('/me/player/next')) { skips++; return new Response(null, { status: 204 }) }
  if (u.endsWith('/me/player/queue') && (o.method || 'GET') === 'GET') return json({ currently_playing: trk('cur', 'Now'), queue: [] })
  if (u.endsWith('/me/player')) return json({ is_playing: true, item: trk('cur', 'Now'), progress_ms: 1000 })
  if (u.endsWith('/me')) return json({ display_name: 'streamer' })
  return new Response(null, { status: 204 })
}
PROVIDERS.open = { name: 'A provider that allows it', voice: true, giftPerks: true }
const mk = async (provider, opts) => {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'songsr-'))
  fs.writeFileSync(path.join(HOME, 'songs.json'), JSON.stringify({ clientId: 'abcdef123456', refresh: 'r', list: [], opts }))
  const S = makeSongs({ HOME, send: () => {}, live: () => null, provider }); await sleep(2300); return S
}
const chat = (S, id, text, extra = {}) => S.onEvent({ type: 'chat', user: { id, name: id, ...extra }, text })
const gift = (S, id, g, coins) => S.onEvent({ type: 'gift', user: { id, name: id }, gift: g, coins, count: 1 })
const opts = { on: true, cmd: '!sr', who: 'all', prio: true, perUser: 5, maxMin: 0, approve: false, queueMax: 25, skipVotes: 0, skipGift: 'Lion', modSkip: true, testNow: false }

// --- Spotify: the state says what is off, and the perks do not run
{ const S = await mk('spotify', opts)
  const st = S.state()
  ok(st.provider === 'Spotify' && st.rules && st.rules.voice === false && st.rules.giftPerks === false, 'the state says Spotify allows no voice control and no gift perks')
  chat(S, 'early', '!sr first song'); await sleep(300)
  gift(S, 'rich', 'Galaxy', 1000); chat(S, 'rich', '!sr second song'); await sleep(300)
  const L = S.state().list.map(r => r.by.name)
  ok(L.join() === 'early,rich', 'a big gifter does not jump the line (' + L.join() + ')')
  const s0 = skips; gift(S, 'lion', 'Lion', 500); await sleep(300)
  ok(skips === s0, 'a gift does not skip the song')
  ok(S.state().opts.prio === true && S.state().opts.skipGift === 'Lion', 'the settings are kept as they were (nothing removed)') }
{ const S = await mk('spotify', { ...opts, who: 'gift', gift: 'Rose' })
  chat(S, 'nogift', '!sr any song'); await sleep(300)
  ok(S.state().list.some(r => r.by.name === 'nogift'), 'with Spotify a request does not need a gift (paid requests are off)') }

// --- the shared Skip song action: buttons and hotkeys yes, voice no (with Spotify)
{ const S = await mk('spotify', opts)
  const A = makeActions({ send: () => {} })
  A.register('song.skip', { name: 'Skip song', group: 'Song Requests' }, (args, { src } = {}) => {
    if (src === 'voice' && S.allows && !S.allows('voice')) throw new Error('Spotify does not allow skipping by voice. Use a button or hotkey.')
    S.act({ do: 'skip' }); return true
  })
  let s0 = skips; const v = A.run('song.skip', {}, { src: 'voice' }); await sleep(300)
  ok(!v.ok && /does not allow skipping by voice/.test(v.why) && skips === s0, 'a voice command cannot skip a Spotify song, and says why (' + v.why + ')')
  s0 = skips; const b = A.run('song.skip', {}, { src: 'button' }); await sleep(900)
  ok(b.ok && skips === s0 + 1, 'the Skip button still skips, right after a refused voice command')
  s0 = skips; const h = A.run('song.skip', {}, { src: 'hotkey' }); await sleep(900)
  ok(h.ok && skips === s0 + 1, 'a hotkey or Stream Deck still skips') }
// the real registration in live.mjs follows the same rule
ok(/src === 'voice' && s\.allows && !s\.allows\('voice'\)/.test(fs.readFileSync(new URL('../live.mjs', import.meta.url), 'utf8')), 'live.mjs registers Skip song with the voice rule')

// --- a provider that allows them: the same code runs the perks
{ const S = await mk('open', opts)
  chat(S, 'early', '!sr first song'); await sleep(300)
  gift(S, 'rich', 'Galaxy', 1000); chat(S, 'rich', '!sr second song'); await sleep(300)
  ok(S.state().list.map(r => r.by.name).join() === 'rich,early', 'where allowed, big gifters still jump the line')
  const s0 = skips; gift(S, 'lion', 'Lion', 500); await sleep(400)
  ok(skips === s0 + 1, 'where allowed, the skip gift still skips') }
{ const S = await mk('open', { ...opts, who: 'gift', gift: 'Rose' })
  chat(S, 'nogift', '!sr any song'); await sleep(300)
  ok(!S.state().list.some(r => r.by.name === 'nogift'), 'where allowed, gift-to-request still needs the gift') }
const { fail } = T.done(); process.exit(fail ? 1 : 0)
