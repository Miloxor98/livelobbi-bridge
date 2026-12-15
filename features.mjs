// Feature access. Every feature that is new or not yet proven on real LIVEs is listed here with one of three states:
//   'dev'     only an account LiveLobbi's server says may use it: the founder entitlement, or early access to that one
//             feature (entitlement early:<feature>, or early:dev for all of them). The Bridge learns this through the
//             computer's link to the account. The @ typed into the app is never part of the decision.
//   'paid'    released, for accounts whose plan or grants include the feature's capability (NEEDS below, caps.mjs), and
//             still for the team accounts above. Decided by the server's answer for the linked account, never by the @.
//   'public'  everyone
// Promoting a feature is changing one word in this table, in a reviewed release, after the founder approves it.
// The Bridge enforces this itself: routes, actions, recording and events check it here. Hiding a button is never the lock.
export const FEATURES = {
  voice: 'dev',        // LobbiVoice: microphone, commands, enrolment
  moments: 'dev',      // Lobbi Moments: session log, OBS, recording folder, import, clips
  capture: 'dev',      // experimental recording sources (TikTok playback, LobbiCapture)
  essentials: 'dev',   // Essentials and the shared actions that drive it
  gamenight: 'dev',    // Game Night in LobbiPlay: several games, one scoreboard
  lobbiview: 'dev',    // new LobbiView functions, recognition banners, level-up events
  moderation: 'dev',   // Moderation Activity
  playground: 'dev',   // Playground practice room
  school: 'dev',       // LobbiSchool lessons and onboarding walkthrough
  sync: 'dev',         // LobbiSync settings store
  census: 'dev',       // message census for verification
  fx: 'dev',           // Overlay FX studio and playback (was unlocked by the typed @ before)
  arcade: 'dev',       // LobbiArcade (was unlocked by the typed @ before)
  diag: 'dev'          // developer diagnostics (the like check): never for ordinary accounts
}
// the capability each feature needs once it is 'paid' (site 2026-12-capabilities.sql). capture, census and diag are never sold.
export const NEEDS = {
  voice: 'lobbivoice', moments: 'moments', essentials: 'essentials', gamenight: 'gamenight', lobbiview: 'lobbiview', moderation: 'moderation',
  playground: 'school', school: 'school', sync: 'settings.sync', fx: 'fx.standard', arcade: 'arcade'
}
export function makeFeatures({ isDev = () => false, table = FEATURES, hasCap = () => false, needs = NEEDS } = {}) {
  const can = f => table[f] === 'public' || (table[f] === 'dev' && !!isDev(f)) ||
    (table[f] === 'paid' && (!!isDev(f) || (typeof needs[f] === 'string' && !!hasCap(needs[f]))))
  return { can, map: () => Object.fromEntries(Object.keys(table).map(f => [f, can(f)])), table }
}
