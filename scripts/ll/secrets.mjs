// Credentials for staging. On the Mac they live in the login Keychain (service "livelobbi-staging"), never in a file and
// never in a repo. Values are handed to the one process that needs them and are never printed.
// LL_SECRETS_FILE (tests and CI only) uses a private file instead; it is refused inside a git repository.
import fs from 'fs'; import path from 'path'; import { execFileSync, spawnSync } from 'child_process'
import { PROD_REF, PROD_KEY } from './guard.mjs'
// LL_FORCE_KEYCHAIN=1 (tests only, with LL_TEST=1) uses the `security` command off macOS too, so the Keychain path can be
// tested on Linux with test/fake-security/security first on PATH.
const SERVICE = 'livelobbi-staging', MAC = process.platform === 'darwin' || (process.env.LL_TEST === '1' && process.env.LL_FORCE_KEYCHAIN === '1')
// `security find-generic-password -w` prints a value that is not all printable ASCII as hex of its UTF-8 bytes. Such output is
// turned back into the value; a value that is printable ASCII is printed as it is and never matches (every stored credential
// has a shape that is not bare hex).
export const fromKeychain = out => { const s = String(out).replace(/\n$/, '')
  if (!/^(?:[0-9a-f]{2})+$/.test(s)) return s
  const b = Buffer.from(s, 'hex'); if (b.every(x => x >= 0x20 && x <= 0x7e)) return s
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { return s } }
// name -> what it is, whether the setup must have it now, and a shape check that also refuses production's values
export const SECRETS = {
  STAGING_URL: { ask: 'Staging project address (https://<id>.supabase.co)', need: true, ok: v => /^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(v) && !v.includes(PROD_REF) },
  STAGING_KEY: { ask: 'Staging publishable key (sb_publishable_...)', need: true, ok: v => /^(sb_publishable_[A-Za-z0-9_-]{20,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)$/.test(v) && v !== PROD_KEY },
  STAGING_DB_URL: { ask: 'Staging database connection string (Connect > Session pooler, with the password filled in)', need: true, ok: v => /^postgres(ql)?:\/\/[^:\s]+:[^@\s]+@[^\s/]+\/\w+/.test(v) && !v.includes(PROD_REF) && !/\[YOUR[-_ A-Z]*PASSWORD\]/i.test(v) },
  SUPABASE_TOKEN: { ask: 'Supabase access token scoped to the STAGING project only (sbp_...)', need: true, ok: v => /^sbp_[A-Za-z0-9_]{20,}$/.test(v) },
  LINK_VIEW: { ask: 'Test account A: overlay link (the whole link, or the part after #k=)', need: true, link: true },
  LINK_CONTROL: { ask: 'Test account A: control link', need: true, link: true },
  LINK_HOST: { ask: 'Test account A: game host link', need: true, link: true },
  LINK_OTHER: { ask: 'Test account B: control link', need: true, link: true },
  GITHUB_READ_TOKEN: { ask: 'GitHub fine-grained token, READ-ONLY (github_pat_...): both repositories, permission Administration = Read-only, nothing else', need: false, ok: v => /^github_pat_[A-Za-z0-9_]{40,}$/.test(v) },
  OBS_PASSWORD: { ask: 'OBS WebSocket password (OBS > Tools > WebSocket Server Settings; optional)', need: false, ok: v => v.length >= 6 && v.length <= 200 },
  GOOGLE_TTS_KEY: { ask: 'Google voice key for staging (optional for now)', need: false, ok: v => v.length >= 20 },
}
export const linkKey = v => { const m = String(v).match(/llk_[A-Za-z0-9_-]{43}/); return m ? m[0] : '' }
export const valid = (name, v) => { const d = SECRETS[name]; if (!d || typeof v !== 'string' || !v) return false; return d.link ? !!linkKey(v) : d.ok(v) }
const fileStore = () => { const p = process.env.LL_SECRETS_FILE; if (!p) return null
  let d = path.dirname(path.resolve(p)); for (;;) { if (fs.existsSync(path.join(d, '.git'))) throw new Error('LL_SECRETS_FILE is inside a git repository: refused.'); const up = path.dirname(d); if (up === d) break; d = up }
  return p }
export function get(name) {
  const fp = fileStore()
  if (fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8'))[name] || '' } catch { return '' } }
  if (!MAC) return ''
  try { return fromKeychain(execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()) } catch { return '' }
}
export function set(name, value) {
  if (!SECRETS[name]) throw new Error('unknown credential ' + name)
  const v = SECRETS[name].link ? linkKey(value) : value
  if (!valid(name, v)) throw new Error('that does not look right for ' + name + ' (or it is production\'s)')
  const fp = fileStore()
  if (fp) { let j = {}; try { j = JSON.parse(fs.readFileSync(fp, 'utf8')) } catch {} j[name] = v; fs.writeFileSync(fp, JSON.stringify(j), { mode: 0o600 }); return }
  if (!MAC) throw new Error('credentials are stored in the macOS Keychain; this is not a Mac')
  const r = spawnSync('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', name, '-w', v], { stdio: 'ignore' })
  if (r.status !== 0) throw new Error('the Keychain refused to store ' + name)
}
export function remove(name) {
  const fp = fileStore()
  if (fp) { let j = {}; try { j = JSON.parse(fs.readFileSync(fp, 'utf8')) } catch {} delete j[name]; fs.writeFileSync(fp, JSON.stringify(j), { mode: 0o600 }); return }
  if (MAC) spawnSync('security', ['delete-generic-password', '-s', SERVICE, '-a', name], { stdio: 'ignore' })
}
export const have = () => Object.fromEntries(Object.keys(SECRETS).map(n => [n, valid(n, get(n))]))
export const missing = () => Object.keys(SECRETS).filter(n => SECRETS[n].need && !valid(n, get(n)))
export const refOf = url => (String(url).match(/^https:\/\/([a-z0-9]{20})\.supabase\.co$/) || [])[1] || ''
// every value currently stored, for the filter that keeps them out of reports and logs
export const allValues = () => { const v = Object.keys(SECRETS).map(get).filter(x => x && x.length >= 8), pw = (get('STAGING_DB_URL').match(/^postgres(?:ql)?:\/\/[^:\s]+:([^@\s]+)@/) || [])[1]; if (pw && pw.length >= 6) v.push(pw, decodeURIComponent(pw)); return v.sort((a, b) => b.length - a.length) }
// Removes anything secret-shaped, and every stored value, from text that will be shown, logged or committed.
export function scrub(text, extra = []) {
  let t = String(text == null ? '' : text)
  for (const v of [...allValues(), ...extra]) if (v) t = t.split(v).join('<hidden>')
  return t.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '<token>').replace(/\b(sbp|sb_secret|sb_publishable)_[A-Za-z0-9_-]{8,}/g, '$1_<hidden>').replace(/llk_[A-Za-z0-9_-]{20,}/g, 'llk_<hidden>')
    .replace(/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+@/g, '$1<hidden>@').replace(/\bAIza[A-Za-z0-9_-]{20,}/g, '<google key>').replace(/\b[a-z0-9]{20}(\.supabase\.co)/g, (m, d) => m.slice(0, 6) + '..' + d)
}
