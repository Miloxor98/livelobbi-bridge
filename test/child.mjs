// Runs one Bridge tracking module in its own process (so a test can kill it like a crash, or "update" it by starting a
// different version on the same folder). Commands arrive as JSON lines on stdin: { id, op, args }.
const [, , trackPath, HOME, url, version] = process.argv
process.env.LL_SB_URL = url
const { makeTrack } = await import(trackPath)
const T = makeTrack({ HOME, VERSION: version || 'test', isTest: () => false })
let buf = ''
process.stdin.on('data', async d => {
  buf += d; let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue
    const { id, op, args = [] } = JSON.parse(line); let v
    try { v = op === 'queue' ? T._q().length : await T[op](...args) } catch (e) { v = { error: String(e.message || e) } }
    process.stdout.write(JSON.stringify({ id, v: v === undefined ? null : v }) + '\n')
  }
})
process.stdout.write(JSON.stringify({ id: 0, v: 'ready' }) + '\n')
