import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../index.js'
import type { ProjectionSnapshot } from '../lib/protocol.js'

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
      sessionId: 'finder-primary',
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
    async suspend() {
      calls.push({ method: 'suspend' })
      return { ...snapshot, state: 'suspended' as const }
    },
    async detach(popOut: boolean) {
      calls.push({ method: 'detach', arg: popOut })
      return { ...snapshot, state: 'detached' as const, session: null }
    },
    async requestPermissions(input: unknown) {
      calls.push({ method: 'requestPermissions', arg: input })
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

test('Host registers all routes, blocks remote Host headers, defaults connect to Finder, and disposes cleanly', async () => {
  const { ctx, effects, routes } = makeFakeHostCtx()
  const { bridge, calls, isDisposed } = makeFakeBridge()

  apply(ctx as never, undefined, { bridge: bridge as never })

  assert.equal(routes.size, 8)
  const connectRoute = routes.get('/api/window-projection.connect')
  assert.ok(connectRoute)

  // Remote Tailnet Host header must be rejected with 403 before calling bridge.
  const remoteRes = await connectRoute.fetch(new Request('http://dsh.internal/api/window-projection.connect', {
    method: 'POST',
    headers: { host: 'macbook.tailnet.ts.net', 'content-type': 'application/json' },
    body: '{}',
  }))
  assert.equal(remoteRes.status, 403)
  assert.equal(calls.length, 0)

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
  assert.equal((calls[0]?.arg as { bundleId: string }).bundleId, 'com.apple.finder')

  // Teardown disposes bridge and removes every registered route.
  for (const effect of effects) await effect.dispose()
  assert.equal(isDisposed(), true)
  assert.equal(routes.size, 0)
})
