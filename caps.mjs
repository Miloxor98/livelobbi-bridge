// Capabilities: what the account this computer is linked to may use, by name (site supabase/migrations/2026-12-capabilities.sql).
// LiveLobbi's server lists them in its access answer ("capabilities"). Until that migration has run, the answer has no such
// list and the Bridge works them out from the older yes or no fields exactly as the server would, so nothing changes for
// anyone before or after the migration. The two lists below must match the server's "free" and "legacy_2026" bundles
// (test/capabilities.mjs checks that they do).
export const FREE = ['alerts.custom', 'battle.scoreboard', 'game.describe', 'game.hangon', 'game.higher', 'game.hottakes', 'game.nameit',
  'game.puzzle', 'game.scramble', 'game.trivia', 'game.wheel', 'game.wordchain', 'game.zoom', 'overlays.stream', 'school', 'themes.free']
// everything Premium gave before capabilities (and still gives: it only grows)
export const PREMIUM_BEFORE = [...FREE, 'battle.advanced', 'battle.standard', 'game.draw', 'game.feud', 'game.tug', 'game.wordrace',
  'no_watermark', 'themes.plus', 'themes.premium']
// the access answer -> a sorted list of capability names. No answer, or "no": the free list only.
export function capsOf(a) {
  if (!a || a.ok === false) return FREE.slice()
  if (Array.isArray(a.capabilities)) return a.capabilities.filter(c => typeof c === 'string' && /^[a-z][a-z0-9_.]{1,70}$/.test(c)).sort()
  const s = new Set(a.premium === true ? PREMIUM_BEFORE : FREE)
  if (a.premium === true && a.theme === true) s.add('addon.signature_themes')
  if (a.voices === true) s.add('addon.ai_voices')
  return [...s].sort()
}
