import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computeTargetFrame,
  DEFAULT_TARGET_BUNDLE_ID,
  isExternalAppPanelId,
  isLocalDesktopRequest,
  isLoopbackHostHeader,
  isWindowDragMode,
  normalizeConfiguredApps,
  panelIdForBundleId,
  parseConnectRequest,
  parseFocusRequest,
  parseOptionsRequest,
  parsePermissionActionRequest,
  parseResolveAppRequest,
  parseSessionActionRequest,
  parseSlotRect,
  parseSyncAppsRequest,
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

test('panelIdForBundleId, isExternalAppPanelId, and normalizeConfiguredApps deduplicate and drop invalid rows', () => {
  assert.equal(panelIdForBundleId('com.apple.calculator'), 'external-app:com.apple.calculator')
  assert.equal(isExternalAppPanelId('external-app:com.apple.calculator'), true)
  assert.equal(isExternalAppPanelId('plugins'), false)
  assert.equal(isExternalAppPanelId(null), false)
  assert.equal(isExternalAppPanelId(undefined), false)

  const finder = { bundleId: 'com.apple.finder', displayName: 'Finder', appPath: '/System/Library/CoreServices/Finder.app' }
  const apps = normalizeConfiguredApps([
    finder,
    { ...finder, displayName: 'Duplicate Finder' },
    { bundleId: 'com.apple.calculator', displayName: 'Calculator', appPath: '/System/Applications/Calculator.app', iconDataUrl: 'data:image/png;base64,AAA' },
    { bundleId: '', displayName: 'Missing ID', appPath: '/Applications/Bad.app' },
    { bundleId: 'com.bad.icon', displayName: 'Bad Icon', appPath: '/Applications/Good.app', iconDataUrl: 'http://evil.example/a.png' },
    'not-an-object',
  ])

  assert.equal(apps.length, 3)
  assert.equal(apps[0]!.bundleId, 'com.apple.finder')
  assert.equal(apps[1]!.bundleId, 'com.apple.calculator')
  assert.equal(apps[1]!.iconDataUrl, 'data:image/png;base64,AAA')
  assert.equal(apps[2]!.bundleId, 'com.bad.icon')
  assert.equal(apps[2]!.iconDataUrl, undefined)
})

