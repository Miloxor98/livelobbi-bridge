// LiveLobbi Bridge desktop app: a real app window, a menu bar or tray icon, start at login,
// updates itself, replaces any older Bridge, and tidies away old downloaded copies.
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, dialog, globalShortcut, systemPreferences, safeStorage, session } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { safeBounds } = require('./winsafe.cjs')
const { makePrivacy } = require('./privacy.cjs')
const START = require('./startup.cjs')

if (!app.requestSingleInstanceLock()) { app.quit(); return }
let win = null, tray = null, port = 0, quitting = false
// the page shown until the Bridge is up: what is wrong and what to do about it (startup.cjs, START-1)
let NOTREADY = ''
function notReady(pg) { if (port) return; NOTREADY = pg; if (win && !win.isDestroyed()) win.loadURL(pg); else create() }
function startPress(k) {
  if (k === 'again') { quitting = true; app.relaunch(); app.exit(0) } else if (k === 'quit') { quitting = true; app.quit() } else if (k === 'download') shell.openExternal('https://livelobbi.com/bridge/')
}
const UPD = { state: 'idle', version: '', progress: 0 }
let updater = null
try { updater = require('electron-updater').autoUpdater } catch {}

// float mode: the small bar replaces the full window until you tap Full, so nothing else brings the full window back
let floatOn = false
function show() {
  if (floatOn) { if (flt && !flt.isDestroyed()) { flt.show(); flt.focus() } else if (port) openFloat(); return }
  showFull()
}
function showFull() {
  if (!win) return create()
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
}
app.on('second-instance', show)

function create() {
  win = new BrowserWindow({
    width: 460, height: 760, minWidth: 380, minHeight: 560,
    title: 'LiveLobbi Bridge', backgroundColor: '#0d0820', show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icons', 'icon.png'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  win.webContents.setUserAgent(win.webContents.getUserAgent() + ' LiveLobbiBridge/' + app.getVersion())
  // links to the website open in the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => { const k = !port && START.pressed(url); if (k) { e.preventDefault(); return startPress(k) } if (!url.startsWith('http://localhost:' + port)) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url) } })
  win.once('ready-to-show', () => { if (!floatOn) win.show() })
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); if (process.platform === 'darwin') app.dock && app.dock.hide() } })
  win.on('show', () => { if (process.platform === 'darwin') app.dock && app.dock.show() })
  if (port) win.loadURL('http://localhost:' + port + '/')
  else win.loadURL(NOTREADY || START.starting())
}

