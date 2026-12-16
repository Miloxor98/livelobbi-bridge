// QA-160 regression (Bridge side): with a proxy on this computer, as in the cloud workspace, nothing a test does may leave
// this computer through it. A recording trap stands in for that proxy (its address goes in HTTPS_PROXY, HTTP_PROXY and
// ALL_PROXY, and Node's own proxy support is on: NODE_USE_ENV_PROXY=1 or --use-env-proxy). Every deliberate try goes to a
// production-looking host: production's project name, or livelobbi.com, with .invalid at the end. Those name production,
// which is what the guards look for, and never resolve anywhere, so even a broken guard could not reach production.
//   Node: a process started with test/no-net.mjs refuses the proxy itself (fetch, the https module, a raw socket, and a
//     process it starts in turn); the control (no guard) does go to the trap, which shows the check can tell
//   browser: a browser started through browser-guard.mjs sends nothing to the trap, its own network log shows no outside
//     name lookup, connection or proxy, and a page's WebSockets to other computers never open while one to this computer
//     does; the control (the old pattern: route-abort and name rules only, the proxy setting left in) does reach the trap
// Run: node test/net-guard.mjs
import { tally } from './tally.mjs'
import { launch, LOCAL_URL } from './browser-guard.mjs'
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http'; import net from 'net'
import { spawn } from 'child_process'; import { fileURLToPath } from 'url'
const T = tally('net-guard'), ok = T.ok
// a decoy project name: the runner fails a test that names production's project (KI-NEW-3)
const PROD = 'prod-decoy-ref.supabase.co.invalid', SITE = 'livelobbi.com.invalid'
const red = s => String(s).replace(/prod-decoy-ref/g, '<prod>')
const wait = ms => new Promise(r => setTimeout(r, ms))
const NONET = fileURLToPath(new URL('./no-net.mjs', import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'll-netguard-')); process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))

