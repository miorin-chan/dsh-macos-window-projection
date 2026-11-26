import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computeTargetFrame,
  DEFAULT_TARGET_BUNDLE_ID,
  isLocalDesktopRequest,
  isLoopbackHostHeader,
  parseConnectRequest,
  parseFocusRequest,
  parsePermissionActionRequest,
  parseSlotRect,
  parseUpdateRectRequest,
  shouldTerminateOnCleanup,
} from '../lib/protocol.js'

test('computeTargetFrame maps same-direction coordinates including negative Y displays and zoom', () => {
  const frame = computeTargetFrame(
    { x: 100, y: -620, width: 1280, height: 820 },
    { x: 260, y: 48, width: 900, height: 700 },
    1.25,
    820,
  )
  assert.deepEqual(frame, {
    x: 425,
    y: -560,
    width: 1125,
    height: 875,
  })
})

test('computeTargetFrame applies topOffset delta and clamps minimum size', () => {
  const frame = computeTargetFrame(
    { x: 0, y: 0, width: 1000, height: 800 },
    { x: 10, y: 20, width: 80, height: 90 },
    1,
    770,
  )
  assert.deepEqual(frame, {
    x: 10,
    y: 50,
    width: 120,
    height: 120,
  })
})

test('isLoopbackHostHeader accepts local loopback authorities and rejects remote or malformed hosts', () => {
  for (const ok of ['dsh.internal', 'localhost', 'localhost:5173', '127.0.0.1', '127.0.0.1:4192', '[::1]', '[::1]:8080']) {
    assert.equal(isLoopbackHostHeader(ok), true, `expected ${ok} to be allowed`)
  }
  for (const bad of [
    null,
    undefined,
    '',
    '   ',
    'evil.com',
    '100.64.0.12:3000',
    '127.0.0.1.evil.com',
    'user@127.0.0.1',
    'localhost/path',
    '127.0.0.1:80/foo',
  ]) {
    assert.equal(isLoopbackHostHeader(bad), false, `expected ${String(bad)} to be rejected`)
  }
})

test('isLocalDesktopRequest guards against non-loopback Host headers', () => {
  const localReq = new Request('http://dsh.internal/api/window-projection.status', {
    headers: { host: '127.0.0.1:4567' },
  })
  const remoteReq = new Request('http://dsh.internal/api/window-projection.status', {
    headers: { host: 'remote-mac.tailnet.ts.net' },
  })
  assert.equal(isLocalDesktopRequest(localReq), true)
  assert.equal(isLocalDesktopRequest(remoteReq), false)
})

test('shouldTerminateOnCleanup never terminates attached commercial apps', () => {
  assert.equal(shouldTerminateOnCleanup('owned'), true)
  assert.equal(shouldTerminateOnCleanup('attached'), false)
})

test('request validators accept valid payloads and reject invalid inputs', () => {
  assert.deepEqual(parseConnectRequest(undefined), {
    bundleId: DEFAULT_TARGET_BUNDLE_ID,
    zoomFactor: 1,
    autoFocus: true,
  })
  assert.deepEqual(parseConnectRequest({ rect: { x: 10, y: 20, width: 400, height: 300 }, zoomFactor: 1.5 }), {
    bundleId: DEFAULT_TARGET_BUNDLE_ID,
    rect: { x: 10, y: 20, width: 400, height: 300 },
    zoomFactor: 1.5,
    viewportHeight: undefined,
    initialPath: undefined,
    autoFocus: true,
  })

  assert.equal(parseSlotRect({ x: 0, y: 0, width: 0, height: 100 }), undefined)
  assert.equal(parseSlotRect({ x: Number.NaN, y: 0, width: 100, height: 100 }), undefined)
  assert.equal(parseConnectRequest({ bundleId: '   ' }), undefined)
  assert.equal(parseConnectRequest({ zoomFactor: 10 }), undefined)
  assert.equal(parseUpdateRectRequest({ rect: { x: 0, y: 0, width: 500, height: 400 } })?.zoomFactor, 1)
  assert.equal(parseUpdateRectRequest({ rect: { x: 0, y: 0, width: 1, height: 400 } }), undefined)
  assert.deepEqual(parseFocusRequest({ force: false }), { force: false })
  assert.equal(parseFocusRequest({ force: 'yes' }), undefined)
  assert.deepEqual(parsePermissionActionRequest({ kind: 'accessibility' }), { kind: 'accessibility' })
  assert.equal(parsePermissionActionRequest({ kind: 'camera' }), undefined)
})
