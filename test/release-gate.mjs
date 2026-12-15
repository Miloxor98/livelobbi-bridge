// The release gate (A6, QA-140): a merge to the Bridge's main branch never publishes a release. Reads the workflow file and
// runs the gate's own decision with stand-in requests. No network, no GitHub.
import fs from 'fs'
import { tally } from './tally.mjs'
import { decide } from '../scripts/release-gate.mjs'
const T = tally('release-gate'), ok = T.ok
const wf = fs.readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
const on = wf.slice(wf.indexOf('\non:'), wf.indexOf('\npermissions:'))
ok(!/branches\s*:/.test(on) && !/paths\s*:/.test(on), 'the release workflow has no branch or file trigger: a merge or push to main never starts it')
ok(/workflow_dispatch:\s*\n\s+inputs:\s*\n\s+version:/.test(on) && /required: true/.test(on), 'it starts by hand only with a version typed in')
ok(/push:\s*\n\s+tags: \['v\*'\]/.test(on), 'or by pushing a tag v<version>')
ok(/\n  gate:/.test(wf) && /node scripts\/release-gate\.mjs/.test(wf) && /\n  build:\n    needs: gate\n/.test(wf), 'the build waits for the gate job, which runs scripts/release-gate.mjs')
ok((wf.match(/--publish always/g) || []).length >= 1 && wf.indexOf('--publish always') > wf.indexOf('needs: gate'), 'publishing happens only inside the gated build job')
for (const wfile of fs.readdirSync(new URL('../.github/workflows/', import.meta.url))) {
  const t = fs.readFileSync(new URL('../.github/workflows/' + wfile, import.meta.url), 'utf8')
  if (wfile !== 'release.yml') ok(!/--publish always|publish:\s*always|electron-builder[^\n]*--publish\s+(always|onTag)/.test(t) && !/branches:\s*\[main\]/.test(t), wfile + ' never publishes and never runs on main')
}
const V = '3.4.3'
const cases = [
  [{ event: 'push', ref: 'refs/heads/main', version: V, onMain: true }, false, 'a merge to main (push to main) never releases'],
  [{ event: 'workflow_dispatch', ref: 'refs/heads/main', asked: '3.4.3', version: V }, true, 'Run workflow on main with the exact version: releases'],
  [{ event: 'workflow_dispatch', ref: 'refs/heads/main', asked: ' 3.4.3 ', version: V }, true, 'spaces around the typed version are ignored'],
  [{ event: 'workflow_dispatch', ref: 'refs/heads/main', asked: '3.4.2', version: V }, false, 'a different version typed: refused'],
  [{ event: 'workflow_dispatch', ref: 'refs/heads/main', asked: 'v3.4.3', version: V }, false, 'the version with a v in front: refused (type it as in package.json)'],
  [{ event: 'workflow_dispatch', ref: 'refs/heads/main', asked: '', version: V }, false, 'nothing typed: refused'],
  [{ event: 'workflow_dispatch', ref: 'refs/heads/qa/sync-protect', asked: '3.4.3', version: V }, false, 'Run workflow on a review branch: refused'],
  [{ event: 'push', ref: 'refs/tags/v3.4.3', tag: 'v3.4.3', version: V, onMain: true }, true, 'the tag v3.4.3 on a commit on main with version 3.4.3: releases'],
  [{ event: 'push', ref: 'refs/tags/v3.4.3', tag: 'v3.4.3', version: V, onMain: false }, false, 'the right tag on a commit that is not on main: refused'],
  [{ event: 'push', ref: 'refs/tags/v3.4.4', tag: 'v3.4.4', version: V, onMain: true }, false, 'a tag that does not match package.json: refused'],
  [{ event: 'push', ref: 'refs/tags/v3.4.3-rc.3', tag: 'v3.4.3-rc.3', version: '3.4.3-rc.3', onMain: true }, true, 'a test version is released only when its own tag is pushed on purpose'],
  [{ event: 'pull_request', ref: 'refs/pull/20/merge', version: V }, false, 'a pull request never releases'],
  [{ event: 'workflow_dispatch', ref: 'refs/heads/main', asked: 'x', version: 'not-a-version' }, false, 'a broken package.json version: refused'],
]
for (const [req, want, what] of cases) { const r = decide(req); ok(r.ok === want && typeof r.why === 'string' && r.why.length > 10, what + ' (' + r.why + ')') }
const rd = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8')
ok(/Merging to main never publishes/.test(rd) && /Run workflow/.test(rd) && /git tag v/.test(rd), 'README explains how a release is started on purpose')
const { fail } = T.done(); process.exit(fail ? 1 : 0)