test('request validators accept valid payloads and reject invalid inputs', () => {
  assert.equal(isWindowDragMode('lock'), true)
  assert.equal(isWindowDragMode('free'), true)
  assert.equal(isWindowDragMode('moveHost'), true)
  assert.equal(isWindowDragMode('drag'), false)
  assert.equal(isWindowDragMode(null), false)

  assert.deepEqual(parseConnectRequest(undefined), {
    bundleId: DEFAULT_TARGET_BUNDLE_ID,
    zoomFactor: 1,
    autoFocus: true,
    autoFocusOnHover: true,
    previewEnabled: false,
    windowDragMode: 'lock',
    returnToPreviousPanel: false,
  })
  assert.deepEqual(parseConnectRequest({
    sessionId: 'external-app:com.apple.calculator',
    bundleId: 'com.apple.calculator',
    appPath: '/System/Applications/Calculator.app',
    rect: { x: 10, y: 20, width: 400, height: 300 },
    zoomFactor: 1.5,
  }), {
    sessionId: 'external-app:com.apple.calculator',
    bundleId: 'com.apple.calculator',
    appPath: '/System/Applications/Calculator.app',
    rect: { x: 10, y: 20, width: 400, height: 300 },
    zoomFactor: 1.5,
    viewportHeight: undefined,
    initialPath: undefined,
    autoFocus: true,
    autoFocusOnHover: true,
    previewEnabled: false,
    windowDragMode: 'lock',
    returnToPreviousPanel: false,
  })
  assert.equal(parseConnectRequest({ bundleId: 'com.apple.finder', autoFocusOnHover: false })?.autoFocusOnHover, false)
  assert.equal(parseConnectRequest({ bundleId: 'com.apple.finder', previewEnabled: true })?.previewEnabled, true)
  assert.equal(parseConnectRequest({ bundleId: 'com.apple.finder', windowDragMode: 'free' })?.windowDragMode, 'free')
  assert.equal(parseConnectRequest({ bundleId: 'com.apple.finder', windowDragMode: 'moveHost' })?.windowDragMode, 'moveHost')
  assert.equal(parseConnectRequest({ bundleId: 'com.apple.finder', returnToPreviousPanel: true })?.returnToPreviousPanel, true)
  assert.equal(parseConnectRequest({ autoFocusOnHover: 'yes' }), undefined)
  assert.equal(parseConnectRequest({ previewEnabled: 'yes' }), undefined)
  assert.equal(parseConnectRequest({ windowDragMode: 'drag' }), undefined)
  assert.equal(parseConnectRequest({ returnToPreviousPanel: 'yes' }), undefined)

  assert.deepEqual(parseResolveAppRequest({ query: '  计算器  ' }), { query: '计算器' })
  assert.equal(parseResolveAppRequest({ query: '   ' }), undefined)
  assert.equal(parseResolveAppRequest({}), undefined)

  assert.deepEqual(parseSessionActionRequest({ sessionId: 's1', popOut: true }), { sessionId: 's1', popOut: true })
  assert.equal(parseSessionActionRequest({ sessionId: '   ' }), undefined)
  assert.equal(parseSessionActionRequest({ popOut: 'yes' }), undefined)

  assert.equal(parseSlotRect({ x: 0, y: 0, width: 0, height: 100 }), undefined)
  assert.equal(parseSlotRect({ x: Number.NaN, y: 0, width: 100, height: 100 }), undefined)
  assert.equal(parseConnectRequest({ bundleId: '   ' }), undefined)
  assert.equal(parseConnectRequest({ sessionId: '   ' }), undefined)
  assert.equal(parseConnectRequest({ zoomFactor: 10 }), undefined)
  assert.equal(parseUpdateRectRequest({ sessionId: 's1', rect: { x: 0, y: 0, width: 500, height: 400 } })?.sessionId, 's1')
  assert.equal(parseUpdateRectRequest({ sessionId: 's1', rect: { x: 0, y: 0, width: 500, height: 400 }, force: true })?.force, true)
  assert.equal(parseUpdateRectRequest({ sessionId: 's1', rect: { x: 0, y: 0, width: 500, height: 400 }, force: 'yes' }), undefined)
  assert.equal(parseUpdateRectRequest({ rect: { x: 0, y: 0, width: 1, height: 400 } }), undefined)
  assert.deepEqual(parseFocusRequest({ sessionId: 's2', force: false }), { sessionId: 's2', force: false })
  assert.equal(parseFocusRequest({ force: 'yes' }), undefined)
  assert.deepEqual(parsePermissionActionRequest({ kind: 'accessibility' }), { kind: 'accessibility' })
  assert.equal(parsePermissionActionRequest({ kind: 'camera' }), undefined)

  assert.deepEqual(parseOptionsRequest({ autoFocusOnHover: true }), { autoFocusOnHover: true })
  assert.deepEqual(parseOptionsRequest({ autoFocusOnHover: false }), { autoFocusOnHover: false })
  assert.deepEqual(parseOptionsRequest({ previewEnabled: true }), { previewEnabled: true })
  assert.deepEqual(parseOptionsRequest({ windowDragMode: 'moveHost' }), { windowDragMode: 'moveHost' })
  assert.deepEqual(parseOptionsRequest({ returnToPreviousPanel: true }), { returnToPreviousPanel: true })
  assert.deepEqual(
    parseOptionsRequest({ autoFocusOnHover: false, previewEnabled: true, windowDragMode: 'free', returnToPreviousPanel: false }),
    {
      autoFocusOnHover: false,
      previewEnabled: true,
      windowDragMode: 'free',
      returnToPreviousPanel: false,
    },
  )
  assert.equal(parseOptionsRequest(undefined), undefined)
  assert.equal(parseOptionsRequest({}), undefined)
  assert.equal(parseOptionsRequest({ autoFocusOnHover: 1 }), undefined)
  assert.equal(parseOptionsRequest({ previewEnabled: 1 }), undefined)
  assert.equal(parseOptionsRequest({ windowDragMode: 'invalid' }), undefined)
  assert.equal(parseOptionsRequest({ returnToPreviousPanel: 'yes' }), undefined)
  assert.equal(parseOptionsRequest([]), undefined)

  assert.deepEqual(
    parseSyncAppsRequest({
      apps: [
        { bundleId: 'com.apple.finder', appPath: '/System/Library/CoreServices/Finder.app' },
        { sessionId: 'external-app:com.apple.finder', bundleId: 'com.apple.finder' },
        { sessionId: 'external-app:com.apple.calculator', bundleId: 'com.apple.calculator' },
      ],
      autoFocusOnHover: false,
      windowDragMode: 'free',
    }),
    {
      apps: [
        {
          sessionId: 'external-app:com.apple.finder',
          bundleId: 'com.apple.finder',
          appPath: '/System/Library/CoreServices/Finder.app',
        },
        {
          sessionId: 'external-app:com.apple.calculator',
          bundleId: 'com.apple.calculator',
        },
      ],
      autoFocusOnHover: false,
      windowDragMode: 'free',
    },
  )
  assert.deepEqual(parseSyncAppsRequest({ apps: [] }), { apps: [] })
  assert.equal(parseSyncAppsRequest({}), undefined)
  assert.equal(parseSyncAppsRequest({ apps: 'not-array' }), undefined)
  assert.equal(parseSyncAppsRequest({ apps: ['bad-item'] }), undefined)
  assert.equal(parseSyncAppsRequest({ apps: [{ bundleId: '   ' }] }), undefined)
  assert.equal(parseSyncAppsRequest({ apps: [{ bundleId: 'com.apple.finder', sessionId: '' }] }), undefined)
  assert.equal(parseSyncAppsRequest({ apps: [{ bundleId: 'com.apple.finder', appPath: '   ' }] }), undefined)
  assert.equal(parseSyncAppsRequest({ apps: [], windowDragMode: 'invalid' }), undefined)
})
