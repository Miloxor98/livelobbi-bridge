// TikTok message fields: taps and viewers read from the v3 names the connector sends now, and still from the old v1 names.
import { likeOf, viewersOf } from '../tkmap.mjs'
import { tally } from './tally.mjs'
const T = tally('tkmap'), ok = T.ok
let L = likeOf({ count: 12, total: '4500' }, 0); ok(L.count === 12 && L.total === 4500, 'v3 like: count 12, room total 4500')
L = likeOf({ count: 3 }, 100); ok(L.count === 3 && L.total === 103, 'v3 like without a total adds to the running total')
L = likeOf({ likeCount: 7, totalLikeCount: 70 }, 0); ok(L.count === 7 && L.total === 70, 'old v1 names still read')
L = likeOf({}, 50); ok(L.count === 0 && L.total === 50, 'an empty message changes nothing')
let V = viewersOf({ total: '812', totalUser: '3344' }); ok(V.now === 812 && V.came === 3344, 'v3 viewers: 812 watching now, 3344 came in so far')
V = viewersOf({ viewerCount: 40 }); ok(V.now === 40 && V.came === 0, 'old v1 viewerCount still read')
V = viewersOf({ total: '50', ranks: [{ score: '120', rank: '1', user: { userId: '7', nickname: 'Nando' } }, { score: '5', user: null }] })
ok(V.top.length === 1 && V.top[0].name === 'Nando' && V.top[0].coins === 120, 'top viewers in the room right now come with their coins')
// seats (the short list in the room header) and anonymous viewers are passed on too; ranks keep up to 50
V = viewersOf({ total: '900', ranks: Array.from({ length: 60 }, (_, i) => ({ score: String(100 - i), rank: String(i + 1), user: { userId: 'r' + i, nickname: 'R' + i } })), seats: [{ score: '0', user: { userId: 's1', nickname: 'Seat' } }], anonymous: '37' })
ok(V.top.length === 50 && V.top[0].rank === 1, 'up to 50 of TikTok\'s ranked viewers are kept')
ok(V.seats.length === 1 && V.seats[0].id === 's1' && V.anon === 37, 'seats and the anonymous viewer count are read')
T.done(); process.exit(T.fail ? 1 : 0)
