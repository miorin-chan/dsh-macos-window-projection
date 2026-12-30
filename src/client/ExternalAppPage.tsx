/**
 * Main-column panel hosting the projected external macOS application window.
 *
 * Uses the entire main canvas without a redundant top toolbar (yielding top
 * clearance automatically when DSH's left sidebar collapses behind traffic
 * lights), syncs status to the sidebar launcher icon via `runtimeStore`, and
 * exposes Realign / Pop out actions to DSH's sidebar More menu.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import {
  panelIdForBundleId,
  type ConfiguredApp,
  type ProjectionSnapshot,
  type SlotRect,
} from '../lib/protocol.js'
import { createWindowProjectionApi, ProjectionApiError, type WindowProjectionApi } from './api.js'
import type { ExternalAppLocaleKey } from './locales.js'
import { isDarwinDesktop } from './platform.js'
import type { PreferencesStore } from './preferences.js'
import type { ProjectionRuntimeStore } from './runtime-store.js'

const STYLES = `
.dsh-wp-page {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
}

.dsh-wp-leading-guard {
  flex: none;
  height: clamp(0px, calc(var(--dsh-frame-leading-clearance, 0px) * 999), var(--dsh-frame-top-clearance, 48px));
  background: var(--dsw-alias-bg-base);
  -webkit-app-region: drag;
}

.dsh-wp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.dsh-wp-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.dsh-wp-btn-primary {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}

@media (hover: hover) {
  .dsh-wp-btn:not(:disabled):hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.dsh-wp-btn:not(:disabled):active {
  background: var(--dsw-alias-interactive-bg-active);
}

.dsh-wp-btn:focus-visible,
.dsh-wp-viewport[role='button']:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}

.dsh-wp-viewport {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
}

.dsh-wp-viewport[data-clickable='true'] {
  cursor: pointer;
}

.dsh-wp-preview {
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: top left;
  user-select: none;
  pointer-events: none;
}

.dsh-wp-pill {
  position: absolute;
  top: 12px;
  right: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  corner-shape: round;
  border: 0.5px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  pointer-events: none;
}

.dsh-wp-minsize-pill {
  position: absolute;
  bottom: 12px;
  right: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  corner-shape: round;
  border: 0.5px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  pointer-events: none;
}

.dsh-wp-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  max-width: 440px;
  padding: 24px;
}

.dsh-wp-card-title {
  margin: 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dsh-wp-card-desc {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.dsh-wp-card-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 6px;
}

.dsh-wp-subtle-note {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
`

export type ExternalAppPageProps = PropsRuntime<'main'> & PropsLocale<'dsh-macos-window-projection'> & {
  readonly app: ConfiguredApp
  readonly preferences: PreferencesStore
  readonly runtimeStore: ProjectionRuntimeStore
  readonly api?: WindowProjectionApi
}

function measureRect(el: HTMLElement | null): SlotRect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width <= 1 || r.height <= 1) {
    return null
  }
  return { x: r.left, y: r.top, width: r.width, height: r.height }
}

function sameRect(a: SlotRect | null, b: SlotRect | null): boolean {
  if (!a || !b) return false
  return Math.abs(a.x - b.x) < 0.5
    && Math.abs(a.y - b.y) < 0.5
    && Math.abs(a.width - b.width) < 0.5
    && Math.abs(a.height - b.height) < 0.5
}

function readFullscreenAttr(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.getAttribute('data-fullscreen') === 'true'
}

function hasBlockingOverlay(): boolean {
  if (typeof document === 'undefined') return false
  if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [aria-modal="true"]') !== null) {
    return true
  }
  const active = document.activeElement
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    return true
  }
  return active instanceof HTMLElement && active.isContentEditable
}

export function ExternalAppPage({
  t,
  app,
  preferences,
  runtimeStore,
  api: injectedApi,
}: ExternalAppPageProps): ReactNode {
  const api = useMemo(() => injectedApi ?? createWindowProjectionApi(), [injectedApi])
  const prefs = useSyncExternalStore(preferences.subscribe, preferences.getSnapshot, preferences.getSnapshot)
  const sharedSnapshot = useSyncExternalStore(
    runtimeStore.subscribe,
    runtimeStore.getSnapshot,
    runtimeStore.getSnapshot,
  )
  const sessionId = panelIdForBundleId(app.bundleId)
  const appName = app.displayName

  const snapshot = useMemo(() => {
    if (sharedSnapshot === null) return null
    if (!sharedSnapshot.supported) return sharedSnapshot
    if (sharedSnapshot.state === 'liveAttached' && !sharedSnapshot.session) return null
    if (sharedSnapshot.session !== null && sharedSnapshot.session.sessionId !== sessionId) {
      return null
    }
    return sharedSnapshot
  }, [sessionId, sharedSnapshot])

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const lastRectRef = useRef<SlotRect | null>(null)
  const connectedOnceRef = useRef(false)
  const requestRef = useRef<{ kind: 'status' | 'connect'; controller: AbortController } | null>(null)
  const detachedByUserRef = useRef(false)
  const lastHostActiveAtRef = useRef(0)
  const prevStateRef = useRef<ProjectionSnapshot['state'] | undefined>(undefined)
  const hoverReturnTimerRef = useRef<number | null>(null)
  const lastHoverPosRef = useRef<{ readonly x: number; readonly y: number } | null>(null)

  const [fullscreen, setFullscreen] = useState<boolean>(readFullscreenAttr)
  const [desktopAllowedState, setDesktopAllowedState] = useState<boolean>(isDarwinDesktop)
  const [busy, setBusy] = useState(false)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const desktopAllowed = desktopAllowedState && (snapshot?.supported ?? true)

  const cancelHoverReturn = useCallback(() => {
    if (hoverReturnTimerRef.current !== null) {
      window.clearTimeout(hoverReturnTimerRef.current)
      hoverReturnTimerRef.current = null
    }
    lastHoverPosRef.current = null
  }, [])

  const applyOwnSnapshot = useCallback((next: ProjectionSnapshot) => {
    if (!next.supported) {
      setDesktopAllowedState(false)
    }
    runtimeStore.publish(next)
  }, [runtimeStore])

  const handleConnectionError = useCallback((error: unknown) => {
    if (error instanceof ProjectionApiError && error.status === 403) {
      setDesktopAllowedState(false)
    } else {
      setConnectionError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  const connectTarget = useCallback(async (autoFocus = true, options: { manual?: boolean } = {}) => {
    const manual = options.manual === true
    if (manual) detachedByUserRef.current = false
    if (requestRef.current?.kind === 'connect' || (!manual && detachedByUserRef.current)) return
    if (!isDarwinDesktop() || readFullscreenAttr()) return
    const rect = measureRect(viewportRef.current)
    if (!rect) return
    // A resize can start connecting before the initial status request settles.
    requestRef.current?.controller.abort()
    const controller = new AbortController()
    requestRef.current = { kind: 'connect', controller }
    setBusy(true)
    setConnectionError(null)
    setActionError(null)
    try {
      lastRectRef.current = rect
      const zoomFactor = typeof window !== 'undefined' ? (window.visualViewport?.scale ?? 1) : 1
      const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : undefined
      const next = await api.connect({
        sessionId,
        bundleId: app.bundleId,
        appPath: app.appPath,
        rect,
        zoomFactor,
        viewportHeight,
        autoFocus,
        autoFocusOnHover: preferences.getSnapshot().autoFocusOnHover,
        previewEnabled: preferences.getSnapshot().previewEnabled,
        windowDragMode: preferences.getSnapshot().windowDragMode,
        returnToPreviousPanel: preferences.getSnapshot().returnToPreviousPanel,
      }, controller.signal)
      if (controller.signal.aborted) return
      connectedOnceRef.current = true
      applyOwnSnapshot(next)
    } catch (error) {
      if (!controller.signal.aborted) handleConnectionError(error)
    } finally {
      if (!controller.signal.aborted) {
        requestRef.current = null
        setBusy(false)
      }
    }
  }, [api, app.appPath, app.bundleId, applyOwnSnapshot, handleConnectionError, preferences, sessionId])

  const syncRect = useCallback(async (force = false) => {
    if (!connectedOnceRef.current || readFullscreenAttr()) return
    const rect = measureRect(viewportRef.current)
    if (!rect) return
    if (!force && sameRect(rect, lastRectRef.current)) return
    lastRectRef.current = rect
    const zoomFactor = typeof window !== 'undefined' ? (window.visualViewport?.scale ?? 1) : 1
    const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 0
    try {
      await api.updateRect(rect, zoomFactor, viewportHeight, sessionId, force)
    } catch {
      // Errors surface via SSE snapshot updates.
    }
  }, [api, sessionId])

  const handleFocus = useCallback(async (force = true) => {
    if (!desktopAllowed || fullscreen) return
    await syncRect(false)
    try {
      const next = await api.focus({ sessionId, force })
      applyOwnSnapshot(next)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }, [api, applyOwnSnapshot, desktopAllowed, fullscreen, sessionId, syncRect])

  const handlePopOut = useCallback(async () => {
    detachedByUserRef.current = true
    try {
      const next = await api.detach({ popOut: true, sessionId })
      connectedOnceRef.current = false
      applyOwnSnapshot(next)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }, [api, applyOwnSnapshot, sessionId])

  const handleGrant = useCallback(async (kind: 'accessibility' | 'screenRecording') => {
    try {
      const next = await api.requestPermissions(kind)
      applyOwnSnapshot(next)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    }
  }, [api, applyOwnSnapshot])

  useEffect(() => {
    return runtimeStore.registerActiveActions({
      sessionId,
      appName,
      realign: () => syncRect(true),
      popOut: handlePopOut,
    })
  }, [appName, handlePopOut, runtimeStore, sessionId, syncRect])

  useEffect(() => {
    if (!desktopAllowed) return
    runtimeStore.ensureSubscribed(api)

    const controller = new AbortController()
    requestRef.current = { kind: 'status', controller }
    void api.status(controller.signal).then((initial) => {
      if (controller.signal.aborted) return
      requestRef.current = null
      if (!initial.supported) {
        applyOwnSnapshot(initial)
        return
      }
      if (!readFullscreenAttr() && !connectedOnceRef.current) {
        void connectTarget(true)
      } else {
        applyOwnSnapshot(initial)
      }
    }).catch((error) => {
      if (controller.signal.aborted) return
      requestRef.current = null
      handleConnectionError(error)
    })

    const onPageHide = () => {
      void api.suspend({ keepalive: true, sessionId })
    }
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('beforeunload', onPageHide)

    return () => {
      requestRef.current?.controller.abort()
      requestRef.current = null
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('beforeunload', onPageHide)
      connectedOnceRef.current = false
      detachedByUserRef.current = false
      void api.suspend({ keepalive: true, sessionId })
    }
  }, [api, applyOwnSnapshot, connectTarget, desktopAllowed, handleConnectionError, runtimeStore, sessionId])

  useEffect(() => {
    if (!desktopAllowed) return
    const observer = new MutationObserver(() => {
      const nextFs = readFullscreenAttr()
      setFullscreen(nextFs)
      if (nextFs) {
        void api.suspend({ sessionId })
      } else {
        void connectTarget(false)
      }
    })
    observer.observe(document.documentElement, { attributeFilter: ['data-fullscreen'] })
    return () => observer.disconnect()
  }, [api, connectTarget, desktopAllowed, sessionId])

  useEffect(() => {
    if (!desktopAllowed) return
    const el = viewportRef.current
    if (!el) return
    const onResize = () => {
      if (!connectedOnceRef.current && !detachedByUserRef.current && !fullscreen && snapshot?.state !== 'permissionRequired') {
        void connectTarget(true)
      } else {
        void syncRect(false)
      }
    }
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null
    ro?.observe(el)
    window.addEventListener('resize', onResize)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', onResize)
    }
  }, [connectTarget, desktopAllowed, fullscreen, snapshot?.state, syncRect])

  useEffect(() => {
    if (!desktopAllowed || snapshot?.state !== 'permissionRequired') return
    const poll = () => {
      void api.status().then((next) => {
        applyOwnSnapshot(next)
        if (next.permissions.accessibility) {
          void connectTarget(true)
        }
      }).catch(() => {})
    }
    const timer = window.setInterval(poll, 1000)
    window.addEventListener('focus', poll)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', poll)
    }
  }, [api, applyOwnSnapshot, connectTarget, desktopAllowed, snapshot?.state])

  const state = snapshot?.state
  const waiting = state === undefined || state === 'idle' || state === 'attaching'
  const connectionFailed = waiting && connectionError !== null
  const canInteractViewport = desktopAllowed && !fullscreen && state === 'hostActive'
  const showMinSize = snapshot?.minSize && lastRectRef.current
    && (snapshot.minSize.minWidth > lastRectRef.current.width + 2 || snapshot.minSize.minHeight > lastRectRef.current.height + 2)

  useEffect(() => {
    // A live event can arrive before or after the HTTP failure. Keep action errors independent.
    if (state === 'liveAttached' && connectionError !== null) setConnectionError(null)
  }, [connectionError, state])

  useEffect(() => {
    if (state === 'hostActive' && prevStateRef.current !== 'hostActive') {
      lastHostActiveAtRef.current = Date.now()
    }
    prevStateRef.current = state
    if (!canInteractViewport || !prefs.autoFocusOnHover) {
      cancelHoverReturn()
    }
  }, [canInteractViewport, cancelHoverReturn, prefs.autoFocusOnHover, state])

  useEffect(() => {
    if (typeof window === 'undefined') return
    window.addEventListener('blur', cancelHoverReturn)
    return () => {
      window.removeEventListener('blur', cancelHoverReturn)
      cancelHoverReturn()
    }
  }, [cancelHoverReturn])

  const handleViewportPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!prefs.autoFocusOnHover || !canInteractViewport || busy) {
      cancelHoverReturn()
      return
    }
    if (typeof document !== 'undefined' && !document.hasFocus()) {
      cancelHoverReturn()
      return
    }
    if (event.buttons !== 0 || Date.now() - lastHostActiveAtRef.current < 180) {
      cancelHoverReturn()
      return
    }
    if (event.target instanceof Element && event.target.closest('button, a, input, [data-no-hover-focus]') !== null) {
      cancelHoverReturn()
      return
    }
    if (hasBlockingOverlay()) {
      cancelHoverReturn()
      return
    }
    const el = viewportRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const inset = Math.min(10, rect.width / 8, rect.height / 8)
    const x = event.clientX
    const y = event.clientY
    if (
      x < rect.left + inset
      || x > rect.right - inset
      || y < rect.top + inset
      || y > rect.bottom - inset
    ) {
      cancelHoverReturn()
      return
    }
    const prev = lastHoverPosRef.current
    lastHoverPosRef.current = { x, y }
    if (y < rect.top + 64 && prev !== null && y - prev.y < -2) {
      if (hoverReturnTimerRef.current !== null) {
        window.clearTimeout(hoverReturnTimerRef.current)
        hoverReturnTimerRef.current = null
      }
      return
    }
    if (hoverReturnTimerRef.current === null) {
      hoverReturnTimerRef.current = window.setTimeout(() => {
        hoverReturnTimerRef.current = null
        if (!preferences.getSnapshot().autoFocusOnHover) return
        if (typeof document !== 'undefined' && !document.hasFocus()) return
        if (hasBlockingOverlay()) return
        void handleFocus(false)
      }, 90)
    }
  }, [busy, canInteractViewport, cancelHoverReturn, handleFocus, preferences, prefs.autoFocusOnHover])

  const hostActiveHintKey: ExternalAppLocaleKey = prefs.autoFocusOnHover ? 'hintHostActiveHoverApp' : 'hintHostActiveApp'

  return (
    <div className="dsh-wp-page">
      <style>{STYLES}</style>
      <div className="dsh-wp-leading-guard" data-window-drag="" aria-hidden="true" />
      <div
        ref={viewportRef}
        className="dsh-wp-viewport"
        data-clickable={canInteractViewport ? 'true' : undefined}
        role={canInteractViewport ? 'button' : undefined}
        tabIndex={canInteractViewport ? 0 : undefined}
        onPointerMove={canInteractViewport && prefs.autoFocusOnHover ? handleViewportPointerMove : undefined}
        onPointerLeave={cancelHoverReturn}
        onPointerDown={cancelHoverReturn}
        onClick={canInteractViewport ? () => { void handleFocus(true) } : undefined}
        onKeyDown={canInteractViewport ? (event) => {
          if (event.target !== event.currentTarget || event.defaultPrevented || event.repeat) return
          if (event.key !== 'Enter' && event.key !== ' ') return
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          event.preventDefault()
          void handleFocus(true)
        } : undefined}
      >
        {!desktopAllowed ? (
          <div className="dsh-wp-card">
            <p className="dsh-wp-card-title">{t('hintDesktopOnlyTitle')}</p>
            <p className="dsh-wp-card-desc">{t('hintDesktopOnlyDesc')}</p>
          </div>
        ) : fullscreen ? (
          <div className="dsh-wp-card">
            <p className="dsh-wp-card-title">{t('hintFullscreenTitle')}</p>
            <p className="dsh-wp-card-desc">{t('hintFullscreenDescApp', { name: appName })}</p>
            <div className="dsh-wp-card-actions">
              <button type="button" className="dsh-wp-btn" onClick={() => { void handlePopOut() }}>
                {t('actionPopOut')}
              </button>
            </div>
          </div>
        ) : state === 'permissionRequired' ? (
          <div className="dsh-wp-card">
            <p className="dsh-wp-card-title">{t('hintPermissionTitle')}</p>
            <p className="dsh-wp-card-desc">{t('hintPermissionDescApp', { name: appName })}</p>
            <div className="dsh-wp-card-actions">
              <button
                type="button"
                className="dsh-wp-btn dsh-wp-btn-primary"
                onClick={() => { void handleGrant('accessibility') }}
              >
                {t('actionGrantAx')}
              </button>
            </div>
          </div>
        ) : state === 'detached' || state === 'error' || connectionFailed ? (
          <div className="dsh-wp-card">
            <p className="dsh-wp-card-title">
              {connectionFailed ? t('statusError') : t('hintDetachedTitleApp', { name: appName })}
            </p>
            <p className="dsh-wp-card-desc" role={connectionError !== null || state === 'error' ? 'alert' : undefined}>
              {connectionError ?? actionError ?? snapshot?.lastError?.message ?? t('hintDetachedDescApp', { name: appName })}
            </p>
            <div className="dsh-wp-card-actions">
              <button
                type="button"
                className="dsh-wp-btn dsh-wp-btn-primary"
                disabled={busy}
                onClick={() => { void connectTarget(true, { manual: true }) }}
              >
                {t('actionReconnectApp', { name: appName })}
              </button>
            </div>
          </div>
        ) : state === 'suspended' ? (
          <div className="dsh-wp-card">
            <p className="dsh-wp-card-title">{appName}</p>
            <p className="dsh-wp-card-desc">{t('hintSuspendedApp', { name: appName })}</p>
            <div className="dsh-wp-card-actions" data-no-hover-focus="true">
              <button
                type="button"
                className="dsh-wp-btn dsh-wp-btn-primary"
                onClick={(event) => {
                  event.stopPropagation()
                  void handleFocus(true)
                }}
              >
                {t('actionFocusApp', { name: appName })}
              </button>
              <button
                type="button"
                className="dsh-wp-btn"
                onClick={(event) => {
                  event.stopPropagation()
                  void handlePopOut()
                }}
              >
                {t('actionRelease')}
              </button>
            </div>
          </div>
        ) : state === 'hostActive' && prefs.previewEnabled && snapshot?.previewFrame?.dataUrl ? (
          <>
            <img
              className="dsh-wp-preview"
              src={snapshot.previewFrame.dataUrl}
              alt={appName}
            />
            <span className="dsh-wp-pill">{t(hostActiveHintKey, { name: appName })}</span>
          </>
        ) : state === 'hostActive' ? (
          <div className="dsh-wp-card">
            <p className="dsh-wp-card-title">{appName}</p>
            <p className="dsh-wp-card-desc">{t(hostActiveHintKey, { name: appName })}</p>
            <div className="dsh-wp-card-actions" data-no-hover-focus="true">
              <button
                type="button"
                className="dsh-wp-btn dsh-wp-btn-primary"
                onClick={(event) => {
                  event.stopPropagation()
                  void handleFocus(true)
                }}
              >
                {t('actionFocusApp', { name: appName })}
              </button>
              {prefs.previewEnabled && !snapshot?.permissions.screenRecording && (
                <button
                  type="button"
                  className="dsh-wp-btn"
                  onClick={(event) => {
                    event.stopPropagation()
                    void handleGrant('screenRecording')
                  }}
                >
                  {t('actionGrantScreen')}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="dsh-wp-card">
            <p className="dsh-wp-card-title">{appName}</p>
            <p className="dsh-wp-card-desc" role="status">
              {state === 'liveAttached' ? t('hintLiveApp', { name: appName }) : t('statusAttaching')}
            </p>
            {actionError && <span className="dsh-wp-subtle-note">{actionError}</span>}
          </div>
        )}
        {showMinSize && snapshot?.minSize && (
          <span className="dsh-wp-minsize-pill">
            {t('hintMinSize', { width: snapshot.minSize.minWidth, height: snapshot.minSize.minHeight })}
          </span>
        )}
      </div>
    </div>
  )
}
