import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { apply } from '../index.js'
import { HelperBridge } from '../lib/helper-bridge.js'
import type { ProjectionSnapshot, ResolveAppResponse } from '../lib/protocol.js'

interface RegisteredRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly fetch: (req: Request) => Promise<Response>
}

function makeFakeBridge() {
  const calls: { method: string; arg?: unknown }[] = []
  let disposed = false
  const snapshot: ProjectionSnapshot = {
    supported: true,
    platform: 'darwin',
    state: 'liveAttached',
    permissions: { accessibility: true, screenRecording: false },
    dshPid: 1000,
    dshWindowFound: true,
    session: {
      sessionId: 'external-app:com.apple.finder',
      bundleId: 'com.apple.finder',
      pid: 770,
      cgWindowId: 42,
      ownership: 'attached',
      capability: { movable: true, resizable: true },
    },
    minSize: null,
    previewFrame: null,
    lastError: null,
  }

  const bridge = {
    currentSnapshot: () => snapshot,
    subscribe: () => () => {},
    async status() {
      calls.push({ method: 'status' })
      return snapshot
    },
    async resolveApp(query: string): Promise<ResolveAppResponse> {
      calls.push({ method: 'resolveApp', arg: query })
      return {
        found: true,
        query,
        displayName: 'Calculator',
        bundleName: 'Calculator',
        bundleId: 'com.apple.calculator',
        appPath: '/System/Applications/Calculator.app',
      }
    },
    async connect(input: unknown) {
      calls.push({ method: 'connect', arg: input })
      return snapshot
    },
    async updateRect(input: unknown) {
      calls.push({ method: 'updateRect', arg: input })
      return { ok: true as const }
    },
    async focus(input: unknown) {
      calls.push({ method: 'focus', arg: input })
      return snapshot
    },
    async suspend(input: unknown) {
      calls.push({ method: 'suspend', arg: input })
      return { ...snapshot, state: 'suspended' as const }
    },
    async detach(input: unknown) {
      calls.push({ method: 'detach', arg: input })
      return { ...snapshot, state: 'detached' as const, session: null }
    },
    async requestPermissions(input: unknown) {
      calls.push({ method: 'requestPermissions', arg: input })
      return snapshot
    },
    async setOptions(input: unknown) {
      calls.push({ method: 'setOptions', arg: input })
      return { ok: true as const }
    },
    async syncApps(input: unknown) {
      calls.push({ method: 'syncApps', arg: input })
      return snapshot
    },
    async dispose() {
      disposed = true
      calls.push({ method: 'dispose' })
    },
  }

  return { bridge, calls, isDisposed: () => disposed }
}

