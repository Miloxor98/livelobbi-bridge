// The proxy trap for local test runs (KI-NEW-3). Every local suite runs with every proxy setting a program might read pointing
// at this trap on this computer, instead of having them removed. A program that ignores test/no-net.mjs (a browser started
// without the test kit's flags, Python, curl, Deno, npm, a Node process started without the guard) and follows a proxy
// setting ends up here: the trap writes down the host it asked for, answers 403 and never forwards anything. Before this,
// such a program used the computer's own proxy, which in the cloud workspace is a real one (that is how two connections to
// production's database reached the workspace proxy and were refused there, not here).
// After each suite the runner reads the hosts the guard and the trap wrote down; one that is production fails the suite.
import http from 'http'; import fs from 'fs'
import { PROD_REF } from './guard.mjs'

// every proxy setting a common tool reads (Node with NODE_USE_ENV_PROXY, curl, git, Python, Deno, npm, yarn, Docker, Chrome on
// Linux, global-agent, Google's CLI, Java). NO_PROXY keeps this computer direct, so local servers still answer.
export const PROXY_VARS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'npm_config_proxy', 'npm_config_https_proxy',
  'YARN_HTTP_PROXY', 'YARN_HTTPS_PROXY', 'DOCKER_HTTP_PROXY', 'DOCKER_HTTPS_PROXY', 'GLOBAL_AGENT_HTTP_PROXY', 'GLOBAL_AGENT_HTTPS_PROXY', 'ELECTRON_GET_USE_PROXY']
export const LOCAL_ONLY = 'localhost,127.0.0.1,::1'
export function trapEnv(url) {
  const env = {}; for (const k of PROXY_VARS) env[k] = k === 'ELECTRON_GET_USE_PROXY' ? '' : url
  const u = new URL(url)
  return { ...env, NO_PROXY: LOCAL_ONLY, no_proxy: LOCAL_ONLY, npm_config_noproxy: LOCAL_ONLY, GLOBAL_AGENT_NO_PROXY: LOCAL_ONLY, LL_NONET_TRAP: url,
    CLOUDSDK_PROXY_TYPE: 'http', CLOUDSDK_PROXY_ADDRESS: u.hostname, CLOUDSDK_PROXY_PORT: u.port, JAVA_TOOL_OPTIONS: '' }
}
// start a trap that appends each host asked for to logFile (one per line, like test/no-net.mjs). Resolves { url, close }.
export function startTrap(logFile) {
  const note = h => { try { fs.appendFileSync(logFile, String(h || '?').replace(/:\d+$/, '').slice(0, 100) + '\n') } catch {} }
  const srv = http.createServer((req, res) => { let h = ''; try { h = new URL(req.url).hostname } catch { h = String(req.headers.host || '') } note(h); res.writeHead(403); res.end('refused by the test proxy trap') })
  srv.on('connect', (req, sock) => { note(String(req.url).replace(/^\[|\](?=:)/g, '')); sock.on('error', () => {}); sock.end('HTTP/1.1 403 Forbidden\r\n\r\n') })
  srv.on('clientError', (e, sock) => { try { sock.destroy() } catch {} })
  return new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', () => resolve({ url: 'http://127.0.0.1:' + srv.address().port, close: () => srv.close() })) })
}
// did anything ask for production's database? (any host naming the production project)
export const prodTried = hosts => hosts.filter(h => String(h).toLowerCase().includes(PROD_REF))
