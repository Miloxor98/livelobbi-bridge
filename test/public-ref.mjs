// The Bridge people really have: the newest release tag (v3.4.3). Not origin/main: merging does not publish a release, so
// main can be ahead of the public version for days (2026-12-23: the upgrade tests compared a version with itself).
import './no-net.mjs'
import { execFileSync } from 'child_process'
export function publicBridge(dir) {
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()
  const newest = () => git('tag', '--list', 'v*').split('\n').map(t => /^v(\d+)\.(\d+)\.(\d+)$/.exec(t.trim())).filter(Boolean).sort((a, b) => b[1] - a[1] || b[2] - a[2] || b[3] - a[3])[0]
  try { git('fetch', '-q', '--tags', 'origin') } catch {}   // offline: whatever tags are here
  const m = newest(); return m ? m[0] : null
}
