// Writes build-info.json before a test app is built, so every build can be told apart even when the version number
// matches: the commit it was built from and when. The Bridge shows it next to its version ("Version 3.4.1-test.1 · 0dfba4c").
import fs from 'fs'
import { execSync } from 'child_process'
let commit = ''
try { commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch {}
let dirty = false
try { dirty = !!execSync('git status --porcelain', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch {}
fs.writeFileSync(new URL('../build-info.json', import.meta.url), JSON.stringify({ commit: commit + (dirty ? '+' : ''), at: new Date().toISOString() }) + '\n')
console.log('build-info.json: ' + (commit || 'no git') + (dirty ? ' (with changes not committed)' : ''))
