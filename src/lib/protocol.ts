/**
 * Shared domain types, coordinate math, security guards, app normalization,
 * and payload validators for the macOS external window projection bridge.
 */

/** Logical pixel rectangle measured in the Host Web viewport. */
export interface SlotRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Quartz/AX screen rectangle in primary-screen top-left logical points. */
export interface ScreenFrame {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Whether the Host spawned the target process or attached to an existing app. */
export type TargetOwnership = 'owned' | 'attached'

/** Live lifecycle state reported by the macOS projection helper. */
export type ProjectionState =
  | 'idle'
  | 'permissionRequired'
  | 'attaching'
  | 'liveAttached'
  | 'hostActive'
  | 'suspended'
  | 'detached'
  | 'error'

/** System permission flags required or optional for projection. */
export interface PermissionStatus {
  readonly accessibility: boolean
  readonly screenRecording: boolean
}

/** Capabilities probed on the bound target window via Accessibility API. */
export interface TargetCapability {
  readonly movable: boolean
  readonly resizable: boolean
}

/** Active bound window metadata. */
export interface BoundSessionInfo {
  readonly sessionId: string
  readonly bundleId: string
  readonly pid: number
  readonly cgWindowId: number
  readonly ownership: TargetOwnership
  readonly capability: TargetCapability
}

/** Lightweight preview image captured while DSH is in the foreground. */
export interface PreviewFrame {
  readonly sessionId: string
  readonly mime: 'image/jpeg'
  readonly width: number
  readonly height: number
  readonly dataUrl: string
}

/** How dragging or resizing the embedded macOS target window behaves. */
export type WindowDragMode = 'lock' | 'free' | 'moveHost'

export function isWindowDragMode(value: unknown): value is WindowDragMode {
  return value === 'lock' || value === 'free' || value === 'moveHost'
}

/** Runtime interaction options synchronized with the macOS projection helper. */
export interface ProjectionOptions {
  readonly autoFocusOnHover: boolean
  readonly previewEnabled: boolean
  readonly windowDragMode: WindowDragMode
  readonly returnToPreviousPanel: boolean
}

/** Partial runtime options patch accepted by `/api/window-projection.options`. */
export interface ProjectionOptionsPatch {
  readonly autoFocusOnHover?: boolean
  readonly previewEnabled?: boolean
  readonly windowDragMode?: WindowDragMode
  readonly returnToPreviousPanel?: boolean
}

/** Configured external application entry persisted by the Client UI. */
export interface ConfiguredApp {
  readonly id: string
  readonly query: string
  readonly displayName: string
  readonly bundleId: string
  readonly appPath: string
  readonly iconDataUrl?: string
}

/** Matched macOS `.app` bundle returned by Spotlight/bundle resolution. */
export interface ResolvedApp {
  readonly found: true
  readonly query: string
  readonly displayName: string
  readonly bundleName: string
  readonly bundleId: string
  readonly appPath: string
  readonly iconDataUrl?: string
}

export type ResolveAppResponse = ResolvedApp | { readonly found: false; readonly query: string }

/** Full status snapshot sent to the DSH Client UI. */
export interface ProjectionSnapshot {
  readonly supported: boolean
  readonly platform: string
  readonly state: ProjectionState
  readonly permissions: PermissionStatus
  readonly dshPid: number | null
  readonly dshWindowFound: boolean
  readonly session: BoundSessionInfo | null
  readonly managedSessionIds?: readonly string[]
  readonly activationRequest?: { readonly sessionId: string; readonly seq: number } | null
  readonly hostFocusRequest?: { readonly sessionId: string; readonly seq: number } | null
  readonly minSize: { readonly minWidth: number; readonly minHeight: number } | null
  readonly previewFrame: PreviewFrame | null
  readonly lastError: { readonly code: string; readonly message: string } | null
}

/** Connect request parsed from HTTP POST body. */
export interface ConnectRequest {
  readonly sessionId?: string
  readonly bundleId: string
  readonly appPath?: string
  readonly rect?: SlotRect
  readonly zoomFactor: number
  readonly viewportHeight?: number
  readonly initialPath?: string
  readonly autoFocus: boolean
  readonly autoFocusOnHover?: boolean
  readonly previewEnabled?: boolean
  readonly windowDragMode?: WindowDragMode
  readonly returnToPreviousPanel?: boolean
}

/** Rect update request parsed from HTTP POST body. */
export interface UpdateRectRequest {
  readonly sessionId?: string
  readonly rect: SlotRect
  readonly zoomFactor: number
  readonly viewportHeight?: number
  readonly force?: boolean
}

/** Focus request parsed from HTTP POST body. */
export interface FocusRequest {
  readonly sessionId?: string
  readonly force: boolean
}

/** Suspend or detach request parsed from HTTP POST body. */
export interface SessionActionRequest {
  readonly sessionId?: string
  readonly popOut?: boolean
}

/** Resolve-app request parsed from HTTP POST body. */
export interface ResolveAppRequest {
  readonly query: string
}

/** Permission request parsed from HTTP POST body. */
export interface PermissionActionRequest {
  readonly kind: 'accessibility' | 'screenRecording'
}

/** Single configured external app descriptor synchronized with the native helper. */
export interface SyncAppEntry {
  readonly sessionId: string
  readonly bundleId: string
  readonly appPath?: string
}

/** Configured external app roster and options push parsed from HTTP POST body. */
export interface SyncAppsRequest {
  readonly apps: readonly SyncAppEntry[]
  readonly autoFocusOnHover?: boolean
  readonly previewEnabled?: boolean
  readonly windowDragMode?: WindowDragMode
  readonly returnToPreviousPanel?: boolean
}

export const DEFAULT_TARGET_BUNDLE_ID = 'com.apple.finder'
export const DEFAULT_SESSION_ID = 'external-app:com.apple.finder'

export const DEFAULT_FINDER_APP: ConfiguredApp = {
  id: DEFAULT_TARGET_BUNDLE_ID,
  query: 'Finder',
  displayName: 'Finder',
  bundleId: DEFAULT_TARGET_BUNDLE_ID,
  appPath: '/System/Library/CoreServices/Finder.app',
}

/** Stable sidebar & main-slot key for one configured macOS bundle identifier. */
export function panelIdForBundleId(bundleId: string): string {
  return `external-app:${bundleId}`
}

/** Return whether a DSH main panel identifier belongs to an external projected app. */
export function isExternalAppPanelId(panelId: string | null | undefined): boolean {
  return typeof panelId === 'string' && panelId.startsWith('external-app:')
}

const LOOPBACK_HOSTS = new Set(['dsh.internal', 'localhost', '127.0.0.1', '[::1]'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function optionalNonEmptyString(value: unknown): string | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/** Normalize and deduplicate a persisted array of configured external apps. */
export function normalizeConfiguredApps(raw: unknown): ConfiguredApp[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: ConfiguredApp[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const bundleId = optionalNonEmptyString(item.bundleId)
    const displayName = optionalNonEmptyString(item.displayName)
    const appPath = optionalNonEmptyString(item.appPath)
    if (!bundleId || !displayName || !appPath) continue
    if (seen.has(bundleId)) continue
    seen.add(bundleId)

    const id = optionalNonEmptyString(item.id) ?? bundleId
    const query = optionalNonEmptyString(item.query) ?? displayName
    const iconDataUrl = typeof item.iconDataUrl === 'string' && item.iconDataUrl.startsWith('data:image/')
      ? item.iconDataUrl
      : undefined

    result.push({
      id,
      query,
      displayName,
      bundleId,
      appPath,
      ...(iconDataUrl !== undefined ? { iconDataUrl } : {}),
    })
  }
  return result
}

/**
 * Validate a logical DOM slot rectangle.
 * Rejects missing, non-finite, or degenerate (<= 1px) dimensions.
 */
export function parseSlotRect(raw: unknown): SlotRect | undefined {
  if (!isRecord(raw)) return undefined
  const x = finiteNumber(raw.x)
  const y = finiteNumber(raw.y)
  const width = finiteNumber(raw.width)
  const height = finiteNumber(raw.height)
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
  if (width <= 1 || height <= 1) return undefined
  return { x, y, width, height }
}

/** Validate a `/api/window-projection.connect` payload, defaulting target to Finder. */
export function parseConnectRequest(raw: unknown): ConnectRequest | undefined {
  if (raw === undefined || raw === null) {
    return {
      bundleId: DEFAULT_TARGET_BUNDLE_ID,
      zoomFactor: 1,
      autoFocus: true,
      autoFocusOnHover: true,
      previewEnabled: false,
      windowDragMode: 'lock',
      returnToPreviousPanel: false,
    }
  }
  if (!isRecord(raw)) return undefined

  const sessionId = optionalNonEmptyString(raw.sessionId)
  if (sessionId === null) return undefined

  let bundleId = DEFAULT_TARGET_BUNDLE_ID
  if (raw.bundleId !== undefined) {
    if (typeof raw.bundleId !== 'string' || raw.bundleId.trim() === '') return undefined
    bundleId = raw.bundleId.trim()
  }

  const appPath = optionalNonEmptyString(raw.appPath)
  if (appPath === null) return undefined

  let rect: SlotRect | undefined
  if (raw.rect !== undefined) {
    rect = parseSlotRect(raw.rect)
    if (rect === undefined) return undefined
  }

  let zoomFactor = 1
  if (raw.zoomFactor !== undefined) {
    const parsedZoom = finiteNumber(raw.zoomFactor)
    if (parsedZoom === undefined || parsedZoom < 0.25 || parsedZoom > 4) return undefined
    zoomFactor = parsedZoom
  }

  let viewportHeight: number | undefined
  if (raw.viewportHeight !== undefined) {
    const parsedHeight = finiteNumber(raw.viewportHeight)
    if (parsedHeight === undefined || parsedHeight < 50) return undefined
    viewportHeight = parsedHeight
  }

  let initialPath: string | undefined
  if (raw.initialPath !== undefined) {
    if (typeof raw.initialPath !== 'string') return undefined
    initialPath = raw.initialPath
  }

  let autoFocus = true
  if (raw.autoFocus !== undefined) {
    if (typeof raw.autoFocus !== 'boolean') return undefined
    autoFocus = raw.autoFocus
  }

  let autoFocusOnHover = true
  if (raw.autoFocusOnHover !== undefined) {
    if (typeof raw.autoFocusOnHover !== 'boolean') return undefined
    autoFocusOnHover = raw.autoFocusOnHover
  }

  let previewEnabled = false
  if (raw.previewEnabled !== undefined) {
    if (typeof raw.previewEnabled !== 'boolean') return undefined
    previewEnabled = raw.previewEnabled
  }

  let windowDragMode: WindowDragMode = 'lock'
  if (raw.windowDragMode !== undefined) {
    if (!isWindowDragMode(raw.windowDragMode)) return undefined
    windowDragMode = raw.windowDragMode
  }

  let returnToPreviousPanel = false
  if (raw.returnToPreviousPanel !== undefined) {
    if (typeof raw.returnToPreviousPanel !== 'boolean') return undefined
    returnToPreviousPanel = raw.returnToPreviousPanel
  }

  return {
    sessionId,
    bundleId,
    appPath,
    rect,
    zoomFactor,
    viewportHeight,
    initialPath,
    autoFocus,
    autoFocusOnHover,
    previewEnabled,
    windowDragMode,
    returnToPreviousPanel,
  }
}

/** Validate a `/api/window-projection.rect` payload. */
export function parseUpdateRectRequest(raw: unknown): UpdateRectRequest | undefined {
  if (!isRecord(raw)) return undefined
  const sessionId = optionalNonEmptyString(raw.sessionId)
  if (sessionId === null) return undefined

  const rect = parseSlotRect(raw.rect)
  if (rect === undefined) return undefined

  let zoomFactor = 1
  if (raw.zoomFactor !== undefined) {
    const parsedZoom = finiteNumber(raw.zoomFactor)
    if (parsedZoom === undefined || parsedZoom < 0.25 || parsedZoom > 4) return undefined
    zoomFactor = parsedZoom
  }

  let viewportHeight: number | undefined
  if (raw.viewportHeight !== undefined) {
    const parsedHeight = finiteNumber(raw.viewportHeight)
    if (parsedHeight === undefined || parsedHeight < 50) return undefined
    viewportHeight = parsedHeight
  }

  if (raw.force !== undefined && typeof raw.force !== 'boolean') return undefined

  return {
    sessionId,
    rect,
    zoomFactor,
    viewportHeight,
    ...(raw.force !== undefined ? { force: raw.force } : {}),
  }
}

/** Validate a `/api/window-projection.focus` payload. */
export function parseFocusRequest(raw: unknown): FocusRequest | undefined {
  if (raw === undefined || raw === null) return { force: true }
  if (!isRecord(raw)) return undefined
  const sessionId = optionalNonEmptyString(raw.sessionId)
  if (sessionId === null) return undefined
  if (raw.force !== undefined && typeof raw.force !== 'boolean') return undefined
  return { sessionId, force: raw.force ?? true }
}

/** Validate `/api/window-projection.suspend` and `/api/window-projection.detach` payloads. */
export function parseSessionActionRequest(raw: unknown): SessionActionRequest | undefined {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) return undefined
  const sessionId = optionalNonEmptyString(raw.sessionId)
  if (sessionId === null) return undefined
  if (raw.popOut !== undefined && typeof raw.popOut !== 'boolean') return undefined
  return { sessionId, popOut: raw.popOut }
}

/** Validate a `/api/window-projection.resolve-app` payload. */
export function parseResolveAppRequest(raw: unknown): ResolveAppRequest | undefined {
  if (!isRecord(raw)) return undefined
  const query = optionalNonEmptyString(raw.query)
  if (!query) return undefined
  return { query }
}

/** Validate a `/api/window-projection.request-permissions` payload. */
export function parsePermissionActionRequest(raw: unknown): PermissionActionRequest | undefined {
  if (!isRecord(raw)) return undefined
  if (raw.kind !== 'accessibility' && raw.kind !== 'screenRecording') return undefined
  return { kind: raw.kind }
}

function parseOptionsPatchFields(raw: Record<string, unknown>): ProjectionOptionsPatch | null {
  if (raw.autoFocusOnHover !== undefined && typeof raw.autoFocusOnHover !== 'boolean') return null
  if (raw.previewEnabled !== undefined && typeof raw.previewEnabled !== 'boolean') return null
  if (raw.windowDragMode !== undefined && !isWindowDragMode(raw.windowDragMode)) return null
  if (raw.returnToPreviousPanel !== undefined && typeof raw.returnToPreviousPanel !== 'boolean') return null
  return {
    ...(raw.autoFocusOnHover !== undefined ? { autoFocusOnHover: raw.autoFocusOnHover } : {}),
    ...(raw.previewEnabled !== undefined ? { previewEnabled: raw.previewEnabled } : {}),
    ...(raw.windowDragMode !== undefined ? { windowDragMode: raw.windowDragMode } : {}),
    ...(raw.returnToPreviousPanel !== undefined ? { returnToPreviousPanel: raw.returnToPreviousPanel } : {}),
  }
}

/** Validate a `/api/window-projection.options` payload. */
export function parseOptionsRequest(raw: unknown): ProjectionOptionsPatch | undefined {
  if (!isRecord(raw)) return undefined
  const patch = parseOptionsPatchFields(raw)
  if (patch === null || Object.keys(patch).length === 0) {
    return undefined
  }
  return patch
}

/** Validate a `/api/window-projection.sync-apps` payload. */
export function parseSyncAppsRequest(raw: unknown): SyncAppsRequest | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.apps)) return undefined
  const patch = parseOptionsPatchFields(raw)
  if (patch === null) return undefined

  const seen = new Set<string>()
  const apps: SyncAppEntry[] = []
  for (const item of raw.apps) {
    if (!isRecord(item)) return undefined
    const bundleId = optionalNonEmptyString(item.bundleId)
    if (!bundleId) return undefined
    const explicitSessionId = optionalNonEmptyString(item.sessionId)
    if (explicitSessionId === null) return undefined
    const appPath = optionalNonEmptyString(item.appPath)
    if (appPath === null) return undefined

    const sessionId = explicitSessionId ?? panelIdForBundleId(bundleId)
    if (seen.has(sessionId)) continue
    seen.add(sessionId)

    apps.push({
      sessionId,
      bundleId,
      ...(appPath !== undefined ? { appPath } : {}),
    })
  }

  return { apps, ...patch }
}

