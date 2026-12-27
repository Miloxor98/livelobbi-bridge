// Feature access. Every feature that is new or not yet proven on real LIVEs is listed here with one of three states:
//   'dev'     only an account LiveLobbi's server says may use it: the founder entitlement, or early access to that one
//             feature (entitlement early:<feature>, or early:dev for all of them). The Bridge learns this through the
//             computer's link to the account. The @ typed into the app is never part of the decision.
//   'paid'    released, for accounts whose plan or grants include the feature's capability (NEEDS below, caps.mjs), and
//             still for the team accounts above. Decided by the server's answer for the linked account, never by the @.
//   'public'  everyone
// Promoting a feature: a stage set from Headquarters (below, read by stages.mjs), or changing one word in this table in a
// reviewed release. This table is what the Bridge does when LiveLobbi's server has not said otherwise.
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
  songs: 'dev',        // Song Requests   } these four used to follow Overlay FX's switch, so none of them could be opened
  texthooks: 'dev',    // TextHooks       } on its own (STAGE-2). They are pages only: the Bridge has no routes of theirs
  tts: 'dev',          // Chat Voices     } to lock. The Control Center lists them by these names (games.json "own")
  battlegames: 'dev',  // Battle Games    }
  immersive: 'dev',    // Immersive mode: camera, game and panel on one canvas (site /immersive/)
  flow: 'dev',         // LobbiFlow catalog and its Control Center page (site /play/flow/control.html)
  setup: 'dev',        // Guided Setup: a few questions configure flows, voice, layout sets, layout mode and Test mode together (setup.mjs, site /play/setup/)
  layouts: 'dev',      // Layouts: the creator's own safe zones (face, TikTok's parts), games placed around them (layout.mjs, site /play/layout/)
  diag: 'dev'          // developer diagnostics (the like check): never for ordinary accounts
}
// the capability each feature needs once it is 'paid' (site 2026-12-capabilities.sql). capture, census and diag are never sold.
export const NEEDS = {
  voice: 'lobbivoice', moments: 'moments', essentials: 'essentials', gamenight: 'gamenight', lobbiview: 'lobbiview', moderation: 'moderation',
  playground: 'school', school: 'school', sync: 'settings.sync', fx: 'fx.standard', arcade: 'arcade',
  songs: 'songs', texthooks: 'texthooks', tts: 'addon.ai_voices', battlegames: 'battle.games'
}
// ---------- stages set from Headquarters (site 2026-12-hq-plus.sql), read by stages.mjs ----------
// The founder can move a feature between these stages on the server, with no Bridge release:
//   dev       the team: the founder entitlement or early access to everything (early:dev)
//   founder   the founder account only
//   testers   the team and accounts with early access to this feature (what 'dev' above means today)
//   ready     ready but waiting: the same people as testers
//   beta      testers and every beta creator (an accepted beta invitation, "beta" in the access answer)
//   public    released: everyone, or for a feature that is sold (NEEDS), accounts whose plan or grants include it
//   disabled  turned off: nobody, the founder included
// Safety: a feature in TEAM_ONLY never opens past the team (founder entitlement or early:dev), whatever the server says and
// whatever early access an account has: a per-feature grant (early:capture, early:census, early:diag) does not open it (A4-3,
// H2; the server refuses to give those grants too). With no answer from the server (never reached, or not for a while:
// stages.mjs) every feature follows the table above, except a feature last turned off by the server, which stays off.
export const TEAM_ONLY = ['capture', 'census', 'diag']
export const STAGES = ['dev', 'founder', 'testers', 'beta', 'ready', 'public', 'disabled']
const RANK = { off: 0, founder: 1, dev: 2, testers: 3, beta: 4, plans: 5, everyone: 6 }
// the rule a feature follows now. The database has the same function (ll_feature_rule): keep them the same.
export function ruleOf(f, server, table = FEATURES, needs = NEEDS) {
  const b = table[f]
  if (!['dev', 'paid', 'public'].includes(b)) return 'off'
  let r = STAGES.includes(server)
    ? ({ disabled: 'off', founder: 'founder', dev: 'dev', testers: 'testers', ready: 'testers', beta: 'beta', public: typeof needs[f] === 'string' ? 'plans' : 'everyone' })[server]
    : b === 'paid' ? 'plans' : b === 'public' ? 'everyone' : 'testers'
  if (TEAM_ONLY.includes(f) && RANK[r] > RANK.dev) r = 'dev'
  return r
}
// isDev(f): the team or early access to f. isCore(f): the team only. isFounder(f): the founder entitlement. isBeta(f): a beta
// creator. stageOf(f): the server's stage for f, or null to follow the table. All of them come from the linked account's
// answer from LiveLobbi's server, never from the @ typed into the app.
export function makeFeatures({ isDev = () => false, table = FEATURES, hasCap = () => false, needs = NEEDS, stageOf = () => null,
  isCore = () => false, isFounder = () => false, isBeta = () => false } = {}) {
  const can = f => {
    if (!Object.prototype.hasOwnProperty.call(table, f)) return false
    let st = null; try { st = stageOf(f) } catch {}
    switch (ruleOf(f, st, table, needs)) {
      case 'founder': return !!isFounder(f)
      case 'dev': return !!isCore(f)
      case 'testers': return !!isDev(f)
      case 'beta': return !!isDev(f) || !!isBeta(f)
      case 'plans': return !!isDev(f) || (typeof needs[f] === 'string' && !!hasCap(needs[f]))
      case 'everyone': return true
      default: return false
    }
  }
  return { can, rule: f => { let st = null; try { st = stageOf(f) } catch {} return ruleOf(f, st, table, needs) }, map: () => Object.fromEntries(Object.keys(table).map(f => [f, can(f)])), table }
}
