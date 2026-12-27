// Which battle is on. The one rule the Bridge uses (the website has the same one in assets/battle-order.js; test/battle-order.mjs
// keeps the two alike). TikTok's messages can arrive late or twice, so: a battle that another one replaced, or whose result came,
// never comes back; the late result of an earlier battle is for the record only (QA-10, QA-11, QA-12).
//   const see = makeBattleOrder(); see(m) -> 'go' (as usual) | 'late' (a result for the record only) | 'drop' (ignore) | 'off' (no battle any more)
export function makeBattleOrder(now) {
  now = now || Date.now
  let cur = '', at = 0, scored = false, again = 0, was0 = ''
  const past = new Set(), done = new Set(), put = (s, id) => { s.add(id); if (s.size > 300) s.delete(s.values().next().value) }
  const begin = (id, score) => { cur = id; at = now(); scored = score; again = 0 }
  const see = m => {
    const t = m && m.type
    if (t === 'battleOff') { for (const q of [...past, cur, was0]) if (q) { put(done, q); put(past, q) } cur = was0 = ''; return 'off' }   // nothing of the LIVE before counts any more (QA-22)
            // the Bridge: a different LIVE began
    if (t === 'streamEnd' || t === 'liveReset') { was0 = cur || was0; cur = ''; return 'go' }   // was0: over for good once another LIVE begins
    if (t !== 'battleStart' && t !== 'battleScore' && t !== 'battleEnd') return 'go'
    const id = String(m.battleId || '')
    if (m.test || /^test/i.test(id)) return 'go'                                     // practice never touches the real battle's place in line
    if (t === 'battleEnd') {
      if (!id) { if (cur) { put(done, cur); put(past, cur); cur = '' } return m.late ? 'late' : 'go' }
      if (done.has(id)) return 'drop'
      const was = past.has(id); put(done, id); put(past, id)
      if (id === cur) { cur = ''; return m.late ? 'late' : 'go' }   // the Bridge says late: this page missed what came after (QA-15)
      return cur || was || m.late ? 'late' : 'go'
    }
    if (!id) return 'go'
    if (done.has(id)) return 'drop'
    if (id === cur) { if (t === 'battleScore') scored = true; return 'go' }
    see.back = false
    if (past.has(id)) {
      // the Bridge already decided that this one is on again: no counting of its own (QA-14)
      if (m.back && t === 'battleScore') { past.delete(id); if (cur) put(past, cur); begin(id, true); see.back = true; return 'go' }
      // a battle that was announced but never scored did not happen: the one before it, still scoring 15 seconds later, is on
      if (t !== 'battleScore' || !cur || scored || now() - at < 15000 || ++again < 3) return 'drop'
      past.delete(id); put(past, cur); begin(id, true); see.back = true; return 'go'
    }
    if (cur) put(past, cur)
    begin(id, t === 'battleScore'); return 'go'
  }
  // a page that opened in the middle of a battle is told which one it is
  see.is = id => { id = String(id || ''); if (id && id !== '?' && !/^test/i.test(id) && !past.has(id) && !done.has(id) && id !== cur) { if (cur) put(past, cur); begin(id, true) } }
  see.cur = () => cur
  return see
}
