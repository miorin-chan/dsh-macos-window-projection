import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../index.js'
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

  assert.equal(routes.size, 10)
  const connectRoute = routes.get('/api/window-projection.connect')!
  const resolveRoute = routes.get('/api/window-projection.resolve-app')!
  const optionsRoute = routes.get('/api/window-projection.options')!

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

  // Teardown disposes bridge and removes every registered route.
  for (const effect of effects) await effect.dispose()
  assert.equal(isDisposed(), true)
  assert.equal(routes.size, 0)
})
