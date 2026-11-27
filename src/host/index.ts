/**
 * Host half of `dsh-macos-window-projection`.
 *
 * Registers owner-only loopback routes under `/api/window-projection.*` to
 * resolve Spotlight apps, drive the macOS Swift window helper, and stream
 * projection state over SSE. All helper lifecycles and routes are bound to
 * `ctx.effect` so disabling or reloading the plugin cleans up cleanly.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchMethod } from '@deepseek-ai/dsh-client-connection'
import {
  isLocalDesktopRequest,
  parseConnectRequest,
  parseFocusRequest,
  parseOptionsRequest,
  parsePermissionActionRequest,
  parseResolveAppRequest,
  parseSessionActionRequest,
  parseSyncAppsRequest,
  parseUpdateRectRequest,
  type ProjectionSnapshot,
} from '../lib/protocol.js'
import { HelperBridge, type HelperBridgeOptions } from '../lib/helper-bridge.js'

export const inject = ['connection']

export interface HostConfig {
  readonly enabled?: boolean
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function errorResponse(code: string, message: string, status: number): Response {
  return jsonResponse({ error: { code, message } }, status)
}

async function readJsonBody(request: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const text = await request.text()
  if (text.trim() === '') return { ok: true, value: undefined }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

export interface HostRouteDependencies {
  readonly bridge?: HelperBridge
  readonly bridgeOptions?: HelperBridgeOptions
}

/**
 * Create testable route handlers backed by a HelperBridge.
 */
