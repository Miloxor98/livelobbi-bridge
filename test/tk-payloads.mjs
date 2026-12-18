// TikTok-shaped test messages made with TikTok's own message definitions (tiktok-live-proto, schema v3): each one is
// written to bytes and read back, so it has exactly the shape the connector hands the Bridge. Nothing here is invented
// beyond the values a test puts in.
import './no-net.mjs'   // default deny: nothing here reaches anything but this computer
import * as P from 'tiktok-live-proto/v3'
const blank = T => T.decode(new Uint8Array())
const mk = (T, o = {}) => { const m = Object.assign(blank(T), o); return T.decode(T.encode(m).finish()) }
const img = url => mk(P.ImageModel, { urlList: url ? [url] : [] })
const badge = (sceneType, o = {}) => Object.assign(blank(P.BadgeStruct), { sceneType, ...o })
// TikTok's own wording (a pattern with pieces). The shared "Text" of the message files is exported under this name.
export const text = (pattern, pieces = []) => mk(P.MessageCommonText, { defaultPattern: pattern, pieces: pieces.map(p => mk(P.TextPiece, { ...p, userValue: p.userValue ? mk(P.TextPieceUser, p.userValue) : undefined })) })
// a viewer. gifter/fan/sub/mod/follow/extra choose what the badge list and the user's own fields say
export function user({ id, nick, handle, gifter, fan, sub, mod, follow, rank, extra = [], bare = false }) {
  const o = { id: String(id), nickname: nick || 'viewer' + id, displayId: handle || nick || 'viewer' + id, avatarThumb: img('https://p16.example.com/' + id + '.webp') }
  const L = []
  if (gifter) { if (!bare) L.push(badge(8, { privilegeLogExtra: mk(P.PrivilegeLogExtra, { level: String(gifter) }), combine: mk(P.CombineBadgeStruct, { str: String(gifter) }) })); o.payGrade = mk(P.UserHonor, { level: gifter }) }
  if (fan) { if (!bare) L.push(badge(10, { privilegeLogExtra: mk(P.PrivilegeLogExtra, { level: String(fan) }) })); o.fansClub = mk(P.FansClubMember, { data: mk(P.FansClubData, { level: fan, clubName: 'Club' }) }) }
  if (sub) { if (!bare) L.push(badge(4)); o.isSubscribe = true }
  if (mod) { if (!bare) L.push(badge(1)); o.userAttr = mk(P.UserAttr, { isAdmin: true }) }
  if (follow) o.followInfo = mk(P.FollowInfo, { followStatus: String(follow) })
  for (const e of extra) L.push(badge(e.scene, { combine: mk(P.CombineBadgeStruct, { str: e.text || '', icon: e.icon ? img(e.icon) : undefined }) }))
  o.badgeList = L
  void rank
  return mk(P.User, o)
}
export const member = (u, o = {}) => mk(P.WebcastMemberMessage, { user: u, action: 1, ...o })
export const chat = (u, comment, msgId) => mk(P.WebcastChatMessage, { user: u, comment, common: mk(P.CommonMessageData, { msgId: String(msgId || Math.random().toString().slice(2, 12)) }) })
export const barrage = (type, u, o = {}) => mk(P.WebcastBarrageMessage, { msgType: type, ...(u ? { user: u } : {}), ...o })
export const gradeParam = (u, level) => mk(P.BarrageTypeUserGradeParam, { currentGrade: level, user: u })
export const fansParam = (u, level) => mk(P.BarrageTypeFansLevelParam, { currentGrade: level, user: u })
export const subNotify = (u, o = {}) => mk(P.WebcastSubNotifyMessage, { user: u, messageType: 0, subMonth: '1', ...o })
export const rankText = (o = {}) => mk(P.WebcastRankTextMessage, o)
export const roomUser = ({ total, totalUser, anonymous = 0, ranks = [] }) => mk(P.WebcastRoomUserSeqMessage, { total: String(total), totalUser: String(totalUser), anonymous: String(anonymous), ranks: ranks.map(r => mk(P.Contributor, { score: String(r.score), rank: String(r.rank), user: r.user })) })
export const gift = (u, { name = 'Rose', coins = 1, repeat = 1, id = 5655 } = {}) => ({ user: u, giftId: id, repeatCount: repeat, repeatEnd: true, giftDetails: { giftName: name, diamondCount: coins, giftType: 1, id } })
// a gift message exactly as the connector hands it over (schema v3: the gift is under gift, its combo flag is gift.type)
export const giftMsg = (u, { name = 'Rose', coins = 1, repeat = 1, end = false, id = 5655, type = 1, groupId = '', msgId = '' } = {}) => mk(P.WebcastGiftMessage, { user: u, giftId: String(id), repeatCount: repeat, repeatEnd: end ? 1 : 0, groupId: String(groupId || ''), gift: mk(P.Gift, { id: String(id), name, diamondCount: coins, type }), common: mk(P.CommonMessageData, { msgId: String(msgId || Math.random().toString().slice(2, 12)) }) })
export { P, mk }
