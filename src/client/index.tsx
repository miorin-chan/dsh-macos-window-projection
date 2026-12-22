/**
 * Browser half of `dsh-macos-window-projection`.
 *
 * Registers the Spotlight app-list configuration in Plugin Details (`plugins.bundle.config`)
 * and dynamically registers one left-sidebar launcher (`sidebar.panellist`, right below
 * Plugins at order `1 + index * 0.01`) plus one main-column projection viewport (`main`)
 * for every app in the user's list.
 */

import { createElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { DEFAULT_FINDER_APP, isExternalAppPanelId, panelIdForBundleId, type ConfiguredApp } from '../lib/protocol.js'
import { createWindowProjectionApi, type WindowProjectionApi } from './api.js'
import { AppListSettings } from './AppListSettings.js'
import { APPS_STORAGE_KEY, createAppStore, type AppStore } from './app-store.js'
import { ExternalAppPage } from './ExternalAppPage.js'
import { ExternalAppPanelIcon } from './ExternalAppPanelIcon.js'
import { LABELS, type ExternalAppLocaleKey } from './locales.js'
import { isDarwinDesktop } from './platform.js'
import {
  createPreferencesStore,
  PREFERENCES_STORAGE_KEY,
} from './preferences.js'
import {
  canReleasePanel,
  createProjectionRuntimeStore,
  statusToneForPanel,
  type ProjectionRuntimeStore,
} from './runtime-store.js'
import {
  createSessionFocusBridge,
  KEEP_ALIVE_SOURCE,
  type SessionFocusContext,
} from './session-focus-bridge.js'
import { SidebarPanelActions } from './SidebarPanelActions.js'

const SIDEBAR_RELEASE_STYLES = `
.dsh-wp-release-btn {
  position: absolute;
  right: 28px;
  top: 2px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-caption);
  cursor: pointer;
  -webkit-app-region: no-drag;
}

.dsh-wp-release-btn[data-has-unpin='false'] {
  right: 0;
}

.dsh-wp-release-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.dsh-wp-release-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}

@media (hover: hover) {
  .dsh-wp-release-btn {
    opacity: 0;
    pointer-events: none;
  }

  div:has(> .dsh-wp-release-btn):hover > .dsh-wp-release-btn,
  div:has(> .dsh-wp-release-btn):has(:focus-visible) > .dsh-wp-release-btn {
    opacity: 1;
    pointer-events: auto;
  }

  .dsh-wp-release-btn:not(:disabled):hover {
    color: var(--dsw-alias-label-primary);
  }

  div:has(> .dsh-wp-release-btn[data-has-unpin='true']):hover > button:first-child,
  div:has(> .dsh-wp-release-btn[data-has-unpin='true']):has(:focus-visible) > button:first-child {
    padding-right: 62px;
  }
}

@media (hover: none) {
  div:has(> .dsh-wp-release-btn[data-has-unpin='true']) > button:first-child {
    padding-right: 62px;
  }
}
`

export const NS = 'dsh-macos-window-projection'
export const BUNDLE_ID = '@miorin/dsh-macos-window-projection'
export const CONFIG_SLOT = 'plugins.bundle.config'
/** Sits immediately below Plugins (order 0) and above Task manager (order 10). */
export const BASE_PANEL_ORDER = 1
export const PANEL_ORDER_STEP = 0.01
/** Delay before hydrating the seeded default Finder entry off the startup critical path. */
export const FINDER_HYDRATION_DELAY_MS = 2000

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-macos-window-projection': ExternalAppLocaleKey
  }
}

export const inject = ['locale', 'slots', 'layout']

export interface ClientApplyOptions {
  readonly storage?: Storage
  readonly api?: WindowProjectionApi
  readonly runtimeStore?: ProjectionRuntimeStore
}

interface MountedAppEntry {
  readonly app: ConfiguredApp
  readonly order: number
  readonly panelId: MainPanelId
  readonly dispose: () => void
}

function isStorageLike(value: unknown): value is Storage {
  return typeof value === 'object'
    && value !== null
    && typeof (value as Partial<Storage>).getItem === 'function'
    && typeof (value as Partial<Storage>).setItem === 'function'
}

