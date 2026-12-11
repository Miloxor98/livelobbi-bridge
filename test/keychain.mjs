// The macOS Keychain path of scripts/ll/secrets.mjs, run on Linux through test/fake-security/security (local only: the fake
// emulates macOS's `security` commands, exit codes and hex output; it is not the real Keychain).
import './no-net.mjs'   // default deny: no test reaches anything but this computer
import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url'; import { spawnSync } from 'child_process'
const FAKE_DIR = fileURLToPath(new URL('./fake-security/', import.meta.url)), FAKE = path.join(FAKE_DIR, 'security')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llkc-'))
const STORE = path.join(tmp, 'keychain.json'), ARGV = path.join(tmp, 'argv.log')
delete process.env.LL_SECRETS_FILE
Object.assign(process.env, { LL_TEST: '1', LL_FORCE_KEYCHAIN: '1', LL_FAKE_KEYCHAIN: STORE, LL_FAKE_SECURITY_ARGV: ARGV, LL_HOME: path.join(tmp, 'home'), PATH: FAKE_DIR + path.delimiter + process.env.PATH })
const { tally } = await import('./pg.mjs')
const secrets = await import('../scripts/ll/secrets.mjs'), { PROD_REF } = await import('../scripts/ll/guard.mjs')
const T = tally('keychain (local, fake security)'), ok = T.ok
const sec = (args, input) => spawnSync(FAKE, args, { input, encoding: 'utf8', env: process.env })
const argvLog = () => { try { return fs.readFileSync(ARGV, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) } catch { return [] } }

// ---- the fake behaves like macOS ----
{ const r0 = sec(['find-generic-password', '-s', 'svc', '-a', 'nobody', '-w'])
  ok(r0.status === 44 && /could not be found/.test(r0.stderr), 'fake: a missing item exits 44 (errSecItemNotFound), as on macOS')
  ok(sec(['add-generic-password', '-s', 'svc', '-a', 'x', '-w', 'one']).status === 0 && sec(['add-generic-password', '-s', 'svc', '-a', 'x', '-w', 'two']).status === 45, 'fake: adding an existing item without -U exits 45 (errSecDuplicateItem)')
  ok(sec(['add-generic-password', '-U', '-s', 'svc', '-a', 'x', '-w', 'two']).status === 0 && sec(['find-generic-password', '-s', 'svc', '-a', 'x', '-w']).stdout === 'two\n', 'fake: -U updates; find -w prints the value and a newline')
  ok(sec(['find-generic-password', '-s', 'svc', '-a', 'x']).stdout.includes('"acct"<blob>="x"') && !sec(['find-generic-password', '-s', 'svc', '-a', 'x']).stdout.includes('two'), 'fake: find without -w prints attributes only')
  sec(['add-generic-password', '-U', '-s', 'svc', '-a', 'u', '-w', 'ã!¼àÁu'])
  ok(sec(['find-generic-password', '-s', 'svc', '-a', 'u', '-w']).stdout === 'c3a321c2bcc3a0c38175\n', 'fake: a value that is not printable ASCII comes back as hex, as macOS does (Apple developer forum thread 765269)')
  ok(sec(['add-generic-password', '-s', 'svc', '-a', 'p', '-w'], 'typed value\ntyped value\n').status === 0 && sec(['find-generic-password', '-s', 'svc', '-a', 'p', '-w']).stdout === 'typed value\n', 'fake: -w as the last argument reads the value from the prompt (twice)')
  ok(sec(['delete-generic-password', '-s', 'svc', '-a', 'x']).status === 0 && sec(['delete-generic-password', '-s', 'svc', '-a', 'x']).status === 44, 'fake: delete works once, then exits 44')
  ok(sec(['frobnicate']).status === 2, 'fake: an unknown command is a usage error') }

