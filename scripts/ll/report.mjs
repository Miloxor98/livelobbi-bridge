// Writes one short QA report per run into the site repo (QA/reports), for the reviewer to read on GitHub.
// A report never contains a credential, a link, a token or raw output: text is filtered, then checked with the same
// scanner the commit hook uses, and the report is not written if anything is found.
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'
import { scrub } from './secrets.mjs'; import { scanText } from './secret-scan.mjs'
const git = (cwd, args) => { try { return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { return '' } }
export function writeReport({ site, bridge, mode, suites, notes = [], startedAt, env = {} }) {
  const sc = git(site, ['rev-parse', '--short', 'HEAD']), bc = git(bridge, ['rev-parse', '--short', 'HEAD']), dirty = [site, bridge].map(r => git(r, ['status', '--porcelain']) ? 'uncommitted changes' : 'clean')
  const tot = k => suites.reduce((a, s) => a + (s[k] || 0), 0), failed = suites.filter(s => s.fail), local = suites.filter(s => s.where === 'local'), hosted = suites.filter(s => s.where === 'hosted')
  const stamp = new Date(startedAt).toISOString().replace(/[-:]/g, '').slice(0, 13), name = `${stamp.slice(0, 8)}-${stamp.slice(9, 13)}-${bc || 'nocommit'}`
  const L = []
  L.push(`# QA report ${new Date(startedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`, '')
  L.push(`- **Result:** ${failed.length ? 'FAIL' : 'PASS'} (${tot('pass')} passed, ${tot('fail')} failed, ${tot('skip')} skipped) in ${Math.round((Date.now() - startedAt) / 1000)}s, mode \`${mode}\``)
  L.push(`- **Commits:** site \`${sc}\` (${dirty[0]}), Bridge \`${bc}\` (${dirty[1]}), branch \`${git(bridge, ['rev-parse', '--abbrev-ref', 'HEAD'])}\``)
  L.push(`- **Executed locally:** ${local.length ? local.length + ' suites, ' + local.reduce((a, s) => a + s.pass, 0) + ' checks' : 'nothing'}. **Executed on hosted staging:** ${hosted.length ? hosted.length + ' suites, ' + hosted.reduce((a, s) => a + s.pass, 0) + ' checks' : 'nothing'}. Production: not touched.`)
  L.push(`- **Environment:** Node ${process.version}, ${process.platform}${env.staging ? ', staging project ' + env.staging : ''}`)
  L.push(`- **Needs a human:** ${failed.length ? 'no, the developer session fixes failures first' : 'nothing'}${notes.length ? '. Notes: ' + notes.join('; ') : ''}`, '')
  L.push('| Suite | Where | Passed | Failed | Skipped |', '|---|---|---|---|---|')
  for (const s of suites) L.push(`| ${s.name} | ${s.where} | ${s.pass} | ${s.fail} | ${s.skip || 0} |`)
  if (failed.length) { L.push('', '## Failures'); for (const s of failed) for (const f of (s.fails || []).slice(0, 8)) L.push(`- **${s.name}:** ${String(f).replace(/\s+/g, ' ').slice(0, 300)}`) }
  const skipped = suites.filter(s => s.note); if (skipped.length) { L.push('', '## Not run or skipped'); for (const s of skipped) L.push(`- **${s.name}:** ${s.note}`) }
  L.push('', 'Not covered by this report: anything in production, and the checks that need a person (QA/AUTOMATION_PLAN.md, section 10).', '')
  const md = scrub(L.join('\n')), json = scrub(JSON.stringify({ at: new Date(startedAt).toISOString(), mode, site: sc, bridge: bc, result: failed.length ? 'FAIL' : 'PASS', suites: suites.map(({ log, ...s }) => s), notes }, null, 1))
  const hits = [...scanText(md), ...scanText(json)]
  if (hits.length) throw new Error('the report still contained ' + hits[0].what + ' after filtering, so it was NOT written')
  const dir = path.join(site, 'QA', 'reports'); fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name + '.md'), md); fs.writeFileSync(path.join(dir, name + '.json'), json); fs.writeFileSync(path.join(dir, 'LATEST.md'), md)
  return { file: path.join(dir, name + '.md'), ok: !failed.length, summary: L[2].replace(/^- \*\*Result:\*\* /, '') }
}
