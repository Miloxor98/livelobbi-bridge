// What browser-mobile and page-sweep measure on a page: sideways scroll, things past the edge, small buttons, faint text.
// measured inside the page
export const measure = ([W, MIN]) => {
  // (W is the phone's width: with a phone's browser the page's own width grows to fit what overflows, so innerWidth cannot be used)
  const out = { scrollW: Math.max(document.documentElement.scrollWidth, innerWidth), bodyW: document.body.scrollWidth, W, small: [], off: [], low: [], unknown: 0, text: 0 }
  const shown = e => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 && !e.closest('[hidden],[aria-hidden=true]') }
  const clipped = e => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) { const s = getComputedStyle(a); if (s.overflowX !== 'visible' || s.position === 'fixed') return true } return false }
  const name = e => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (e.innerText || e.value || e.getAttribute('aria-label') || e.title || '').trim().slice(0, 24) + '"')
  // tap targets: buttons, fields, and links that stand on their own (links inside a sentence are exempt, as in WCAG 2.5.8)
  for (const e of document.querySelectorAll('button, input:not([type=hidden]), select, textarea, a[href], [role=button], summary')) {
    if (!shown(e)) continue
    const r = e.getBoundingClientRect()
    if (e.tagName === 'A' && getComputedStyle(e).display === 'inline' && e.parentElement && /\S/.test((e.parentElement.innerText || '').replace(e.innerText || '', ''))) continue
    // a checkbox or radio inside a label: the label is what is tapped
    let box = r; if (e.type === 'checkbox' || e.type === 'radio' || e.type === 'range') { const l = e.closest('label'); if (l) box = l.getBoundingClientRect() }
    if (r.bottom < 0 || r.top > document.documentElement.scrollHeight) continue
    // compact icons and text buttons may grow an invisible hit area with ::after (QA/DESIGN_STANDARDS.md)
    const af = getComputedStyle(e, '::after')
    if (af.content !== 'none' && af.position === 'absolute') box = { width: Math.max(box.width, parseFloat(af.width) || 0), height: Math.max(box.height, parseFloat(af.height) || 0) }
    if (box.width < MIN - 0.5 || box.height < MIN - 0.5) out.small.push(name(e) + ' ' + Math.round(box.width) + 'x' + Math.round(box.height))
  }
  // sticking out sideways (not inside a container that scrolls or clips on purpose)
  for (const e of document.body.querySelectorAll('*')) {
    if (!shown(e)) continue
    const r = e.getBoundingClientRect(); if (r.right <= W + 1 && r.left >= -1) continue
    if (clipped(e) || getComputedStyle(e).position === 'fixed') continue
    // an empty decorative layer (no text, nothing to tap) a few pixels over the edge is not content sticking out; fallback fonts
    // differ between machines and move such layers slightly
    if (!e.textContent.trim() && !e.querySelector('a,button,input,select,textarea,img,svg,canvas,video') && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA|IMG|SVG|CANVAS|VIDEO)$/i.test(e.tagName) && r.right <= W + 8 && r.left >= -8) continue
    out.off.push(name(e) + ' ' + Math.round(r.left) + '..' + Math.round(r.right))
  }
  // contrast of text on a plain background
  const rgb = c => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1] }
  const lum = c => { const v = c.slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] }
  const ratio = (a, b) => { const A = lum(a), B = lum(b); return (Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05) }
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const seen = new Set()
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    const e = n.parentElement; if (!e || seen.has(e) || !n.textContent.trim() || /^(SCRIPT|STYLE|NOSCRIPT|OPTION)$/.test(e.tagName) || !shown(e)) continue
    seen.add(e); out.text++
    const s = getComputedStyle(e), fg = rgb(s.color); if (!fg || fg[3] < 0.5 || s.webkitTextFillColor === 'transparent' || /text/.test(s.backgroundClip || s.webkitBackgroundClip || '')) { out.unknown++; continue }
    let bg = null, unk = false
    for (let a = e; a; a = a.parentElement) { const st = getComputedStyle(a)
      if (st.backgroundImage !== 'none' || st.filter !== 'none' || st.backdropFilter && st.backdropFilter !== 'none' || (+st.opacity < 1 && a !== e)) { unk = true; break }
      const c = rgb(st.backgroundColor); if (c && c[3] >= 0.9) { bg = c; break } if (c && c[3] > 0.05) { unk = true; break } }
    if (!bg && !unk) { const c = rgb(getComputedStyle(document.documentElement).backgroundColor); if (c && c[3] >= 0.9) bg = c; else bg = [255, 255, 255, 1] }
    if (unk || !bg) { out.unknown++; continue }
    const size = parseFloat(s.fontSize), bold = +s.fontWeight >= 700, large = size >= 24 || (bold && size >= 18.66), need = large ? 3 : 4.5, r = ratio(fg, bg)
    if (r < need) out.low.push(name(e) + ' ' + r.toFixed(2) + ':1 (' + s.color + ' on ' + 'rgb(' + bg.slice(0, 3).join(',') + '))')
  }
  return out
}
