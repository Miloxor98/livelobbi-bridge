// Recognition: who a viewer is and what TikTok says about them, read from TikTok's own LIVE messages (schema v3).
// Everything here is read, never made up: a badge, level, rank or banner exists only when the message carries it. A field that
// is missing gives nothing (not zero, not a guess). Pure functions, so the tests can feed them real decoded payloads.
//
// What TikTok sends and where it comes from (see QA/LOBBIVIEW_TIKTOK_DATA.md):
//   user.payGrade.level / badgeList (scene 8)          gifter level
//   user.fansClub.data.level / badgeList (scene 10)    fan club level
//   user.userAttr.isAdmin / badgeList (scene 1)        moderator
//   user.isSubscribe / subscribeInfo / badgeList (4, 7) subscriber
//   user.followInfo.followStatus                       follows the creator (1 following, 2 mutual)
//   user.badgeList (other scenes)                      TikTok's other labelled badges, shown with TikTok's own words
//   member message: action, isTopUser, topUserNo       joined or subscribed; TikTok's ranked-viewer flag and number
//   barrage 9, 11, 15                                  entrance banners (gifter level, fan club, enigma)
//   barrage 4, 7 and subNotify                         subscriber banners
//   rankText                                           TikTok's own rank notices

const toNum = v => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
const https = u => typeof u === 'string' && /^https:\/\//.test(u) && u.length < 400 ? u : ''
const firstUrl = img => { const L = img?.urlList || img?.url_list || (Array.isArray(img?.url) ? img.url : []); return https((Array.isArray(L) ? L : []).find(x => x && !/\.heic(\?|$)/i.test(x)) || '') }

// TikTok writes many messages as a pattern plus pieces: "{0:user} joined" with the user in piece 0.
export function textOf(t, who) {
  if (!t) return ''
  const pieces = Array.isArray(t.pieces) ? t.pieces : Array.isArray(t.piecesList) ? t.piecesList : []
  const piece = p => {
    if (!p) return ''
    if (p.stringValue) return p.stringValue
    if (p.userValue?.user) return p.userValue.user.nickname || p.userValue.user.displayId || ''
    if (p.giftValue?.nameRef?.defaultPattern) return p.giftValue.nameRef.defaultPattern
    if (p.patternRefValue?.defaultPattern) return p.patternRefValue.defaultPattern
    return ''
  }
  const pat = t.defaultPattern || t.defaultFormat?.defaultPattern || ''
  if (pat) return clean(pat.replace(/\{(\d+):[a-zA-Z_]+\}/g, (_, i) => piece(pieces[Number(i)])), 120)
  return clean(pieces.map(piece).join(' '), 120)
}

// The label a badge shows: its own words when it has them.
function badgeLabel(b) {
  const s = b.combine?.str || b.str?.str || b.text?.defaultPattern || b.combine?.text?.defaultPattern || ''
  return clean(s.replace(/\{\d+:[a-zA-Z_]+\}/g, ''), 24)
}
const badgeIcon = b => firstUrl(b.image?.image) || firstUrl(b.combine?.icon)

const MAPPED = new Set([1, 4, 7, 8, 10])   // moderator, subscriber (two kinds), gifter level, fan club level

// Gifter level (0 to 50), fan club level, moderator, subscriber, follows the creator, and TikTok's other labelled badges.
export function badgesOf(u) {
  const o = {}
  try {
    const L = Array.isArray(u.badgeList) ? u.badgeList : Array.isArray(u.badges) ? u.badges : []
    const bx = []
    for (const b of L) {
      // the level: the badge's level field, or failing that its own text when that is only a number (a gifter badge shows "27")
      const sc = toNum(b.sceneType ?? b.badgeSceneType), digits = s => /^\s*\d{1,3}\s*$/.test(String(s ?? '')) ? parseInt(s) : 0
      const lv = parseInt(b.privilegeLogExtra?.level || b.level || 0) || (sc === 8 ? digits(b.combine?.str || b.str?.str) : 0)
      if (sc === 8 && lv) o.lvl = lv
      else if (sc === 10 && lv) o.fan = lv
      else if (sc === 1) o.mod = true
      else if (sc === 4 || sc === 7) o.sub = true
      else if (!MAPPED.has(sc) && sc > 0 && bx.length < 2) { const t = badgeLabel(b), i = badgeIcon(b); if (t || i) bx.push({ s: sc, ...(t ? { t } : {}), ...(i ? { i } : {}) }) }
    }
    if (bx.length) o.bx = bx
    // the user's own fields, for when the badge list is short (a join message often is)
    if (!o.lvl && toNum(u.payGrade?.level) > 0) o.lvl = toNum(u.payGrade.level)
    if (!o.fan && toNum(u.fansClub?.data?.level) > 0) o.fan = toNum(u.fansClub.data.level)
    if (u.gifterLevel) o.lvl = toNum(u.gifterLevel)
    if (u.teamMemberLevel) o.fan = toNum(u.teamMemberLevel)
    if (u.isModerator || u.userAttr?.isAdmin) o.mod = true
    if (u.isSubscriber || u.isSubscribe || u.subscribeInfo?.isSubscribe) o.sub = true
    const fs = toNum(u.followInfo?.followStatus ?? u.followRole)
    if (fs) o.fol = fs
  } catch {}
  return o
}

