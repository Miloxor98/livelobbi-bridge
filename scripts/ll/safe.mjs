// Is this a bad moment to run tests on this Mac? Unattended runs never start (and stop between suites) while a stream could
// be live, on battery, or when the machine is busy. Nothing here wakes the computer or keeps it awake.
import os from 'os'; import { execFileSync } from 'child_process'
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).toString() } catch { return '' } }
export async function realBridge() {   // the real (non-staging) Bridge answering on this computer
  try { const r = await fetch('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(1200) }), j = await r.json()
    if (j.app === 'livelobbi-bridge') return { running: true, staging: /staging/.test(j.version || ''), live: !!(j.live || j.connected || j.isLive) } } catch {}
  return { running: false }
}
export async function probe() {
  if (process.env.LL_TEST === '1' && process.env.LL_FAKE_SAFETY) return JSON.parse(process.env.LL_FAKE_SAFETY)
  const ps = sh('ps', ['-axo', 'comm='])
  return { streamApps: [...new Set((ps.match(/[^\n]*(OBS|obs64|obs$|TikTok LIVE Studio|Streamlabs|Ecamm|vMix|XSplit)[^\n]*/gim) || []).map(l => l.trim().split('/').pop()))].filter(n => !/observ|jobs|blobs/i.test(n)),
    bridge: await realBridge(), onBattery: /Battery Power/.test(sh('pmset', ['-g', 'batt'])), load: os.loadavg()[0] / Math.max(1, os.cpus().length) }
}
// reasons an unattended run must not start or continue; an attended run is only told
export function reasons(p, { unattended = false } = {}) {
  const r = []
  if (p.streamApps && p.streamApps.length) r.push('a streaming app is open (' + p.streamApps.slice(0, 3).join(', ') + ')')
  if (p.bridge && p.bridge.running && !p.bridge.staging) r.push(p.bridge.live ? 'the real LiveLobbi Bridge is on a LIVE' : 'the real LiveLobbi Bridge is running')
  if (unattended && p.onBattery) r.push('the Mac is on battery')
  if (unattended && p.load > 0.6) r.push('the Mac is busy (load ' + p.load.toFixed(2) + ' per core)')
  return r
}
