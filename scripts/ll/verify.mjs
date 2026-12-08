// Proof, before anything autonomous is allowed to run, that what is stored on this Mac cannot reach production, and a
// reading of what GitHub actually enforces on main. Every request here is a read (GET). The two requests that go to
// production's address carry STAGING credentials on purpose and must be refused: that refusal is the proof.
import crypto from 'crypto'; import { execFileSync } from 'child_process'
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

// What GitHub enforces on main for a repository ("owner/name"). Reads only.
export function github(slug) {
  const api = p => { try { return { ok: true, body: JSON.parse(execFileSync('gh', ['api', p], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).toString() || 'null') } } catch (e) { const out = String(e.stdout || '') + String(e.stderr || ''); return { ok: false, text: out, missing: e.code === 'ENOENT' } } }
  if (T && process.env.LL_FAKE_GITHUB) return JSON.parse(process.env.LL_FAKE_GITHUB)[slug] || { slug, available: null, protected: false, note: 'not checked' }
  const repo = api('repos/' + slug)
  if (repo.missing) return { slug, available: null, protected: false, note: 'the GitHub CLI (gh) is not installed or not signed in, so this could not be read' }
  if (!repo.ok) return { slug, available: null, protected: false, note: 'GitHub did not answer for this repository (sign in with gh auth login)' }
  const priv = !!repo.body.private, p = api(`repos/${slug}/branches/${repo.body.default_branch || 'main'}/protection`)
  if (!p.ok && /Upgrade to GitHub Pro|make this repository public/i.test(p.text)) return { slug, private: priv, available: false, protected: false, note: 'branch protection is not available for this private repository on the current GitHub plan (it needs GitHub Pro)' }
  if (!p.ok && /Branch not protected/i.test(p.text)) return { slug, private: priv, available: true, protected: false, note: 'branch protection is available but not switched on' }
  if (!p.ok) return { slug, private: priv, available: null, protected: false, note: 'protection could not be read (' + p.text.replace(/\s+/g, ' ').slice(0, 100) + ')' }
  const b = p.body, admins = !!(b.enforce_admins && b.enforce_admins.enabled), pr = !!b.required_pull_request_reviews, force = !!(b.allow_force_pushes && b.allow_force_pushes.enabled), del = !!(b.allow_deletions && b.allow_deletions.enabled)
  const enforced = admins && pr && !force && !del
  return { slug, private: priv, available: true, protected: true, enforced, note: enforced ? 'main requires a pull request, for administrators too; no force pushes or deletion' : 'main is protected but not fully: ' + [!pr && 'no pull request required', !admins && 'administrators can bypass it', force && 'force pushes allowed', del && 'deletion allowed'].filter(Boolean).join(', ') }
}
