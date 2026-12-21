// Runs the site suite ops/tests/layout_coverage.mjs (coverage matrix of every game and tool, writes QA/LAYOUT_COVERAGE.md), under ll check.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/layout_coverage.mjs').href)
