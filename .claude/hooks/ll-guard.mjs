// LiveLobbi command guard. One file, no dependencies, so it can be copied as a Claude Code hook (.claude/hooks/ll-guard.mjs).
// It is run before every shell command and every file write an AI session wants to make, and refuses the ones that could
// reach production, publish anything, weaken a guard, expose a credential, or touch the real Bridge. It is a lock, not a
// rulebook: CLAUDE.md explains the rules, this enforces them.
//
// As a hook it reads Claude Code's JSON on stdin ({ tool_name, tool_input, cwd }) and exits 2 with the reason to refuse.
// SOURCE OF TRUTH: livelobbi-bridge/scripts/ll/guard.mjs. Installed copies are made by `ll guard install` (founder only);
// a test fails if a committed copy differs.
import fs from 'fs'; import os from 'os'; import path from 'path'; import { execFileSync } from 'child_process'; import { pathToFileURL } from 'url'

export const PROD_REF = 'towipxebbouslkhygfvb', PROD_KEY = 'sb_publishable_4h1QuVszyMvqKJGjlAsWqg_itsdlEPG'
export const LL_HOME = () => process.env.LL_HOME || path.join(os.homedir(), '.livelobbi-dev')
// the staging project id this Mac was set up with (not a secret); without it every Supabase project address is refused
export const stagingRef = () => { try { return JSON.parse(fs.readFileSync(path.join(LL_HOME(), 'state.json'), 'utf8')).stagingRef || '' } catch { return '' } }
const branchOf = cwd => { for (const a of [['symbolic-ref', '--short', '-q', 'HEAD'], ['rev-parse', '--abbrev-ref', 'HEAD']]) { try { const b = execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); if (b) return b } catch {} } return '' }
const MAIN = /^(main|master)$/

