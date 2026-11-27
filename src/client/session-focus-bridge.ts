/**
 * Version-pinned (`0.2.2-rc.5`) runtime bridge that temporarily suspends DSH's
 * active `mainView` session reference while an embedded external app holds live
 * native focus (`state === 'liveAttached'`), keeping the session retained in
 * memory so background turns still raise unread completion indicators and
 * returning to Conversation restores it immediately without reloading history.
 */

export const KEEP_ALIVE_SOURCE = 'windowProjectionKeepAlive'

export interface SessionReferenceLike {
  readonly sessionId: string
  release(): void
}

export interface SessionListSnapshotLike {
  readonly byId?: Readonly<Record<string, unknown>>
}

export interface SessionListLike {
  getSnapshot(): SessionListSnapshotLike
  subscribe(listener: () => void): () => void
}

export interface SessionsServiceLike {
  readonly list: SessionListLike
  retain(target: unknown, options: { readonly source: string }): SessionReferenceLike
  subagentAddress?(id: string): unknown
}

export interface WorkspaceListSnapshotLike {
  readonly archivedSessionIds?: readonly string[]
}

export interface WorkspaceListLike {
  getSnapshot(): WorkspaceListSnapshotLike
  subscribe(listener: () => void): () => void
}

export interface WorkspacesServiceLike {
  readonly list?: WorkspaceListLike
}

export interface UiWorkspaceServiceLike {
  mainReference?: SessionReferenceLike | undefined
  openSession(target: unknown): void
}

export interface SessionFocusContext {
  readonly get?: (name: string) => unknown
}

export interface SessionFocusBridge {
  suspendIfNeeded(): boolean
  restoreIfNeeded(options?: { readonly revealConversation?: boolean }): boolean
  getSuspendedSessionId(): string | null
  dispose(): void
}

