// Live capture (team only: feature 'capture'): keeps the last two minutes of what TikTok sends, as SHAPES only, so a real LIVE can show
// why something was missed (a badge entrance, a gift combo) without recording who said what.
//   - Every TikTok message is reduced to its structure: field names, numbers, true/false. Text is replaced by its length,
//     links and pictures are dropped, and ids are replaced by a short scrambled code (the same viewer gets the same code for
//     this session, so their messages can be followed, but the code cannot be turned back into who they are). Gift names
//     are kept (they are TikTok's catalogue, not people).
//   - The events the Bridge sent out are kept beside them the same way, so a message can be matched to what LobbiView got.
//   - "Save the last minute" writes one file into the logs folder at once; nothing is written otherwise.
//   - Team only (founder or early:dev, never sold, never opened by an early-access grant): for any other account the Bridge records nothing and answers nothing.
//   - The Control Center's "Save chat code" button, the page /capture and the action capture.save all save the same file.
import fs from 'fs'; import path from 'path'; import crypto from 'crypto'

const KEEP_TEXT = /^(giftName|name_gift|describe_gift|method|type|kind|displayType|scene|action)$/i
const IDISH = /(^|_)(id|ids|userid|user_id|uid|secuid|sec_uid|msgid|msg_id|roomid|room_id|anchorid|anchor_id|groupid|group_id|logid|log_id)$|Id$|Ids$/i
const DROP = /^(url|urls|urllist|url_list|uri|avatar|avatarthumb|avatar_thumb|avatarmedium|avatarlarge|image|icon|nickname|uniqueid|unique_id|displayid|display_id|bio|signature|comment|content|text|nick|username|handle|name)$/i

export function shape(v, salt, depth = 0, key = '') {
  if (v == null) return v
  if (typeof v === 'bigint') v = v.toString()
  if (IDISH.test(key) && (typeof v === 'string' || typeof v === 'number')) return v === '' || v === 0 || v === '0' ? v : 'id:' + crypto.createHash('sha256').update(salt + String(v)).digest('hex').slice(0, 8)
  if (typeof v === 'number' || typeof v === 'boolean') return v
  if (typeof v === 'string') {
    if (KEEP_TEXT.test(key) && v.length <= 60 && !/https?:/i.test(v)) return v
    if (/^\d{1,18}$/.test(v)) return Number(v) <= Number.MAX_SAFE_INTEGER ? Number(v) : 'n' + v.length
    return v ? 'text:' + v.length : ''
  }
  if (depth > 9) return '...'
  if (Array.isArray(v)) return v.slice(0, 12).map(x => shape(x, salt, depth + 1, key))
  if (typeof v === 'object') {
    if (Buffer.isBuffer(v) || v instanceof Uint8Array) return 'bytes:' + v.length
    const o = {}
    for (const [k, x] of Object.entries(v)) {
      if (DROP.test(k)) { if (x != null && x !== '') o[k] = typeof x === 'string' ? 'dropped:' + x.length : 'dropped'; continue }
      o[k] = shape(x, salt, depth + 1, k)
    }
    return o
  }
  return typeof v
}

export function makeCapture({ dir, now = () => Date.now(), keepMs = 120000, on = true } = {}) {
  const salt = crypto.randomBytes(8).toString('hex')
  let ring = [], saved = 0, last = ''
  const trim = () => { const t = now() - keepMs; let i = 0; while (i < ring.length && ring[i].t < t) i++; if (i) ring = ring.slice(i); if (ring.length > 20000) ring = ring.slice(-20000) }
  const api = {
    on,
    // a message from TikTok (its kind, as the connector names it, and the decoded data)
    tiktok(kind, data) { if (!api.on) return; try { ring.push({ t: now(), from: 'tiktok', kind: String(kind), data: shape(data, salt) }); trim() } catch {} },
    // an event the Bridge sent out to LobbiView and the overlays
    out(ev) {
      if (!api.on || !ev || !/^(gift|giftTap|oppGift|join|levelup|banner|chat|follow|share|sub|like|viewers|connected|disconnected)$/.test(ev.type)) return
      try { ring.push({ t: now(), from: 'bridge', kind: ev.type, data: shape(ev, salt) }); trim() } catch {}
    },
    // write the last minute (or more) to a file. why: what the creator saw, in their words (kept short)
    save(why = '', ms = 60000) {
      trim(); const t = now(), from = t - ms, items = ring.filter(r => r.t >= from)
      const name = new Date(t).toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.json'
      fs.mkdirSync(dir, { recursive: true })
      const counts = {}; for (const r of items) counts[r.from + ':' + r.kind] = (counts[r.from + ':' + r.kind] || 0) + 1
      fs.writeFileSync(path.join(dir, name), JSON.stringify({ saved: new Date(t).toISOString(), why: String(why).slice(0, 200), seconds: Math.round(ms / 1000), counts, items: items.map(r => ({ ...r, ago: Math.round((t - r.t) / 100) / 10 })) }, null, 1))
      saved++; last = name
      return { ok: true, file: name, items: items.length }
    },
    status: () => ({ on: api.on, held: ring.length, saved, last, dir })
  }
  return api
}

// the small page at /capture: one big button, and what was saved
export const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Live capture</title>
<style>body{margin:0;font:600 16px Inter,system-ui,sans-serif;background:#0f0a24;color:#f4f0ff;display:grid;place-items:center;min-height:100vh}
main{width:min(92vw,460px);text-align:center}h1{font-size:22px;margin:0 0 6px}p{color:#d4ccef;margin:6px 0 18px;line-height:1.4}
button{width:100%;min-height:72px;border:0;border-radius:16px;font:800 22px Inter,system-ui,sans-serif;color:#1a1040;background:#ffd34d;cursor:pointer}
button:active{transform:scale(.98)}input{width:100%;box-sizing:border-box;min-height:44px;margin:0 0 10px;border-radius:12px;border:0;padding:0 12px;font:600 16px Inter,system-ui;background:#231a4a;color:#fff}
#s{margin-top:14px;color:#cfe9ff;min-height:22px}</style>
<main><h1>Live capture (test Bridge)</h1><p>Something looked wrong? Press the button. It saves the last minute of what TikTok sent, without names or chat text.</p>
<input id="w" maxlength="200" placeholder="What did you see? (optional, e.g. badge entrance missing)">
<button id="b">Save the last minute</button><div id="s"></div></main>
<script>const s=document.getElementById('s');const st=()=>fetch('/api/capture').then(r=>r.json()).then(j=>{s.textContent=j.on?('Recording. Saved so far: '+j.saved+(j.last?' (last: '+j.last+')':'')):'Recorder is off'}).catch(()=>{s.textContent='Bridge not reachable'});
document.getElementById('b').onclick=()=>fetch('/api/capture/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({why:document.getElementById('w').value})}).then(r=>r.json()).then(j=>{s.textContent=j.ok?'Saved '+j.items+' messages. Claude can read it now.':'Not saved: '+(j.why||'')}).catch(()=>{s.textContent='Not saved: Bridge not reachable'});st();setInterval(st,5000)</script>`
