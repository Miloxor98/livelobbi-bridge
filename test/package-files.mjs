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
// LobbiVoice: the engine runs as its own process and loads a native library, so those must be real files outside the archive
for (const f of ['voice-engine.cjs', 'voice-kws-en/**']) { ok(files.has(f), f + ' must be in package.json build.files'); ok((pkg.build.asarUnpack || []).includes(f), f + ' must be in build.asarUnpack') }
ok((pkg.build.asarUnpack || []).includes('node_modules/sherpa-onnx-*/**'), 'the voice engine library must be unpacked from the archive')
ok(/^\d+\.\d+\.\d+$/.test(pkg.dependencies['sherpa-onnx-node'] || ''), 'the voice engine library is pinned to one exact version')
for (const f of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt', 'bpe.model']) ok(fs.existsSync(new URL('../voice-kws-en/' + f, import.meta.url)), 'voice-kws-en/' + f + ' ships with the app')
// files read at run time rather than imported: the Float page, and the reference voice prints LobbiVoice calibrates against
for (const f of ['float.html', 'voice-negatives.json']) ok(files.has(f) && fs.existsSync(new URL('../' + f, import.meta.url)), f + ' is read by the Bridge when it runs and must be in package.json build.files')
T.done(); process.exit(T.fail ? 1 : 0)
