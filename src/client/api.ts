/**
 * Browser HTTP/SSE client for `/api/window-projection.*` Host routes.
 */

import { fetchBridge, subscribeSse } from '@miorin/dsh-http-bridge/client'
import type {
  ConnectRequest,
  FocusRequest,
  PermissionActionRequest,
  ProjectionOptionsPatch,
  ProjectionSnapshot,
  ResolveAppResponse,
  SlotRect,
  SyncAppsRequest,
} from '../lib/protocol.js'

export interface WindowProjectionApi {
  status(signal?: AbortSignal): Promise<ProjectionSnapshot>
  resolveApp(query: string, signal?: AbortSignal): Promise<ResolveAppResponse>
  connect(input: Partial<ConnectRequest>, signal?: AbortSignal): Promise<ProjectionSnapshot>
  updateRect(
    rect: SlotRect,
    zoomFactor: number,
    viewportHeight: number,
    sessionId?: string,
    force?: boolean,
  ): Promise<{ ok: true }>
  focus(input?: Partial<FocusRequest>): Promise<ProjectionSnapshot>
  suspend(options?: { keepalive?: boolean; sessionId?: string }): Promise<ProjectionSnapshot>
  detach(options?: boolean | { popOut?: boolean; sessionId?: string }): Promise<ProjectionSnapshot>
  requestPermissions(kind: PermissionActionRequest['kind']): Promise<ProjectionSnapshot>
  setOptions(options: ProjectionOptionsPatch): Promise<{ ok: true }>
  syncApps?(input: SyncAppsRequest): Promise<ProjectionSnapshot>
  subscribe(onSnapshot: (snapshot: ProjectionSnapshot) => void): () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export class ProjectionApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = 'ProjectionApiError'
    this.code = code
    this.status = status
  }
}

export function createWindowProjectionApi(base = ''): WindowProjectionApi {
  async function decode<T>(response: Response): Promise<T> {
    let parsed: unknown = null
    try {
      parsed = await response.json()
    } catch {
      throw new ProjectionApiError('invalid-response', `Request failed (${response.status}).`, response.status)
    }
    if (!response.ok) {
      const err = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined
      const code = err && typeof err.code === 'string' ? err.code : 'request-failed'
      const message = err && typeof err.message === 'string' ? err.message : `Request failed (${response.status}).`
      throw new ProjectionApiError(code, message, response.status)
    }
    return parsed as T
  }

  async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await fetchBridge(`${base}${path}`, {
      method: 'GET',
      signal,
    })
    return decode<T>(response)
  }

  async function post<T>(path: string, body: Record<string, unknown>, options?: { keepalive?: boolean; signal?: AbortSignal }): Promise<T> {
    const response = await fetchBridge(`${base}${path}`, {
      method: 'POST',
      keepalive: options?.keepalive,
      signal: options?.signal,
      json: body,
    })
    return decode<T>(response)
  }

  return {
    status(signal) {
      return get('/api/window-projection.status', signal)
    },
    resolveApp(query, signal) {
      return post('/api/window-projection.resolve-app', { query }, { signal })
    },
    connect(input, signal) {
      return post('/api/window-projection.connect', input, { signal })
    },
    updateRect(rect, zoomFactor, viewportHeight, sessionId, force) {
      return post('/api/window-projection.rect', {
        sessionId,
        rect,
        zoomFactor,
        viewportHeight,
        ...(force === true ? { force: true } : {}),
      })
    },
    focus(input) {
      return post('/api/window-projection.focus', { sessionId: input?.sessionId, force: input?.force ?? true })
    },
    suspend(options) {
      return post('/api/window-projection.suspend', { sessionId: options?.sessionId }, { keepalive: options?.keepalive })
    },
    detach(options = false) {
      const body = typeof options === 'boolean'
        ? { popOut: options }
        : { popOut: options.popOut ?? false, sessionId: options.sessionId }
      return post('/api/window-projection.detach', body)
    },
    requestPermissions(kind) {
      return post('/api/window-projection.request-permissions', { kind })
    },
    setOptions(options) {
      return post('/api/window-projection.options', { ...options })
    },
    syncApps(input) {
      return post('/api/window-projection.sync-apps', { ...input })
    },
    subscribe(onSnapshot) {
      const subscription = subscribeSse(`${base}/api/window-projection.events`, {
        onEvent(event) {
          if (event.event !== 'ready' && event.event !== 'snapshot') return
          try {
            const snapshot = JSON.parse(event.data) as ProjectionSnapshot
            if (isRecord(snapshot)) onSnapshot(snapshot)
          } catch {
            // Ignore malformed SSE packets.
          }
        },
      })
      return () => {
        subscription.close()
      }
    },
  }
}