interface SuspendedEntry {
  readonly sessionId: string
  readonly target: unknown
  readonly keepAliveRef: SessionReferenceLike
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isSessionReference(value: unknown): value is SessionReferenceLike {
  return isObjectRecord(value)
    && typeof value.sessionId === 'string'
    && value.sessionId !== ''
    && typeof value.release === 'function'
}

function isUiWorkspaceService(value: unknown): value is UiWorkspaceServiceLike {
  return isObjectRecord(value)
    && 'mainReference' in value
    && typeof value.openSession === 'function'
}

function isSessionsService(value: unknown): value is SessionsServiceLike {
  if (!isObjectRecord(value) || typeof value.retain !== 'function') return false
  const list = value.list
  return isObjectRecord(list)
    && typeof list.getSnapshot === 'function'
    && typeof list.subscribe === 'function'
}

function isWorkspacesService(value: unknown): value is WorkspacesServiceLike {
  if (!isObjectRecord(value)) return false
  const list = value.list
  return list === undefined || (
    isObjectRecord(list)
    && typeof list.getSnapshot === 'function'
    && typeof list.subscribe === 'function'
  )
}

function safeRelease(ref: SessionReferenceLike | null | undefined): void {
  if (ref === null || ref === undefined) return
  try {
    ref.release()
  } catch {
    // Ignore errors if SessionController is already tearing down.
  }
}

function isSessionArchived(workspaces: WorkspacesServiceLike | undefined, sessionId: string): boolean {
  try {
    const archived = workspaces?.list?.getSnapshot()?.archivedSessionIds
    return Array.isArray(archived) && archived.includes(sessionId)
  } catch {
    return false
  }
}

function hasAnyMainViewRetainer(sessions: SessionsServiceLike): boolean {
  try {
    const byId = sessions.list.getSnapshot()?.byId
    if (!isObjectRecord(byId)) return false
    for (const row of Object.values(byId)) {
      if (!isObjectRecord(row)) continue
      const retainedBy = row.retainedBy
      if (!isObjectRecord(retainedBy)) continue
      const count = retainedBy.mainView
      if (typeof count === 'number' && count > 0) return true
    }
    return false
  } catch {
    return false
  }
}

function isSessionAvailable(
  sessions: SessionsServiceLike,
  workspaces: WorkspacesServiceLike | undefined,
  sessionId: string,
): boolean {
  if (isSessionArchived(workspaces, sessionId)) return false
  try {
    const byId = sessions.list.getSnapshot()?.byId
    if (!isObjectRecord(byId)) return true
    if (Object.hasOwn(byId, sessionId)) return true
    if (typeof sessions.subagentAddress === 'function') {
      return sessions.subagentAddress(sessionId) !== undefined
    }
    return false
  } catch {
    return true
  }
}

export function createSessionFocusBridge(ctx: SessionFocusContext): SessionFocusBridge {
  let suspended: SuspendedEntry | null = null
  let stopSessionsWatch: (() => void) | null = null
  let stopWorkspacesWatch: (() => void) | null = null
  let disposed = false
  let warnedIncompatible = false

  const warnOnce = (message: string, detail?: unknown) => {
    if (warnedIncompatible) return
    warnedIncompatible = true
    if (detail !== undefined) {
      console.warn(message, detail)
    } else {
      console.warn(message)
    }
  }

  const readService = (name: string): unknown => {
    if (typeof ctx.get !== 'function') return undefined
    try {
      return ctx.get(name)
    } catch {
      return undefined
    }
  }

  const resolveServices = (): {
    readonly uiWorkspace: UiWorkspaceServiceLike
    readonly sessions: SessionsServiceLike
    readonly workspaces?: WorkspacesServiceLike
  } | null => {
    const rawUiWorkspace = readService('uiWorkspace')
    const rawSessions = readService('sessions')
    if (rawUiWorkspace === undefined || rawSessions === undefined) return null

    if (!isUiWorkspaceService(rawUiWorkspace) || !isSessionsService(rawSessions)) {
      warnOnce('[dsh-macos-window-projection] Unsupported DSH session service contract; skipping session focus suspension.')
      return null
    }

    const rawWorkspaces = readService('workspaces')
    const workspaces = isWorkspacesService(rawWorkspaces) ? rawWorkspaces : undefined
    return { uiWorkspace: rawUiWorkspace, sessions: rawSessions, workspaces }
  }

  const stopWatchers = () => {
    const offSessions = stopSessionsWatch
    const offWorkspaces = stopWorkspacesWatch
    stopSessionsWatch = null
    stopWorkspacesWatch = null
    try {
      offSessions?.()
    } catch {
      // Ignore cleanup errors on host teardown.
    }
    try {
      offWorkspaces?.()
    } catch {
      // Ignore cleanup errors on host teardown.
    }
  }

  const dropKeepAlive = () => {
    const entry = suspended
    suspended = null
    stopWatchers()
    if (entry !== null) {
      safeRelease(entry.keepAliveRef)
    }
  }

  const checkSuspendedValidity = () => {
    const entry = suspended
    if (entry === null) return
    const services = resolveServices()
    if (services === null) {
      dropKeepAlive()
      return
    }
    if (services.uiWorkspace.mainReference !== undefined || hasAnyMainViewRetainer(services.sessions)) {
      dropKeepAlive()
      return
    }
    if (!isSessionAvailable(services.sessions, services.workspaces, entry.sessionId)) {
      dropKeepAlive()
    }
  }

  const installWatchers = (
    sessions: SessionsServiceLike,
    workspaces: WorkspacesServiceLike | undefined,
  ) => {
    stopWatchers()
    try {
      stopSessionsWatch = sessions.list.subscribe(checkSuspendedValidity)
    } catch {
      stopSessionsWatch = null
    }
    try {
      stopWorkspacesWatch = workspaces?.list?.subscribe(checkSuspendedValidity) ?? null
    } catch {
      stopWorkspacesWatch = null
    }
  }

  const clearMainReference = (uiWorkspace: UiWorkspaceServiceLike): boolean => {
    try {
      uiWorkspace.mainReference = undefined
    } catch (error) {
      warnOnce('[dsh-macos-window-projection] Could not clear uiWorkspace.mainReference:', error)
      return false
    }
    if (uiWorkspace.mainReference !== undefined) {
      warnOnce('[dsh-macos-window-projection] uiWorkspace.mainReference remained set after clearing.')
      return false
    }
    return true
  }

  const resolveRetainTarget = (sessions: SessionsServiceLike, sessionId: string): unknown => {
    if (typeof sessions.subagentAddress !== 'function') return sessionId
    try {
      const addr = sessions.subagentAddress(sessionId)
      return addr !== undefined ? addr : sessionId
    } catch {
      return sessionId
    }
  }

  const assignMainReferenceQuietly = (
    uiWorkspace: UiWorkspaceServiceLike,
    sessions: SessionsServiceLike,
    target: unknown,
  ): boolean => {
    let restoredRef: SessionReferenceLike
    try {
      restoredRef = sessions.retain(target, { source: 'mainView' })
    } catch {
      return false
    }
    if (uiWorkspace.mainReference !== undefined) {
      safeRelease(restoredRef)
      return false
    }
    try {
      uiWorkspace.mainReference = restoredRef
      if (uiWorkspace.mainReference !== restoredRef) {
        safeRelease(restoredRef)
        return false
      }
      return true
    } catch (error) {
      safeRelease(restoredRef)
      warnOnce('[dsh-macos-window-projection] Could not restore uiWorkspace.mainReference:', error)
      return false
    }
  }

  return {
    suspendIfNeeded(): boolean {
      if (disposed) return false
      const services = resolveServices()
      if (services === null) {
        if (suspended !== null) dropKeepAlive()
        return false
      }
      const { uiWorkspace, sessions, workspaces } = services
      if (suspended !== null) {
        if (uiWorkspace.mainReference === undefined && isSessionAvailable(sessions, workspaces, suspended.sessionId)) {
          return false
        }
        dropKeepAlive()
      }

      const mainRef = uiWorkspace.mainReference
      if (!isSessionReference(mainRef)) return false
      if (!isSessionAvailable(sessions, workspaces, mainRef.sessionId)) return false

      const target = resolveRetainTarget(sessions, mainRef.sessionId)
      let keepAliveRef: SessionReferenceLike
      try {
        keepAliveRef = sessions.retain(target, { source: KEEP_ALIVE_SOURCE })
      } catch {
        return false
      }

      if (!clearMainReference(uiWorkspace)) {
        safeRelease(keepAliveRef)
        return false
      }

      suspended = { sessionId: mainRef.sessionId, target, keepAliveRef }
      installWatchers(sessions, workspaces)
      safeRelease(mainRef)
      return true
    },

    restoreIfNeeded(options = {}): boolean {
      const entry = suspended
      if (entry === null) return false
      suspended = null
      stopWatchers()

      const services = resolveServices()
      if (services === null) {
        safeRelease(entry.keepAliveRef)
        return false
      }
      const { uiWorkspace, sessions, workspaces } = services

      try {
        if (uiWorkspace.mainReference !== undefined || hasAnyMainViewRetainer(sessions)) return false
        if (!isSessionAvailable(sessions, workspaces, entry.sessionId)) return false

        if (options.revealConversation === false) {
          return assignMainReferenceQuietly(uiWorkspace, sessions, entry.target)
        }
        uiWorkspace.openSession(entry.target)
        return true
      } catch (error) {
        warnOnce('[dsh-macos-window-projection] Could not restore DSH session focus:', error)
        return false
      } finally {
        safeRelease(entry.keepAliveRef)
      }
    },

    getSuspendedSessionId(): string | null {
      return suspended?.sessionId ?? null
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      dropKeepAlive()
    },
  }
}
