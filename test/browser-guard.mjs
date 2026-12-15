// Every browser a Bridge test starts goes through this file (QA-160, the same helper as the site's ops/tests/browser-guard.mjs).
// Nothing a page does can leave this computer:
//   1. no proxy: the browser gets no proxy settings at all (--no-proxy-server, and the proxy variables are removed from its
//      environment). Through a proxy the host name leaves the browser unresolved, so the name rules below would not apply.
//   2. no names: every host name except this computer resolves to nothing (--host-resolver-rules), so a connection the
//      page routes never see (a <link rel=preconnect> or dns-prefetch, Chrome's speculative preconnects, a beacon or a
//      keepalive request sent while a page closes, a service worker, Chrome's own update and phone-home services) dies
//      before a packet or a DNS query
//   3. no background traffic: Chrome's own services are switched off (component updates, pings, DNS prefetch, sync, ...)
//   4. every context it makes blocks service workers and aborts every request (and WebSocket) to another computer, as a
//      second layer; a test adds its own routes on top (they run first) for anything it fulfils or blocks more narrowly
// Use:  import { launch } from './browser-guard.mjs';  const browser = await launch(chromium, { args: [...] })
//       (browser-kit.mjs's launch() is this one plus clean-up on exit.) browser.newContext() and browser.newPage() are
//       guarded; never call chromium.launch() directly: net-isolation.mjs fails a test that does.
// (the Node guard too: a test that loads this file is guarded even if it forgot ./no-net.mjs)
import './no-net.mjs'
export const LOCAL_URL = /^(https?|wss?):\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i
export const NO_PROXY_FLAG = '--no-proxy-server', NO_NAMES_FLAG = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'
export const BACKGROUND_OFF = [
  '--disable-background-networking', '--disable-component-update', '--no-pings', '--dns-prefetch-disable',
  '--disable-domain-reliability', '--disable-sync', '--disable-client-side-phishing-detection', '--disable-default-apps',
  '--no-default-browser-check', '--no-first-run', '--metrics-recording-only', '--disable-breakpad',
]
export const NOWHERE = [NO_PROXY_FLAG, NO_NAMES_FLAG, ...BACKGROUND_OFF]
// every proxy setting a browser (or anything it starts) could read
const PROXY_ENV = /^(https?_proxy|all_proxy|ftp_proxy|socks_server|socks_version|auto_proxy|no_proxy|.*_https?_proxy|.*_proxy_(address|port|type))$/i
export const browserEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k, v]) => v != null && !PROXY_ENV.test(k) && k !== 'NODE_USE_ENV_PROXY'))

// the second layer on a context: service workers are blocked when it is made (see launch), every request and WebSocket to
// another computer is aborted. ctx.blocked lists what was stopped, so a test can report it.
export async function guardContext(ctx) {
  ctx.blocked = []
  await ctx.route(u => !LOCAL_URL.test(String(u)), r => { ctx.blocked.push(r.request().url().slice(0, 120)); return r.abort('blockedbyclient') })
  if (ctx.routeWebSocket) await ctx.routeWebSocket(u => !LOCAL_URL.test(String(u)), ws => { ctx.blocked.push(ws.url().slice(0, 120)); ws.close() })
  return ctx
}

export async function launch(chromium, opts = {}) {
  const { args = [], env, ...rest } = opts
  // (Playwright's proxy option is refused: a test never needs one)
  if (rest.proxy) throw new Error('browser-guard: a test browser never uses a proxy')
  // the two flags that matter most are written out on the launch line itself (the site's net_isolation check reads it)
  const browser = await chromium.launch({ executablePath: process.env.LL_CHROME || '/usr/bin/google-chrome', ...rest, env: browserEnv(env || process.env), args: [...args, '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', ...BACKGROUND_OFF] })
  const make = browser.newContext.bind(browser)
  browser.newContext = async (o = {}) => guardContext(await make({ ...o, serviceWorkers: 'block' }))
  // browser.newPage() makes its own context: give it the same guard, and close that context with the page
  browser.newPage = async (o = {}) => { const ctx = await browser.newContext(o), pg = await ctx.newPage(); pg.on('close', () => ctx.close().catch(() => {})); return pg }
  browser.guarded = true
  return browser
}