function makeFakeHostCtx() {
  const effects: { label?: string; dispose: () => unknown }[] = []
  const routes = new Map<string, RegisteredRoute>()
  const ctx = {
    effect(install: () => () => unknown, label?: string) {
      const dispose = install()
      effects.push({ label, dispose })
      return dispose
    },
    connection: {
      fetch: {
        register(route: RegisteredRoute) {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    },
  }
  return { ctx, effects, routes }
}

test('Host registers all routes, resolves Spotlight apps, blocks remote Host headers, and disposes cleanly', async () => {
  const { ctx, effects, routes } = makeFakeHostCtx()
  const { bridge, calls, isDisposed } = makeFakeBridge()

  apply(ctx as never, undefined, { bridge: bridge as never })

  assert.equal(routes.size, 11)
  const connectRoute = routes.get('/api/window-projection.connect')!
  const resolveRoute = routes.get('/api/window-projection.resolve-app')!
  const optionsRoute = routes.get('/api/window-projection.options')!
  const syncAppsRoute = routes.get('/api/window-projection.sync-apps')!

  // Remote Tailnet Host header must be rejected with 403 before calling bridge.
  const remoteRes = await resolveRoute.fetch(new Request('http://dsh.internal/api/window-projection.resolve-app', {
    method: 'POST',
    headers: { host: 'macbook.tailnet.ts.net', 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'Calculator' }),
  }))
  assert.equal(remoteRes.status, 403)
  assert.equal(calls.length, 0)

  // Empty Spotlight query returns 400.
  const badResolveRes = await resolveRoute.fetch(new Request('http://dsh.internal/api/window-projection.resolve-app', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ query: '   ' }),
  }))
  assert.equal(badResolveRes.status, 400)

  // Valid Spotlight query resolves via bridge.
  const okResolveRes = await resolveRoute.fetch(new Request('http://dsh.internal/api/window-projection.resolve-app', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ query: '计算器' }),
  }))
  assert.equal(okResolveRes.status, 200)
  const resolvedJson = await okResolveRes.json() as { found: boolean; bundleId: string }
  assert.equal(resolvedJson.found, true)
  assert.equal(resolvedJson.bundleId, 'com.apple.calculator')

  // Invalid rect payload returns 400.
  const rectRoute = routes.get('/api/window-projection.rect')!
  const badRectRes = await rectRoute.fetch(new Request('http://dsh.internal/api/window-projection.rect', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ rect: { x: 0, y: 0, width: 0, height: 200 } }),
  }))
  assert.equal(badRectRes.status, 400)

  // Empty connect defaults to Finder (com.apple.finder).
  const okConnectRes = await connectRoute.fetch(new Request('http://dsh.internal/api/window-projection.connect', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: '{}',
  }))
  assert.equal(okConnectRes.status, 200)
  assert.equal((calls[1]?.arg as { bundleId: string }).bundleId, 'com.apple.finder')

  // Detach passes sessionId and popOut through.
  const detachRoute = routes.get('/api/window-projection.detach')!
  const detachRes = await detachRoute.fetch(new Request('http://dsh.internal/api/window-projection.detach', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'external-app:com.apple.calculator', popOut: true }),
  }))
  assert.equal(detachRes.status, 200)
  assert.deepEqual(calls[2]?.arg, { sessionId: 'external-app:com.apple.calculator', popOut: true })

  // Options route enforces loopback origin, validates boolean fields, and updates bridge.
  const remoteOptionsRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: 'macbook.tailnet.ts.net', 'content-type': 'application/json' },
    body: JSON.stringify({ autoFocusOnHover: false }),
  }))
  assert.equal(remoteOptionsRes.status, 403)

  const badOptionsRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ autoFocusOnHover: 'yes' }),
  }))
  assert.equal(badOptionsRes.status, 400)

  const emptyOptionsRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({}),
  }))
  assert.equal(emptyOptionsRes.status, 400)

  const okOptionsRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ autoFocusOnHover: false }),
  }))
  assert.equal(okOptionsRes.status, 200)
  assert.deepEqual(await okOptionsRes.json(), { ok: true })
  assert.deepEqual(calls[3]?.arg, { autoFocusOnHover: false })

  const previewOptionsRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ previewEnabled: true }),
  }))
  assert.equal(previewOptionsRes.status, 200)
  assert.deepEqual(calls[4]?.arg, { previewEnabled: true })

  const dragModeBadRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ windowDragMode: 'invalid' }),
  }))
  assert.equal(dragModeBadRes.status, 400)

  const dragModeOkRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ windowDragMode: 'moveHost' }),
  }))
  assert.equal(dragModeOkRes.status, 200)
  assert.deepEqual(calls[5]?.arg, { windowDragMode: 'moveHost' })

  const returnPrevBadRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ returnToPreviousPanel: 'yes' }),
  }))
  assert.equal(returnPrevBadRes.status, 400)

  const returnPrevOkRes = await optionsRoute.fetch(new Request('http://dsh.internal/api/window-projection.options', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ returnToPreviousPanel: true }),
  }))
  assert.equal(returnPrevOkRes.status, 200)
  assert.deepEqual(calls[6]?.arg, { returnToPreviousPanel: true })

  // Sync-apps route validates loopback origin, configured app entries, and updates bridge.
  const remoteSyncRes = await syncAppsRoute.fetch(new Request('http://dsh.internal/api/window-projection.sync-apps', {
    method: 'POST',
    headers: { host: 'macbook.tailnet.ts.net', 'content-type': 'application/json' },
    body: JSON.stringify({ apps: [] }),
  }))
  assert.equal(remoteSyncRes.status, 403)

  const badSyncRes = await syncAppsRoute.fetch(new Request('http://dsh.internal/api/window-projection.sync-apps', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({ apps: [{ bundleId: '   ' }] }),
  }))
  assert.equal(badSyncRes.status, 400)

  const okSyncRes = await syncAppsRoute.fetch(new Request('http://dsh.internal/api/window-projection.sync-apps', {
    method: 'POST',
    headers: { host: '127.0.0.1:4192', 'content-type': 'application/json' },
    body: JSON.stringify({
      apps: [{ bundleId: 'com.apple.finder', appPath: '/System/Library/CoreServices/Finder.app' }],
      returnToPreviousPanel: true,
    }),
  }))
  assert.equal(okSyncRes.status, 200)
  assert.deepEqual(calls[7]?.arg, {
    apps: [{
      sessionId: 'external-app:com.apple.finder',
      bundleId: 'com.apple.finder',
      appPath: '/System/Library/CoreServices/Finder.app',
    }],
    returnToPreviousPanel: true,
  })

  // Teardown disposes bridge and removes every registered route.
  for (const effect of effects) await effect.dispose()
  assert.equal(isDisposed(), true)
  assert.equal(routes.size, 0)
})

