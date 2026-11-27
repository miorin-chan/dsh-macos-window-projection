/**
 * Host-side manager for the macOS Swift projection helper process.
 *
 * Keeps the stdio JSON-RPC connection lazy, routes helper events to SSE
 * subscribers, and deterministically detaches and shuts down on dispose.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_SESSION_ID,
  DEFAULT_TARGET_BUNDLE_ID,
  panelIdForBundleId,
  shouldTerminateOnCleanup,
  type BoundSessionInfo,
  type ConnectRequest,
  type FocusRequest,
  type PermissionActionRequest,
  type PermissionStatus,
  type PreviewFrame,
  type ProjectionOptionsPatch,
  type ProjectionSnapshot,
  type ProjectionState,
  type ResolveAppResponse,
  type SessionActionRequest,
  type SyncAppsRequest,
  type UpdateRectRequest,
  type WindowDragMode,
} from './protocol.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = existsSync(resolve(HERE, '../package.json'))
  ? resolve(HERE, '..')
  : resolve(HERE, '../..')
export const DEFAULT_HELPER_PATH = resolve(PLUGIN_ROOT, 'native/bin/dsh-macos-window-projection-helper')

export interface HelperBridgeOptions {
  readonly helperPath?: string
  readonly platform?: NodeJS.Platform
  readonly dshPid?: number
  readonly spawnImpl?: typeof spawn
  readonly helperExists?: (path: string) => boolean
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function initialSnapshot(platform: NodeJS.Platform, dshPid: number | null): ProjectionSnapshot {
  return {
    supported: platform === 'darwin',
    platform,
    state: 'idle',
    permissions: { accessibility: false, screenRecording: false },
    dshPid,
    dshWindowFound: false,
    session: null,
    managedSessionIds: [],
    activationRequest: null,
    hostFocusRequest: null,
    minSize: null,
    previewFrame: null,
    lastError: null,
  }
}

/**
 * Manages the lifecycle and RPC state of the native macOS projection helper.
 */
export class HelperBridge {
  private readonly helperPath: string
  private readonly platform: NodeJS.Platform
  private readonly dshPid: number | null
  private readonly spawnImpl: typeof spawn
  private readonly helperExists: (path: string) => boolean

  private child: ChildProcessWithoutNullStreams | null = null
  private stdoutBuffer = ''
  private nextId = 1
  private readonly pending = new Map<number, PendingRpc>()
  private readonly listeners = new Set<(snapshot: ProjectionSnapshot) => void>()
  private disposed = false
  private autoFocusOnHover = true
  private previewEnabled = false
  private windowDragMode: WindowDragMode = 'lock'
  private returnToPreviousPanel = false
  private activationSeq = 0
  private hostFocusSeq = 0
  private snapshot: ProjectionSnapshot

  constructor(options: HelperBridgeOptions = {}) {
    this.helperPath = options.helperPath ?? DEFAULT_HELPER_PATH
    this.platform = options.platform ?? process.platform
    this.dshPid = options.dshPid ?? (typeof process.ppid === 'number' && process.ppid > 1 ? process.ppid : null)
    this.spawnImpl = options.spawnImpl ?? spawn
    this.helperExists = options.helperExists ?? existsSync
    this.snapshot = initialSnapshot(this.platform, this.dshPid)
  }

  /** Return the latest snapshot without spawning if unsupported. */
  currentSnapshot(): ProjectionSnapshot {
    return this.snapshot
  }

