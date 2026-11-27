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
import { DEFAULT_FINDER_APP, panelIdForBundleId, type ConfiguredApp } from '../lib/protocol.js'
import { createWindowProjectionApi, type WindowProjectionApi } from './api.js'
import { AppListSettings } from './AppListSettings.js'
import { APPS_STORAGE_KEY, createAppStore, type AppStore } from './app-store.js'
import { ExternalAppPage } from './ExternalAppPage.js'
import { ExternalAppPanelIcon } from './ExternalAppPanelIcon.js'
import { LABELS, type ExternalAppLocaleKey } from './locales.js'
import {
  createPreferencesStore,
  PREFERENCES_STORAGE_KEY,
} from './preferences.js'
import {
  canReleasePanel,
  createProjectionRuntimeStore,
  statusToneForPanel,
} from './runtime-store.js'
import { SidebarPanelActions } from './SidebarPanelActions.js'

const SIDEBAR_RELEASE_STYLES = `
.dsh-wp-release-btn {
  position: absolute;
  right: 28px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 5px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
  cursor: pointer;
  -webkit-app-region: no-drag;
}

.dsh-wp-release-btn[data-has-unpin='false'] {
  right: 6px;
}

.dsh-wp-release-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

@media (hover: hover) {
  .dsh-wp-release-btn:not(:disabled):hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
    border-color: var(--dsw-alias-border-l3);
  }
}

.dsh-wp-release-btn:not(:disabled):active {
  background: var(--dsw-alias-interactive-bg-active);
}

.dsh-wp-release-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}

div:has(> .dsh-wp-release-btn[data-has-unpin='true']) > button:first-child {
  padding-right: 84px;
}

div:has(> .dsh-wp-release-btn[data-has-unpin='false']) > button:first-child {
  padding-right: 62px;
}
`

export const NS = 'dsh-macos-window-projection'
export const BUNDLE_ID = '@miorin/dsh-macos-window-projection'
export const CONFIG_SLOT = 'plugins.bundle.config'
/** Sits immediately below Plugins (order 0) and above Task manager (order 10). */
export const BASE_PANEL_ORDER = 1
export const PANEL_ORDER_STEP = 0.01

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-macos-window-projection': ExternalAppLocaleKey
  }
}

export const inject = ['locale', 'slots', 'layout']

export interface ClientApplyOptions {
  readonly storage?: Storage
  readonly api?: WindowProjectionApi
}

interface MountedAppEntry {
  readonly app: ConfiguredApp
  readonly order: number
  readonly panelId: MainPanelId
  readonly dispose: () => void
}

function readableStorage(explicit?: Storage): Storage | undefined {
  if (explicit !== undefined) return explicit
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

function isDarwinDesktop(): boolean {
  if (typeof document === 'undefined') return false
  const explicit = document.documentElement.dataset.platform
  if (explicit !== undefined) return explicit === 'darwin'
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)
}

export function apply(ctx: Context, options: ClientApplyOptions = {}): void {
  const storage = readableStorage(options.storage)
  const store = createAppStore(storage)
  const preferences = createPreferencesStore(storage)
  const runtimeStore = createProjectionRuntimeStore()
  const api = options.api ?? createWindowProjectionApi()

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

    const reconcile = () => {
      const apps = store.getSnapshot()
      const desiredIds = new Set(apps.map((app) => app.bundleId))

      for (const [bundleId, existing] of mounted.entries()) {
        if (!desiredIds.has(bundleId)) {
          if (activePanelId() === existing.panelId) {
            try {
              ctx.layout.selectPanel(null)
            } catch {
              // Ignore if layout is disposing.
            }
          }
          existing.dispose()
          mounted.delete(bundleId)
          void api.detach({ popOut: false, sessionId: existing.panelId }).catch(() => {})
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
    }

    reconcile()
    const unsubscribe = store.subscribe(reconcile)

    // Hydrate the seeded default Finder entry with its localized name & macOS icon once.
    const defaultFinder = store.getSnapshot().find((item) => item.bundleId === DEFAULT_FINDER_APP.bundleId)
    if (defaultFinder !== undefined && defaultFinder.iconDataUrl === undefined && isDarwinDesktop()) {
      void api.resolveApp(defaultFinder.query).then((resolved) => {
        if (resolved.found) {
          store.update(defaultFinder.id, {
            displayName: resolved.displayName,
            appPath: resolved.appPath,
            ...(resolved.iconDataUrl !== undefined ? { iconDataUrl: resolved.iconDataUrl } : {}),
          })
        }
      }).catch(() => {})
    }

    return () => {
      unsubscribe()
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
    }
  }, `${NS}: dynamic app panels`)
}

export const __test = {
  APPS_STORAGE_KEY,
  createAppStore,
  PREFERENCES_STORAGE_KEY,
  createPreferencesStore,
  createProjectionRuntimeStore,
  canReleasePanel,
  statusToneForPanel,
}
