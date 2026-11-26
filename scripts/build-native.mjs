/**
 * Compile (or verify) the macOS Swift helper binary used by the Host bridge.
 *
 * Skips gracefully on non-macOS platforms so cross-platform unit tests and
 * package validation keep working.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = resolve(ROOT, 'native/swift-helper/main.swift')
const OUTPUT = resolve(ROOT, 'native/bin/dsh-macos-window-projection-helper')
const CHECK = process.argv.includes('--check')

if (process.platform !== 'darwin') {
  console.log('skipping native Swift helper build on non-macOS platform.')
  process.exit(0)
}

if (CHECK) {
  if (!existsSync(OUTPUT)) {
    console.error(`${OUTPUT} is missing; run \`node scripts/build-native.mjs\`.`)
    process.exit(1)
  }
  console.log('native/bin/dsh-macos-window-projection-helper is present.')
  process.exit(0)
}

const moduleCacheDir = join(tmpdir(), 'dsh-macos-window-projection-swift-cache')
mkdirSync(dirname(OUTPUT), { recursive: true })
mkdirSync(moduleCacheDir, { recursive: true })

execFileSync('swiftc', [
  '-O',
  '-swift-version', '5',
  '-module-cache-path', moduleCacheDir,
  '-framework', 'AppKit',
  '-framework', 'ApplicationServices',
  '-framework', 'CoreGraphics',
  '-framework', 'ScreenCaptureKit',
  '-framework', 'CoreImage',
  SOURCE,
  '-o', OUTPUT,
], {
  stdio: 'inherit',
  env: {
    ...process.env,
    CLANG_MODULE_CACHE_PATH: moduleCacheDir,
    SWIFT_MODULE_CACHE_PATH: moduleCacheDir,
  },
})
console.log('wrote native/bin/dsh-macos-window-projection-helper')