test('HelperBridge forwards returnToPreviousPanel option and translates hostFocused helper events', async () => {
  const rpcCalls: { method: string; params: Record<string, unknown>; id: number }[] = []
  const fakeChild = new EventEmitter() as EventEmitter & {
    stdin: PassThrough
    stdout: PassThrough
    stderr: PassThrough
    killed: boolean
    exitCode: number | null
    kill: () => boolean
  }
  fakeChild.stdin = new PassThrough()
  fakeChild.stdout = new PassThrough()
  fakeChild.stderr = new PassThrough()
  fakeChild.killed = false
  fakeChild.exitCode = null
  fakeChild.kill = () => {
    fakeChild.killed = true
    fakeChild.exitCode = 0
    return true
  }

  let stdinBuf = ''
  fakeChild.stdin.setEncoding('utf8')
  fakeChild.stdin.on('data', (chunk: string) => {
    stdinBuf += chunk
    let idx = stdinBuf.indexOf('\n')
    while (idx >= 0) {
      const line = stdinBuf.slice(0, idx).trim()
      stdinBuf = stdinBuf.slice(idx + 1)
      if (line !== '') {
        const msg = JSON.parse(line) as { id: number; method: string; params: Record<string, unknown> }
        rpcCalls.push(msg)
        const result = msg.method === 'setOptions'
          ? { ok: true, ...msg.params }
          : {
              state: msg.method === 'detach' ? 'detached' : 'liveAttached',
              permissions: { accessibility: true, screenRecording: false },
              dshPid: 1000,
              dshWindowFound: true,
              session: msg.method === 'detach'
                ? null
                : {
                    sessionId: 'external-app:com.apple.finder',
                    bundleId: 'com.apple.finder',
                    pid: 770,
                    cgWindowId: 42,
                    ownership: 'attached',
                    capability: { movable: true, resizable: true },
                  },
              managedSessionIds: msg.method === 'detach' ? [] : ['external-app:com.apple.finder'],
            }
        fakeChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n')
      }
      idx = stdinBuf.indexOf('\n')
    }
  })

  const bridge = new HelperBridge({
    platform: 'darwin',
    dshPid: 1000,
    helperExists: () => true,
    spawnImpl: (() => fakeChild) as never,
  })

  const snapshots: ProjectionSnapshot[] = []
  const unsub = bridge.subscribe((snap) => {
    snapshots.push(snap)
  })

  await bridge.connect({
    sessionId: 'external-app:com.apple.finder',
    bundleId: 'com.apple.finder',
    zoomFactor: 1,
    autoFocus: true,
    returnToPreviousPanel: true,
  })
  assert.equal(rpcCalls[0]?.method, 'attach')
  assert.equal(rpcCalls[0]?.params.returnToPreviousPanel, true)

  await bridge.setOptions({ returnToPreviousPanel: false })
  assert.equal(rpcCalls[1]?.method, 'setOptions')
  assert.equal(rpcCalls[1]?.params.returnToPreviousPanel, false)

  fakeChild.stdout.write(
    JSON.stringify({ jsonrpc: '2.0', method: 'hostFocused', params: { sessionId: 'external-app:com.apple.finder' } }) + '\n',
  )
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(bridge.currentSnapshot().hostFocusRequest, {
    sessionId: 'external-app:com.apple.finder',
    seq: 1,
  })

  // Malformed or empty sessionId hostFocused events are ignored without bumping seq.
  fakeChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'hostFocused', params: {} }) + '\n')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(bridge.currentSnapshot().hostFocusRequest, {
    sessionId: 'external-app:com.apple.finder',
    seq: 1,
  })

  // Transitioning back to liveAttached clears stale hostFocusRequest.
  fakeChild.stdout.write(
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'stateChanged',
      params: { state: 'liveAttached', managedSessionIds: ['external-app:com.apple.finder'] },
    }) + '\n',
  )
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(bridge.currentSnapshot().hostFocusRequest, null)
  assert.ok(snapshots.length >= 2)

  unsub()
  await bridge.dispose()
})