// Returns '' if the command may run, otherwise the reason it may not.
export function checkCommand(cmd, { cwd = process.cwd(), staging = stagingRef(), branch } = {}) {
  const c = String(cmd || ''), bare = c.replace(/\d?>&\d|\d?>\s*\/dev\/null/g, ' '), has = re => re.test(c)
  // 1. production, by name
  if (c.includes(PROD_REF) || c.includes(PROD_KEY)) return 'it names the PRODUCTION Supabase project or key. Production is never touched from here.'
  for (const m of c.matchAll(/\b([a-z0-9]{20})\.supabase\.(co|com|in|red)\b/g)) if (m[1] !== staging) return `it addresses a Supabase project (${m[1].slice(0, 6)}..) that is not the staging project set up on this Mac.`
  for (const m of c.matchAll(/\bpostgres\.([a-z0-9]{20})\b/g)) if (m[1] !== staging) return 'it connects to a database that is not the staging project set up on this Mac.'
  for (const m of c.matchAll(/--project-ref[= ]+["']?([a-z0-9]+)/g)) if (m[1] !== staging) return 'it gives the Supabase CLI a project that is not the staging project set up on this Mac.'
  // 2. git: nothing reaches main from here
  if (has(/\bgit\b/)) {
    const br = branch !== undefined ? branch : branchOf(cwd)
    if (has(/\bgit\b[^|;&]*\bpush\b/)) {
      const seg = c.match(/\bgit\b[^|;&]*\bpush\b[^|;&]*/)[0]
      if (/(^|\s)(-f|--force|--force-with-lease|--mirror|--all|--delete|-d)(\s|=|$)/.test(seg) || /\s\+\S/.test(seg) || /\s:\S/.test(seg)) return 'forced, mirrored, bulk or deleting pushes are not allowed.'
      if (/(^|[\s:+/])(main|master)(\s|$)/.test(seg) || /refs\/heads\/(main|master)/.test(seg)) return 'it pushes to main. main is changed only by the founder approving a pull request on GitHub.'
      const pa = seg.replace(/^.*?\bpush\b/, '').split(/\s+/).filter(t => t && !t.startsWith('-'))
      if (pa[0] && /[:/@]/.test(pa[0]) && !/^refs\//.test(pa[0])) return 'push to the named remote (origin), never to an address.'
      if (MAIN.test(br) && !/\bpush\b\s+\S+\s+\S+/.test(seg)) return 'the current branch is main. main is changed only by the founder approving a pull request on GitHub.'
    }
    if (MAIN.test(br) && has(/\bgit\b[^|;&]*\b(commit|merge|rebase|cherry-pick|revert|reset|am|apply|pull)\b/)) return 'the current branch is main. Work happens on review branches (qa/...).'
    if (has(/\bgit\b[^|;&]*\b(branch|update-ref)\b[^|;&]*\s(-f|-D|-M|--force)?\s*(refs\/heads\/)?(main|master)\b/) && has(/(-f|-D|-M|--force|update-ref)/)) return 'it rewrites or deletes main.'
    if (has(/\bgit\b[^|;&]*\bremote\b[^|;&]*\b(add|set-url|rename|remove|rm|set-head|prune)\b/)) return 'it changes where this folder pushes and pulls. That is set by the founder (ll setup).'
    if (has(/\bgit\b[^|;&]*\bclone\b/)) return 'cloning is the founder\'s: a fresh clone would not carry the repository\'s own deploy key.'
    if (has(/\bgit\b[^|;&]*\bconfig\b/) && has(/\b(remote\.|url\.|core\.sshcommand|core\.gitproxy|core\.askpass|credential|ll\.|http\.|include)/i) && !has(/\bconfig\s+(--local\s+|--global\s+)?(--get|--get-all|--get-regexp|--list|-l)\b/)) return 'it changes the remote, credential or key settings of a repository.'
    if (has(/\bgit\s+(-\S+\s+)*-c\s+(remote\.|url\.|core\.sshcommand|core\.askpass|credential|ll\.|http\.)/i)) return 'it overrides the remote, credential or key settings for one command.'
    if (has(/\b(GIT_SSH_COMMAND|GIT_SSH|GIT_ASKPASS|GIT_CONFIG\w*|GIT_DIR|SSH_AUTH_SOCK|GIT_PROXY_COMMAND)=/) || has(/--git-dir\b/)) return 'it overrides how git signs in or which repository it uses.'
    if (has(/--no-verify\b|\bcore\.hooksPath\b|\bhooksPath\b|-c\s+core\.hooks/)) return 'it switches off the commit and push checks.'
    if (has(/\bgit\b[^|;&]*\b(filter-branch|filter-repo)\b/)) return 'it rewrites history.'
  }
  // 3. GitHub: the founder's own login is an administrator's and could switch protection off, so it is never used from here.
  //    Pushes use each repository's deploy key; protection is read with the read-only token inside ll; pull requests are opened
  //    by the founder from the link `ll pr` prints.
  if (has(/(^|[;&|(]\s*|\bnpx\s+|\bxargs\s+)gh(\s|$)/)) return 'the GitHub CLI signs in with the founder\'s own administrator login. ll pr prints the pull request link; ll verify reads protection with the read-only token.'
  if (has(/\bgit\b[^|;&]*\bcredential(-\w+)?\b\s+(fill|approve|reject|get|store|erase)\b/) || has(/\bgit-credential-\w+/)) return 'it asks git for a stored login.'
  if (has(/\bapi\.github\.com\b|\bgithub\.com\/login\b/) && has(/\b(curl|wget|http|fetch)\b/) && (has(/-H\s*["']?authorization|--oauth2|-u\s|--user\s|Bearer\s/i) || has(/(-X|--request)\s*(POST|PUT|PATCH|DELETE)/i))) return 'it calls GitHub with a login or changes something there.'
  if (has(/\$\{?(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|SUPABASE_ACCESS_TOKEN|NETLIFY_AUTH_TOKEN)\b/)) return 'it uses a login token from the environment.'
  // 4. publishing and deploying
  if (has(/\b(netlify|vercel|firebase)\b[^|;&]*\b(deploy|--prod|publish)\b|\bnetlify\s+(deploy|build|sites|env)|\belectron-builder\b|\bnpm\s+(run\s+)?dist(:\w+)?\b|\b(npm|yarn|pnpm)\s+publish\b|--publish[= ]+(always|onTag|onTagOrDraft)/)) return 'it publishes or deploys. Releases and deploys are the founder\'s.'
  // 5. Supabase CLI: staging token only, no account-wide sign-in, no project management
  if (has(/\bsupabase\b/)) {
    if (has(/\bsupabase\s+login\b/) && !has(/--token\b/)) return 'the CLI\'s browser sign-in creates a full-account token. Only the staging-scoped token is used (ll setup).'
    if (has(/\bsupabase\s+(projects\s+(create|delete)|orgs|branches\s+(create|delete)|sso|domains|vanity-subdomains|network-|ssl-enforcement|postgres-config\s+(update|delete)|logout)\b/)) return 'it manages Supabase projects or organizations.'
  }
  // 6. the real Bridge: its data folder and its process
  if (has(/\.livelobbi(?![-\w])/) && !/^\s*(ls|stat|test|\[|du|file)\s[^|;&>]*$/.test(c)) return 'it touches ~/.livelobbi, the real Bridge\'s data. Staging uses ~/.livelobbi-staging.'
  if (has(/\b(pkill|killall|osascript)\b[^|;&]*(LiveLobbi|livelobbi)/i) && !has(/staging/i)) return 'it would close or script the real LiveLobbi Bridge.'
  if (has(/\b(pkill|killall)\b[^|;&]*\b(obs|OBS|TikTok)/)) return 'it would close a streaming app.'
  // 7. credentials stay in the Keychain
  if (has(/\bsecurity\s+(dump-keychain|delete-\w+|export|unlock-keychain|set-keychain|find-(generic|internet)-password\b[^|;&]*\s-(w|g)\b)/)) return 'it reads or removes Keychain secrets directly. Use ll; secrets are never printed.'
  if (has(/(~|\$HOME|\$\{HOME\}|\/Users\/[^/\s]+|\/home\/[^/\s]+|\/root)\/(\.ssh|\.config\/gh|\.git-credentials|\.netrc|\.aws|\.docker\/config|\.npmrc|Library\/Keychains)\b/) || has(/(^|[\s"'=])\.ssh\//)) return 'it touches the founder\'s personal logins or keys (ssh, GitHub, cloud, Keychain files).'
  if (has(/\bsecurity\s+(find-internet-password|find-certificate|export|dump)/)) return 'it reads Keychain logins.'
  if (has(/\b(cat|less|more|head|tail|open|bat|pbcopy)\b[^|;&]*(\.env(\.\w+)*\b|secrets\.json|\.netrc|\.npmrc|id_(rsa|ed25519)|\.ssh\/)/) || has(/\bprintenv\b|(^|[;&|]\s*)env\s*($|[|;&>])/)) return 'it would print credentials.'
  if (has(/(^|[;&|(]\s*)(ssh|scp|sftp|ssh-\w+)\s/) || has(/\brsync\b[^|;&]*\s-e\s/)) return 'direct ssh use is not allowed; git uses the repository\'s deploy key by itself.'
  if (has(/\/keys\/(site|bridge)\b|\.livelobbi-dev\/keys|supabase-ca\.crt/)) return 'it touches the deploy keys or the stored database certificate.'
  // 8. the guards themselves
  if (has(/(\.claude\/(settings|hooks)|ll-guard\.mjs|\.githooks\/|\.git\/hooks\/|\.git\/config\b)/) && /\b(rm|mv|cp|sed\s+-i|tee|chmod|truncate|ln|install|dd|python3?|node\s+-e|perl|ruby)\b|>>?/.test(bare)) return 'it changes a guard file. Guards are changed in scripts/ll/guard.mjs, reviewed, and installed by the founder (ll guard install).'
  if (has(/dangerously-skip-permissions|--permission-mode\s+bypass|bypassPermissions/)) return 'it switches off permission checks.'
  // 9. the machine
  if (has(/(^|[;&|]\s*)sudo\b|\bcaffeinate\b|\bpmset\s+(?!-g)|\bshutdown\b|\breboot\b|\bdiskutil\s+(erase|partition|apfs\s+delete)/)) return 'it changes the machine (administrator rights, sleep and wake, disks).'
  if (has(/\brm\s+(-\w*[rR]\w*\s+)+(-\w+\s+)*["']?(\/|~|\$HOME|\/Users(\/[^/\s"']+)?|\/Volumes(\/[^/"']+)?|\/Volumes\/Main Drive\/APPS(\/LiveLobbi)?)\/?["']?(\s|$)/)) return 'it deletes a whole home, drive or project folder.'
  if (has(/\blaunchctl\s+(load|unload|bootstrap|bootout|enable|disable)\b/) && !has(/com\.livelobbi\.dev\./)) return 'it changes background services. Nightly runs are switched with ll nightly on / off.'
  return ''
}

// Returns '' if a file may be written or edited, otherwise the reason it may not.
export function checkWrite(file) {
  const f = path.resolve(String(file || '')), home = os.homedir()
  if (f === path.join(home, '.livelobbi') || f.startsWith(path.join(home, '.livelobbi') + path.sep)) return 'that is the real Bridge\'s data folder.'
  if (/(^|\/)\.claude\/(settings(\.local)?\.json|hooks\/)/.test(f) || /(^|\/)ll-guard\.mjs$/.test(f) || /(^|\/)(\.githooks|\.git\/hooks)\//.test(f)) return 'that is a guard file. Change scripts/ll/guard.mjs or scripts/ll/githooks, have it reviewed, and the founder installs it (ll guard install).'
  if (/(^|\/)\.git\/config$/.test(f)) return 'that file holds the remote and key settings, which the founder sets (ll setup).'
  if (f.startsWith(path.join(LL_HOME(), 'keys') + path.sep) || f === path.join(LL_HOME(), 'supabase-ca.crt')) return 'those are the deploy keys and the stored database certificate.'
  if (/(^|\/)\.env(\.[\w.-]+)?$/.test(f) || /(^|\/)(secrets\.json|\.netrc|\.npmrc)$/.test(f)) return 'credentials are kept in the Keychain (ll setup), not in files.'
  if (/\/Library\/(LaunchAgents|LaunchDaemons|Keychains)\//.test(f)) return 'background services and the Keychain are changed through ll only.'
  return ''
}

// Returns '' if a file or folder may be read or searched, otherwise the reason it may not.
export function checkRead(file) {
  if (!file) return ''
  const f = path.resolve(String(file).replace(/^~(?=$|\/)/, os.homedir())), home = os.homedir(), under = d => f === d || f.startsWith(d + path.sep)
  if (['.ssh', '.config/gh', '.git-credentials', '.netrc', '.aws', '.docker/config.json', '.npmrc', 'Library/Keychains', '.gnupg'].some(d => under(path.join(home, d)))) return 'that holds the founder\'s personal logins or keys.'
  if (under(path.join(LL_HOME(), 'keys'))) return 'those are the deploy keys; git uses them by itself.'
  if (under(path.join(home, '.livelobbi'))) return 'that is the real Bridge\'s data folder.'
  if (/(^|\/)\.env(\.[\w.-]+)?$/.test(f) || /(^|\/)secrets\.json$/.test(f)) return 'credentials are kept in the Keychain and never read into a session.'
  return ''
}

// ---- run as a Claude Code hook ----
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let raw = ''; process.stdin.setEncoding('utf8'); for await (const d of process.stdin) raw += d
  let j = {}; try { j = JSON.parse(raw) } catch {}
  const t = j.tool_name || '', i = j.tool_input || {}
  // anything this guard cannot read is refused rather than waved through
  if (!t) { console.error('LiveLobbi guard: could not read the request, so it is refused.'); process.exit(2) }
  const why = t === 'Bash' ? checkCommand(i.command, { cwd: j.cwd || process.cwd() }) : /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(t) ? checkWrite(i.file_path || i.notebook_path) || checkRead(i.file_path || i.notebook_path) : /^(Read|Grep|Glob|LS)$/.test(t) ? checkRead(i.file_path || i.path || (/^[~/]/.test(i.pattern || '') ? i.pattern : '')) : ''
  if (why) { console.error(`LiveLobbi guard refused this: ${why} Do not look for another way to do the same thing. If it is really needed, stop and ask the founder.`); process.exit(2) }
  process.exit(0)
}