  /** Subscribe to snapshot updates. */
  subscribe(listener: (snapshot: ProjectionSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Query live permission and window status, spawning the helper on macOS. */
  async status(): Promise<ProjectionSnapshot> {
    if (this.platform !== 'darwin') {
      return this.snapshot
    }
    const result = await this.request('status', {})
    this.applyStatusPayload(result)
    return this.snapshot
  }

  /** Resolve a Spotlight app name or bundle ID into a macOS `.app` entry. */
  async resolveApp(query: string): Promise<ResolveAppResponse> {
    this.assertSupported()
    const result = await this.request('resolveApp', { query }, 6000)
    if (!isRecord(result) || result.found !== true) {
      return { found: false, query }
    }
    const displayName = typeof result.displayName === 'string' ? result.displayName : query
    const bundleName = typeof result.bundleName === 'string' ? result.bundleName : displayName
    const bundleId = typeof result.bundleId === 'string' ? result.bundleId : ''
    const appPath = typeof result.appPath === 'string' ? result.appPath : ''
    const iconDataUrl = typeof result.iconDataUrl === 'string' ? result.iconDataUrl : undefined
    if (bundleId === '' || appPath === '') {
      return { found: false, query }
    }
    return {
      found: true,
      query,
      displayName,
      bundleName,
      bundleId,
      appPath,
      ...(iconDataUrl !== undefined ? { iconDataUrl } : {}),
    }
  }

  /** Attach or launch the requested external application. */
  async connect(input: ConnectRequest): Promise<ProjectionSnapshot> {
    this.assertSupported()
    if (typeof input.autoFocusOnHover === 'boolean') {
      this.autoFocusOnHover = input.autoFocusOnHover
    }
    if (typeof input.previewEnabled === 'boolean') {
      this.previewEnabled = input.previewEnabled
    }
    if (input.windowDragMode !== undefined) {
      this.windowDragMode = input.windowDragMode
    }
    if (typeof input.returnToPreviousPanel === 'boolean') {
      this.returnToPreviousPanel = input.returnToPreviousPanel
    }
    const bundleId = input.bundleId || DEFAULT_TARGET_BUNDLE_ID
    const sessionId = input.sessionId ?? panelIdForBundleId(bundleId)
    const result = await this.request('attach', {
      sessionId,
      dshPid: this.dshPid,
      bundleId,
      appPath: input.appPath,
      rect: input.rect,
      zoomFactor: input.zoomFactor,
      viewportHeight: input.viewportHeight,
      initialPath: input.initialPath,
      autoFocus: input.autoFocus,
      autoFocusOnHover: this.autoFocusOnHover,
      previewEnabled: this.previewEnabled,
      windowDragMode: this.windowDragMode,
      returnToPreviousPanel: this.returnToPreviousPanel,
    }, 10000)
    this.snapshot = { ...this.snapshot, hostFocusRequest: null }
    this.applyStatusPayload(result)
    return this.snapshot
  }

  /** Synchronize runtime interaction options such as hover-to-focus, preview, drag mode, and panel return with the helper. */
  async setOptions(input: ProjectionOptionsPatch): Promise<{ ok: true }> {
    if (typeof input.autoFocusOnHover === 'boolean') {
      this.autoFocusOnHover = input.autoFocusOnHover
    }
    if (typeof input.previewEnabled === 'boolean') {
      this.previewEnabled = input.previewEnabled
    }
    if (input.windowDragMode !== undefined) {
      this.windowDragMode = input.windowDragMode
    }
    if (typeof input.returnToPreviousPanel === 'boolean') {
      this.returnToPreviousPanel = input.returnToPreviousPanel
    }
    if (!this.previewEnabled && this.snapshot.previewFrame !== null) {
      this.snapshot = { ...this.snapshot, previewFrame: null }
      this.publish()
    }
    if (this.platform !== 'darwin' || this.child === null) {
      return { ok: true }
    }
    await this.request('setOptions', {
      autoFocusOnHover: this.autoFocusOnHover,
      previewEnabled: this.previewEnabled,
      windowDragMode: this.windowDragMode,
      returnToPreviousPanel: this.returnToPreviousPanel,
    })
    return { ok: true }
  }

  /** Push the configured external app list and adopt any already-open windows passively. */
  async syncApps(input: SyncAppsRequest): Promise<ProjectionSnapshot> {
    if (typeof input.autoFocusOnHover === 'boolean') {
      this.autoFocusOnHover = input.autoFocusOnHover
    }
    if (typeof input.previewEnabled === 'boolean') {
      this.previewEnabled = input.previewEnabled
    }
    if (input.windowDragMode !== undefined) {
      this.windowDragMode = input.windowDragMode
    }
    if (typeof input.returnToPreviousPanel === 'boolean') {
      this.returnToPreviousPanel = input.returnToPreviousPanel
    }
    if (!this.previewEnabled && this.snapshot.previewFrame !== null) {
      this.snapshot = { ...this.snapshot, previewFrame: null }
      this.publish()
    }
    if (this.platform !== 'darwin') {
      return this.snapshot
    }
    const result = await this.request('syncApps', {
      dshPid: this.dshPid,
      apps: input.apps,
      autoFocusOnHover: this.autoFocusOnHover,
      previewEnabled: this.previewEnabled,
      windowDragMode: this.windowDragMode,
      returnToPreviousPanel: this.returnToPreviousPanel,
    }, 8000)
    this.applyStatusPayload(result)
    return this.snapshot
  }

  /** Update the DOM placeholder viewport rect for the active bound window. */
  async updateRect(input: UpdateRectRequest): Promise<{ ok: true }> {
    this.assertSupported()
    await this.request('updateRect', {
      sessionId: input.sessionId,
      rect: input.rect,
      zoomFactor: input.zoomFactor,
      viewportHeight: input.viewportHeight,
      ...(input.force !== undefined ? { force: input.force } : {}),
    })
    return { ok: true }
  }

  /** Focus and raise the bound external application window. */
  async focus(input: FocusRequest): Promise<ProjectionSnapshot> {
    this.assertSupported()
    const result = await this.request('focus', {
      sessionId: input.sessionId,
      force: input.force,
    })
    this.applyStatusPayload(result)
    return this.snapshot
  }

  /** Suspend tracking when the DSH panel unmounts, hides, or enters native fullscreen. */
  async suspend(input: SessionActionRequest = {}): Promise<ProjectionSnapshot> {
    if (this.platform !== 'darwin' || this.child === null) {
      return this.snapshot
    }
    const result = await this.request('suspend', {
      sessionId: input.sessionId,
    })
    this.applyStatusPayload(result)
    return this.snapshot
  }

  /** Detach the bound window without ever terminating attached commercial apps. */
  async detach(input: boolean | SessionActionRequest = false): Promise<ProjectionSnapshot> {
    const normalized: SessionActionRequest = typeof input === 'boolean' ? { popOut: input } : input
    const popOut = normalized.popOut === true
    if (this.platform !== 'darwin' || this.child === null) {
      const nextIds = normalized.sessionId !== undefined
        ? (this.snapshot.managedSessionIds ?? []).filter((id) => id !== normalized.sessionId)
        : []
      this.snapshot = {
        ...this.snapshot,
        state: 'idle',
        session: null,
        managedSessionIds: nextIds,
        hostFocusRequest: null,
        minSize: null,
        previewFrame: null,
      }
      this.publish()
      return this.snapshot
    }
    const currentOwnership = this.snapshot.session?.ownership ?? 'attached'
    const result = await this.request('detach', {
      sessionId: normalized.sessionId,
      popOut,
      terminateOwned: !popOut && shouldTerminateOnCleanup(currentOwnership),
    })
    this.applyStatusPayload(result)
    if (this.snapshot.session === null) {
      this.snapshot = { ...this.snapshot, hostFocusRequest: null, minSize: null, previewFrame: null }
      this.publish()
    }
    return this.snapshot
  }

  /** Prompt or open macOS System Settings for Accessibility or Screen Recording. */
  async requestPermissions(input: PermissionActionRequest): Promise<ProjectionSnapshot> {
    this.assertSupported()
    const result = await this.request('requestPermissions', { kind: input.kind })
    this.applyStatusPayload(result)
    return this.snapshot
  }

  /** Clean up helper child process and pending requests on plugin unload/HMR. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true

    if (this.child !== null) {
      const child = this.child
      try {
        await Promise.race([
          this.detach({ popOut: false }),
          new Promise((resolve) => setTimeout(resolve, 400)),
        ])
      } catch {
        // Best effort detach before terminating helper process.
      }
      this.rejectAllPending(new Error('Window projection bridge disposed.'))
      this.child = null
      try {
        child.kill('SIGTERM')
      } catch {
        // Child may already have exited.
      }
    }
    this.listeners.clear()
  }

  private assertSupported(): void {
    if (this.disposed) throw new Error('Window projection bridge has been disposed.')
    if (this.platform !== 'darwin') {
      throw new Error('Window projection is only available on macOS.')
    }
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child !== null && !this.child.killed && this.child.exitCode === null) {
      return this.child
    }
    if (!this.helperExists(this.helperPath)) {
      throw new Error(`macOS window helper binary missing at ${this.helperPath}. Run \`npm run build:native\`.`)
    }

    const child = this.spawnImpl(this.helperPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    this.stdoutBuffer = ''

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      this.handleStdoutChunk(chunk)
    })

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      const message = chunk.trim()
      if (message !== '') {
        this.snapshot = {
          ...this.snapshot,
          lastError: { code: 'helper-stderr', message },
        }
        this.publish()
      }
    })

    child.on('exit', () => {
      if (this.child === child) this.child = null
      this.rejectAllPending(new Error('macOS window helper exited unexpectedly.'))
      if (!this.disposed && this.snapshot.state !== 'idle' && this.snapshot.state !== 'detached') {
        this.snapshot = {
          ...this.snapshot,
          state: 'detached',
          session: null,
          managedSessionIds: [],
        }
        this.publish()
      }
    })

    return child
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = 8000): Promise<unknown> {
    const child = this.ensureChild()
    const id = this.nextId++
    const line = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'

    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectPromise(new Error(`Helper RPC '${method}' timed out.`))
      }, timeoutMs)

      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer })
      try {
        child.stdin.write(line)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        rejectPromise(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk
    let idx = this.stdoutBuffer.indexOf('\n')
    while (idx >= 0) {
      const line = this.stdoutBuffer.slice(0, idx).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1)
      if (line !== '') this.handleMessageLine(line)
      idx = this.stdoutBuffer.indexOf('\n')
    }
  }

  private handleMessageLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    if (!isRecord(parsed)) return

    if (typeof parsed.id === 'number') {
      const entry = this.pending.get(parsed.id)
      if (!entry) return
      this.pending.delete(parsed.id)
      clearTimeout(entry.timer)

      if (isRecord(parsed.error)) {
        const message = typeof parsed.error.message === 'string' ? parsed.error.message : 'Helper RPC failed.'
        entry.reject(new Error(message))
      } else {
        entry.resolve(parsed.result)
      }
      return
    }

    if (typeof parsed.method === 'string') {
      this.handleHelperEvent(parsed.method, isRecord(parsed.params) ? parsed.params : {})
    }
  }

  private handleHelperEvent(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'stateChanged':
        this.applyStatusPayload(params)
        break
      case 'permissionStatus':
        this.snapshot = {
          ...this.snapshot,
          permissions: parsePermissions(params, this.snapshot.permissions),
        }
        this.publish()
        break
      case 'minSizeChanged': {
        const minWidth = typeof params.minWidth === 'number' ? params.minWidth : undefined
        const minHeight = typeof params.minHeight === 'number' ? params.minHeight : undefined
        if (minWidth !== undefined && minHeight !== undefined) {
          this.snapshot = { ...this.snapshot, minSize: { minWidth, minHeight } }
          this.publish()
        }
        break
      }
      case 'previewFrame': {
        const dataUrl = typeof params.dataUrl === 'string' ? params.dataUrl : undefined
        const width = typeof params.width === 'number' ? params.width : 0
        const height = typeof params.height === 'number' ? params.height : 0
        const sessionId = typeof params.sessionId === 'string' ? params.sessionId : DEFAULT_SESSION_ID
        if (dataUrl !== undefined && dataUrl.startsWith('data:image/jpeg;base64,')) {
          const previewFrame: PreviewFrame = { sessionId, mime: 'image/jpeg', width, height, dataUrl }
          this.snapshot = { ...this.snapshot, previewFrame }
          this.publish()
        }
        break
      }
      case 'activateSession': {
        const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
        if (sessionId !== '') {
          this.activationSeq += 1
          this.snapshot = {
            ...this.snapshot,
            activationRequest: { sessionId, seq: this.activationSeq },
          }
          this.publish()
        }
        break
      }
      case 'hostFocused': {
        const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
        if (sessionId !== '') {
          this.hostFocusSeq += 1
          this.snapshot = {
            ...this.snapshot,
            hostFocusRequest: { sessionId, seq: this.hostFocusSeq },
          }
          this.publish()
        }
        break
      }
      case 'targetClosed': {
        const closedId = typeof params.sessionId === 'string' ? params.sessionId : ''
        const nextIds = Array.isArray(params.managedSessionIds)
          ? params.managedSessionIds.filter((item): item is string => typeof item === 'string' && item !== '')
          : (this.snapshot.managedSessionIds ?? []).filter((id) => id !== closedId)
        this.snapshot = {
          ...this.snapshot,
          state: 'detached',
          session: null,
          previewFrame: null,
          managedSessionIds: nextIds,
        }
        this.publish()
        break
      }
      case 'error': {
        const code = typeof params.code === 'string' ? params.code : 'helper-error'
        const message = typeof params.message === 'string' ? params.message : 'Unknown native helper error.'
        this.snapshot = {
          ...this.snapshot,
          lastError: { code, message },
        }
        this.publish()
        break
      }
    }
  }

  private applyStatusPayload(raw: unknown): void {
    if (!isRecord(raw)) return
    const nextState = typeof raw.state === 'string' ? (raw.state as ProjectionState) : this.snapshot.state
    const permissions = isRecord(raw.permissions)
      ? parsePermissions(raw.permissions, this.snapshot.permissions)
      : this.snapshot.permissions
    const dshPid = typeof raw.dshPid === 'number' ? raw.dshPid : this.snapshot.dshPid
    const dshWindowFound = typeof raw.dshWindowFound === 'boolean' ? raw.dshWindowFound : this.snapshot.dshWindowFound
    const session = isRecord(raw.session) ? parseSession(raw.session) : raw.session === null ? null : this.snapshot.session
    const managedSessionIds = Array.isArray(raw.managedSessionIds)
      ? raw.managedSessionIds.filter((item): item is string => typeof item === 'string' && item !== '')
      : (this.snapshot.managedSessionIds ?? [])
    const sessionChanged = session?.sessionId !== this.snapshot.session?.sessionId

    this.snapshot = {
      ...this.snapshot,
      state: nextState,
      permissions,
      dshPid,
      dshWindowFound,
      session,
      managedSessionIds,
      ...(sessionChanged ? { hostFocusRequest: null, minSize: null, previewFrame: null } : {}),
      ...(nextState === 'liveAttached' ? { hostFocusRequest: null, previewFrame: null, lastError: null } : {}),
    }
    this.publish()
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      entry.reject(error)
      this.pending.delete(id)
    }
  }

  private publish(): void {
    for (const listener of this.listeners) {
      listener(this.snapshot)
    }
  }
}

function parsePermissions(raw: Record<string, unknown>, fallback: PermissionStatus): PermissionStatus {
  return {
    accessibility: typeof raw.accessibility === 'boolean' ? raw.accessibility : fallback.accessibility,
    screenRecording: typeof raw.screenRecording === 'boolean' ? raw.screenRecording : fallback.screenRecording,
  }
}

function parseSession(raw: Record<string, unknown>): BoundSessionInfo | null {
  if (typeof raw.pid !== 'number' || typeof raw.bundleId !== 'string') return null
  const cap = isRecord(raw.capability) ? raw.capability : {}
  return {
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : DEFAULT_SESSION_ID,
    bundleId: raw.bundleId,
    pid: raw.pid,
    cgWindowId: typeof raw.cgWindowId === 'number' ? raw.cgWindowId : 0,
    ownership: raw.ownership === 'owned' ? 'owned' : 'attached',
    capability: {
      movable: typeof cap.movable === 'boolean' ? cap.movable : true,
      resizable: typeof cap.resizable === 'boolean' ? cap.resizable : true,
    },
  }
}
