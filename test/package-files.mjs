// The installer only packs the files listed in package.json build.files. Every local file the Bridge imports must be on
// that list, or the installed app cannot start (Bridge 3.3.1 shipped without giftTarget.mjs and stuck on "Starting the Bridge").
import fs from 'fs'
import { tally } from './tally.mjs'
const T = tally('package-files'), ok = T.ok
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url)))
const files = new Set(pkg.build.files)
const seen = new Set(), todo = [pkg.main || 'main.cjs', 'core.mjs']
while (todo.length) {
  const f = todo.pop(); if (seen.has(f)) continue; seen.add(f)
  const src = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8')
  for (const m of src.matchAll(/(?:from\s+|import\(\s*|require\(\s*)['"]\.\/([\w.-]+\.(?:mjs|cjs|js))['"]/g)) todo.push(m[1])
}
for (const f of seen) ok(files.has(f), f + ' is imported by the Bridge and must be in package.json build.files')
T.done(); process.exit(T.fail ? 1 : 0)
