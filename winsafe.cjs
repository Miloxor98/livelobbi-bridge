// A window position saved on this computer is only reused if the window would still be on a screen that is plugged in.
// Unplug a second monitor, or copy settings from a computer with a bigger screen, and the window opens at its usual
// place and size instead of somewhere you cannot see or reach.
//   saved     { x, y, width?, height? } as it was written to disk (anything else counts as "nothing saved")
//   displays  Electron's screen.getAllDisplays()
//   def       where to open when the saved place cannot be used (no x or y: the system centers it)
//   min       the smallest size worth reusing
function safeBounds(saved, displays, def, min) {
  const w = saved || {}, m = min || { width: 200, height: 120 }
  if (![w.x, w.y].every(Number.isFinite)) return Object.assign({}, def)
  const width = Number.isFinite(w.width) && w.width >= m.width ? w.width : def.width, height = Number.isFinite(w.height) && w.height >= m.height ? w.height : def.height
  const on = (displays || []).some(d => { const a = d.workArea || d.bounds || d; return w.x + 80 < a.x + a.width && w.x + width - 80 > a.x && w.y + 40 < a.y + a.height && w.y + 20 > a.y - 20 })
  return on ? Object.assign({}, def, { x: w.x, y: w.y, width, height }) : Object.assign({}, def)
}
module.exports = { safeBounds }