function isRuntimeStoreLike(value: unknown): value is ProjectionRuntimeStore {
  return typeof value === 'object'
    && value !== null
    && typeof (value as Partial<ProjectionRuntimeStore>).ensureSubscribed === 'function'
    && typeof (value as Partial<ProjectionRuntimeStore>).getSnapshot === 'function'
    && typeof (value as Partial<ProjectionRuntimeStore>).subscribe === 'function'
    && typeof (value as Partial<ProjectionRuntimeStore>).dispose === 'function'
}

function isWindowProjectionApiLike(value: unknown): value is WindowProjectionApi {
  return typeof value === 'object'
    && value !== null
    && typeof (value as Partial<WindowProjectionApi>).status === 'function'
    && typeof (value as Partial<WindowProjectionApi>).detach === 'function'
    && typeof (value as Partial<WindowProjectionApi>).subscribe === 'function'
}

function readableStorage(explicit?: unknown): Storage | undefined {
  if (isStorageLike(explicit)) return explicit
  try {
    return typeof window !== 'undefined' ? window.localStorage : undefined
  } catch {
    return undefined
  }
}

function sameAppEntry(left: ConfiguredApp, right: ConfiguredApp): boolean {
  return left.displayName === right.displayName
    && left.appPath === right.appPath
    && left.iconDataUrl === right.iconDataUrl
}

