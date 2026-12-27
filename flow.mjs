// LobbiFlow: "when this happens on LIVE, do these things". A rule has a trigger (a gift, a chat word, a follow, a share, a
// join, likes, a subscription, or a name you fire yourself), conditions (which gift, how many coins, how many in one go, who),
// cooldowns (for the rule and per viewer), and steps: shared actions (actions.mjs) with a delay before each one. A rule may be
// a temporary activity: when its time is up, or you cancel it, its undo steps run, and a new temporary activity first puts
// back what the old one changed. Every step runs through the one action system with source 'auto', so sensitive actions are
// refused there, cooldowns and the feature check hold, and each step is in the action history.
//   const F = makeFlow({ actions: A, now, later: setTimeout, clear: clearTimeout, can: () => feature on, load, save })
//   F.set({ id: 'bigrose', on: true, trigger: { type: 'gift', gift: 'Rose' }, when: { minCoins: 1 }, cooldown: 30,
//           steps: [{ action: 'game.play', args: { id: 'wheel' } }, { action: 'tool.wheel', delay: 3000 }],
//           temp: { ms: 60000, undo: [{ action: 'es.flash', args: { text: 'back' } }] } })
//   F.handle({ id: 'evt-1', type: 'gift', user: 'ann', gift: 'Rose', coins: 1, count: 3, role: 'viewer' })
//   F.fire('bigrose')            // by hand, a voice command or a hotkey, the same rule
// busy: what a rule does when something else is still going (a temporary activity, or a rule whose steps are still waiting):
//   'interrupt' (the default, and what every older rule does): go ahead; a temporary one first ends the running one
//   'wait'      join the wait list and start when everything before it has finished (gifts sent together take turns)
//   'skip'      do nothing this time (written in the history)
// when.during: when the rule is allowed at all ('any', the default and what every older rule does)
//   'battle'     only while a battle is on, and for 3 minutes after it ends (that is when a punishment is given)
//   'gamenight'  only while Game Night is on stream
// context() says what is going on: { battle: true | false, gamenight: true | false | null }. null means nobody knows (the
// stream source has not reported yet): the rule is allowed. A rule started by hand is never held back by this.
import { makeBattleOrder } from './battleOrder.mjs'
export const LIMITS = { rules: 60, steps: 10, delayMs: 600000, tempMs: 3600000, cooldownSec: 86400, seen: 2000, queue: 20, waitMs: 600000 }
const BUSY = ['interrupt', 'wait', 'skip']
const TRIGGERS = ['gift', 'chat', 'follow', 'share', 'join', 'like', 'sub', 'battle', 'manual']
const RESULTS = ['win', 'lose', 'draw', 'any']   // a battle trigger: which result of the creator's own side starts the rule
const DURING = ['any', 'battle', 'gamenight'], NOTNOW = { battle: 'skipped: no battle right now', gamenight: 'skipped: Game Night is not on stream' }
const ROLES = ['any', 'follower', 'sub', 'mod']
const num = (v, lo, hi, d = 0) => { v = +v; return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d }
const str = (v, n = 80) => String(v == null ? '' : v).slice(0, n)

// what is going on, from the Bridge's own events: see(ev) every event, now() -> the context makeFlow asks for
export function makeMoment({ onAir = () => null, now = () => Date.now(), afterMs = 180000, quietMs = 90000 } = {}) {
  let live = null, after = 0   // live: { id, end, seen } the battle on now; after: until when its punishments still count
  const order = makeBattleOrder(now)   // which battle that is, when messages come late, twice or out of order (battleOrder.mjs)
  return {
    see(ev) {
      if (!ev || !ev.type) return
      const o = order(ev), id = String(ev.battleId || '')
      if (o === 'drop' || o === 'late') return
      if (o === 'off' || ev.type === 'streamEnd' || ev.type === 'liveReset') { live = null; after = 0 }
      else if (ev.type === 'battleStart' || ev.type === 'battleScore') live = { id, end: Number(ev.end) || (live && live.id === id ? live.end : 0), seen: now() }
      else if (ev.type === 'battleEnd') { live = null; after = now() + afterMs }
    },
    // the battle itself, without the minutes for its punishments: its id ('?' when TikTok gave none), or '' when there is none
    battle() { this.now(); return live ? live.id || '?' : '' },
    now() {
      // a battle whose end never reached us: over once its own clock has run out and no score has come in for a while
      if (live && now() - live.seen > quietMs && now() > (live.end || live.seen + 360000)) { after = Math.max(after, (live.end || live.seen) + afterMs); live = null }
      const o = onAir()
      return { battle: !!live || now() < after, gamenight: o && typeof o.game === 'string' ? o.game === 'gamenight' || (o.extra || []).includes('gamenight') : null }
    }
  }
}

