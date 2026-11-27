/**
 * Shared client runtime store bridging the active projection panel (`main`),
 * sidebar launcher status badges (`sidebar.panellist`), and the sidebar More
 * menu actions (`sidebar.panellist.actions`).
 */

import type { ProjectionSnapshot } from '../lib/protocol.js'
import type { WindowProjectionApi } from './api.js'

export type PanelStatusTone = 'live' | 'active' | 'warn' | 'error' | 'attaching' | 'recognized' | null

export interface ActivePanelActions {
  readonly sessionId: string
  readonly appName: string
  readonly realign: () => Promise<void>
  readonly popOut: () => Promise<void>
}

export interface ProjectionRuntimeStore {
  getSnapshot(): ProjectionSnapshot | null
  getActiveActions(): ActivePanelActions | null
  subscribe(listener: () => void): () => void
  publish(next: ProjectionSnapshot): void
  registerActiveActions(actions: ActivePanelActions): () => void
  ensureSubscribed(api: WindowProjectionApi): void
  dispose(): void
}

/** Resolve the sidebar status indicator tone for one external app panel entry. */
export function statusToneForPanel(
  snapshot: ProjectionSnapshot | null,
  sessionId: string,
  active: boolean,
): PanelStatusTone {
  if (snapshot === null || !snapshot.supported) return null
  const recognized = canReleasePanel(snapshot, sessionId)
  if (!active) return recognized ? 'recognized' : null
  if (snapshot.session !== null && snapshot.session.sessionId !== sessionId) {
    return recognized ? 'recognized' : null
  }

  switch (snapshot.state) {
    case 'liveAttached':
      return 'live'
    case 'hostActive':
      return 'active'
    case 'attaching':
      return 'attaching'
    case 'permissionRequired':
    case 'suspended':
      return 'warn'
    case 'error':
      return 'error'
    default:
      return recognized ? 'recognized' : null
  }
}

/** Return true while the external app session holds an active or paused window association. */
export function canReleasePanel(
  snapshot: ProjectionSnapshot | null,
  sessionId: string,
): boolean {
  if (snapshot === null || !snapshot.supported) return false
  if (Array.isArray(snapshot.managedSessionIds)) {
    return snapshot.managedSessionIds.includes(sessionId)
  }
  if (snapshot.session === null || snapshot.session.sessionId !== sessionId) return false
  return snapshot.state === 'attaching'
    || snapshot.state === 'liveAttached'
    || snapshot.state === 'hostActive'
    || snapshot.state === 'suspended'
}

export function createProjectionRuntimeStore(): ProjectionRuntimeStore {
  let snapshot: ProjectionSnapshot | null = null
  let activeActions: ActivePanelActions | null = null
  let stopStream: (() => void) | null = null
  let subscribedApi: WindowProjectionApi | null = null
  let disposed = false
  const listeners = new Set<() => void>()

  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }

  return {
    getSnapshot() {
      return snapshot
    },
    getActiveActions() {
      return activeActions
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    publish(next) {
      if (disposed || snapshot === next) return
      snapshot = next
      notify()
    },
    registerActiveActions(actions) {
      if (disposed) return () => {}
      activeActions = actions
      notify()
      return () => {
        if (activeActions === actions) {
          activeActions = null
          notify()
        }
      }
    },
    ensureSubscribed(api) {
      if (disposed) return
      if (stopStream !== null) {
        if (subscribedApi === api) return
        stopStream()
        stopStream = null
      }
      subscribedApi = api
      if (typeof api.subscribe === 'function') {
        stopStream = api.subscribe((next) => {
          if (disposed) return
          snapshot = next
          notify()
        })
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (stopStream !== null) {
        stopStream()
        stopStream = null
      }
      subscribedApi = null
      activeActions = null
      listeners.clear()
    },
  }
}
