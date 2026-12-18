// Runs the site suite ops/tests/arcade_cam_a01.mjs (Arcade panel camera window: drag and resize) under ll check.
import path from 'path'; import { pathToFileURL } from 'url'
import { SITE } from './pg.mjs'
process.env.LL_BRIDGE = process.env.LL_BRIDGE || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
await import(pathToFileURL(SITE + 'ops/tests/arcade_cam_a01.mjs').href)