export function apply(ctx: Context, options: ClientApplyOptions = {}): void {
  const storage = readableStorage(options?.storage)
  const store = createAppStore(storage)
  const preferences = createPreferencesStore(storage)
  const runtimeStore = isRuntimeStoreLike(options?.runtimeStore)
    ? options.runtimeStore
    : createProjectionRuntimeStore()
  const api = isWindowProjectionApiLike(options?.api)
    ? options.api
    : createWindowProjectionApi()

  ctx.effect(() => ctx.locale.register(NS, LABELS), `${NS}: locale`)
  ctx.effect(() => () => {
    runtimeStore.dispose()
  }, `${NS}: runtime store`)
  if (typeof document !== 'undefined' && document.head) {
    ctx.effect(() => {
      const style = document.createElement('style')
      style.dataset.dshWpSidebarStyles = 'true'
      style.textContent = SIDEBAR_RELEASE_STYLES
      document.head.appendChild(style)
      return () => {
        style.remove()
      }
    }, `${NS}: sidebar styles`)
  }
  const t = ctx.locale.bind(NS)

  ctx.effect(
    () => ctx.slots.inject(CONFIG_SLOT, () => ctx.slots.register({
      name: CONFIG_SLOT,
      key: BUNDLE_ID,
      locale: NS,
    }, (props: PropsRuntime<typeof CONFIG_SLOT> & PropsLocale<typeof NS>) =>
      createElement(AppListSettings, { ...props, store, preferences, api }))),
    `${NS}: settings`,
  )

  ctx.effect(
    () => ctx.slots.inject('sidebar.panellist.actions', () => ctx.slots.register({
      name: 'sidebar.panellist.actions',
      id: 'dsh-macos-window-projection:actions',
      order: 100,
      locale: NS,
    }, (props: PropsRuntime<'sidebar.panellist.actions'> & PropsLocale<typeof NS>) =>
      createElement(SidebarPanelActions, { ...props, runtimeStore }))),
    `${NS}: sidebar actions`,
  )

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    ctx.effect(() => {
      const onStorage = (event: StorageEvent) => {
        if (event.key === APPS_STORAGE_KEY || event.key === null) {
          store.sync()
        }
        if (event.key === PREFERENCES_STORAGE_KEY || event.key === null) {
          preferences.sync()
          if (isDarwinDesktop()) {
            void api.setOptions(preferences.getSnapshot()).catch(() => {})
          }
        }
      }
      window.addEventListener('storage', onStorage)
      return () => {
        window.removeEventListener('storage', onStorage)
      }
    }, `${NS}: storage sync`)
  }

  ctx.effect(() => {
    const mounted = new Map<string, MountedAppEntry>()

    const registerAppSlots = (app: ConfiguredApp, order: number): MountedAppEntry => {
      const panelId = panelIdForBundleId(app.bundleId) as MainPanelId
      const disposeMain = ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: panelId,
        locale: NS,
      }, (props: PropsRuntime<'main'> & PropsLocale<typeof NS>) =>
        createElement(ExternalAppPage, { ...props, app, preferences, runtimeStore, api })))

      const disposeSidebar = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: panelId,
        order,
        label: () => t('openApp', { name: app.displayName }),
        locale: NS,
      }, (props: PropsRuntime<'sidebar.panellist'> & PropsLocale<typeof NS>) =>
        createElement(ExternalAppPanelIcon, {
          ...props,
          sessionId: panelId,
          appName: app.displayName,
          iconDataUrl: app.iconDataUrl,
          runtimeStore,
          api,
          t: props.t ?? t,
        })))

      return {
        app,
        order,
        panelId,
        dispose: () => {
          disposeSidebar()
          disposeMain()
        },
      }
    }

    const activePanelId = (): MainPanelId | null => {
      try {
        return ctx.layout.panelInfo?.getSnapshot()?.activePanelId ?? null
      } catch {
        return null
      }
    }

    const sessionFocusBridge = createSessionFocusBridge(ctx as SessionFocusContext)
    let disposed = false
    let syncGeneration = 0

    const syncConfiguredAppsToHost = () => {
      if (disposed || !isDarwinDesktop() || typeof api.syncApps !== 'function') return
      const gen = ++syncGeneration
      const prefs = preferences.getSnapshot()
      const apps = store.getSnapshot().map((app) => ({
        sessionId: panelIdForBundleId(app.bundleId),
        bundleId: app.bundleId,
        appPath: app.appPath,
      }))
      void api.syncApps({
        apps,
        autoFocusOnHover: prefs.autoFocusOnHover,
        previewEnabled: prefs.previewEnabled,
        windowDragMode: prefs.windowDragMode,
        returnToPreviousPanel: prefs.returnToPreviousPanel,
      }).then((snap) => {
        if (!disposed && gen === syncGeneration) {
          runtimeStore.publish(snap)
        }
      }).catch(() => {})
    }

    const syncSessionFocus = () => {
      const currentPanel = activePanelId()
      if (currentPanel === null) {
        sessionFocusBridge.restoreIfNeeded({ revealConversation: true })
        return
      }
      if (!isExternalAppPanelId(currentPanel)) return
      const snap = runtimeStore.getSnapshot()
      if (snap !== null && snap.supported && snap.state === 'liveAttached' && snap.session?.sessionId === currentPanel) {
        sessionFocusBridge.suspendIfNeeded()
      }
    }

    const reconcile = () => {
      const apps = store.getSnapshot()
      const desiredIds = new Set(apps.map((app) => app.bundleId))
      let removedActive = false

      for (const [bundleId, existing] of mounted.entries()) {
        if (!desiredIds.has(bundleId)) {
          if (activePanelId() === existing.panelId) {
            removedActive = true
            try {
              ctx.layout.selectPanel(null)
            } catch {
              // Ignore if layout is disposing.
            }
          }
          existing.dispose()
          mounted.delete(bundleId)
          if (isDarwinDesktop()) {
            void api.detach({ popOut: false, sessionId: existing.panelId }).catch(() => {})
          }
        }
      }

      apps.forEach((app, index) => {
        const order = Number((BASE_PANEL_ORDER + index * PANEL_ORDER_STEP).toFixed(4))
        const existing = mounted.get(app.bundleId)
        if (existing) {
          if (existing.order === order && sameAppEntry(existing.app, app)) return
          existing.dispose()
          mounted.delete(app.bundleId)
        }
        mounted.set(app.bundleId, registerAppSlots(app, order))
      })

      syncConfiguredAppsToHost()
      if (removedActive) {
        syncSessionFocus()
      }
    }

    const initialPanel = activePanelId()
    let lastHostPanelId: MainPanelId | null = isExternalAppPanelId(initialPanel) ? null : initialPanel

    const recordHostPanel = () => {
      const current = activePanelId()
      if (!isExternalAppPanelId(current)) {
        lastHostPanelId = current
      }
    }

    const selectHostPanelSafely = (target: MainPanelId | null) => {
      try {
        ctx.layout.selectPanel(target)
      } catch {
        if (target !== null) {
          lastHostPanelId = null
          try {
            ctx.layout.selectPanel(null)
          } catch {
            // Ignore if layout is disposing.
          }
        }
      }
    }

    reconcile()
    syncSessionFocus()
    const unsubscribe = store.subscribe(reconcile)
    if (isDarwinDesktop()) {
      runtimeStore.ensureSubscribed(api)
    }
    const unsubscribePanel = typeof ctx.layout.panelInfo?.subscribe === 'function'
      ? ctx.layout.panelInfo.subscribe(() => {
        recordHostPanel()
        syncSessionFocus()
      })
      : () => {}
    let lastActivationSeq = runtimeStore.getSnapshot()?.activationRequest?.seq ?? 0
    let lastHostFocusSeq = runtimeStore.getSnapshot()?.hostFocusRequest?.seq ?? 0
    const unsubscribeRuntime = runtimeStore.subscribe(() => {
      const snap = runtimeStore.getSnapshot()
      const req = snap?.activationRequest
      if (req !== null && req !== undefined && req.seq > lastActivationSeq) {
        lastActivationSeq = req.seq
        const hasMountedPanel = Array.from(mounted.values()).some((entry) => entry.panelId === req.sessionId)
        if (hasMountedPanel && activePanelId() !== req.sessionId) {
          recordHostPanel()
          try {
            ctx.layout.selectPanel(req.sessionId as MainPanelId)
          } catch {
            // Ignore if layout is disposing.
          }
        }
      }

      const hostReq = snap?.hostFocusRequest
      if (hostReq !== null && hostReq !== undefined && hostReq.seq > lastHostFocusSeq) {
        lastHostFocusSeq = hostReq.seq
        if (preferences.getSnapshot().returnToPreviousPanel && activePanelId() === hostReq.sessionId) {
          selectHostPanelSafely(lastHostPanelId)
        }
      }

      syncSessionFocus()
    })

    // Defer default Finder icon/name hydration off the startup critical path.
    let hydrationTimer: ReturnType<typeof setTimeout> | null = null
    let hydrationController: AbortController | null = null
    const initialFinder = store.getSnapshot().find((item) => item.bundleId === DEFAULT_FINDER_APP.bundleId)
    if (initialFinder !== undefined && initialFinder.iconDataUrl === undefined && isDarwinDesktop()) {
      hydrationTimer = setTimeout(() => {
        hydrationTimer = null
        if (disposed || !isDarwinDesktop()) return
        const currentFinder = store.getSnapshot().find((item) => item.bundleId === DEFAULT_FINDER_APP.bundleId)
        if (currentFinder === undefined || currentFinder.iconDataUrl !== undefined) return
        hydrationController = new AbortController()
        void api.resolveApp(currentFinder.query, hydrationController.signal).then((resolved) => {
          if (disposed || !resolved.found) return
          store.update(currentFinder.id, {
            displayName: resolved.displayName,
            appPath: resolved.appPath,
            ...(resolved.iconDataUrl !== undefined ? { iconDataUrl: resolved.iconDataUrl } : {}),
          })
        }).catch(() => {}).finally(() => {
          hydrationController = null
        })
      }, FINDER_HYDRATION_DELAY_MS)
    }

    return () => {
      disposed = true
      if (hydrationTimer !== null) {
        clearTimeout(hydrationTimer)
        hydrationTimer = null
      }
      if (hydrationController !== null) {
        hydrationController.abort()
        hydrationController = null
      }
      unsubscribe()
      unsubscribePanel()
      unsubscribeRuntime()
      for (const entry of mounted.values()) {
        if (activePanelId() === entry.panelId) {
          try {
            ctx.layout.selectPanel(null)
          } catch {
            // Ignore if layout is disposing.
          }
        }
        entry.dispose()
      }
      mounted.clear()
      sessionFocusBridge.restoreIfNeeded({ revealConversation: activePanelId() === null })
      sessionFocusBridge.dispose()
    }
  }, `${NS}: dynamic app panels`)
}

export const __test = {
  APPS_STORAGE_KEY,
  createAppStore,
  PREFERENCES_STORAGE_KEY,
  createPreferencesStore,
  createProjectionRuntimeStore,
  createSessionFocusBridge,
  KEEP_ALIVE_SOURCE,
  canReleasePanel,
  statusToneForPanel,
}
