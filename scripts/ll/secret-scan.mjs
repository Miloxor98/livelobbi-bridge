// Refuses a commit that contains a credential, a private link or raw diagnostic output. Used by the pre-commit hook in both
// repos (scripts/ll/githooks). It looks only at the lines a commit adds. No dependencies.
//   node secret-scan.mjs            scan what is staged in the current repository
//   node secret-scan.mjs --text     scan text given on stdin (used by tests and by the report writer)
import { execFileSync } from 'child_process'; import { pathToFileURL } from 'url'
// public values that are meant to be in the code (publishable keys are public by design)
const PUBLIC = [/sb_publishable_[A-Za-z0-9_-]+/g]
const RULES = [
  ['a signed token (JWT)', /eyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{16,}/],
  ['a Supabase access token', /\bsbp_[A-Za-z0-9_]{20,}/],
  ['a Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{12,}/],
  ['a private LiveLobbi link', /llk_[A-Za-z0-9_-]{43}/],
  ['a database address with a password', /postgres(ql)?:\/\/[^:\s'"]+:[^@\s'"<\[]{6,}@[a-z0-9.-]+/i],
  ['a Google API key', /\bAIza[A-Za-z0-9_-]{30,}/],
  ['a Stripe or GitHub secret', /\b(sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['a device secret or service_role assignment', /\b(service_role_key|SERVICE_ROLE_KEY|device_secret|jwt_secret|JWT_SECRET)\b\s*[:=]\s*['"][A-Za-z0-9+/_=-]{24,}['"]/],
]
export function scanText(text) {
  const found = []
  String(text).split('\n').forEach((line, i) => { let l = line; for (const p of PUBLIC) l = l.replace(p, '')
    for (const [what, re] of RULES) if (re.test(l)) found.push({ line: i + 1, what }) })
  return found
}
export function scanStaged(cwd = process.cwd()) {
  const diff = execFileSync('git', ['diff', '--cached', '--no-color', '-U0', '--diff-filter=ACMR'], { cwd, maxBuffer: 256 * 1024 * 1024 }).toString()
  const found = []; let file = ''
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { file = line.slice(6); continue }
    if (!line.startsWith('+') || line.startsWith('+++')) continue
    for (const hit of scanText(line.slice(1))) found.push({ file, what: hit.what })
    if (/^(\.env(\..*)?|.*secrets\.json|.*\.pem|.*device\.json)$/.test(file)) found.push({ file, what: 'a credentials file' })
  }
  const names = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd }).toString().split('\n')
  for (const n of names) if (/(^|\/)(\.env(\.[\w.-]+)?|secrets\.json|device\.json|.*\.pem|.*\.p12)$/.test(n) || /(^|\/)reports\/private\//.test(n)) found.push({ file: n, what: 'a file that holds credentials or private output' })
  return found.filter((h, i, a) => a.findIndex(x => x.file === h.file && x.what === h.what) === i)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let hits
  if (process.argv.includes('--text')) { let t = ''; process.stdin.setEncoding('utf8'); for await (const d of process.stdin) t += d; hits = scanText(t).map(h => ({ file: 'line ' + h.line, what: h.what })) }
  else hits = scanStaged()
  if (hits.length) { console.error('Commit refused: it would add\n' + hits.slice(0, 20).map(h => `  ${h.what} in ${h.file}`).join('\n') + '\nNothing secret is ever committed. Remove it (the value itself is not shown here), then commit again.'); process.exit(1) }
}
