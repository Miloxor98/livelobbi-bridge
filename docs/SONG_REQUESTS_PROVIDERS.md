# Song Requests and music providers

Last checked against Spotify's official pages on Dec 11, 2026. This is a reading of the published rules, not legal advice.

## Decision (founder, Dec 11, 2026)

- Keep Spotify and Song Requests, the saved settings, the request line and the code around them.
- Where Spotify's policy rules something out, the Spotify path does not run it. The feature itself stays in the code for
  music providers that allow it.
- No wider access (one shared LiveLobbi Spotify app for everyone) and no restricted playback features until Spotify
  approves them in writing.
- Long term, Song Requests becomes provider-independent. No large rewrite now.

## What runs with Spotify today

| Feature | With Spotify | Why |
| --- | --- | --- |
| Chat requests (`!sr`), the line, approve, swap, remove, Play now | On | The core feature (see "Open questions" below) |
| `!skip` votes, mods' `!skip`, the Skip button, keyboard and Stream Deck hotkeys | On | Not voice, not paid |
| Skip song by voice (LobbiVoice) | Off: the action refuses and says why | Developer Policy III.3: no voice control of Spotify |
| Big gifters jump the line (`prio`) | Off: the line is first come, first served | IV.2: no monetization around a streaming app |
| Gift to request (`who: 'gift'`) | Off: everyone may request | IV.2 |
| Gift that skips (`skipGift`) | Off | IV.2 |
| Chat Voices lowering the music | On | Volume only |

The settings for the switched-off features are kept as they were. The Song Requests page shows a plain note saying
they're off with Spotify.

## How it works in the code

- `songs.mjs` exports `PROVIDERS`. Each provider says what it allows: `voice` and `giftPerks`.
- `makeSongs({ provider })` reads that table. Spotify is `{ voice: false, giftPerks: false }`.
- The state sent to the page carries `provider` and `rules`, so the page shows what's off.
- `live.mjs` registers the shared `song.skip` action for every source. A voice call is refused when the provider says
  `voice: false`.
- `actions.mjs`: a refused or empty run no longer starts the action's cooldown, so a refused voice command can't block
  the button.
- Test: `test/songs-rules.mjs` covers both sides. With Spotify the perks and voice skip are off. With a provider that
  allows them, the same code still runs them.

To add a provider later, add an entry to `PROVIDERS` and the provider's own playback calls. The line, settings, perks and
shared action already exist.

## Spotify's rules that matter here

Developer Policy, section numbers as published:

- III.3: no app that lets people control Spotify with their voice.
- III.4: no non-interactive webcasting (one source to many listeners).
- III.6: sound recordings may not be synchronized with visual media such as video.
- III.10: Spotify is for personal, non-commercial use; it may not be broadcast or played publicly from a business.
- IV.2: no commercial use of streaming apps, including monetization initiated through them.

Access tiers (since Dec 8, 2026):

- **Personal:** hobby and personal use. The owner plus up to 5 users, and the owner needs Premium. This is what each
  creator's own app is today.
- **Business:** public products for all Spotify users. Any registered business can apply; the 250K monthly-user
  minimum was removed on Dec 8. It needs business verification (KYB), and Spotify approves the integration and the
  permissions it asks for. No fee is listed.
- **Partner:** large strategic partners, by Spotify's invitation.
- The updated Developer Terms and Policy apply to existing apps from Jan 7, 2027.

## What approval our intended use would need

The intended use is one Connect Spotify button for every creator, with chat choosing songs that play on the creator's
Spotify during a LIVE. That would need:

1. A registered LiveLobbi business entity.
2. A Business tier application with business verification (KYB).
3. Spotify approving this integration and its scopes: `user-modify-playback-state`, `user-read-playback-state` and
   `user-read-currently-playing`.
4. Written permission from Spotify covering playback during a broadcast. Without it, III.10, III.6 and III.4 apply
   whatever the tier. A Partner arrangement may be the only route.
5. Separately, written permission for any gift perk or voice control, if those are ever wanted with Spotify.

Until then, nothing in that list is built, enabled or offered to more creators.

## Open questions

- Even the core feature plays Spotify on a LIVE. That is the same III.10, III.6 and III.4 question, whatever the tier.
  The founder chose to keep the integration as it is while this is documented.

## Sources

- https://developer.spotify.com/blog/2026-12-08-updates-to-spotify-for-developers
- https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers
- https://developer.spotify.com/business/documentation/policy.md
- https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide
