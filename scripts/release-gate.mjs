// The release gate (A6, QA-140), run by .github/workflows/release.yml before anything is built. A Bridge release is published
// only when Milo asks for it on purpose: "Run workflow" on main with the exact version typed in, or the tag v<version> pushed on
// a commit that is on main. A merge to main never publishes. Exits 1 (nothing is built) when the request does not match.
// Also used by test/release-gate.mjs with a stand-in environment.
import fs from 'fs'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url'
export function decide({ event, ref, asked, tag, version, onMain }) {
  const v = String(version || '')
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v)) return { ok: false, why: 'package.json has no usable version (' + v + ')' }
  if (event === 'workflow_dispatch') {
    if (ref !== 'refs/heads/main') return { ok: false, why: 'a release is run on main only (this run is on ' + ref + ')' }
    if (String(asked || '').trim() !== v) return { ok: false, why: 'the version typed (' + String(asked || '').trim() + ') is not the version in package.json (' + v + ')' }
    return { ok: true, why: 'release ' + v + ' asked for on main' }
  }
  if (event === 'push' && String(ref || '').startsWith('refs/tags/')) {
    if (tag !== 'v' + v) return { ok: false, why: 'the tag ' + tag + ' does not match the version in package.json (v' + v + ')' }
    if (!onMain) return { ok: false, why: 'the tag ' + tag + ' is on a commit that is not on main' }
    return { ok: true, why: 'release ' + v + ' from the tag ' + tag }
  }
  return { ok: false, why: 'a ' + event + ' on ' + ref + ' never publishes a release (merges to main do not release)' }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  let onMain = false
  try { execFileSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main'], { stdio: 'ignore' }); onMain = true } catch {}
  const r = decide({ event: process.env.EVENT, ref: process.env.REF, asked: process.env.ASKED, tag: process.env.TAG, version, onMain })
  console.log((r.ok ? 'Release gate open: ' : 'Release gate closed, nothing is built or published: ') + r.why)
  process.exit(r.ok ? 0 : 1)
}