test('HelperBridge.syncApps forwards dshPid, apps, and options and adopts managedSessionIds', async () => {
  const rpcCalls: { method: string; params: Record<string, unknown>; id: number }[] = []
  const fakeChild = new EventEmitter() as EventEmitter & {
    stdin: PassThrough
    stdout: PassThrough
    stderr: PassThrough
    killed: boolean
    exitCode: number | null
    kill: () => boolean
  }
  fakeChild.stdin = new PassThrough()
  fakeChild.stdout = new PassThrough()
  fakeChild.stderr = new PassThrough()
  fakeChild.killed = false
  fakeChild.exitCode = null
  fakeChild.kill = () => {
    fakeChild.killed = true
    fakeChild.exitCode = 0
    return true
  }

  let stdinBuf = ''
  fakeChild.stdin.setEncoding('utf8')
  fakeChild.stdin.on('data', (chunk: string) => {
    stdinBuf += chunk
    let idx = stdinBuf.indexOf('\n')
    while (idx >= 0) {
      const line = stdinBuf.slice(0, idx).trim()
      stdinBuf = stdinBuf.slice(idx + 1)
      if (line !== '') {
        const msg = JSON.parse(line) as { id: number; method: string; params: Record<string, unknown> }
        rpcCalls.push(msg)
        const result = {
          state: 'idle',
          permissions: { accessibility: true, screenRecording: false },
          dshPid: 2222,
          dshWindowFound: true,
          session: null,
          managedSessionIds: msg.method === 'syncApps' ? ['external-app:com.apple.finder'] : [],
        }
        fakeChild.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n')
      }
      idx = stdinBuf.indexOf('\n')
    }
  })

  const bridge = new HelperBridge({
    platform: 'darwin',
    dshPid: 2222,
    helperExists: () => true,
    spawnImpl: (() => fakeChild) as never,
  })

  const snap = await bridge.syncApps({
    apps: [{
      sessionId: 'external-app:com.apple.finder',
      bundleId: 'com.apple.finder',
      appPath: '/System/Library/CoreServices/Finder.app',
    }],
    autoFocusOnHover: false,
    windowDragMode: 'moveHost',
    returnToPreviousPanel: true,
  })

  assert.equal(rpcCalls[0]?.method, 'syncApps')
  assert.equal(rpcCalls[0]?.params.dshPid, 2222)
  assert.equal(rpcCalls[0]?.params.autoFocusOnHover, false)
  assert.equal(rpcCalls[0]?.params.windowDragMode, 'moveHost')
  assert.equal(rpcCalls[0]?.params.returnToPreviousPanel, true)
  assert.deepEqual(snap.managedSessionIds, ['external-app:com.apple.finder'])

  await bridge.dispose()
})
