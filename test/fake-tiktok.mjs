// A stand-in for tiktok-live-connector, loaded INSTEAD of the real one inside a Bridge (core.mjs) that a test starts:
//   node --import ./test/fake-tiktok.mjs core.mjs      (with LL_FAKE_TT_PORT set)
// The event names are the real library's own (WebcastEvent, ControlEvent), so a handler listening under a name the library
// never emits is caught here too. Nothing reaches TikTok. A small control server on 127.0.0.1:LL_FAKE_TT_PORT lets the
// test drive it:
//   GET  /state           how many connections were made, which are still open, listener counts
//   POST /emit {event, data}       one TikTok message on the open connection (or a list of them, sent in order)
//   POST /room {id}           the next connection is to this room (a different LIVE)
//   POST /drop            the network drops (the library's 'disconnected', as its WebSocket close handler sends it)
//   POST /end             TikTok says the LIVE ended (streamEnd, then the library disconnects itself, as it really does)
//   POST /burst {n, from, kind} n messages of a busy LIVE (chat, likes, gifts, joins, viewer counts in turn, or only `kind`
//                         0 to 4 of those), each viewer new
//   GET  /mem             heap in use after a full garbage collection (the Bridge runs with --expose-gc)
import { register } from 'node:module'
import { EventEmitter } from 'node:events'
import http from 'node:http'

const FAKE = import.meta.url
if (!globalThis.__llFakeTT) {
  globalThis.__llFakeTT = true
  // every import of 'tiktok-live-connector' gets this file, except this file's own import of the real event names
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s === 'tiktok-live-connector' && c.parentURL !== ${JSON.stringify(FAKE)}) return { url: ${JSON.stringify(FAKE)}, shortCircuit: true }; return n(s, c) }`))
}
const real = await import('tiktok-live-connector')
export const WebcastEvent = real.WebcastEvent, ControlEvent = real.ControlEvent
const made = []
let mode = 'ok', room = '7400000000000000001'
export class TikTokLiveConnection extends EventEmitter {
  constructor(username, opts) { super(); this.username = username; this.opts = opts; this.open = false; this.roomId = ''; made.push(this) }
  connect() {
    if (mode !== 'ok') return Promise.reject(new Error('connect ECONNREFUSED'))
    this.open = true; this.roomId = room
    return Promise.resolve({ roomId: this.roomId, roomInfo: { owner: { id_str: '1001' } } })
  }
  async disconnect() { if (!this.open) return; this.open = false; this.emit(ControlEvent.DISCONNECTED, { code: 1000, reason: '' }) }
  async fetchAvailableGifts() { return [] }
}
// the creator's own connection: the newest one for the account that connected first (the others are opponents' rooms, for LobbiView)
const own = () => made.filter(x => x.username === made[0].username)
const cur = () => { const c = made.length ? own().at(-1) : null; return c && c.open ? c : null }
const counts = c => c.eventNames().reduce((n, e) => n + c.listenerCount(e), 0)
function burst(c, n, from, kind) {
  for (let i = 0; i < n; i++) {
    const k = from + i, user = { userId: String(5e9 + k), uniqueId: 'v' + k, nickname: 'Viewer ' + k }, common = { msgId: String(9e12 + k) }
    switch (kind >= 0 ? kind : k % 5) {
      case 0: c.emit(WebcastEvent.CHAT, { user, comment: 'hello ' + k, common }); break
      case 1: c.emit(WebcastEvent.LIKE, { user, likeCount: 3, totalLikeCount: 3 * k, common }); break
      case 2: c.emit(WebcastEvent.GIFT, { user, giftId: 5655, repeatCount: 1, repeatEnd: true, giftDetails: { giftName: 'Rose', diamondCount: 1, giftType: 0 }, common }); break
      case 3: c.emit(WebcastEvent.MEMBER, { user, common }); break
      default: c.emit(WebcastEvent.ROOM_USER, { viewerCount: 1000 + (k % 500), totalUser: k, ranksList: [], common })
    }
  }
}
const port = +process.env.LL_FAKE_TT_PORT
if (port) http.createServer((req, res) => {
  let b = ''; req.on('data', d => b += d); req.on('end', async () => {
    const j = b ? JSON.parse(b) : {}, c = cur(), out = o => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
    try {
      if (req.url === '/state') { const o = made.length ? own() : []; return out({ made: o.length, open: o.filter(x => x.open).length, listeners: o.map(counts), others: made.length - o.length, othersOpen: made.filter(x => !o.includes(x) && x.open).length, mode }) }
      if (req.url === '/mode') { mode = j.mode; return out({ ok: true }) }
      if (req.url === '/room') { room = String(j.id); return out({ ok: true }) }   // the next connection is to another LIVE
      if (!c && req.url !== '/mem') return out({ ok: false, error: 'no open connection' })
      if (req.url === '/emit') { for (const x of Array.isArray(j) ? j : [j]) { c.emit(ControlEvent.DECODED_DATA, x.event, x.data); c.emit(x.event, x.data) } return out({ ok: true }) }   // like the real library: every message also comes through decodedData first   // one message, or a list in order
      if (req.url === '/drop') { c.open = false; c.emit(ControlEvent.DISCONNECTED, { code: 1006, reason: '' }); return out({ ok: true }) }
      if (req.url === '/end') { c.emit(WebcastEvent.STREAM_END, { action: 3 }); await c.disconnect(); return out({ ok: true }) }
      if (req.url === '/burst') { burst(c, j.n, j.from, j.kind ?? -1); return out({ ok: true }) }
      if (req.url === '/mem') { for (let i = 0; i < 3; i++) { globalThis.gc && globalThis.gc(); await new Promise(r => setTimeout(r, 30)) } return out({ heap: process.memoryUsage().heapUsed, gc: !!globalThis.gc }) }
      out({ ok: false })
    } catch (e) { out({ ok: false, error: String(e && e.message) }) }
  })
}).listen(port, '127.0.0.1')
