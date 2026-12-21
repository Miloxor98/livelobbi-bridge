// Runs the site browser suite ops/tests/setup_wiring.mjs (Control Center favorites, late overlays, personalized configs, no-camera fallback) under ll check.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/setup_wiring.mjs').href)