export function makeFlow({ actions, now = () => Date.now(), later = setTimeout, clear = clearTimeout, can = () => true, load = () => null, save = () => {}, context = () => ({}) } = {}) {
  if (!actions) throw new Error('LobbiFlow needs the action system')
  const rules = new Map(), lastRun = new Map(), userRun = new Map(), seen = new Set(), seenOrder = [], hist = []
  const subs = new Map()                               // viewer -> when their subscription was last seen
  const timers = new Set(), busy = new Map()          // busy: rule id -> run id while its steps are still going
  let temp = null                                      // { rule, runId, timer, undo }
  const queue = []                                     // the wait list: { id, ev, key, manual, at }, oldest first
  let seq = 0
  const log = (rule, ok, why, extra) => { hist.unshift(Object.assign({ at: now(), rule, ok, why: why || '' }, extra || {})); hist.length = Math.min(hist.length, 80) }

  // ---- rules: checked and cleaned when saved, so a bad rule never reaches the runner ----
  // stored: a rule read back from the file at start-up. Its actions may not be registered yet (tools register theirs later
  // in start-up), so only its shape is checked; an action that never appears is reported when the rule runs, and a
  // sensitive one is still refused then (actions only run sensitive ones from a button) (FLOW-R2)
  function clean(r, stored = false) {
    if (!r || typeof r !== 'object') throw new Error('a rule is an object')
    const id = str(r.id).toLowerCase(); if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) throw new Error('bad rule id')
    const t = r.trigger || {}; if (!TRIGGERS.includes(t.type)) throw new Error('unknown trigger')
    const w = r.when || {}
    const steps = (Array.isArray(r.steps) ? r.steps : []).map(s => ({ action: str(s && s.action, 60), args: s && typeof s.args === 'object' && s.args ? s.args : {}, delay: num(s && s.delay, 0, LIMITS.delayMs) }))
    if (!steps.length) throw new Error('a rule needs at least one step')
    if (steps.length > LIMITS.steps) throw new Error('too many steps')
    const undoOf = list => (Array.isArray(list) ? list : []).slice(0, LIMITS.steps).map(s => ({ action: str(s && s.action, 60), args: s && typeof s.args === 'object' && s.args ? s.args : {}, delay: num(s && s.delay, 0, LIMITS.delayMs) }))
    if (!stored) for (const s of steps.concat(r.temp ? undoOf(r.temp.undo) : [])) {
      if (!actions.has(s.action)) throw new Error('unknown action ' + s.action)
      const meta = actions.list().find(a => a.id === s.action); if (meta && meta.sensitive) throw new Error(s.action + ' can only be run from a button')
    }
    const out = {
      id, name: str(r.name || id, 60), on: r.on !== false,
      trigger: Object.assign({ type: t.type, gift: str(t.gift, 60), word: str(t.word, 60).toLowerCase(), likes: num(t.likes, 0, 100000) }, t.type === 'battle' ? { result: RESULTS.includes(t.result) ? t.result : 'win' } : {}),
      when: { minCoins: num(w.minCoins, 0, 10000000), minCount: num(w.minCount, 0, 100000), role: ROLES.includes(w.role) ? w.role : 'any', users: (Array.isArray(w.users) ? w.users : []).slice(0, 50).map(u => str(u, 40).toLowerCase().replace(/^@/, '')), ...(DURING.includes(w.during) && w.during !== 'any' ? { during: w.during } : {}) },
      cooldown: num(r.cooldown, 0, LIMITS.cooldownSec), userCooldown: num(r.userCooldown, 0, LIMITS.cooldownSec),
      overlap: r.overlap === true, busy: BUSY.includes(r.busy) ? r.busy : 'interrupt', steps
    }
    if (t.type === 'gift' && !out.trigger.gift && !out.when.minCoins) out.when.minCoins = 1
    if (r.temp) out.temp = { ms: num(r.temp.ms, 1000, LIMITS.tempMs, 60000), undo: undoOf(r.temp.undo) }
    return out
  }
  function set(r) {
    const c = clean(r); if (!rules.has(c.id) && rules.size >= LIMITS.rules) throw new Error('too many rules')
    rules.set(c.id, c); persist(); return c
  }
  function remove(id) {
    // off the wait list first, so ending its activity cannot start it again from there
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].id === id) queue.splice(i, 1)
    const had = rules.delete(id); lastRun.delete(id)
    if (temp && temp.rule === id) cancel(); busy.delete(id)
    persist(); drain(); return had
  }
  const persist = () => { try { save({ v: 1, rules: [...rules.values()], active: temp ? { rule: temp.rule, undo: temp.undo } : null }) } catch {} }
  function restore() {
    let d = null; try { d = load() } catch {}
    rules.clear(); let bad = 0
    for (const r of (d && Array.isArray(d.rules) ? d.rules : [])) { try { const c = clean(r, true); rules.set(c.id, c) } catch { bad++ } }
    // a temporary activity that was running when the Bridge stopped: nothing ran its undo steps, so put things back now
    // (a few seconds after start, once every action is registered), and say so in the history
    let interrupted = 0
    if (d && d.active && Array.isArray(d.active.undo) && d.active.rule) {
      const steps = d.active.undo.slice(0, LIMITS.steps).map(s => ({ action: str(s && s.action, 60), args: s && typeof s.args === 'object' && s.args ? s.args : {}, delay: num(s && s.delay, 0, LIMITS.delayMs) }))
      interrupted = steps.length ? 1 : 0
      let at = 3000
      steps.forEach((s, i) => { at += s.delay; track(at, () => { const x = actions.run(s.action, s.args, { src: 'auto' }); log(d.active.rule, x.ok, 'undo after restart ' + (i + 1) + ' ' + s.action + (x.ok ? '' : ': ' + x.why)) }) })
      log(d.active.rule, true, 'temporary activity was interrupted by a restart: put back')
      persist()
    }
    return { loaded: rules.size, skipped: bad, interrupted }
  }

  // ---- matching ----
  function matches(r, ev) {
    const t = r.trigger, w = r.when
    if (r.trigger.type === 'manual') return false
    if (t.type !== ev.type) return false
    if (t.type === 'gift') {
      if (t.gift && str(ev.gift).toLowerCase() !== t.gift.toLowerCase()) return false
      if (w.minCoins && num(ev.coins, 0, 1e9) * Math.max(1, num(ev.count, 1, 1e6, 1)) < w.minCoins) return false
      if (w.minCount && num(ev.count, 1, 1e6, 1) < w.minCount) return false
    }
    if (t.type === 'chat') { const x = str(ev.text, 300).toLowerCase(); if (!t.word || !x.split(/[^a-z0-9!@#?']+/i).includes(t.word) && !x.includes(t.word)) return false }
    if (t.type === 'like' && t.likes && num(ev.count, 0, 1e9) < t.likes) return false
    // a battle that ended: nobody "sent" it, so the viewer and role conditions do not apply
    if (t.type === 'battle') return (t.result || 'win') === 'any' || ev.result === (t.result || 'win')
    const who = str(ev.user, 40).toLowerCase().replace(/^@/, '')
    if (w.users.length && !w.users.includes(who)) return false
    if (w.role !== 'any' && !roleOk(ev.role, w.role)) return false
    return true
  }
  // a mod counts as a sub and a follower, a sub as a follower: asking for "follower" lets all three through
  const roleOk = (have, want) => ({ follower: ['follower', 'sub', 'mod'], sub: ['sub', 'mod'], mod: ['mod'] }[want] || []).includes(String(have || '').toLowerCase())

  // ---- running ----
  function handle(ev) {
    if (!ev || typeof ev !== 'object') return { ran: [] }
    if (!can()) return { ran: [], off: true }
    // no duplicates: the same TikTok event (a relay replay, a reconnect, two inputs) is looked at once
    const key = ev.id ? String(ev.id) : ''
    if (key) { if (seen.has(key)) return { ran: [], duplicate: true }; seen.add(key); seenOrder.push(key); while (seenOrder.length > LIMITS.seen) seen.delete(seenOrder.shift()) }
    const ran = []
    // a combo that went on after it was already counted: a rule starts for the whole combo once. It runs now only when the
    // earlier part was not enough for it (5 needed: 3 came, then 4 more) and the whole combo is.
    const before = ev.type === 'gift' ? num(ev.before, 0, 1e6) : 0, whole = before ? { ...ev, count: before + Math.max(1, num(ev.count, 1, 1e6, 1)) } : ev
    let ctx = null
    for (const r of rules.values()) {
      if (!r.on || !matches(r, whole)) continue
      if (before && matches(r, { ...ev, count: before })) { log(r.id, false, 'the same combo already counted', { user: str(ev.user, 40) }); continue }
      if (r.when.during) { if (!ctx) { try { ctx = context() || {} } catch { ctx = {} } } if (ctx[r.when.during] === false) { log(r.id, false, NOTNOW[r.when.during], { user: str(ev.user, 40) }); continue } }
      const x = start(r, whole, key); if (x.ok) ran.push(r.id)
    }
    return { ran }
  }
  function fire(id, opts = {}) {
    const r = rules.get(id); if (!r) return { ok: false, why: 'unknown rule' }
    if (!can()) return { ok: false, why: 'off' }
    return start(r, { type: 'manual', user: opts.user || '' }, opts.key || '', true)
  }
  // something is going: a temporary activity, or a rule with steps still waiting
  const occupied = () => !!temp || busy.size > 0
  // queued: this start comes off the wait list. Its cooldowns were checked (and counted) when it joined the list.
  function start(r, ev, key, manual, queued) {
    const t = now(), user = str(ev.user, 40).toLowerCase().replace(/^@/, '')
    if (!r.on) { log(r.id, false, 'off'); return { ok: false, why: 'off' } }
    if (!queued) {
      if (r.cooldown && lastRun.has(r.id) && t - lastRun.get(r.id) < r.cooldown * 1000) { log(r.id, false, 'cooldown'); return { ok: false, why: 'cooldown' } }
      if (r.userCooldown && user) { const k = r.id + '|' + user; if (userRun.has(k) && t - userRun.get(k) < r.userCooldown * 1000) { log(r.id, false, 'viewer cooldown', { user }); return { ok: false, why: 'viewer cooldown' } } }
      if (r.busy === 'skip' && occupied()) { log(r.id, false, 'skipped: something else was running', { user }); return { ok: false, why: 'busy' } }
      if (r.busy === 'wait' && (occupied() || queue.length)) {
        if (queue.length >= LIMITS.queue) { log(r.id, false, 'skipped: the wait list is full', { user }); return { ok: false, why: 'wait list full' } }
        queue.push({ id: r.id, ev, key, manual: !!manual, at: t }); lastRun.set(r.id, t); if (user) userRun.set(r.id + '|' + user, t)
        log(r.id, true, 'waiting its turn (' + queue.length + ' in line)', { user }); return { ok: true, queued: true }
      }
    }
    if (busy.has(r.id) && !r.overlap) { log(r.id, false, 'still running'); return { ok: false, why: 'still running' } }
    if (temp && r.temp) cancel('replaced', true)   // put back what the old one changed first
    lastRun.set(r.id, t); if (user) userRun.set(r.id + '|' + user, t)
    const runId = ++seq; busy.set(r.id, runId)
    // the activity is written down before its first step runs, so a step that finishes at once never lets the wait list
    // start the next one on top of it
    if (r.temp) {
      const tm = track(r.temp.ms, () => { if (temp && temp.runId === runId) cancel('time up') })   // not tagged: it must outlive its own cancel
      temp = { rule: r.id, runId, timer: tm, undo: r.temp.undo }
      persist()
    }
    let at = 0, left = r.steps.length
    r.steps.forEach((s, i) => {
      at += s.delay
      const go = () => {
        const x = actions.run(s.action, s.args, { src: 'auto', key: key ? r.id + ':' + key + ':' + i : '' })
        log(r.id, x.ok, x.ok ? 'step ' + (i + 1) + ' ' + s.action : 'step ' + (i + 1) + ' ' + s.action + ': ' + x.why)
        if (--left === 0 && busy.get(r.id) === runId) { busy.delete(r.id); drain() }
      }
      if (at <= 0) go(); else track(at, go, runId)
    })
    log(r.id, true, 'started', { user })
    return { ok: true, runId }
  }
  // runId tags a run's waiting steps so ending its activity drops the ones that have not run yet
  const byRun = new Map()
  function track(ms, fn, runId) {
    const h = later(() => { timers.delete(h); if (runId) { const g = byRun.get(runId); if (g) g.delete(h) } fn() }, ms); timers.add(h)
    if (runId) { if (!byRun.has(runId)) byRun.set(runId, new Set()); byRun.get(runId).add(h) }
    return h
  }

  // the wait list: once nothing is going, start the oldest one (one that waited too long, or whose rule is gone, is dropped)
  function drain() {
    while (queue.length && !occupied()) {
      const w = queue.shift(), r = rules.get(w.id)
      if (!r || !r.on) { log(w.id, false, 'left the wait list: the flow was removed or switched off'); continue }
      if (now() - w.at > LIMITS.waitMs) { log(w.id, false, 'left the wait list: waited too long'); continue }
      start(r, w.ev, w.key, w.manual, true)
    }
  }
  // end the temporary activity now (or when its time is up): stop its waiting steps, then run its undo steps once, and then
  // let the wait list go on. replacing: a new activity is taking over, so the wait list waits behind that one.
  function cancel(why = 'cancelled', replacing = false) {
    if (!temp) return false
    const t = temp; temp = null
    persist()
    if (t.timer) { clear(t.timer); timers.delete(t.timer) }
    busy.delete(t.rule)
    for (const h of byRun.get(t.runId) || []) { clear(h); timers.delete(h) }
    byRun.delete(t.runId)
    let at = 0
    t.undo.forEach((s, i) => { at += s.delay; const go = () => { const x = actions.run(s.action, s.args, { src: 'auto' }); log(t.rule, x.ok, 'undo ' + (i + 1) + ' ' + s.action + (x.ok ? '' : ': ' + x.why)) }; if (at <= 0) go(); else track(at, go) })
    log(t.rule, true, 'temporary activity ended: ' + why)
    if (!replacing) { if (at <= 0) drain(); else track(at, drain) }   // the next one starts once the layout is back
    return true
  }
  // the end of a practice: what it started is ended now (its undo steps run) and nothing it queued starts later
  function settle(why = 'the practice ended') { queue.length = 0; return cancel(why) }
  function stopAll() { for (const h of timers) clear(h); timers.clear(); byRun.clear(); busy.clear(); temp = null; queue.length = 0 }
  // the Bridge's own events -> a flow event. user is the who() object: handle, name, mod, sub, fol (follow status, 1 or more)
  function tap(ev) {
    // a battle ended (the Bridge's own battleEnd, sent once per battle): the creator's side's result starts 'battle' rules.
    // Our side is the entry the Bridge marked as "me"; with no mark (it could not tell which host is the creator) nothing
    // runs, since guessing would celebrate a loss. An 'unknown' result runs nothing either. (FLOW-BATTLE-1)
    if (ev && ev.late) return null
    if (ev && ev.type === 'battleEnd') {
      // late: an earlier battle's result, late: for the record, nothing starts during the battle that is on (QA-09)
      const mine = (Array.isArray(ev.results) ? ev.results : []).find(r => r && r.me), res = mine && ['win', 'lose', 'draw'].includes(mine.result) ? mine.result : ''
      return res ? handle({ id: ev.battleId ? 'battle-' + ev.battleId : '', type: 'battle', user: '', result: res }) : null
    }
    // a new subscriber: TikTok tells it as a notice, as a banner and as a member message, in any order. The first one starts
    // 'sub' rules; the same viewer again within 2 minutes is the same subscription (REL-11). Gifted subscriptions are not it.
    if (ev && ((ev.type === 'banner' && ev.kind === 'sub') || (ev.type === 'join' && ev.act === 'subscribed'))) {
      const u = ev.user || {}, k = String(u.id || u.handle || ''), last = subs.get(k)
      if (k && !(last && now() - last < 120000)) { subs.set(k, now()); if (subs.size > 500) subs.delete(subs.keys().next().value); const r = handle({ id: '', type: 'sub', user: u.handle || u.name || k, role: u.mod ? 'mod' : 'sub' }); if (ev.type === 'banner') return r }
      if (ev.type === 'banner') return null
    }
    if (!ev || !TRIGGERS.includes(ev.type) || ev.type === 'manual' || ev.type === 'battle') return null
    const u = ev.user && typeof ev.user === 'object' ? ev.user : { handle: ev.user }
    const role = u.mod ? 'mod' : u.sub ? 'sub' : u.fol ? 'follower' : 'viewer'
    return handle({ id: (ev.mid && String(ev.mid) !== '0' ? ev.mid : '') || ev.eid || '', type: ev.type, user: u.handle || u.name || u.id || '', gift: ev.gift, coins: ev.coinsEach != null ? ev.coinsEach : (ev.coins || 0) / Math.max(1, ev.count || 1), count: ev.count, before: ev.cont && ev.cont.before, text: ev.text, role })
  }
  // GET /api/flow (rules, status, history), POST /api/flow {op: set|remove|fire|cancel, rule|id}
  // ops: more POST ops from elsewhere (the catalog, flowcat.mjs), behind the same origin and key check. A handler gets the
  // request body and returns the answer; an error it throws is answered with its code (400 when it has none).
  function route(url, req, res, cors, { okOrigin = () => true, token = () => '', ops = {} } = {}) {
    const p = url.pathname; if (p !== '/api/flow') return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (!can()) { json({ ok: false, why: 'off' }, 403); return true }
    if (req.method === 'GET') { json({ rules: [...rules.values()], status: status(), history: hist.slice(0, 40), actions: actions.list().filter(a => !a.sensitive).map(a => ({ id: a.id, name: a.name, args: a.args })) }); return true }
    if (req.method !== 'POST') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 60000) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      if (!okOrigin(req) && String(j.k || '') !== token()) return json({ ok: false, why: 'wrong key' }, 403)
      try {
        if (j.op === 'set') return json({ ok: true, rule: set(j.rule) })
        if (j.op === 'remove') return json({ ok: remove(String(j.id || '')) })
        if (j.op === 'fire') return json(fire(String(j.id || ''), { key: String(j.key || '').slice(0, 80) }))
        if (j.op === 'cancel') return json({ ok: cancel('cancelled') })
        if (typeof j.op === 'string' && Object.prototype.hasOwnProperty.call(ops, j.op)) return json(ops[j.op](j))
        json({ ok: false, why: 'unknown op' }, 400)
      } catch (e) { json({ ok: false, why: String(e && e.message || e).slice(0, 120) }, e && e.code >= 400 && e.code < 500 ? e.code : 400) }
    })
    return true
  }
  const status = () => ({ rules: rules.size, running: [...busy.keys()], temp: temp ? temp.rule : null, waiting: timers.size, queued: queue.map(w => w.id) })
  // check: the rule as it would be saved, or the reason it would be refused, without saving it (the editor's preview)
  return { set, remove, restore, handle, tap, route, fire, cancel, settle, stopAll, status, check: r => clean(r), list: () => [...rules.values()], history: () => hist.slice(), get: id => rules.get(id) }
}
