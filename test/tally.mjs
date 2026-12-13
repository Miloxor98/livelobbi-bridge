// Pass and fail counter for the plain checks (no database needed).
import './no-net.mjs'   // default deny: no test reaches anything but this computer
export function tally(label) {
  let pass = 0, fail = 0
  return { ok: (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m) } }, done: () => { console.log(`${label}: passed ${pass}, failed ${fail}`); return { pass, fail } }, get fail() { return fail } }
}