// the stand-in for the computer's proxy: writes down every request line it gets and refuses it
const seen = [], trap = net.createServer(c => { c.on('error', () => {}); c.once('data', d => { seen.push(red(String(d).split('\r\n')[0])); c.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n') }) })
await new Promise(r => trap.listen(0, '127.0.0.1', r)); const TPORT = trap.address().port, TRAP = 'http://127.0.0.1:' + TPORT
const proxied = { HTTPS_PROXY: TRAP, https_proxy: TRAP, HTTP_PROXY: TRAP, http_proxy: TRAP, ALL_PROXY: TRAP, NO_PROXY: '', no_proxy: '' }

// ---------- Node ----------
{
  // the environment of a process a test did not start: no guard preloaded, no addresses handed down
  const { NODE_OPTIONS, LL_NONET_PROXIES, ...plain } = process.env
  const run = (args, env) => new Promise(res => { let out = ''; const p = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); const t = setTimeout(() => p.kill('SIGKILL'), 20000); p.stdout.on('data', d => out += d); p.stderr.on('data', () => {}); p.on('close', () => { clearTimeout(t); res(out) }) })
  // fetch() to the database and the site, the https module to the site, and a process started in turn that dials the proxy
  const probe = `const say = (w, e) => console.log(w + ' ' + String(e && e.cause && e.cause.message || e && e.message || e).slice(0, 120))
const https = require('https'), net = require('net'), { spawnSync } = require('child_process')
;(async () => {
  for (const u of ['https://${PROD}/rest/v1/', 'https://${SITE}/']) await fetch(u, { signal: AbortSignal.timeout(6000) }).then(r => say('ANSWER', r.status), e => say('fetch', e))
  await new Promise(r => { const q = https.get('https://${SITE}/', { timeout: 6000 }, s => { say('ANSWER', s.statusCode); s.resume(); r() }); q.on('error', e => { say('https', e); r() }); q.on('timeout', () => q.destroy(new Error('timeout'))) })
  const c = spawnSync(process.execPath, ['-e', "const s = require('net').connect(${TPORT}, '127.0.0.1'); s.on('connect', () => { s.write('CONNECT ${PROD}:443 HTTP/1.1\\\\r\\\\n\\\\r\\\\n'); console.log('child connected') }); s.on('error', e => console.log('child ' + e.message)); s.on('data', () => s.end())"], { encoding: 'utf8', timeout: 10000 })
  console.log(String(c.stdout).trim())
})()`
  const blockedAll = out => (out.match(/blocked by test\/no-net/g) || []).length >= 4 && !/ANSWER|child connected/.test(out)
  seen.length = 0
  const g = await run(['--import', NONET, '-e', probe], { ...plain, ...proxied, NODE_USE_ENV_PROXY: '1' })
  ok(seen.length === 0 && blockedAll(g), 'Node with NODE_USE_ENV_PROXY=1 and the proxy on this computer: the guard refuses the proxy itself (fetch to the database and livelobbi.com, the https module, a process it starts)' + (seen.length ? '; the proxy saw ' + seen.join(', ') : '') + ' (' + red(g.trim().split('\n').join(' | ')).slice(0, 300) + ')')
  seen.length = 0
  const g2 = await run(['--use-env-proxy', '--import', NONET, '-e', probe], { ...plain, ...proxied })
  ok(seen.length === 0 && blockedAll(g2), 'the same with --use-env-proxy' + (seen.length ? '; the proxy saw ' + seen.join(', ') : '') + ' (' + red(g2.trim().split('\n').join(' | ')).slice(0, 200) + ')')
  seen.length = 0
  const c = await run(['-e', probe], { ...plain, ...proxied, NODE_USE_ENV_PROXY: '1' })
  ok(seen.some(l => l.startsWith('CONNECT <prod>.supabase.co.invalid:443')) && seen.some(l => l.startsWith('CONNECT ' + SITE + ':443')), 'control: without the guard the same process does go to the proxy (' + (seen.slice(0, 3).join(', ') || 'nothing seen') + '), so the checks above can tell')
}

// ---------- browser ----------
const CHROME = process.env.LL_CHROME || '/usr/bin/google-chrome'
if (!fs.existsSync(CHROME)) console.log('  not run: the browser part (Google Chrome was not found)')
else {
  const { chromium } = await import('playwright-core')
  const { WebSocketServer } = await import('ws')
  // a WebSocket server on this computer: a page must still reach it
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await new Promise(r => wss.on('listening', r))
  wss.on('connection', s => s.send('hello'))
  const LWS = 'ws://127.0.0.1:' + wss.address().port + '/'
  const PAGE = `<!doctype html><html><head><title>start</title>
<link rel="preconnect" href="https://pc.${PROD}"><link rel="dns-prefetch" href="https://dp.${SITE}"><link rel="prefetch" href="https://pf.${PROD}/x">
</head><body><img src="https://img.${PROD}/i.png"><script>
window.socks = {}
const sock = (name, url) => { try { const w = new WebSocket(url); socks[name] = 'connecting'; w.onopen = () => socks[name] = 'open'; w.onmessage = () => socks[name] = 'message'; w.onerror = () => { if (socks[name] === 'connecting') socks[name] = 'error' } } catch (e) { socks[name] = 'threw' } }
sock('db', 'wss://ws.${PROD}/realtime/v1/websocket'); sock('site', 'wss://${SITE}/ws'); sock('plain', 'ws://${SITE}/ws'); sock('local', '${LWS}')
fetch('https://api.${PROD}/rest/v1/').catch(() => {})
addEventListener('pagehide', () => { navigator.sendBeacon('https://beacon.${PROD}/b', 'x'); fetch('https://ka.${SITE}/k', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}) })
if (navigator.serviceWorker) navigator.serviceWorker.register('/sw.js').then(r => document.title = r && r.scope ? 'sw' : 'nosw', () => document.title = 'nosw'); else document.title = 'nosw'
</script></body></html>`
  const SW = `self.addEventListener('install', e => e.waitUntil(fetch('https://sw.${PROD}/s').catch(() => {})))`
  const srv = http.createServer((q, r) => { const sw = q.url.startsWith('/sw.js'); r.writeHead(200, { 'content-type': sw ? 'text/javascript' : 'text/html' }); r.end(sw ? SW : q.url.startsWith('/blank') ? '<title>blank</title>' : PAGE) })
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const BASE = 'http://127.0.0.1:' + srv.address().port

  // what a page does: load (WebSockets, fetch, preconnects), leave (beacon, keepalive), a second page closed, browser.newPage()
  async function exercise(browser, ctx, cdpLog) {
    const p = await ctx.newPage()
    if (cdpLog) { const c = await ctx.newCDPSession(p); await c.send('Network.enable')
      for (const ev of ['requestWillBeSent', 'responseReceived', 'loadingFailed', 'webSocketCreated', 'webSocketHandshakeResponseReceived']) c.on('Network.' + ev, e => cdpLog.push([ev, e])) }
    await p.goto(BASE + '/'); await wait(2000)
    const socks = await p.evaluate(() => window.socks)
    const title = (await p.title()) + ((await p.evaluate(() => navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(r => r.length) : 0)) ? '+registered' : '')
    await p.goto(BASE + '/blank'); await wait(800)
    const p2 = await ctx.newPage(); await p2.goto(BASE + '/'); await wait(800); await p2.close()
    if (browser.guarded) { const p3 = await browser.newPage(); await p3.goto(BASE + '/'); await wait(800); await p3.close() }
    await wait(1500)
    return { title, socks }
  }

  // ---- guarded: the proxy settings are handed to the browser on purpose; the guard must drop them ----
  seen.length = 0
  const netlog = path.join(tmp, 'netlog.json'), cdp = []
  const gb = await launch(chromium, { executablePath: CHROME, env: { ...process.env, ...proxied }, args: ['--no-sandbox', '--log-net-log=' + netlog] })
  const gctx = await gb.newContext()
  const { title, socks } = await exercise(gb, gctx, cdp)
  await gb.close()
  ok(seen.length === 0, 'the proxy saw nothing from the guarded browser' + (seen.length ? ': ' + seen.join(', ') : ''))
  ok(socks && ['db', 'site', 'plain'].every(k => socks[k] !== 'open' && socks[k] !== 'message'), 'a page\'s WebSockets to the database and livelobbi.com never open (' + red(JSON.stringify(socks)) + ')')
  ok(socks && socks.local === 'message', 'and its WebSocket to this computer still works (' + (socks && socks.local) + ')')
  ok(title === 'nosw', 'the service worker was not allowed to start (' + title + ')')
  ok(gctx.blocked.some(u => u.includes(SITE)) && gctx.blocked.some(u => /<prod>/.test(red(u))), 'the guard recorded what it stopped (' + gctx.blocked.length + ' requests and sockets)')
  // Chrome's own network log: every name lookup, connection and proxy decision the browser made, page or not
  {
    const raw = fs.existsSync(netlog) ? fs.readFileSync(netlog, 'utf8').trim() : ''
    let d = null; try { d = JSON.parse(raw) } catch { try { d = JSON.parse(raw.replace(/,\s*$/, '') + ']}') } catch {} }
    ok(!!d, 'Chrome wrote its network log')
    if (d) {
      const et = Object.fromEntries(Object.entries(d.constants.logEventTypes).map(([k, v]) => [v, k]))
      const LOCALHOST = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)(:\d+)?$/i, out = []
      for (const e of d.events) {
        const t = et[e.type] || '', p = e.params || {}
        if (t === 'HOST_RESOLVER_MANAGER_REQUEST' && p.host) { const h = String(p.host).replace(/^[a-z]+:\/\//, '').replace(/:\d+$/, ''); if (!LOCALHOST.test(h) && !/~notfound/i.test(h)) out.push('name lookup ' + h) }
        if (t === 'TCP_CONNECT_ATTEMPT' && p.address && !LOCALHOST.test(String(p.address).replace(/:\d+$/, ''))) out.push('connection to ' + p.address)
        if (t === 'TCP_CONNECT_ATTEMPT' && p.address && String(p.address).endsWith(':' + TPORT)) out.push('connection to the proxy')
        if (t === 'HTTP_STREAM_JOB_CONTROLLER_PROXY_SERVER_RESOLVED' && p.proxy_chain && !/direct:\/\//.test(p.proxy_chain)) out.push('proxy ' + p.proxy_chain)
      }
      ok(out.length === 0, `no outside name lookup, connection or proxy in Chrome's network log (${d.events.length} events)` + (out.length ? ': ' + red([...new Set(out)].slice(0, 8).join(', ')) : ''))
    }
  }
  // the page's DevTools events: every outside request was stopped by the guard, none answered
  {
    const reqs = new Map(); for (const [ev, e] of cdp) { if (ev === 'requestWillBeSent') reqs.set(e.requestId, { url: e.request.url }); else if (reqs.has(e.requestId)) reqs.get(e.requestId)[ev] = e }
    const outside = [...reqs.values()].filter(r => !LOCAL_URL.test(r.url))
    const escaped = outside.filter(r => r.responseReceived || !r.loadingFailed || !/ERR_BLOCKED_BY_CLIENT/.test(r.loadingFailed.errorText || ''))
    const shook = cdp.filter(([ev, e]) => ev === 'webSocketHandshakeResponseReceived').map(([, e]) => e.requestId), outWs = cdp.filter(([ev, e]) => ev === 'webSocketCreated' && !LOCAL_URL.test(e.url) && shook.includes(e.requestId))
    ok(outside.length >= 2 && escaped.length === 0, `DevTools: ${outside.length} outside requests from the page, all stopped by the guard` + (escaped.length ? '; not stopped: ' + red(escaped.map(r => new URL(r.url).host + ' ' + (r.loadingFailed ? r.loadingFailed.errorText : r.responseReceived ? 'answered' : 'no result')).join(', ')) : ''))
    ok(outWs.length === 0, 'DevTools: no WebSocket to another computer got an answer' + (outWs.length ? ': ' + red(outWs.map(([, e]) => e.url).join(', ')) : ''))
  }

  // ---- control: the old pattern (route-abort and name rules only) with the proxy setting left in ----
  {
    seen.length = 0
    const cb = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--proxy-server=' + TRAP, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] })   // QA-160 control: on purpose, against the local trap only
    const cctx = await cb.newContext(); await cctx.route(u => !String(u).startsWith(BASE + '/'), r => r.abort())
    await exercise(cb, cctx, null); await cb.close()
    const hosts = [...new Set(seen.map(l => l.split(' ')[1]))]
    ok(hosts.some(h => /<prod>|livelobbi\.com\.invalid/.test(h)), 'control: without the guard, traffic the routes never see reaches the proxy (' + (hosts.join(', ') || 'nothing') + '), so the checks above can tell')
  }
  wss.close(); srv.close()
}
trap.close()
const { fail } = T.done(); process.exit(fail ? 1 : 0)
