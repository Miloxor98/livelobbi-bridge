// Gift combos: TikTok's GIFT messages turned into exactly one 'gift' per combo, the way LIVE Studio shows "Matt sent Corn x30".
//
// What TikTok sends (tiktok-live-connector 2.x, schema v3 WebcastGiftMessage):
//   repeatCount  how many of this gift the viewer has sent so far in this combo (1, 2, 3 ... 30), never just this step
//   repeatEnd    1 on the last message of the combo (0 before it). TikTok does not always send it.
//   groupId      the combo's own number when TikTok gives one (the same on every step of one combo)
//   gift.type    1 for a gift that can be sent as a combo (Rose, Corn); in schema v3 it is gift.type, not giftDetails.giftType
//   common.msgId the message's own id: the same message can arrive twice (a reconnection replays recent messages)
// The Bridge used to group a combo only when giftDetails.giftType was 1. The connector in use sends gift.type instead, so
// every step of a combo went out as a full gift: 30 Corn showed as 30 rows and counted 1+2+...+30 = 465 coins, not 30.
//
// Here a combo is a run of messages from the same viewer for the same gift (and the same groupId when there is one), with
// repeatCount going up, whatever the gift type says. It ends on repeatEnd, or after quietMs (3 seconds) with no new step.
// Each step goes out as a 'giftTap' (live display only), the end as one 'gift' with count = the final repeatCount and
// coins = coins each x count. Repeated messages (same msgId, or the same repeatCount again) are dropped.
//
// A combo that went quiet (and was counted) and then goes on sends a second 'gift' with only the new part, so totals stay
// right. That one carries cont: { of: the earlier part's combo id, before: how many were already counted }, so anything that
// reacts to a combo (LobbiFlow) can tell it is the same one and does not start twice (REL-6).
//
// makeGiftCombos({ send }) -> { take(d, base, { type, taps }), stats(), open() }
//   d     the connector's raw gift message
//   base  what the Bridge already read from it: { user, giftId, gift, coinsEach, image }
//   type  'gift' (default) or 'oppGift' for a gift to the other host in a battle; taps: false sends no 'giftTap'
export function makeGiftCombos({ send, quietMs = 3000, keepMs = 10000, now = () => Date.now(), later, clear, keepSeen = 20000, keepDone = 67000 } = {}) {
  const wait = later || ((fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h })
  const stop = clear || (h => clearTimeout(h))
  const open = new Map()          // combos still running, by key
  const done = new Map()          // combos that ended a moment ago, by key: { n, at, quiet }
  const seen = new Set(), seenQ = []
  const S = { messages: 0, combos: 0, steps: 0, repeats: 0, late: 0, quietEnds: 0 }
  const NUMBERED = Math.max(keepMs, 600000)   // how long a combo with TikTok's own number is remembered after it ended
  let seq = 0, nextTidy = 3000
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
  function finish(key, o, quiet, late) {
    open.delete(key); if (o.timer) stop(o.timer)
    const count = Math.max(1, o.n - o.from)
    if (quiet) S.quietEnds++
    done.delete(key); done.set(key, { n: o.n, at: now(), quiet: !!quiet, id: o.id, numbered: o.numbered })   // newest last
    // Tidy up now and then: a combo without a number after keepMs, a numbered one after its ten minutes (it was thrown out after
    // keepMs too, so on a busy LIVE a drop could count a finished combo again, DROP-3). Never more than keepDone of them.
    if (done.size > nextTidy) {
      const t = now(); for (const [k, x] of done) if (t - x.at > (x.numbered ? NUMBERED : keepMs)) done.delete(k)
      for (const k of done.keys()) { if (done.size <= keepDone * .9) break; done.delete(k) }
      nextTidy = Math.min(keepDone, Math.max(3000, done.size + 2000))
    }
    S.combos++
    send({ type: o.type, ...o.base, count, coins: o.base.coinsEach * count, combo: o.id, ...(late ? { late: true } : {}), ...(o.from ? { cont: { of: o.of, before: o.from } } : {}) })
  }
  function arm(key, o) { if (o.timer) stop(o.timer); o.timer = wait(() => { if (open.get(key) === o) finish(key, o, true) }, quietMs) }
  function take(d, base, { type = 'gift', taps = true } = {}) {
    if (!d || !base) return
    S.messages++
    // the same message twice (a reconnection replays what was sent just before): counted once
    const mid = String(d.common?.msgId ?? d.msgId ?? '')
    if (mid && mid !== '0') { if (seen.has(mid)) { S.repeats++; return } seen.add(mid); seenQ.push(mid); if (seenQ.length > keepSeen) seen.delete(seenQ.shift()) }
    const g = d.giftDetails ?? d.gift ?? {}, kind = num(g.giftType ?? g.type ?? d.giftType)
    const rc = Math.max(1, num(d.repeatCount) || 1), end = d.repeatEnd === true || num(d.repeatEnd) > 0
    const gid = String(d.groupId ?? ''), uid = String(base.user?.id || base.user?.handle || '')
    const key = type + '|' + uid + '|' + (base.giftId || base.gift) + (gid && gid !== '0' ? '|' + gid : '')
    let o = open.get(key)
    if (o) {
      // a step older than, or the same as, one already counted: a repeat
      if (rc < o.n || (rc === o.n && !end)) { S.repeats++; return }
      o.n = rc; S.steps++
      if (end) return finish(key, o)
      if (taps) send({ type: 'giftTap', ...o.base, count: o.n - o.from, combo: o.id })
      return arm(key, o)
    }
    // no combo running for this viewer and gift. One that ended a moment ago may still be getting late messages.
    let from = 0, of = ''
    const prev = done.get(key), numbered = !!gid && gid !== '0'
    // a numbered combo is remembered longer: a slow reconnection can replay it well after it ended
    if (prev && now() - prev.at <= (numbered ? NUMBERED : keepMs)) {
      if (prev.old) { S.repeats++; return }   // a combo of the LIVE before goes on: not this LIVE's (QA-23)
      // the combo has its own number: anything up to where it ended is a repeat of what was already counted
      if (numbered && rc <= prev.n) { S.repeats++; return }
      // the end mark for a combo already counted when it went quiet, arriving late (a new combo starts without one)
      if (prev.quiet && end && rc === prev.n) { S.repeats++; return }
      // it ended by going quiet and now goes on: only the part after what was already counted is new
      if (prev.quiet && rc > prev.n) { from = prev.n; of = prev.id || ''; S.late++ }
    }
    S.steps++
    o = { type, base: { ...base, coinsEach: num(base.coinsEach) }, n: rc, from, of, numbered, id: 'c' + now().toString(36) + '.' + (++seq), timer: 0 }
    // the end of a combo, or a gift TikTok says can never be a combo (a type other than 1, sent once): counted at once
    const single = rc === 1 && kind > 1 && g.combo !== true
    if (end || single) return finish(key, o)
    open.set(key, o)
    if (open.size > 2000) { const [k0, o0] = open.entries().next().value; finish(k0, o0, true) }
    if (taps) send({ type: 'giftTap', ...o.base, count: o.n - o.from, combo: o.id })
    arm(key, o)
  }
  // another LIVE begins: what is still open belonged to the one before. Counted there, now; marked late, so nothing starts for it (QA-16)
  const flush = () => { for (const [k, o] of [...open]) finish(k, o, true, true); for (const x of done.values()) x.old = true }
  return { take, flush, stats: () => ({ ...S, running: open.size, kept: done.size }), open: () => open.size }
}
