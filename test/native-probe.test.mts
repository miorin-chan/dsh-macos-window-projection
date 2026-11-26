import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const HELPER = resolve(ROOT, 'native/bin/dsh-macos-window-projection-helper')

test('compiled Swift helper --probe reports valid darwin JSON', { skip: process.platform !== 'darwin' }, () => {
  const output = execFileSync(HELPER, ['--probe'], { encoding: 'utf8' }).trim()
  const parsed = JSON.parse(output) as Record<string, unknown>

  assert.equal(parsed.ok, true)
  assert.equal(parsed.platform, 'darwin')
  assert.equal(typeof parsed.accessibility, 'boolean')
  assert.equal(typeof parsed.screenRecording, 'boolean')
  assert.equal(typeof parsed.finderRunning, 'boolean')
})

test('compiled Swift helper --resolve resolves Spotlight English/Chinese app names and rejects missing apps', {
  skip: process.platform !== 'darwin',
}, () => {
  for (const [query, expectedBundleId] of [
    ['Finder', 'com.apple.finder'],
    ['访达', 'com.apple.finder'],
    ['Calculator', 'com.apple.calculator'],
    ['计算器', 'com.apple.calculator'],
  ] as const) {
    const out = execFileSync(HELPER, ['--resolve', query], { encoding: 'utf8' }).trim()
    const parsed = JSON.parse(out) as Record<string, unknown>
    assert.equal(parsed.found, true, `expected ${query} to resolve`)
    assert.equal(parsed.bundleId, expectedBundleId)
    assert.equal(typeof parsed.appPath, 'string')
    assert.ok((parsed.iconDataUrl as string).startsWith('data:image/png;base64,'))
  }

  const missingOut = execFileSync(HELPER, ['--resolve', '__nonexistent_app_xyz__'], { encoding: 'utf8' }).trim()
  const missing = JSON.parse(missingOut) as Record<string, unknown>
  assert.equal(missing.found, false)
})
