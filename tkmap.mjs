// Reading TikTok's LIVE messages. tiktok-live-connector 2.x hands us v3 messages, whose field names differ from the old v1
// ones (likeCount, totalLikeCount, viewerCount). Reading the old names silently gave 0 taps, so both are read here, in one
// place, with tests (test/tkmap.mjs).
export function likeOf(d, prevTotal = 0) {
  const n = Number(d?.count ?? d?.likeCount ?? 0) || 0
  const t = Number(d?.total ?? d?.totalLikeCount) || 0
  return { count: n, total: t > 0 ? t : prevTotal + n }
}
// 'total' is how many are watching right now; 'totalUser' is everyone who has come in so far this LIVE
// 'ranks' is TikTok's own list of top viewers in the room right now (the ones it shows at the top of the LIVE)
export function viewersOf(d, who) {
  const list = L => (Array.isArray(L) ? L : []).slice(0, 50).map(r => {
    const u = r?.user; if (!u) return null
    const p = who ? who(u) : { id: String(u.userId ?? ''), name: u.nickname || '' }
    return { ...p, coins: Number(r.score ?? r.coinCount ?? 0) || 0, rank: Number(r.rank ?? 0) || 0 }
  }).filter(Boolean)
  // ranks: TikTok's own viewer ranking; seats: the short list TikTok shows in the room header; anonymous: viewers TikTok does
  // not name. None of these is the full list of who is watching (the viewer connection has no such list).
  return { now: Number(d?.total ?? d?.viewerCount ?? 0) || 0, came: Number(d?.totalUser ?? 0) || 0, top: list(d?.ranks ?? d?.ranksList), seats: list(d?.seats ?? d?.seatsList).slice(0, 20), anon: Number(d?.anonymous ?? 0) || 0 }
}
