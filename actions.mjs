// One action system for every way of telling LiveLobbi to do something: Control Center buttons, keyboard hotkeys, Stream
// Deck, LobbiVoice, layout sets and, later, automations. Each action is registered once here and every input runs it the
// same way, with the same cooldown, the same duplicate guard and one history for troubleshooting.
//   A.register('es.flash', { name: 'Flash text', group: 'Essentials', args: { text: 'string', sec: 'number' } }, args => ...)
//   A.run('es.flash', { text: 'x2' }, { src: 'voice', id: 'cmd-12' })
// Sensitive actions (deleting, account or purchase steps, resets) are marked sensitive and never run from voice or from
// a link: only from a button the creator presses in the app.
// can(feature): actions belong to a feature (es.* to essentials, moment.* to moments, voice.* to voice) and are refused,
// and left out of every list, while that feature is not available to this account.
export function makeActions({ send = () => {}, now = () => Date.now(), can = () => true } = {}) {
  const FEAT = { es: 'essentials', moment: 'moments', voice: 'voice' }, open = a => !a.feature || can(a.feature)
  const REG = new Map(), last = new Map(), hist = []
  const SOURCES = ['button', 'hotkey', 'deck', 'voice', 'set', 'auto', 'test']
  function register(id, meta, fn) {
    if (!/^[a-z][a-z0-9]*(\.[a-z0-9]+)*$/.test(id)) throw new Error('bad action id ' + id)
    REG.set(id, { id, name: meta.name || id, group: meta.group || 'Other', args: meta.args || {}, cooldown: meta.cooldown ?? 700, sensitive: !!meta.sensitive, visual: !!meta.visual, feature: meta.feature || FEAT[id.split('.')[0]] || '', fn })
  }
  // run an action. src: where it came from; key: a caller's id for the request, so the same request twice runs once
  function run(id, args = {}, { src = 'button', key = '' } = {}) {
    const a = REG.get(id), t = now()
    const log = (ok, why) => { hist.unshift({ at: t, id, src, ok, why: why || '', args: brief(args) }); hist.length = Math.min(hist.length, 60); return { ok, why: why || '' } }
    if (!a || !open(a)) return log(false, 'unknown action')
    if (!SOURCES.includes(src)) return log(false, 'unknown source')
    if (a.sensitive && !['button', 'test'].includes(src)) return log(false, 'this one only runs from a button in the app')
    if (key) { if (last.get('k:' + key)) return log(false, 'duplicate'); last.set('k:' + key, t); if (last.size > 500) for (const [k, v] of last) if (t - v > 600000) last.delete(k) }
    const ck = id + '|' + JSON.stringify(args || {})
    if (a.cooldown && last.has(ck) && t - last.get(ck) < a.cooldown) return log(false, 'cooldown')
    last.set(ck, t)
    let r; try { r = a.fn(args || {}, { src }) } catch (e) { return log(false, 'failed: ' + String(e && e.message || e).slice(0, 80)) }
    if (r === false) return log(false, 'nothing to do')
    send({ type: 'llaction', id, src, at: t })
    return log(true)
  }
  const brief = o => { try { const s = JSON.stringify(o); return s.length > 160 ? s.slice(0, 160) + '...' : s } catch { return '' } }
  const list = () => [...REG.values()].filter(open).map(({ id, name, group, args, sensitive, visual, cooldown }) => ({ id, name, group, args, sensitive, visual, cooldown }))
  // GET /api/act/list, GET /api/act/history, POST /api/act {id, args, src, key}
  function route(url, req, res, cors, { okOrigin = () => true, token = () => '' } = {}) {
    const p = url.pathname; if (!p.startsWith('/api/act')) return false
    const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    if (req.method === 'GET' && p === '/api/act/list') return json({ actions: list() }), true
    if (req.method === 'GET' && p === '/api/act/history') return json({ items: hist }), true
    if (req.method !== 'POST' || p !== '/api/act') return false
    let body = ''; req.on('data', d => { body += d; if (body.length > 20000) req.destroy() })
    req.on('end', () => {
      let j = {}; try { j = JSON.parse(body || '{}') } catch { return json({ error: 'bad json' }, 400) }
      // LiveLobbi pages may run actions; anything else needs the Stream Deck key from Control Center
      if (!okOrigin(req) && String(j.k || '') !== token()) return json({ ok: false, why: 'wrong key' }, 403)
      const src = j.src === 'test' || j.src === 'voice' || j.src === 'deck' || j.src === 'hotkey' ? j.src : 'button'
      json(run(String(j.id || ''), j.args && typeof j.args === 'object' ? j.args : {}, { src, key: String(j.key || '').slice(0, 80) }))
    })
    return true
  }
  return { register, run, list, history: () => hist, route, has: id => REG.has(id) }
}
