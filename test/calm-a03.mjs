// Runs the site's suite ops/tests/calm_global_a03.mjs (stream-wide Calm motion, QA-109) under ll check. Logic only, no browser.
import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
await import(pathToFileURL(SITE + 'ops/tests/calm_global_a03.mjs').href)