// ---- secrets.mjs through the Keychain path ----
fs.rmSync(ARGV, { force: true })
const odd = [
  'plain-ascii-value-0123456789',
  'with spaces and   more spaces here',
  `quotes "double" and 'single' and \`back\``,
  'dollar $HOME and $(touch ' + path.join(tmp, 'pwned') + ') and ${PATH}',
  'back\\slash\\n not a newline \\t',
  'unicode: ünïcødé 日本語 emoji-free ñ',
  '-s other-service -a OTHER -w injected',
  'semicolon; && || | > /dev/null &',
]
ok(secrets.get('GOOGLE_TTS_KEY') === '', 'get returns nothing for a credential that is not stored (exit 44 is handled)')
for (const v of odd) {
  secrets.set('GOOGLE_TTS_KEY', v)
  ok(secrets.get('GOOGLE_TTS_KEY') === v, `round trip: ${JSON.stringify(v.slice(0, 24))}...`)
}
ok(!fs.existsSync(path.join(tmp, 'pwned')), 'no value is ever interpreted by a shell')
ok(Object.keys(JSON.parse(fs.readFileSync(STORE, 'utf8'))).filter(k => k.startsWith('livelobbi-staging')).length === 1, 'an injection-looking value does not create or change another item')
secrets.set('GOOGLE_TTS_KEY', odd[0]); secrets.set('GOOGLE_TTS_KEY', odd[1])
ok(secrets.get('GOOGLE_TTS_KEY') === odd[1], 'set again replaces the stored value (-U)')
secrets.remove('GOOGLE_TTS_KEY')
ok(secrets.get('GOOGLE_TTS_KEY') === '', 'remove deletes it')
let threw = false; try { secrets.remove('GOOGLE_TTS_KEY') } catch { threw = true }
ok(!threw, 'removing a credential that is not stored is harmless')
// a whole pasted link is reduced to its key, and production values are refused before reaching the Keychain
secrets.set('LINK_VIEW', `http://localhost:8091/play/hangon/?u=a#k=llk_${'Q'.repeat(43)}`)
ok(secrets.get('LINK_VIEW') === 'llk_' + 'Q'.repeat(43), 'a pasted link is stored as its key only')
const before = argvLog().length; let refused = false; try { secrets.set('STAGING_URL', `https://${PROD_REF}.supabase.co`) } catch { refused = true }
ok(refused && argvLog().length === before, 'a production value is refused before the Keychain is called')
ok(secrets.have().LINK_VIEW === true && secrets.missing().includes('STAGING_URL'), 'have() and missing() read through the Keychain path')
ok(!secrets.scrub('x llk_' + 'Q'.repeat(43) + ' y').includes('Q'.repeat(20)), 'scrub hides values read from the Keychain')

// ---- what another process could see in `ps` ----
const log = argvLog(), secretsSeen = odd.concat('llk_' + 'Q'.repeat(43))
const reads = log.filter(a => a[0] === 'find-generic-password'), dels = log.filter(a => a[0] === 'delete-generic-password'), adds = log.filter(a => a[0] === 'add-generic-password')
ok(reads.length > 0 && reads.every(a => !secretsSeen.some(v => a.includes(v))), 'get never puts a value on the command line')
ok(dels.length > 0 && dels.every(a => !secretsSeen.some(v => a.includes(v))), 'remove never puts a value on the command line')
// KNOWN ISSUE (documented, not fixed): macOS `security add-generic-password` takes the value as the argument of -w, so for the
// few milliseconds the command runs, another process of the same user can read it with `ps`. The only stdin form macOS offers
// (-w as the last argument) prompts on the terminal, not on a pipe, so it cannot be used from a script. This check pins the
// current behaviour: the value appears exactly once, as the argument right after -w, and nowhere else.
ok(adds.length > 0 && adds.every(a => { const i = a.indexOf('-w'); return i > 0 && i === a.length - 2 && a.filter(x => secretsSeen.includes(x)).length === 1 }), 'set passes the value once, as the -w argument (known exposure to ps while it runs; see KNOWN ISSUE above)')
ok(adds.every(a => a.includes('-U') && a[a.indexOf('-s') + 1] === 'livelobbi-staging'), 'set always updates in place in the livelobbi-staging service')

// ---- hex decoding only where macOS hex-encodes ----
ok(secrets.fromKeychain('c3a321c2bcc3a0c38175\n') === 'ã!¼àÁu' && secrets.fromKeychain('414243\n') === '414243' && secrets.fromKeychain('deadbeef') === 'deadbeef' && secrets.fromKeychain('sbp_abc\n') === 'sbp_abc', 'hex output is decoded only when it stands for a non-ASCII value (printable hex and invalid UTF-8 stay as they are)')

// ---- the switch is for tests only ----
{ const env = { ...process.env }; delete env.LL_TEST; fs.rmSync(ARGV, { force: true })
  secrets.set('GOOGLE_TTS_KEY', odd[0])
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import('${new URL('../scripts/ll/secrets.mjs', import.meta.url).href}').then(s => process.stdout.write(JSON.stringify(s.get('GOOGLE_TTS_KEY'))))`], { env, encoding: 'utf8' })
  ok(process.platform === 'darwin' || (r.status === 0 && r.stdout === '""' && argvLog().length === 1 && argvLog()[0][0] === 'add-generic-password'), 'LL_FORCE_KEYCHAIN without LL_TEST=1 is ignored off macOS (no Keychain call is made)') }

const { fail } = T.done(); process.exit(fail ? 1 : 0)
