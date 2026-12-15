// Runs the site's own suite ops/tests/rollback_keep_sql.mjs (rollbacks keep the data, QA-117) under ll check, behind the same
// guards as every local suite. The suite itself lives in the site repo, next to the SQL it tests; it uses this folder's makeDb( helper.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/rollback_keep_sql.mjs').href)