let studio = null, LLKEYS = '', sound = null, soundUser = '', ear = null
// Control Center: every game's controls, Overlay FX and LobbiArcade in one window
function openControl(tab) {
  const url = 'http://localhost:' + port + '/control' + (tab ? '#' + tab : '')
  if (studio && !studio.isDestroyed()) { if (tab) studio.webContents.executeJavaScript('location.hash=' + JSON.stringify(tab)).catch(() => {}); studio.show(); studio.focus(); return }
  const b = winBounds()
  studio = new BrowserWindow({ ...b, minWidth: 420, minHeight: 500, title: 'LiveLobbi Control Center', backgroundColor: '#0d0820', titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default', autoHideMenuBar: true, icon: path.join(__dirname, 'icons', 'icon.png'), webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } })
  studio.webContents.setUserAgent(studio.webContents.getUserAgent() + ' LiveLobbiBridge/' + app.getVersion())
  studio.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' } })
  studio.webContents.on('will-navigate', (e, u) => { if (!u.startsWith('http://localhost:' + port)) { e.preventDefault(); if (/^https:\/\//.test(u)) shell.openExternal(u) } })
  // the mic (LobbiArcade noise): on a Mac, ask macOS once through the app itself so the answer sticks
  studio.webContents.session.setPermissionRequestHandler((wc, perm, cb, details) => {
    if (perm === 'media' && process.platform === 'darwin' && details && details.mediaTypes && details.mediaTypes.includes('video')) {
      return Promise.all([camOK(), details.mediaTypes.includes('audio') ? micOK() : true]).then(([c, m]) => cb(!!c && !!m))
    }
    if (perm === 'media' && process.platform === 'darwin' && (!details || !details.mediaTypes || details.mediaTypes.includes('audio'))) {
      return micOK().then(ok => cb(!!ok))
    }
    cb(['clipboard-sanitized-write', 'clipboard-read', 'media', 'notifications'].includes(perm))
  })
  studio.webContents.session.setPermissionCheckHandler((wc, perm) => ['clipboard-sanitized-write', 'clipboard-read', 'media', 'notifications'].includes(perm))
  if (b.max) studio.maximize()
  // remember where it was (which monitor, size, maximized) so it reopens in the same spot
  const keep = () => { try { if (studio.isDestroyed() || studio.isMinimized() || studio.isFullScreen()) return; fs.writeFileSync(WINF, JSON.stringify({ ...(studio.isMaximized() ? (winBounds.last || studio.getNormalBounds()) : studio.getBounds()), max: studio.isMaximized() })) } catch {} }
  let kt; const soon = () => { clearTimeout(kt); kt = setTimeout(keep, 400) }
  studio.on('move', soon); studio.on('resize', soon); studio.on('maximize', keep); studio.on('unmaximize', keep); studio.on('close', keep)
  studio.loadURL(url)
}
// ---------- LobbiView: its own window (drag it to a second monitor), separate from the Control Center ----------
let lv = null
const LVF = () => path.join(app.getPath('userData'), 'lobbiview-window.json')
function openLobbiView(user) {
  if (!user) return
  if (lv && !lv.isDestroyed()) { lv.show(); lv.focus(); return }
  let b = { width: 1280, height: 760 }; try { b = safeBounds(JSON.parse(fs.readFileSync(LVF(), 'utf8')), require('electron').screen.getAllDisplays(), b, { width: 600, height: 400 }) } catch {}   // not on a screen any more: the usual place
  lv = new BrowserWindow({ ...b, minWidth: 600, minHeight: 400, title: 'LobbiView', backgroundColor: '#0d0820', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
  lv.webContents.setUserAgent(lv.webContents.getUserAgent() + ' LiveLobbiBridge/' + app.getVersion())
  lv.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' } })
  const keep = () => { try { if (!lv.isDestroyed() && !lv.isMinimized() && !lv.isFullScreen()) fs.writeFileSync(LVF(), JSON.stringify(lv.getBounds())) } catch {} }
  let kt; const soon = () => { clearTimeout(kt); kt = setTimeout(keep, 400) }
  lv.on('move', soon); lv.on('resize', soon); lv.on('close', keep); lv.on('closed', () => { lv = null })
  lv.loadURL('http://localhost:' + port + '/lobbiview/?u=' + encodeURIComponent(String(user).replace(/^@/, '')))
}

// ---------- Float: a small always-on-top window with the controls used most during a LIVE ----------
// Two sizes (the bar and the panel). Where it sits is remembered for each screen and each size; the sums are in
// float-win.cjs (no Electron in them, so they are tested). This part only talks to Electron.
const FW = require('./float-win.cjs')
let flt = null, fltMode = 'compact', fltTop = true
const FLTF = () => path.join(app.getPath('userData'), 'float-window.json')
const fltScreens = () => { const { screen } = require('electron'); return { all: screen.getAllDisplays().map(d => ({ id: d.id, workArea: d.workArea })), primary: screen.getPrimaryDisplay().id } }
const fltRead = () => { let o = null; try { o = JSON.parse(fs.readFileSync(FLTF(), 'utf8')) } catch {} return FW.upgrade(o, fltScreens().all) }
const fltWrite = o => { try { fs.writeFileSync(FLTF(), JSON.stringify(o)) } catch {} }
// note where the window is now (called a moment after it stops moving or changing size)
function fltKeep() { try { if (!flt || flt.isDestroyed()) return; const o = FW.remember(fltRead(), flt.getBounds(), fltScreens().all, fltMode); o.on = floatOn; fltWrite(o) } catch {} }
function fltLimits() { const s = FW.SIZE[fltMode]; flt.setMinimumSize(s.minW, s.minH); flt.setMaximumSize(s.maxW, s.maxH) }
function openFloat() {
  floatOn = true; saveFloat()
  if (win && !win.isDestroyed()) win.hide()
  if (flt && !flt.isDestroyed()) { flt.show(); flt.focus(); return }
  if (!port) return
  const saved = fltRead(), sc = fltScreens(); fltMode = FW.modeOf(saved.mode)
  const b = FW.place(saved, sc.all, fltMode, sc.primary)
  flt = new BrowserWindow({ x: b.x, y: b.y, width: b.width, height: b.height, frame: false, transparent: true, resizable: true, alwaysOnTop: fltTop, skipTaskbar: true, hasShadow: true, fullscreenable: false, maximizable: false, minimizable: false,
    title: 'LiveLobbi', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
  fltLimits(); setFloatTop(fltTop)
  flt.webContents.setUserAgent(flt.webContents.getUserAgent() + ' LiveLobbiBridge/' + app.getVersion())
  flt.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  flt.webContents.on('will-navigate', e => e.preventDefault())
  let kt; const soon = () => { clearTimeout(kt); kt = setTimeout(fltKeep, 350) }
  flt.on('move', soon); flt.on('moved', soon); flt.on('resize', soon)
  flt.on('closed', () => { flt = null; if (floatOn && !quitting) { floatOn = false; saveFloat(); showFull() } })
  flt.loadURL('http://localhost:' + port + '/float')
  if (win && !win.isDestroyed()) win.hide()
}
// the page asked for the other size: remember this one's place, then move to where that size was last left
function setFloatMode(m) {
  m = FW.modeOf(m); if (!flt || flt.isDestroyed()) { const o = fltRead(); o.mode = m; fltWrite(o); return }
  if (m === fltMode) return
  fltKeep(); const old = flt.getBounds(), saved = fltRead(), sc = fltScreens(); fltMode = m
  let b = FW.place(Object.assign({}, saved, { last: (FW.displayFor(old, sc.all) || {}).id }), sc.all, m, sc.primary)
  // never left in this size on this screen before: grow or shrink in place, keeping the top right corner where it is
  if (b.why !== 'saved') { const s = FW.clampSize(m), d = FW.displayFor(old, sc.all); b = FW.fit({ x: old.x + old.width - s.width, y: old.y, width: s.width, height: s.height }, d || { workArea: sc.all[0].workArea }) }
  flt.setMinimumSize(1, 1); flt.setMaximumSize(10000, 10000); flt.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height }); fltLimits(); fltKeep()
}
function setFloatTop(on) { fltTop = on !== false; if (!flt || flt.isDestroyed()) return; flt.setAlwaysOnTop(fltTop, 'floating'); if (process.platform === 'darwin') flt.setVisibleOnAllWorkspaces(fltTop, { visibleOnFullScreen: true }) }
// a screen was unplugged or changed size: if Float is no longer somewhere it can be seen, bring it to a safe spot
function fltRescue() { try { if (!flt || flt.isDestroyed()) return; const sc = fltScreens(); if (FW.isVisible(flt.getBounds(), sc.all)) return; const b = FW.place(fltRead(), sc.all, fltMode, sc.primary); flt.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height }) } catch {} }
function closeFloat() { floatOn = false; saveFloat(); if (flt && !flt.isDestroyed()) flt.close(); flt = null; showFull() }
// remember float mode, so the Bridge opens the way you left it
function saveFloat() { try { const o = fltRead(); o.on = floatOn; fltWrite(o) } catch {} }

const WINF = path.join(app.getPath('userData'), 'control-window.json')
function winBounds() {
  const def = { width: 1240, height: 860 }
  try {
    const w = JSON.parse(fs.readFileSync(WINF, 'utf8')), { screen } = require('electron')
    // only reuse it if that monitor is still plugged in and the window would be on it
    const on = screen.getAllDisplays().some(d => { const a = d.workArea; return w.x + 80 < a.x + a.width && w.x + w.width - 80 > a.x && w.y + 40 < a.y + a.height && w.y + 20 > a.y - 20 })
    if (on && w.width >= 420 && w.height >= 500) return { x: w.x, y: w.y, width: w.width, height: w.height, max: !!w.max }
  } catch {}
  return def
}
const openStudio = () => openControl('fx')
function makeTray() {
  const f = path.join(__dirname, 'icons', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png')
  let img = nativeImage.createFromPath(f)
  if (process.platform === 'darwin') img.setTemplateImage(true)
  tray = new Tray(img)
  tray.setToolTip('LiveLobbi Bridge')
  const menu = () => Menu.buildFromTemplate([
    { label: 'Open LiveLobbi Bridge', click: show },
    { label: 'Control Center', click: () => openControl('') },
    { label: flt && !flt.isDestroyed() ? 'Full window' : 'Float mode', click: () => flt && !flt.isDestroyed() ? closeFloat() : openFloat() },
    { label: 'Open my games', click: () => shell.openExternal('https://livelobbi.com/app/') },
    { type: 'separator' },
    { label: 'Open when my computer starts', type: 'checkbox', checked: login(), click: i => setLogin(i.checked) },
    { label: UPD.state === 'ready' ? 'Restart to update to ' + UPD.version : 'Check for updates', click: () => UPD.state === 'ready' ? install() : check() },
    { type: 'separator' },
    { label: 'Turn off the Bridge', click: () => { quitting = true; app.quit() } }
  ])
  tray.setContextMenu(menu())
  tray.on('click', () => { if (process.platform === 'win32') show() })
  setInterval(() => tray && tray.setContextMenu(menu()), 5000)
}

const login = () => { if (process.env.LL_STAGING === '1') return false; try { return app.getLoginItemSettings().openAtLogin } catch { return false } }
function setLogin(on) { if (process.env.LL_STAGING === '1') return; try { app.setLoginItemSettings({ openAtLogin: !!on, openAsHidden: true, args: ['--hidden'] }) } catch {} }

// ---------- updates ----------
// Macs only let an app replace itself once it's signed with an Apple Developer ID. Until then the Mac Bridge
// checks GitHub itself and offers the new .dmg as a one-tap download.
const MAC_SIGNED = !!require('./package.json').macSigned
// The microphone: macOS is asked at most once while the Bridge runs. Every later request (LobbiVoice reconnecting, a game
// page asking again) gets the same answer instead of a new popup. Already allowed or refused in System Settings: no popup.
// the camera (Immersive mode's editor): asked of macOS once, through the app itself, only when a page asks for a camera
let camAsk = null
function camOK() {
  let st = ''; try { st = systemPreferences.getMediaAccessStatus('camera') } catch {}
  if (st === 'granted') return Promise.resolve(true)
  if (st === 'denied' || st === 'restricted') return Promise.resolve(false)
  if (!camAsk) camAsk = systemPreferences.askForMediaAccess('camera').then(ok => !!ok).catch(() => false)
  return camAsk
}
let micAsk = null
function micOK() {
  if (process.platform !== 'darwin') return Promise.resolve(true)
  let st = ''; try { st = systemPreferences.getMediaAccessStatus('microphone') } catch {}
  if (st === 'granted') return Promise.resolve(true)
  if (st === 'denied' || st === 'restricted') return Promise.resolve(false)
  if (!micAsk) micAsk = systemPreferences.askForMediaAccess('microphone').then(ok => !!ok).catch(() => false)
  return micAsk
}
const secureOK = () => { try { return (process.platform !== 'darwin' || MAC_SIGNED) && safeStorage.isEncryptionAvailable() } catch { return false } }
// a test build (3.4.3-test.1) is newer than 3.4.2 and older than 3.4.3: the old reading turned '3-test' into 0, so a test build
// was told to "update" to the older release (the site showed its update bar and popup over every page)
const newer = (a, b) => { const p = v => String(v || 0).replace(/^v/, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0), x = p(a), y = p(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) } return !/-/.test(String(a)) && /-/.test(String(b)) }
async function checkMac() {
  UPD.state = 'checking'; UPD.error = ''
  try {
    const r = await fetch('https://api.github.com/repos/Miloxor98/livelobbi-bridge/releases/latest', { headers: { 'User-Agent': 'LiveLobbiBridge' } })
    if (!r.ok) throw new Error('GitHub said ' + r.status)
    const j = await r.json(), v = String(j.tag_name || '').replace(/^v/, '')
    const dmg = (j.assets || []).find(a => /\.dmg$/i.test(a.name))
    if (v && newer(v, app.getVersion())) { UPD.state = 'manual'; UPD.version = v; UPD.url = dmg ? dmg.browser_download_url : 'https://livelobbi.com/bridge/' ; show() }
    else UPD.state = 'none'
  } catch (e) { UPD.state = 'error'; UPD.error = String(e.message || e) }
}
function check() {
  if (!app.isPackaged) { UPD.state = 'none'; return }
  if (process.platform === 'darwin' && !MAC_SIGNED) return checkMac()
  if (!updater) { UPD.state = 'none'; return }
  UPD.state = 'checking'; UPD.error = ''
  updater.checkForUpdates().then(r => { if (UPD.state === 'checking' && !(r && r.updateInfo && newer(r.updateInfo.version, app.getVersion()))) UPD.state = 'none' }).catch(e => { UPD.state = 'error'; UPD.error = String(e.message || e) })
}
function install() { if (UPD.state === 'ready' && updater) { quitting = true; setImmediate(() => updater.quitAndInstall(false, true)) } }
if (updater) {
  updater.autoDownload = true
  updater.autoInstallOnAppQuit = true
  updater.on('update-available', i => { UPD.state = 'downloading'; UPD.version = i.version; UPD.progress = 0; show() })
  updater.on('download-progress', p => { UPD.progress = Math.round(p.percent || 0) })
  updater.on('update-downloaded', i => { UPD.state = 'ready'; UPD.version = i.version; show() })
  updater.on('update-not-available', () => { UPD.state = 'none' })
  // an unsigned Mac app cannot replace itself: send people to the download instead
  updater.on('error', e => { if (UPD.state !== 'manual') { UPD.state = 'error'; UPD.error = String(e && e.message || e).slice(0, 200) } })
}

// ---------- tidy away older Bridge downloads (zips, old apps), into the Trash so nothing is lost for good ----------
async function tidy() {
  const done = path.join(app.getPath('userData'), 'tidied-' + app.getVersion())
  if (fs.existsSync(done)) return 0
  const home = os.homedir(), me = process.execPath
  const dirs = [path.join(home, 'Downloads'), path.join(home, 'Desktop')]
  if (process.platform === 'darwin') dirs.push('/Applications', path.join(home, 'Applications'))
  let n = 0
  for (const d of dirs) {
    let list = []; try { list = fs.readdirSync(d) } catch { continue }
    for (const f of list) {
      const full = path.join(d, f)
      const old = /^LiveLobbi[- ]Bridge(-Mac|-Windows)?( \(\d+\))?\.zip$/i.test(f) ||
        /^livelobbi-bridge.*\.(zip|exe)$/i.test(f) ||
        (process.platform === 'win32' && /^LiveLobbi Bridge( \(\d+\))?\.exe$/i.test(f)) ||
        (process.platform === 'darwin' && /^LiveLobbi Bridge( \d+)?\.app$/i.test(f) && !me.startsWith(full + path.sep) && isOldMacApp(full))
      if (!old) continue
      try { await shell.trashItem(full); n++ } catch {}
    }
  }
  try { fs.writeFileSync(done, String(n)) } catch {}
  return n
}
// the old 2.x Mac app was a plain launcher with bridge-arm64 and bridge-x64 inside; the new one is not
function isOldMacApp(p) { try { return fs.existsSync(path.join(p, 'Contents', 'MacOS', 'bridge-arm64')) } catch { return false } }

// ---------- start ----------
let cleaned = 0
// Mac install tidy-up: opened straight from the .dmg, move into Applications (closing an older copy),
// and once running from Applications, eject the installer and put the downloaded .dmg in the Trash.
function macTidy() {
  if (process.platform !== 'darwin') return false
  const exe = app.getPath('exe')
  if (exe.startsWith('/Volumes/') || exe.includes('/AppTranslocation/')) {
    try { if (app.moveToApplicationsFolder({ conflictHandler: () => true })) return true } catch {}
    return false
  }
  if (!exe.startsWith('/Applications/')) return false
  setTimeout(() => {
    const { execFile } = require('child_process')
    // eject the installer first, then put every downloaded Bridge .dmg in the Trash (Downloads, Desktop), trying again a bit later
    // in case the disk was still busy. Needs the Downloads permission (asked once, see NSDownloadsFolderUsageDescription).
    const trash = () => { for (const d of [app.getPath('downloads'), app.getPath('desktop')]) { try { for (const f of fs.readdirSync(d)) if (/^LiveLobbi.?Bridge.*\.dmg$/i.test(f)) shell.trashItem(path.join(d, f)).catch(() => {}) } catch {} } }
    let vols = []; try { vols = fs.readdirSync('/Volumes').filter(v => /^LiveLobbi.?Bridge/i.test(v)) } catch {}
    let left = vols.length; if (!left) trash()
    for (const v of vols) execFile('hdiutil', ['detach', path.join('/Volumes', v), '-force', '-quiet'], () => { if (--left === 0) trash() })
    setTimeout(trash, 20000)
  }, 4000)
  return false
}
const KEYG = {}, KEYW = {}
function regKeys() { globalShortcut.unregisterAll(); for (const g in KEYG) for (const { key, fn } of KEYG[g]) { try { globalShortcut.register(key, fn) } catch {} } }
let PRIV = null
app.whenReady().then(async () => {
  if (macTidy()) return
  if (process.platform === 'darwin' && app.dock) app.dock.setIcon(path.join(__dirname, 'icons', 'icon.png'))
  Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === 'darwin' ? [{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }] : [{ role: 'editMenu' }]))
  process.env.LL_VERSION = app.getVersion() + (process.env.LL_STAGING === '1' ? '-staging' : '')
  // privacy for streaming: hide private details in the window, and (if chosen) keep every Bridge window out of screen capture
  PRIV = makePrivacy(path.join(app.getPath('userData'), 'privacy.json'))
  BrowserWindow.getAllWindows().forEach(w => PRIV.applyTo(w)); app.on('browser-window-created', (_e, w) => PRIV.applyTo(w))
  globalThis.LLD = {
    info: () => ({ update: UPD, login: login(), cleaned, platform: process.platform, privacy: PRIV ? PRIV.get() : { hide: true, protect: false } }),
    privacy: patch => { if (!PRIV) return null; const r = PRIV.set(patch); BrowserWindow.getAllWindows().forEach(w => PRIV.applyTo(w)); return r },
    ready: p => { port = p; NOTREADY = ''; if (win) win.loadURL('http://localhost:' + p + '/'); if (floatOn) openFloat() },
    quit: () => { quitting = true; app.quit() },
    install, check, setLogin,
    pickVideos: async () => { const r = await dialog.showOpenDialog(win && win.isVisible() ? win : undefined, { title: 'Add animations', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Videos', extensions: ['mov', 'mp4', 'webm', 'm4v'] }] }); return r.canceled ? [] : r.filePaths },
    reveal: f => shell.showItemInFolder(f),
    // Moments: choose a recording to cut clips from, or the folder a recorder saves into (the creator's own choice each time)
    pickRecordings: async () => { const r = await dialog.showOpenDialog(win && win.isVisible() ? win : undefined, { title: 'Choose your LIVE recording (several files if the recording was split)', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'mkv', 'flv', 'ts', 'm4v'] }] }); return r.canceled ? [] : r.filePaths || [] },
    pickRecording: async () => { const r = await dialog.showOpenDialog(win && win.isVisible() ? win : undefined, { title: 'Choose your LIVE recording', properties: ['openFile'], filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'mkv', 'flv', 'ts', 'm4v'] }] }); return r.canceled ? '' : r.filePaths[0] || '' },
    pickFolder: async () => { const r = await dialog.showOpenDialog(win && win.isVisible() ? win : undefined, { title: 'Choose the folder your recordings are saved in', properties: ['openDirectory'] }); return r.canceled ? '' : r.filePaths[0] || '' },
    // the linked-account key, encrypted by the operating system (Windows: your login, Mac: the Keychain).
    // On a Mac build that isn't Apple-signed yet, the Keychain would ask permission after every update, so it uses a private file there instead.
    secretSave: text => {
      try {
        if (!secureOK()) return false
        const f = path.join(app.getPath('userData'), 'device.key')
        if (!text) { try { fs.unlinkSync(f) } catch {} return true }
        fs.writeFileSync(f, safeStorage.encryptString(text), { mode: 0o600 }); return true
      } catch { return false }
    },
    secretLoad: () => { try { if (!secureOK()) return null; return safeStorage.decryptString(fs.readFileSync(path.join(app.getPath('userData'), 'device.key'))) } catch { return null } },
    openStudio,
    openControl,
    float: on => on ? openFloat() : closeFloat(),
    floatMode: setFloatMode, floatTop: setFloatTop,
    openLobbiView,
    // Overlay FX keys: work anywhere on the computer, so Stream Deck hotkeys and keyboards both trigger them
    setKeys: (list, play) => {
      const want = JSON.stringify(list); if (want === LLKEYS) return; LLKEYS = want
      KEYG.fx = list.map(({ key, id }) => ({ key, fn: () => play(id) })); regKeys()
    },
    // LiveLobbi hotkeys (clear screen, skip song, next hook, layout sets): Ctrl+Alt or Cmd+Option plus a key
    setKeyGroup: (g, list, run) => {
      const want = JSON.stringify(list); if (KEYW[g] === want) return; KEYW[g] = want
      KEYG[g] = list.map(({ key, id }) => ({ key, fn: () => run(id) })); regKeys()
    },
    // Overlay FX sound: a hidden player that is allowed to play audio, so you always hear your animations
    setSoundWindow: (on, user) => {
      user = String(user || '').toLowerCase()
      if (!on || !user) { if (sound && !sound.isDestroyed()) sound.destroy(); sound = null; soundUser = ''; return }
      if (sound && !sound.isDestroyed() && soundUser === user) return
      if (sound && !sound.isDestroyed()) sound.destroy()
      soundUser = user
      sound = new BrowserWindow({ show: false, width: 540, height: 960, webPreferences: { autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false, contextIsolation: true, sandbox: true } })
      sound.webContents.setAudioMuted(false)
      sound.loadURL('http://localhost:' + port + '/play/fx/?u=' + encodeURIComponent(user) + '&audio=1&relay=local')
      sound.on('closed', () => { sound = null })
    },
    // LobbiVoice microphone: a hidden page that reads only the microphone the creator picked and hands the sound to the
    // Bridge on this computer. It exists only while LobbiVoice is on; closing it lets go of the microphone.
    setEarWindow: on => {
      if (!on) { if (ear && !ear.isDestroyed()) ear.destroy(); ear = null; return }
      if (ear && !ear.isDestroyed()) return
      const ses = session.fromPartition('persist:llvoice')
      const mine = wc => { try { return new URL(wc.getURL()).origin === 'http://localhost:' + port } catch { return false } }
      ses.setPermissionRequestHandler((wc, perm, cb, details) => {
        if (perm !== 'media' || !mine(wc) || (details && details.mediaTypes && details.mediaTypes.includes('video'))) return cb(false)
        if (process.platform !== 'darwin') return cb(true)
        micOK().then(ok => cb(!!ok))
      })
      ses.setPermissionCheckHandler((wc, perm) => perm === 'media' && !!wc && mine(wc))
      ear = new BrowserWindow({ show: false, width: 320, height: 200, webPreferences: { session: ses, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false } })
      ear.webContents.setAudioMuted(true)
      ear.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      ear.webContents.on('will-navigate', e => e.preventDefault())
      ear.loadURL('http://localhost:' + port + '/voice-ear')
      ear.on('closed', () => { ear = null })
    },
    open: url => shell.openExternal(url === 'update' ? (UPD.url || 'https://livelobbi.com/bridge/') : url),
    blocked: () => {
      dialog.showMessageBox({ type: 'warning', title: 'LiveLobbi Bridge', message: 'Another chat bridge is already running', detail: 'Something else is using the chat connection on this computer, like an older bridge in a Terminal window. Close it, then open LiveLobbi Bridge again.' }).then(() => { quitting = true; app.quit() })
    }
  }
  const hidden = process.argv.includes('--hidden') || (app.getLoginItemSettings().wasOpenedAsHidden)
  try { floatOn = !!JSON.parse(fs.readFileSync(FLTF(), 'utf8')).on && !hidden } catch {}
  try { const { screen } = require('electron'); screen.on('display-removed', fltRescue); screen.on('display-metrics-changed', fltRescue) } catch {}
  if (!hidden) create()
  makeTray()
  const slowT = setTimeout(() => { if (!port && !NOTREADY) notReady(START.slow()) }, Number(process.env.LL_SLOW_MS) || 25000)
  try { await import(require('url').pathToFileURL(path.join(__dirname, 'core.mjs')).href) }
  catch (e) { clearTimeout(slowT); console.error('The Bridge could not start:', START.reason(e, os.homedir())); notReady(START.failed(e, os.homedir())); setTimeout(check, 5000); return }   // updates are still looked for: a newer version may be the fix
  if (process.env.LL_STAGING !== '1') tidy().then(n => { cleaned = n })   // a staging app never trashes old downloads
  setTimeout(check, 5000); setInterval(check, 60 * 60 * 1000)
})
app.on('activate', show)
app.on('before-quit', () => { quitting = true })
app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', e => { /* keep running in the tray */ })