/**
 * Same-direction coordinate mapping under DSH's `hiddenInset` window style.
 * Both DSH's Quartz `AX` frame and DOM `getBoundingClientRect()` share primary-screen
 * top-left orientation with Y pointing down, including negative Y for upper monitors.
 */
export function computeTargetFrame(
  dshFrame: ScreenFrame,
  slotRect: SlotRect,
  zoomFactor = 1,
  viewportHeight?: number,
): ScreenFrame {
  const topOffset = viewportHeight !== undefined && viewportHeight > 50 && dshFrame.height > viewportHeight + 1
    ? dshFrame.height - viewportHeight
    : 0
  return {
    x: Math.round(dshFrame.x + slotRect.x * zoomFactor),
    y: Math.round(dshFrame.y + slotRect.y * zoomFactor + topOffset),
    width: Math.max(120, Math.round(slotRect.width * zoomFactor)),
    height: Math.max(120, Math.round(slotRect.height * zoomFactor)),
  }
}

/**
 * Restrict desktop window control requests to loopback / local desktop authorities.
 * Rejects remote/Tailnet Host headers and malformed authorities (`user@host`, paths).
 */
export function isLoopbackHostHeader(hostHeader: string | null | undefined): boolean {
  if (hostHeader === null || hostHeader === undefined) return false
  const trimmed = hostHeader.trim()
  if (trimmed === '' || /[\s/@\\]/.test(trimmed)) return false
  try {
    const parsed = new URL(`http://${trimmed}`)
    return parsed.username === '' && parsed.password === '' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

/** Validate an incoming WHATWG Request originates from local loopback / DSH Desktop. */
export function isLocalDesktopRequest(request: Request): boolean {
  const hostHeader = request.headers.get('host')
  if (hostHeader !== null) {
    return isLoopbackHostHeader(hostHeader)
  }
  try {
    const url = new URL(request.url)
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

/**
 * Safety invariant: only terminate instances launched and owned by the plugin;
 * never terminate pre-existing or single-instance commercial apps like Finder.
 */
export function shouldTerminateOnCleanup(ownership: TargetOwnership): boolean {
  return ownership === 'owned'
}
