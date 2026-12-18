// Runs the site suite ops/tests/flow_page.mjs (LobbiFlow Control Center page, dev-only: catalog, questions, summary, list,
// Undo, Advanced editor, sizes, contrast, phones) under ll check, behind the same guards as every local suite.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/flow_page.mjs').href)
