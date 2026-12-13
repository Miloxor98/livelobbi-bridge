// Proof, before anything autonomous is allowed to run, that what is stored on this Mac cannot reach production, and a
// reading of what GitHub actually enforces on main. Every request here is a read (GET). The two requests that go to
// production's address carry STAGING credentials on purpose and must be refused: that refusal is the proof.
import crypto from 'crypto'
import { PROD_REF, PROD_KEY } from './guard.mjs'
import * as secrets from './secrets.mjs'
const T = process.env.LL_TEST === '1'
const MGMT = () => (T && process.env.LL_MGMT_API) || 'https://api.supabase.com', PROD = () => (T && process.env.LL_PROD_REST) || `https://${PROD_REF}.supabase.co`
const get = async (url, headers) => { try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(10000) }); let body = null; try { body = await r.json() } catch {} return { status: r.status, body } } catch (e) { return { status: 0, error: String(e.message || e) } } }
export const fingerprint = v => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 12)

export async function isolation() {
  const url = secrets.get('STAGING_URL'), key = secrets.get('STAGING_KEY'), db = secrets.get('STAGING_DB_URL'), tok = secrets.get('SUPABASE_TOKEN'), ref = secrets.refOf(url)
  const checks = [], add = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail })
  add('the staging project is not production', ref && ref !== PROD_REF && key && key !== PROD_KEY)
  add('the database address is the staging project\'s', db && db.includes(ref) && !db.includes(PROD_REF), db && !db.includes(ref) ? 'it does not name the staging project id' : '')
  const auth = { Authorization: 'Bearer ' + tok }
  const prodProject = await get(`${MGMT()}/v1/projects/${PROD_REF}`, auth)
  add('the Supabase token is refused for the production project', [401, 403, 404].includes(prodProject.status), 'answer ' + prodProject.status + (prodProject.status === 200 ? ': THIS TOKEN CAN READ PRODUCTION. Replace it with one scoped to staging only.' : ''))
  const list = await get(`${MGMT()}/v1/projects`, auth), refs = Array.isArray(list.body) ? list.body.map(p => p.id || p.ref) : null
  add('the token lists no project other than staging', refs ? refs.every(r => r === ref) : [401, 403].includes(list.status), refs ? `${refs.length} project(s) visible` + (refs.includes(PROD_REF) ? ', INCLUDING PRODUCTION' : '') : 'listing refused (' + list.status + ')')
  const stage = await get(`${MGMT()}/v1/projects/${ref}`, auth)
  add('the token works for the staging project', stage.status === 200, 'answer ' + stage.status + (stage.status === 200 ? '' : ': check the token\'s project and permissions'))
  const org = stage.body && (stage.body.organization_id || stage.body.organization_slug) || ''
  const prodRest = await get(`${PROD()}/rest/v1/profiles?select=id&limit=1`, { apikey: key, Authorization: 'Bearer ' + key })
  add('the staging key is refused by production\'s database API', [401, 403].includes(prodRest.status), 'answer ' + prodRest.status)
  const stageRest = await get(`${url}/rest/v1/rpc/key_access`, { apikey: key })   // GET on a function: any answer but "unreachable" shows the key reaches staging
  add('the staging key reaches the staging project', stageRest.status > 0 && stageRest.status !== 401, 'answer ' + stageRest.status)
  return { ok: checks.every(c => c.ok), at: new Date().toISOString(), ref, tokenFp: fingerprint(tok + '|' + ref + '|' + key), stagingOrg: org ? fingerprint(org) : '', checks }
}

// What GitHub enforces on main for a repository ("owner/name"). Reads only (GET), with a read-only fine-grained token: it can
// see the settings and cannot change them. Rulesets are not read: the setup asks for a classic branch protection rule.
const GH = () => (T && process.env.LL_GITHUB_API) || 'https://api.github.com'
export function interpret(slug, { repo, prot, token }) {
  const priv = !!repo.private, base = { slug, private: priv }
  if (prot.status === 200 && prot.body) {
    const b = prot.body, admins = !!(b.enforce_admins && b.enforce_admins.enabled), pr = !!b.required_pull_request_reviews, force = !!(b.allow_force_pushes && b.allow_force_pushes.enabled), del = !!(b.allow_deletions && b.allow_deletions.enabled)
    const enforced = admins && pr && !force && !del, n = pr ? b.required_pull_request_reviews.required_approving_review_count || 0 : 0
    return { ...base, available: true, protected: true, enforced, approvals: n, note: enforced ? 'main requires a pull request, for administrators too; no force pushes or deletion' + (n ? `; it also requires ${n} approval(s), and every commit is under your own account, so you could not approve your own pull request (set approvals to 0)` : '') : 'main is protected but not fully: ' + [!pr && 'no pull request required', !admins && 'administrators can bypass it', force && 'force pushes allowed', del && 'deletion allowed'].filter(Boolean).join(', ') }
  }
  const msg = String((prot.body && prot.body.message) || '')
  if (prot.status === 403 && /Upgrade to GitHub Pro|make this repository public/i.test(msg)) return { ...base, available: false, protected: false, note: 'branch protection is not available for this private repository on the current GitHub plan (it needs GitHub Pro)' }
  if (prot.status === 404 && /Branch not protected/i.test(msg)) return { ...base, available: true, protected: false, note: 'branch protection is available but not switched on' }
  if (prot.status === 401 || prot.status === 403 || prot.status === 404) return { ...base, available: null, protected: false, note: token ? 'GitHub refused to show the settings: the read-only token needs Administration = Read-only on this repository (ll setup)' : 'a read-only GitHub token is needed to read this repository\'s settings (ll setup)' }
  return { ...base, available: null, protected: false, note: 'protection could not be read (GitHub answered ' + prot.status + ')' }
}
export async function github(slug, token) {
  if (T && process.env.LL_FAKE_GITHUB) return JSON.parse(process.env.LL_FAKE_GITHUB)[slug] || { slug, available: null, protected: false, note: 'not checked' }
  const h = { Accept: 'application/vnd.github+json', 'User-Agent': 'livelobbi-ll', 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: 'Bearer ' + token } : {}) }
  const repo = await get(`${GH()}/repos/${slug}`, h)
  if (repo.status !== 200 || !repo.body) return { slug, available: null, protected: false, note: repo.status === 404 && !token ? 'this repository is private: a read-only GitHub token is needed to read it (ll setup)' : repo.status === 0 ? 'GitHub could not be reached' : `GitHub did not show this repository (answer ${repo.status})` }
  const prot = await get(`${GH()}/repos/${slug}/branches/${repo.body.default_branch || 'main'}/protection`, h)
  return interpret(slug, { repo: repo.body, prot, token: !!token })
}