// A join. TikTok's member message says whether it is a join or a subscription, and sometimes that the viewer is one of its
// ranked viewers (with a number). It is never called a "top gifter": TikTok's flag is only about its own ranking.
export function memberOf(d, who) {
  const user = d?.user ?? d
  const o = { type: 'join', user: who(user) }
  const a = toNum(d?.action)
  if (a === 1) o.act = 'joined'; else if (a === 3) o.act = 'subscribed'
  if (d?.isTopUser === true && toNum(d.topUserNo) > 0) o.rankNo = toNum(d.topUserNo)
  const note = textOf(d?.anchorDisplayText) || clean(d?.actionDescription, 80)
  if (note) o.note = note
  return o
}

const BARRAGE = { 4: 'sub', 7: 'subGift', 9: 'gradeEnter', 11: 'fanEnter', 15: 'enigmaEnter' }
// Banners TikTok shows on the LIVE: entrances and subscriptions. Level-ups (8, 10) are handled separately as 'levelup'.
export function barrageBannerOf(d, who) {
  const kind = BARRAGE[toNum(d?.msgType)]; if (!kind) return null
  const u = d.user ?? d.userGradeParam?.user ?? d.fansLevelParam?.user; if (!u) return null
  const o = { type: 'banner', kind, user: who(u) }
  const lvl = kind === 'gradeEnter' ? toNum(d.userGradeParam?.currentGrade) : kind === 'fanEnter' ? toNum(d.fansLevelParam?.currentGrade) : 0
  if (lvl > 0) o.level = lvl
  if (kind === 'subGift' && toNum(d.subscribeGiftParam?.giftSubCount) > 0) o.count = toNum(d.subscribeGiftParam.giftSubCount)
  const text = textOf(d.content) || textOf(d.commonBarrageContent)
  if (text) o.text = text
  return o
}

// A new subscription (not a reminder or a goal notice).
export function subNotifyOf(d, who) {
  if (!d?.user || toNum(d.messageType) !== 0) return null
  const months = toNum(d.subMonth)
  return { type: 'banner', kind: 'sub', user: who(d.user), ...(months > 0 ? { months } : {}) }
}

// TikTok's own rank notice ("... is now number 1 ..."). It names no one; a user id is passed when the message has one.
export function rankTextOf(d) {
  const text = textOf(d?.content) || textOf(d?.selfGetBadgeMsg) || textOf(d?.otherGetBadgeMsg)
  if (!text) return null
  return { type: 'banner', kind: 'rank', text, ...(d.curUserId && String(d.curUserId) !== '0' ? { uid: String(d.curUserId) } : {}) }
}

// A battle's results. TikTok's result field uses 0 for a win, and 0 is also what an empty field reads as: in a one-on-one,
// both sides reading the same result (two wins, two losses) cannot be true, so the scores decide then. A result where one side
// won and the other lost is TikTok's own and is kept, whatever the scores say.
export function fixResults(results) {
  if (!Array.isArray(results) || results.length !== 2) return results
  const [a, b] = results, sa = Number(a.score), sb = Number(b.score)
  if (a.result !== b.result || !Number.isFinite(sa) || !Number.isFinite(sb)) return results
  if (sa === sb) return results.map(r => ({ ...r, result: 'draw' }))
  return [{ ...a, result: sa > sb ? 'win' : 'lose' }, { ...b, result: sb > sa ? 'win' : 'lose' }]
}
