// Song Requests: chat asks for songs and votes to skip on the streamer's own Spotify.
// Each streamer connects their own free Spotify developer app (Spotify only lets small apps have 5 users),
// so the login stays on this computer: ~/.livelobbi/songs.json. LiveLobbi never sees it.
import fs from 'fs'
import { writeAtomic } from './safefile.mjs'
import path from 'path'
import crypto from 'crypto'

const API = 'https://api.spotify.com/v1'
const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing'
export const REDIRECT = 'http://127.0.0.1:8787/spotify/callback'
// What each music provider allows. Spotify's Developer Policy rules out controlling Spotify by voice (III.3) and gift-based
// perks around its playback (IV.2: no monetization of a streaming app): priority for big gifters, gift-to-request and
// gift-to-skip. Those perks and the voice action stay in the code for providers that allow them; with Spotify they do not
// run. See docs/SONG_REQUESTS_PROVIDERS.md.
export const PROVIDERS = { spotify: { name: 'Spotify', voice: false, giftPerks: false } }
const DEF = { on: true, cmd: '!sr', who: 'all', gift: 'Rose', perUser: 2, maxMin: 7, explicit: true, approve: false, queueMax: 25, skipVotes: 5, skipGift: '', modSkip: true, blocked: '', lead: 15, prio: true, testNow: true, cool: 0, shout: true }

