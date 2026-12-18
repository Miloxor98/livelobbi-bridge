// Starts a STAGING Bridge: its own data folder, the staging LiveLobbi server, the local staging site. It cannot reach production:
// the Bridge refuses to start in staging mode if any address is missing or is production's.
//   LL_STAGING_URL=https://<ref>.supabase.co LL_STAGING_KEY=<publishable key> npm run staging
// Quit the real LiveLobbi Bridge first (both use port 8787; this one never closes the other for you).
// Start the staging site too: in the site repo, node scripts/staging-site.mjs (same two settings).
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'; import os from 'os'; import path from 'path'; import fs from 'fs'
const url = process.env.LL_STAGING_URL || '', key = process.env.LL_STAGING_KEY || ''
if (!/^https?:\/\//.test(url) || !key) { console.error('Set LL_STAGING_URL and LL_STAGING_KEY (from the staging project, Project Settings > API Keys).'); process.exit(2) }
const data = process.env.LL_STAGING_DATA || path.join(os.homedir(), '.livelobbi-staging'); fs.mkdirSync(data, { recursive: true })
const site = process.env.LL_STAGING_SITE || 'http://localhost:8091'
// LL_APP=1: start the real desktop app (Electron) in staging mode, with its own settings folder so it never shares the real Bridge's
let cmd = process.execPath, args = [fileURLToPath(new URL('../core.mjs', import.meta.url))]
if (process.env.LL_APP === '1') {
  const { createRequire } = await import('module'); const req = createRequire(import.meta.url)
  try { cmd = req('electron'); args = ['.', '--user-data-dir=' + path.join(data, 'app'), ...(process.env.LL_APP_ARGS ? process.env.LL_APP_ARGS.split(' ') : [])] } catch { console.error('The desktop app (electron) is not installed here. Run npm install in the Bridge folder, or start without LL_APP.'); process.exit(2) }
}
const p = spawn(cmd, args, { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit', env: { ...process.env, LL_STAGING: '1', LL_SB_URL: url, LL_SB_KEY: key, LL_SITE: site, LL_DEV_ORIGIN: site.replace(/[.]/g, '\\.'), LL_DATA: data, LL_VERSION: (process.env.LL_VERSION || '3.4.0') + '-staging' } })
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => p.kill(sig))   // closing this closes the staging Bridge too (none is left running by accident)
process.on('exit', () => { try { p.kill() } catch {} })
p.on('exit', c => process.exit(c || 0))
