// The microphone popup is asked at most once while the Bridge runs (it kept coming back on an unsigned Mac build).
import './no-net.mjs'   // default deny: no test reaches anything but this computer
import fs from 'fs'
const src = fs.readFileSync(new URL('../main.cjs', import.meta.url), 'utf8')
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL ' + m) } }
ok((src.match(/askForMediaAccess\(/g) || []).length === 1, 'askForMediaAccess appears once, inside micOK')
ok((src.match(/micOK\(\)\.then/g) || []).length === 2, 'the Control Center and the LobbiVoice page both go through micOK')
const body = src.slice(src.indexOf('let micAsk = null'), src.indexOf('return micAsk\n}') + 'return micAsk\n}'.length)
const run = async (status, answer) => {
  let asks = 0
  const systemPreferences = { getMediaAccessStatus: () => status, askForMediaAccess: () => { asks++; return new Promise(r => setTimeout(() => r(answer), 20)) } }
  const process = { platform: 'darwin' }
  const micOK = new Function('systemPreferences', 'process', body + '\nreturn micOK')(systemPreferences, process)
  const answers = await Promise.all([micOK(), micOK(), micOK()]); answers.push(await micOK(), await micOK())
  return { asks, answers }
}
let r = await run('not-determined', true); ok(r.asks === 1 && r.answers.every(a => a === true), 'not decided yet: five requests, one popup, all allowed')
r = await run('not-determined', false); ok(r.asks === 1 && r.answers.every(a => a === false), 'not decided yet and refused: one popup, never asked again')
r = await run('granted', true); ok(r.asks === 0 && r.answers.every(a => a === true), 'already allowed: no popup')
r = await run('denied', true); ok(r.asks === 0 && r.answers.every(a => a === false), 'refused in System Settings: no popup')
console.log(`mic-once: passed ${pass}, failed ${fail}`); process.exit(fail ? 1 : 0)