export function createRouteHandlers(bridge: HelperBridge) {
  return {
    async status(): Promise<Response> {
      try {
        return jsonResponse(await bridge.status())
      } catch (error) {
        return errorResponse('bridge-error', error instanceof Error ? error.message : String(error), 500)
      }
    },

    events(request: Request, lifetimeSignal: AbortSignal): Response {
      const encoder = new TextEncoder()
      const signal = AbortSignal.any([request.signal, lifetimeSignal])
      let cleanup = () => {}

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false
          const send = (event: string, data: unknown) => {
            if (closed) return
            try {
              controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
            } catch {
              cleanup()
            }
          }

          const unsubscribe = bridge.subscribe((snapshot: ProjectionSnapshot) => {
            send('snapshot', snapshot)
          })
          const heartbeat = setInterval(() => {
            if (closed) return
            try {
              controller.enqueue(encoder.encode(': ping\n\n'))
            } catch {
              cleanup()
            }
          }, 15000)

          cleanup = () => {
            if (closed) return
            closed = true
            clearInterval(heartbeat)
            unsubscribe()
            signal.removeEventListener('abort', cleanup)
            try {
              controller.close()
            } catch {
              // Already closed.
            }
          }

          signal.addEventListener('abort', cleanup, { once: true })
          send('ready', bridge.currentSnapshot())
          void bridge.status().then((snapshot) => send('snapshot', snapshot)).catch(() => {})
        },
        cancel() {
          cleanup()
        },
      })

      return new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        },
      })
    },

    async resolveApp(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parseResolveAppRequest(raw.value)
      if (!parsed) return errorResponse('invalid-request', 'Expected non-empty Spotlight app query.', 400)
      try {
        return jsonResponse(await bridge.resolveApp(parsed.query))
      } catch (error) {
        return errorResponse('resolve-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },

    async connect(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parseConnectRequest(raw.value)
      if (!parsed) return errorResponse('invalid-request', 'Invalid connect parameters.', 400)
      try {
        return jsonResponse(await bridge.connect(parsed))
      } catch (error) {
        return errorResponse('connect-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },

    async rect(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parseUpdateRectRequest(raw.value)
      if (!parsed) return errorResponse('invalid-request', 'Invalid slot rectangle.', 400)
      try {
        return jsonResponse(await bridge.updateRect(parsed))
      } catch (error) {
        return errorResponse('rect-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },

    async focus(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parseFocusRequest(raw.value)
      if (!parsed) return errorResponse('invalid-request', 'Invalid focus payload.', 400)
      try {
        return jsonResponse(await bridge.focus(parsed))
      } catch (error) {
        return errorResponse('focus-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },

    async suspend(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parseSessionActionRequest(raw.value)
      if (!parsed) return errorResponse('invalid-request', 'Invalid suspend payload.', 400)
      try {
        return jsonResponse(await bridge.suspend(parsed))
      } catch (error) {
        return errorResponse('suspend-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },

    async detach(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parseSessionActionRequest(raw.value)
      if (!parsed) return errorResponse('invalid-request', 'Invalid detach payload.', 400)
      try {
        return jsonResponse(await bridge.detach(parsed))
      } catch (error) {
        return errorResponse('detach-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },

    async requestPermissions(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parsePermissionActionRequest(raw.value)
      if (!parsed) return errorResponse('invalid-request', 'Expected kind: accessibility | screenRecording.', 400)
      try {
        return jsonResponse(await bridge.requestPermissions(parsed))
      } catch (error) {
        return errorResponse('permission-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },

    async options(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parseOptionsRequest(raw.value)
      if (!parsed) {
        return errorResponse(
          'invalid-request',
          'Expected valid autoFocusOnHover, previewEnabled, windowDragMode, or returnToPreviousPanel option.',
          400,
        )
      }
      try {
        return jsonResponse(await bridge.setOptions(parsed))
      } catch (error) {
        return errorResponse('options-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },

    async syncApps(request: Request): Promise<Response> {
      const raw = await readJsonBody(request)
      if (!raw.ok) return errorResponse('invalid-json', 'Request body must be valid JSON.', 400)
      const parsed = parseSyncAppsRequest(raw.value)
      if (!parsed) {
        return errorResponse('invalid-request', 'Expected configured apps array with valid bundleId entries.', 400)
      }
      try {
        return jsonResponse(await bridge.syncApps(parsed))
      } catch (error) {
        return errorResponse('sync-apps-failed', error instanceof Error ? error.message : String(error), 500)
      }
    },
  }
}

export function apply(ctx: Context, config?: HostConfig, deps: HostRouteDependencies = {}): void {
  if (config?.enabled === false) return

  const lifetime = new AbortController()
  const bridge = deps.bridge ?? new HelperBridge(deps.bridgeOptions)

  ctx.effect(() => () => {
    lifetime.abort()
    void bridge.dispose()
  }, 'dsh-macos-window-projection: bridge lifetime')

  const handlers = createRouteHandlers(bridge)
  const routes: readonly { path: string; method: ConnectionFetchMethod; handle: (req: Request) => Response | Promise<Response> }[] = [
    { path: '/api/window-projection.status', method: 'GET', handle: () => handlers.status() },
    { path: '/api/window-projection.events', method: 'GET', handle: (req) => handlers.events(req, lifetime.signal) },
    { path: '/api/window-projection.resolve-app', method: 'POST', handle: (req) => handlers.resolveApp(req) },
    { path: '/api/window-projection.connect', method: 'POST', handle: (req) => handlers.connect(req) },
    { path: '/api/window-projection.rect', method: 'POST', handle: (req) => handlers.rect(req) },
    { path: '/api/window-projection.focus', method: 'POST', handle: (req) => handlers.focus(req) },
    { path: '/api/window-projection.suspend', method: 'POST', handle: (req) => handlers.suspend(req) },
    { path: '/api/window-projection.detach', method: 'POST', handle: (req) => handlers.detach(req) },
    { path: '/api/window-projection.request-permissions', method: 'POST', handle: (req) => handlers.requestPermissions(req) },
    { path: '/api/window-projection.options', method: 'POST', handle: (req) => handlers.options(req) },
    { path: '/api/window-projection.sync-apps', method: 'POST', handle: (req) => handlers.syncApps(req) },
  ]

  for (const route of routes) {
    ctx.effect(
      () => ctx.connection.fetch.register({
        path: route.path,
        methods: [route.method],
        requestBody: 'buffered',
        fetch: async (request: Request): Promise<Response> => {
          if (!isLocalDesktopRequest(request)) {
            return errorResponse(
              'local-desktop-only',
              'Desktop window projection is restricted to the local macOS application.',
              403,
            )
          }
          return await route.handle(request)
        },
      }),
      `dsh-macos-window-projection: ${route.path}`,
    )
  }
}
