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

## How the recording half would be built (so this is not rediscovered)
1. Viewer window: `new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, partition: 'persist:capture' } })`
   in its own session partition, sized to the stream (for example 720x1280 or 1080x1920). A hidden window kept rendering at
   30 fps here; `offscreen: true` also works and cost about a third more CPU without a GPU.
2. Sound without the creator hearing it: capture the frame's audio (below) and call `viewer.webContents.setAudioMuted(true)`
   only if a test shows the capture still receives audio while muted; otherwise route the window to no output device.
   This matters: the viewer must never play into the creator's stream or speakers (echo and doubled gift sounds).
3. Capture: in a second hidden window owned by the Bridge, `navigator.mediaDevices.getDisplayMedia({ video: { frameRate }, audio: true })`,
   answered in the main process by `session.setDisplayMediaRequestHandler((req, cb) => cb({ video: viewer.webContents.mainFrame, audio: viewer.webContents.mainFrame }))`.
   Nothing is injected into the viewer's page.
4. Encode: `MediaRecorder` with `video/webm;codecs=h264,opus` (hardware H.264 where the machine has it), `start(1000)` so a
   chunk arrives every second.
5. Ring: write the chunks into the same kind of rolling buffer Moments already has (`moments/.ring`), as a new source
   `capture` beside `obs`, `folder`, `import` and `tiktok`. A window becomes a clip exactly as for the other sources, so the
   session log, gift windows, MVPs, gallery and import stay one system. WebM chunks need the first (header) chunk kept
   and re-muxing to MP4 with ffmpeg at cut time.
6. Suspension: start only while LIVE and Moments is on; drop the frame rate or pause when CPU is tight; stop at stream end.
7. Feature flag: `capture` in `features.mjs` (already team-only).

## Targets once the picture question is settled
Native source size, 60 fps where the source has it, hardware encoding, adaptive load, no audible playback, no extra
installer, automatic suspension. None of these is claimed yet.

## What decides whether this goes further (founder check during a real LIVE, when an animated gift is sent)
- Desktop browser on tiktok.com: does the full gift animation play, with its sound? Is there a viewer setting that hides
  chat, counters and banners while keeping gift effects?
- Mobile browser: same two questions.
- TikTok mobile app: same two questions, and whether its "clear" viewing option (if your version has one) keeps gift effects.
If only the mobile app shows the complete effect, the route would be a creator-authorized phone capture (the phone's own
screen mirroring or recording brought into the Bridge as a `folder` or live input), which still needs a clean view in the app.
Authentic gift capture is NOT implemented and must not be described as such until real footage shows it.