export function makeSongs({ HOME, send, live, provider = 'spotify' }) {
  const allows = k => !!(PROVIDERS[provider] || {})[k]
  const FILE = path.join(HOME, 'songs.json')
  let S = {}; try { S = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch {}
  S.opts = Object.assign({}, DEF, S.opts || {}); S.coins = S.coins || {}; S.coinsAt = S.coinsAt || 0
  // coins each viewer sent this LIVE (resets with a new LIVE, after 4 quiet hours, or with Start fresh)
  if (Date.now() - S.coinsAt > 4 * 3600000) S.coins = {}
  // the Bridge keeps one count of coins this LIVE for every tool (top gifter crown, recap, song priority)
  const coinsOf = id => live && live() ? live().coinsOf(id) : (S.coins[id] || 0)
  S.last = S.last || {}
  // the line: songs already handed to Spotify first, then the biggest gifters this LIVE, then first come first served
  const order = () => S.list.sort((a, b) => (b.sent - a.sent) || ((b.pin || 0) - (a.pin || 0)) || (S.opts.prio && allows('giftPerks') ? coinsOf(b.by.id) - coinsOf(a.by.id) : 0) || (a.at - b.at))
  S.list = Array.isArray(S.list) ? S.list : []; S.credits = S.credits || {}
  // songs handed over by an older Bridge have no hand-over time: stamp them now, so they can be forgotten and cleaned up
  S.list.forEach(r => { if (r.sent && !r.sentAt) r.sentAt = Date.now() })
  const save = () => { try { writeAtomic(FILE, JSON.stringify(S), { mode: 0o600 }) } catch {} }
  let token = '', tokenUntil = 0, pkce = null, me = '', err = '', player = null, playerAt = 0, sentFor = '', now = null, votes = new Set(), votesFor = '', lastPush = ''

  // ---------- login (PKCE: no secret needed) ----------
  const b64 = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  function authUrl() {
    if (!S.clientId) return ''
    const verifier = b64(crypto.randomBytes(48)), state = b64(crypto.randomBytes(16))
    pkce = { verifier, state, at: Date.now() }
    const q = new URLSearchParams({ client_id: S.clientId, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPES, state, code_challenge_method: 'S256', code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()) })
    return 'https://accounts.spotify.com/authorize?' + q
  }
  async function tokenCall(form) {
    const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form), signal: AbortSignal.timeout(10000) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error_description || j.error || 'Spotify said no (' + r.status + ')')
    token = j.access_token; tokenUntil = Date.now() + (j.expires_in || 3600) * 1000 - 60000
    if (j.refresh_token) { S.refresh = j.refresh_token; save() }
  }
  async function callback(q) {
    if (q.get('error')) throw new Error(q.get('error') === 'access_denied' ? 'You pressed Cancel on Spotify. Try Connect again.' : q.get('error'))
    if (!pkce || q.get('state') !== pkce.state || Date.now() - pkce.at > 15 * 60000) throw new Error('This login link expired. Press Connect Spotify again.')
    await tokenCall({ grant_type: 'authorization_code', code: q.get('code') || '', redirect_uri: REDIRECT, client_id: S.clientId, code_verifier: pkce.verifier })
    pkce = null; err = ''; await who(); emit(true)
  }
  async function auth() {
    if (token && Date.now() < tokenUntil) return token
    if (!S.refresh || !S.clientId) throw new Error('not connected')
    try { await tokenCall({ grant_type: 'refresh_token', refresh_token: S.refresh, client_id: S.clientId }) }
    catch (e) { if (/invalid_grant|revoked|refresh/i.test(e.message)) { S.refresh = ''; save() } throw e }
    return token
  }
  async function sp(method, p, body) {
    const t = await auth()
    const r = await fetch(API + p, { method, headers: { Authorization: 'Bearer ' + t, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) })
    if (r.status === 204) return null
    const j = await r.json().catch(() => null)
    if (!r.ok) {
      const m = j?.error?.message || ''
      if (r.status === 404 && /device/i.test(m + p)) throw new Error('Open Spotify and start playing something first')
      if (r.status === 403 && /premium/i.test(m)) throw new Error('Spotify Premium is needed to control playback')
      if (r.status === 403) throw new Error('Spotify blocked this. Check that your account is added under User Management in your Spotify app')
      if (r.status === 429) throw new Error('Spotify asked us to slow down. Requests pause for a minute')
      throw new Error(m || 'Spotify error ' + r.status)
    }
    return j
  }
  async function who() { try { const j = await sp('GET', '/me'); me = j?.display_name || j?.id || '' } catch {} }

  // ---------- requests ----------
  const T = t => t && { id: t.id, uri: t.uri, name: t.name, artist: (t.artists || []).map(a => a.name).join(', '), art: (t.album?.images || []).slice(-2)[0]?.url || t.album?.images?.[0]?.url || '', ms: t.duration_ms || 0, explicit: !!t.explicit, linked: t.linked_from?.id || '' }
  // the same song can come back from Spotify under another id (regional relinking), so match by id, linked id, or name and artist
  const nk = x => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
  const same = (r, t) => !!t && (r.id === t.id || (t.linked && r.id === t.linked) || (r.linked && r.linked === t.id) || (nk(r.name) === nk(t.name) && nk(r.artist) === nk(t.artist)))
  const uid = u => String(u?.id || u?.handle || u?.name || '').toLowerCase()
  const person = u => ({ id: uid(u), name: u?.name || u?.handle || 'someone', handle: u?.handle || '', avatar: u?.avatar || '' })
  const toast = (kind, text, u, song) => send({ type: 'songs', toast: { kind, text, user: u ? person(u) : null, song: song || null, at: Date.now() } })
  const blockedWords = () => String(S.opts.blocked || '').toLowerCase().split(/[,\n]/).map(s => s.trim()).filter(Boolean)
  const allowed = u => {
    const w = S.opts.who
    if (u?.mod || u?.me) return true
    if (w === 'followers') return !!u?.fol
    if (w === 'fans') return !!(u?.fan || u?.sub)
    if (w === 'gift') return allows('giftPerks') ? (S.credits[uid(u)] || 0) > 0 : true   // gift-to-request is off with Spotify: everyone may ask
    return true
  }
  const needWord = () => ({ followers: 'Follow first to request songs', fans: 'Join the fan club to request songs', gift: !allows('giftPerks') ? '' : 'Send a ' + (S.opts.gift || 'gift') + ' to request a song' })[S.opts.who] || ''

  async function find(q) {
    const id = (q.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([A-Za-z0-9]{22})/) || q.match(/spotify:track:([A-Za-z0-9]{22})/) || [])[1]
    if (id) return [T(await sp('GET', '/tracks/' + id))]
    // "song by artist" (or "song - artist"): ask Spotify for that song by that artist first, then the plain words, and
    // look at the top 10 of each. Spotify's plain search can leave the right song out of its top few.
    const m = q.match(/^(.+?)\s+(?:by|-)\s+(.+)$/i)
    // lowercased, so capital letters in a request can never change which song Spotify sends back
    const asks = (m ? ['track:' + m[1].trim() + ' artist:' + m[2].trim(), q] : [q]).map(x => x.toLowerCase().slice(0, 120))
    const got = await Promise.all(asks.map(x => sp('GET', '/search?' + new URLSearchParams({ q: x, type: 'track', limit: '10' })).catch(() => null)))
    const seenIds = new Set(), items = []
    for (const j of got) for (const t of (j?.tracks?.items || [])) if (t && !seenIds.has(t.id)) { seenIds.add(t.id); items.push(t) }
    // 1. find the song that was asked for: the one matching the most words of what was typed (song and artist);
    //    ties keep Spotify's own order. The explicit setting is applied AFTER this, so it can never swap in another song.
    const w = x => String(x || '').toLowerCase().replace(/\b(by|feat|ft)\b/g, ' ').split(/[^a-z0-9]+/).filter(Boolean), qw = w(q)
    const cov = t => { const have = new Set(w(t.name + ' ' + (t.artists || []).map(a => a.name).join(' '))); return qw.length ? qw.filter(x => have.has(x)).length / qw.length : 0 }
    let ranked = items.map((t, n) => ({ t, n, c: cov(t) })).sort((a, b) => (b.c - a.c) || (a.n - b.n)).map(x => x.t)
    // 2. explicit songs off: use a clean version of the SAME song by the SAME artist if Spotify has one.
    //    If not, the explicit song stays first and request() declines it with a clear message.
    if (!S.opts.explicit && ranked[0]?.explicit) {
      const best = ranked[0], clean = ranked.find(t => !t.explicit && sameSong(t, best))
      ranked = clean ? [clean, ...ranked.filter(t => t !== clean && !t.explicit)] : [best]
    } else if (!S.opts.explicit) ranked = ranked.filter(t => !t.explicit)
    return ranked.map(T)
  }
  // same song: same title once "(feat. ...)", "[Clean]", "- Radio Edit" and the like are removed, and the same lead artist
  function sameSong(a, b) {
    const title = t => String(t.name || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\s-\s.*$/, ' ').replace(/[^a-z0-9]+/g, ' ').trim()
    const lead = t => String(t.artists?.[0]?.name || '').toLowerCase().trim()
    return title(a) === title(b) && lead(a) !== '' && lead(a) === lead(b)
  }
  async function request(u, q, test) {
    const o = S.opts
    if (!S.refresh) return toast('nope', 'Song requests are not connected yet', u)
    if (!o.on) return toast('nope', 'Song requests are paused right now', u)
    if (!q) return toast('nope', 'Type ' + o.cmd + ' and a song name', u)
    if (!test && !allowed(u)) return toast('nope', needWord(), u)
    const mine = S.list.filter(r => r.by.id === uid(u)).length
    if (!test && !u?.me && mine >= (+o.perUser || 2)) return toast('nope', 'You already have ' + mine + ' in line. Wait for one to play', u)
    const wait = (+o.cool || 0) * 60000 - (Date.now() - (S.last[uid(u)] || 0))
    if (!test && !u?.me && !u?.mod && wait > 0) return toast('nope', 'You can request again in ' + (wait > 60000 ? Math.ceil(wait / 60000) + ' min' : Math.ceil(wait / 1000) + ' sec'), u)
    if (S.list.length >= (+o.queueMax || 25)) return toast('nope', 'The song line is full', u)
    let cands, t; try { cands = await find(q); t = cands && cands[0] } catch (e) { err = e.message; emit(); return toast('nope', 'Could not search right now', u) }
    if (!t) return toast('nope', 'No song found for "' + q.slice(0, 40) + '"', u)
    if (t.explicit && !o.explicit) return toast('nope', t.name + ' by ' + t.artist + ' is explicit, and explicit songs are off', u, t)
    if (t.ms > (+o.maxMin || 7) * 60000) return toast('nope', t.name + ' is too long', u, t)
    const bw = blockedWords(), hay = (t.name + ' ' + t.artist).toLowerCase()
    if (bw.some(w => hay.includes(w))) return toast('nope', 'That song is blocked', u, t)
    if (S.list.some(r => r.id === t.id) || now?.id === t.id) return toast('nope', t.name + ' is already in line', u, t)
    if (o.who === 'gift' && allows('giftPerks') && !test && !u?.me && !u?.mod) S.credits[uid(u)] = Math.max(0, (S.credits[uid(u)] || 0) - 1)
    const r = { ...t, key: crypto.randomBytes(4).toString('hex'), by: person(u), at: Date.now(), ok: !o.approve || !!u?.me, sent: false, alts: cands.slice(1, 5).filter(x => x.id !== t.id) }
    S.list.push(r); if (!test) S.last[uid(u)] = Date.now(); order(); save()
    if (test && S.opts.testNow !== false) { try { await sp('POST', '/me/player/queue?' + new URLSearchParams({ uri: r.uri })); r.sent = true; r.sentAt = Date.now(); r.ok = true; order(); save() } catch (e) { err = e.message } }
    toast(r.ok ? 'added' : 'wait', r.ok ? 'added ' + t.name + ' (#' + (S.list.indexOf(r) + 1) + ')' : 'asked for ' + t.name + '. Waiting for the host to OK it', u, r)
    emit(true); pump()
  }
  async function skip(why) {
    try { await sp('POST', '/me/player/next'); votes = new Set(); toast('skip', why || 'Skipped', null, now); setTimeout(pump, 1200) } catch (e) { err = e.message; emit() }
  }

  // ---------- chat and gifts ----------
  function onEvent(ev) {
    if (!ev || ev.type === 'songs' || !S.refresh) return
    const pretend = !!(ev.test || ev.sim)   // Bridge Test mode and practice buttons: shown, never counted, never touching Spotify
    if (ev.type === 'gift' && ev.user && !pretend) { const k = uid(ev.user); S.coins[k] = (S.coins[k] || 0) + (Number(ev.coins) || 0); S.coinsAt = Date.now(); order(); save(); emit(true) }
    if (ev.type === 'gift' && ev.user && !pretend) {
      const g = String(ev.gift || '').toLowerCase(), o = S.opts
      if (o.who === 'gift' && (!o.gift || o.gift === 'any' || g === String(o.gift).toLowerCase())) { const k = uid(ev.user); S.credits[k] = (S.credits[k] || 0) + (Number(ev.count) || 1); save(); toast('credit', 'can request ' + S.credits[k] + ' song' + (S.credits[k] > 1 ? 's' : '') + '. Type ' + o.cmd + ' and a song', ev.user) }
      if (o.skipGift && allows('giftPerks') && g === String(o.skipGift).toLowerCase() && now) skip(ev.user.name + ' skipped with a ' + ev.gift)
    }
    if (ev.type !== 'chat') return
    const text = String(ev.text || '').trim(), low = text.toLowerCase(), cmd = String(S.opts.cmd || '!sr').toLowerCase(), u = ev.user || {}
    if (low === cmd || low.startsWith(cmd + ' ')) return request(u, text.slice(cmd.length).trim(), ev.test)
    if (low === '!skip') {
      if (!now || pretend) return
      if ((u.mod || u.me) && S.opts.modSkip) return skip((u.name || 'A mod') + ' skipped')
      if (!(+S.opts.skipVotes)) return
      votes.add(uid(u)); const need = +S.opts.skipVotes
      if (votes.size >= need) return skip('Chat voted to skip')
      toast('vote', 'voted to skip (' + votes.size + '/' + need + ')', u); emit(true)
    }
    if (low === '!wrongsong') {
      const i = S.list.map(r => r.by.id === uid(u) && !r.sent).lastIndexOf(true)
      if (i >= 0) { const [r] = S.list.splice(i, 1); save(); toast('nope', 'took back ' + r.name, u, r); emit(true) }
    }
    if (low === '!song' && now) toast('now', 'Now playing ' + now.name + ' by ' + now.artist, u, now)
  }

  // ---------- keep Spotify's queue fed: the next request goes in when the current song is almost over ----------
  // a song handed to Spotify can vanish from Spotify's own queue (skipped, queue cleared, Spotify restarted). Then it would sit in the line forever,
  // so a handed-over song that is no longer playing or queued is dropped. Only when Spotify's queue was read in full.
  let lastRecon = 0
  async function reconcile() {
    const sentL = S.list.filter(r => r.sent)
    if (!sentL.length || Date.now() - lastRecon < 8000) return
    lastRecon = Date.now()
    try {
      const q = await sp('GET', '/me/player/queue')
      const list = (q && q.queue) || []
      if (!q) return
      // Spotify shows at most the next 20 songs, and with a playlist or album playing that list is always full.
      // Songs you queue play before the playlist, so a handed-over song still waiting shows near the top. When the list is
      // full a song might sit further down (20 or more queued by hand), so it is only dropped after 10 minutes unseen.
      const full = list.length >= 20, wait = full ? 10 * 60000 : 30000
      const live_ = [q.currently_playing].concat(list).filter(Boolean).map(T)
      const gone = sentL.filter(r => Date.now() - (r.sentAt || 0) > wait && !live_.some(t => same(r, t)))
      if (gone.length) { S.list = S.list.filter(r => !gone.includes(r)); save() }
    } catch {}
  }
  let busy = false
  async function pump() {
    if (busy || !S.refresh) return; busy = true
    try {
      const p = await sp('GET', '/me/player')
      player = p; playerAt = Date.now(); err = ''
      const it = p && p.item && p.item.type === 'track' ? T(p.item) : null
      if (it && it.id !== now?.id) {
        const req = S.list.find(r => r.sent && same(r, it)) || S.played?.find(r => r.id === it.id && Date.now() - r.at < 3 * 3600000)
        now = { ...it, by: req ? req.by : null }
        // shout out the viewer whose song just started
        if (req && S.opts.shout) toast('playing', 'your song is on: ' + now.name, req.by, now)
        if (req && live && live()) live().song(now)
        if (req && S.list.includes(req)) { S.list.splice(S.list.indexOf(req), 1); S.played = [{ id: req.id, by: req.by, at: Date.now() }].concat(S.played || []).slice(0, 30); save() }
        if (votesFor !== it.id) { votes = new Set(); votesFor = it.id }
      } else if (!it) now = null
      await reconcile()
      const left = it ? it.ms - (p.progress_ms || 0) : 0
      order(); const nxt = S.list.find(r => r.ok && !r.sent)
      if (p && p.is_playing && it && nxt && left < (+S.opts.lead || 15) * 1000 && sentFor !== it.id) {
        await sp('POST', '/me/player/queue?' + new URLSearchParams({ uri: nxt.uri }))
        nxt.sent = true; nxt.sentAt = Date.now(); sentFor = it.id; save()
      }
    } catch (e) { if (e.message !== 'not connected') err = e.message }
    busy = false; emit()
  }
  setInterval(() => { if (!S.refresh) return; const left = player?.item ? player.item.duration_ms - (player.progress_ms || 0) - (Date.now() - playerAt) : 1e9; if (left < 25000 || Date.now() - playerAt > 5000) pump() }, 2500)

  // ---------- what the overlay and controls see ----------
  const pub = () => ({ provider: (PROVIDERS[provider] || {}).name || provider, rules: { voice: allows('voice'), giftPerks: allows('giftPerks') }, connected: !!S.refresh, hasApp: !!S.clientId, clientId: S.clientId ? S.clientId.slice(0, 6) + '...' : '', account: me, error: err, opts: S.opts,
    now: now && { ...now, progress: player?.progress_ms || 0, playing: !!player?.is_playing, at: playerAt }, list: S.list.slice(0, 50).map(r => Object.assign({}, r, { coins: coinsOf(r.by.id) })), votes: votes.size, redirect: REDIRECT })
  function emit(force) {
    const s = pub(), k = JSON.stringify([s.connected, s.now && s.now.id, s.now && s.now.playing, s.list.map(r => r.key + r.ok + r.sent), s.votes, s.opts, s.error])
    if (!force && k === lastPush && Date.now() - (emit.t || 0) < 10000) return
    lastPush = k; emit.t = Date.now(); send({ type: 'songs', state: s })
  }

  let duckWas = 0
  async function act(j) {
    const i = S.list.findIndex(r => r.key === j.key)
    if (j.do === 'approve' && i >= 0) S.list[i].ok = true
    if (j.do === 'remove' && i >= 0 && !S.list[i].sent) S.list.splice(i, 1)
    if (j.do === 'top' && i >= 0 && !S.list[i].sent) { S.list[i].pin = Date.now(); order() }
    if (j.do === 'clear') S.list = []
    if (j.do === 'forget' && i >= 0) S.list.splice(i, 1)
    // wrong song: swap in the next best match from the same search (the old one stays in the rotation so Swap can go back)
    if (j.do === 'swap' && i >= 0 && !S.list[i].sent && (S.list[i].alts || []).length) { const r = S.list[i], nx = r.alts.shift(), old = { id: r.id, uri: r.uri, name: r.name, artist: r.artist, art: r.art, ms: r.ms, explicit: r.explicit, linked: r.linked }; Object.assign(r, nx, { alts: r.alts.concat([old]) }); order() }
    if (j.do === 'now' && i >= 0 && !S.list[i].sent) { await sp('POST', '/me/player/queue?' + new URLSearchParams({ uri: S.list[i].uri })); S.list[i].sent = true; S.list[i].sentAt = Date.now(); S.list[i].ok = true; await sp('POST', '/me/player/next').catch(() => {}) }
    if (j.do === 'fresh') { S.coins = {}; S.coinsAt = 0; S.credits = {}; S.last = {}; if (live && live() && !j.fromLive) live().reset() }
    if (j.do === 'skip') await skip('Skipped by the host')
    // Chat Voices lowers the music while someone is being read, then brings it back
    if (j.do === 'duck' && S.refresh && !duckWas) { const p = await sp('GET', '/me/player').catch(() => null); const v = p?.device?.volume_percent; if (typeof v === 'number' && p.device.supports_volume !== false) { duckWas = v; await sp('PUT', '/me/player/volume?volume_percent=' + Math.round(v * Math.max(.1, Math.min(.9, (+j.to || 35) / 100)))).catch(() => {}) } }
    if (j.do === 'unduck' && duckWas) { const v = duckWas; duckWas = 0; await sp('PUT', '/me/player/volume?volume_percent=' + v).catch(() => {}) }
    if (j.do === 'pause') await sp('PUT', '/me/player/pause').catch(e => { err = e.message })
    if (j.do === 'play') await sp('PUT', '/me/player/play').catch(e => { err = e.message })
    if (j.do === 'test') {
      const fake = { id: 'test' + Math.floor(Math.random() * 99), name: ['nova.kid', 'halo_queen', 'zay', 'mia22'][Math.floor(Math.random() * 4)], test: true }
      fake.handle = fake.name
      if (S.refresh) await request(fake, j.q || ['Blinding Lights', 'Espresso', 'Love Galore', 'golden hour', 'Kill Bill'][Math.floor(Math.random() * 5)], true)
      else toast('added', 'added Blinding Lights (#1)', fake, { name: 'Blinding Lights', artist: 'The Weeknd', art: '' })
    }
    save(); emit(true); pump()
  }

  // ---------- http ----------
  const OK_ORIGIN = new RegExp('^(https://(www\\.)?livelobbi\\.com|http://(localhost|127\\.0\\.0\\.1):8787' + (process.env.LL_DEV_ORIGIN ? '|' + process.env.LL_DEV_ORIGIN : '') + ')$')
  function route(url, req, res, cors) {
    const p = url.pathname
    if (p === '/spotify/callback') {
      callback(url.searchParams).then(() => page(res, true, 'Spotify is connected' + (me ? ' as ' + me : '') + '. You can close this tab and go back to LiveLobbi.'))
        .catch(e => page(res, false, e.message))
      return true
    }
    if (!p.startsWith('/api/songs')) return false
    // only LiveLobbi pages (or the Bridge itself) may touch your Spotify
    const origin = String(req.headers.origin || '')
    if (origin && !OK_ORIGIN.test(origin)) { res.writeHead(403, cors); res.end(); return true }
    const ok = o => { res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (p === '/api/songs' && req.method === 'GET') { ok(pub()); return true }
    if (p === '/api/songs/auth' && req.method === 'GET') { ok({ url: authUrl() }); return true }
    if (req.method !== 'POST') { res.writeHead(405, cors); res.end(); return true }
    let body = ''
    req.on('data', d => { body += d; if (body.length > 20000) req.destroy() })
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch {}
      try {
        if (p === '/api/songs/config') {
          if (typeof j.clientId === 'string') { const c = j.clientId.trim(); if (c && !/^[a-f0-9]{32}$/i.test(c)) return ok({ ok: false, error: 'That does not look like a Client ID. It is 32 letters and numbers.' }); if (c !== S.clientId) { S.clientId = c; S.refresh = ''; token = '' } }
          if (j.opts && typeof j.opts === 'object') for (const k in DEF) if (k in j.opts) S.opts[k] = typeof DEF[k] === 'number' ? Math.max(0, +j.opts[k] || 0) : typeof DEF[k] === 'boolean' ? !!j.opts[k] : String(j.opts[k]).slice(0, 400)
          order(); save(); emit(true); return ok({ ok: true, state: pub() })
        }
        if (p === '/api/songs/logout') { S.refresh = ''; token = ''; me = ''; now = null; save(); emit(true); return ok({ ok: true }) }
        if (p === '/api/songs/act') { await act(j); return ok({ ok: true, state: pub() }) }
        res.writeHead(404, cors); res.end()
      } catch (e) { ok({ ok: false, error: e.message }) }
    })
    return true
  }
  function page(res, good, msg) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LiveLobbi + Spotify</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#120d24;color:#f3efff;font:600 18px system-ui,sans-serif;text-align:center;padding:20px"><div><div style="width:84px;height:84px;margin:0 auto 18px;border-radius:50%;display:grid;place-items:center;background:${good ? '#1ed760' : '#ff6b8a'};color:#0b2a14;font:800 44px system-ui">${good ? '<svg viewBox="0 0 24 24" width="44" height="44" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#0b2a14" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '<svg viewBox="0 0 24 24" width="44" height="44" aria-hidden="true"><path d="M12 5v9" stroke="#0b2a14" stroke-width="3.2" stroke-linecap="round"/><circle cx="12" cy="19" r="2" fill="#0b2a14"/></svg>'}</div><h1 style="margin:0 0 10px;font-size:26px">${good ? 'Connected' : 'Not connected yet'}</h1><p style="max-width:420px;color:#cfc6f2;line-height:1.5">${String(msg).replace(/[<>&]/g, '')}</p></div></body>`)
  }

  if (S.refresh) { who(); setTimeout(pump, 1500) }
  return { onEvent, route, state: pub, allows: k => allows(k), act: j => act(j).catch(() => {}), newLive: () => { S.coins = {}; S.coinsAt = 0; save(); emit(true) },   // another LIVE: the coins that decide the order start over, credits viewers earned stay
    fresh: () => { S.coins = {}; S.coinsAt = 0; S.credits = {}; S.last = {}; save(); emit(true) } }
}
