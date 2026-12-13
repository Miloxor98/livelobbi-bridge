// Keys for autonomous git work that cannot change repository settings. GitHub branch protection stops a push to main, but
// whoever holds an administrator's login could still switch the protection off through the API. A deploy key works for
// exactly ONE repository, can only push and pull, and cannot call GitHub's settings API at all. The work folders therefore
// use one deploy key each (and no web login), so protection cannot be bypassed or removed with what an AI session holds.
// Everything that talks to GitHub takes an injectable `ls`, so tests never touch the network.
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'
import { LL_HOME } from './guard.mjs'

export const keyDir = () => path.join(LL_HOME(), 'keys')
export const keyFile = name => path.join(keyDir(), name)
export const sshUrl = slug => `git@github.com:${slug}.git`
export const sshCommand = file => `ssh -i "${file}" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=accept-new`
const g = (cwd, args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
const gq = (cwd, args) => { try { return g(cwd, args) } catch { return '' } }

// Creates the key once (never replaced); returns the PUBLIC half for the founder to paste into GitHub.
export function ensureKey(name) {
  fs.mkdirSync(keyDir(), { recursive: true, mode: 0o700 }); try { fs.chmodSync(keyDir(), 0o700) } catch {}
  const f = keyFile(name)
  if (!fs.existsSync(f)) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `livelobbi-${name}-autonomous`, '-f', f], { stdio: 'ignore' })
  try { fs.chmodSync(f, 0o600) } catch {}
  return fs.readFileSync(f + '.pub', 'utf8').trim()
}

// Moves a key aside (kept, not deleted, so nothing is lost if rotation stops half way); the next ensureKey makes a new one.
export function retireKey(name) { const f = keyFile(name), stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13); for (const ext of ['', '.pub']) if (fs.existsSync(f + ext)) fs.renameSync(f + ext, path.join(keyDir(), `${name}.retired-${stamp}${ext}`)) }

// Points a work folder at its one repository with its one key. Run by ll setup at the founder's keyboard; the guard stops
// an AI session from doing or undoing this.
export function wire(root, name, slug) {
  for (const r of gq(root, ['remote']).split('\n').filter(Boolean)) if (r !== 'origin') g(root, ['remote', 'remove', r])
  if (gq(root, ['remote']).split('\n').includes('origin')) g(root, ['remote', 'set-url', 'origin', sshUrl(slug)]); else g(root, ['remote', 'add', 'origin', sshUrl(slug)])
  try { g(root, ['config', '--unset-all', 'remote.origin.pushurl']) } catch {}
  for (const k of gq(root, ['config', '--name-only', '--get-regexp', '^url\\.']).split('\n').filter(Boolean)) { try { g(root, ['config', '--unset-all', k]) } catch {} }
  g(root, ['config', 'core.sshCommand', sshCommand(keyFile(name))]); g(root, ['config', '--replace-all', 'credential.helper', '']); g(root, ['config', 'll.allowedRemote', sshUrl(slug)])
}

// Offline reading of how a work folder is wired. Each check is { name, ok, detail }.
export function audit(root, name, slug) {
  const out = [], add = (n, ok, detail = '') => out.push({ name: n, ok: !!ok, detail })
  const remotes = gq(root, ['remote']).split('\n').filter(Boolean), conf = gq(root, ['config', '--get-all', 'remote.origin.url']).split('\n').filter(Boolean)
  add('the only remote is origin, and it is this repository', remotes.length === 1 && remotes[0] === 'origin' && conf.length === 1 && conf[0] === sshUrl(slug) && !gq(root, ['config', '--get', 'remote.origin.pushurl']), remotes.length === 1 ? '' : 'remotes: ' + remotes.join(', '))
  // what git REALLY uses after any address rewriting (a global url.<x>.insteadOf could turn the deploy-key address into a web-login one)
  const eff = [...gq(root, ['remote', 'get-url', '--all', 'origin']).split('\n'), ...gq(root, ['remote', 'get-url', '--push', '--all', 'origin']).split('\n')].filter(Boolean)
  add('the address git really uses (after any rewriting) is the deploy-key address', eff.length > 0 && eff.every(u => u === sshUrl(slug)), eff.length && eff.some(u => u !== sshUrl(slug)) ? 'git rewrites it: check git config --show-origin --get-regexp "^url"' : '')
  add('pushes may go only to that address (pre-push check)', gq(root, ['config', '--get', 'll.allowedRemote']) === sshUrl(slug))
  const sc = gq(root, ['config', '--get', 'core.sshCommand'])
  add('git signs in with this repository\'s deploy key only', sc === sshCommand(keyFile(name)) && /IdentitiesOnly=yes/.test(sc))
  // this folder's own setting is an empty helper, which RESETS any helper from the system or user config (a Mac's git ships with osxkeychain)
  add('no stored web login is offered to git', gq(root, ['config', '--local', '--get-regexp', '^credential\\.helper$']) === 'credential.helper' && gq(root, ['config', '--local', '--get-all', 'credential.helper']) === '' && !/^credential\./m.test(gq(root, ['config', '--local', '--get-regexp', '^credential\\.'] ).replace(/^credential\.helper$/m, '')))
  let mode = ''; try { mode = (fs.statSync(keyFile(name)).mode & 0o777).toString(8) } catch {}
  add('the key file exists and is private to this user', process.platform === 'win32' ? !!mode : mode === '600', mode ? 'mode ' + mode : 'missing')
  return out
}

// What a deploy key can and cannot WRITE to. A dry-run push contacts GitHub and checks the key's write access, and sends
// nothing. (Reading proves nothing: any key can read a public repository.) --no-verify skips our own pre-push check, so a
// refusal here always comes from GitHub, never from the local guard (which would otherwise fake the cross-repository proof). `ls(url, name, cwd)` returns { ok, text }.
export function lsRemote(url, name, cwd) {
  try { execFileSync('git', ['push', '--dry-run', '--no-verify', url, 'HEAD:refs/heads/qa/ll-write-probe'], { cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, env: { ...process.env, GIT_SSH_COMMAND: sshCommand(keyFile(name)), GIT_TERMINAL_PROMPT: '0' } }); return { ok: true, text: '' } }
  catch (e) { return { ok: false, text: String(e.stderr || '') + String(e.stdout || '') + String(e.message || '') } }
}
export function reach(name, slug, others = [], ls = lsRemote, cwd) {
  const net = /could not resolve|timed out|network is unreachable|connection (refused|reset)/i, mine = ls(sshUrl(slug), name, cwd)
  const own = mine.ok ? 'ok' : net.test(mine.text) ? 'unknown' : 'refused'
  const out = others.filter(Boolean).filter(s => s.toLowerCase() !== slug.toLowerCase()).map(s => { const r = ls(sshUrl(s), name, cwd); return { slug: s, result: r.ok ? 'REACHABLE' : net.test(r.text) ? 'unknown' : 'denied' } })
  return { own, others: out, proven: own === 'ok' && out.every(o => o.result === 'denied') }
}
