// In a battle TikTok also sends the gifts given to the OPPONENT's LIVE. Those must not set off this streamer's animations,
// coin counts or goals. A gift counts as the opponent's only when we know our own host id, the gift names another host as
// its receiver, and that receiver is a host we have seen in this battle. Anything unclear stays a normal gift.
export function receiverId(d) {
  const r = d?.toUser?.userId ?? d?.toUser?.id ?? d?.toUserId ?? d?.receiverUserId ?? d?.giftExtra?.toUserId ?? ''
  const s = String(r ?? ''); return s === '0' ? '' : s
}
export function isOpponentGift(d, meId, anchors) {
  const rid = receiverId(d)
  return !!(rid && meId && rid !== String(meId) && anchors && anchors[rid])
}
