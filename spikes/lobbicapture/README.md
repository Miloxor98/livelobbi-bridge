# LobbiCapture feasibility spike (Dec 9)

Not part of the app. Not in the build. A controlled test of one question: can the Bridge's own Electron record a hidden
viewer window, picture and sound together, through supported APIs?

## What was run
`viewer.html` is a pretend LIVE: a vertical test video with sound, plus a transparent animated "gift" layer with its own
sound every 5 seconds (drawn by the page, the way a viewer app draws gift effects over the stream). `main.js` opens it
in a window that is never shown, and a second hidden window records it with `getDisplayMedia`, answered by
`session.setDisplayMediaRequestHandler({ video: frame, audio: frame })`, into H.264 + Opus with `MediaRecorder`.
Nothing is injected into the viewer page.

## Measured (Linux sandbox, 2 CPU cores, no GPU, software encoding, 20 s runs)
| | hidden window | offscreen rendering |
|---|---|---|
| picture + sound in one file | yes | yes |
| animation layer and its sound captured | yes | yes |
| frame rate | 30 | 30 |
| CPU (all Electron processes, % of one core) | 31.5 | 42.1 |
| memory (all Electron processes) | 711 MB | 751 MB |
| extra installer size | 0 (APIs already in Electron) | 0 |

Output was 576x1024 because the test display was 1280x1024; real size needs a real machine.
Not measured: GPU machines, Mac, Windows, drift between event times and frames, long sessions.

## What this does and does not show
It shows the recording half is practical and small. It says nothing about TikTok.
The open requirement is the picture itself: a clean LIVE with TikTok's own gift animations and no interface.
- The stream TikTok serves is clean but has no gift animations in it; viewers' apps draw those on top.
- TikTok's web viewer was not reachable from here, so whether it draws big gift animations with sound, and whether it
  has a display setting that hides chat and counters, is unknown. This needs a two minute look by the creator.
- Hiding TikTok's interface by changing its page, or pulling its gift animation files, is not something to do without
  TikTok's permission. No licensed source of the original animations was found.
