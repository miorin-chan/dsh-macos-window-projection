import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const HELPER = resolve(ROOT, 'native/bin/dsh-window-projection-helper')

test('compiled Swift helper --probe reports valid darwin JSON', { skip: process.platform !== 'darwin' }, () => {
  const output = execFileSync(HELPER, ['--probe'], { encoding: 'utf8' }).trim()
  const parsed = JSON.parse(output) as Record<string, unknown>

  assert.equal(parsed.ok, true)
  assert.equal(parsed.platform, 'darwin')
  assert.equal(typeof parsed.accessibility, 'boolean')
  assert.equal(typeof parsed.screenRecording, 'boolean')
  assert.equal(typeof parsed.finderRunning, 'boolean')
})
