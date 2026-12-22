import assert from 'node:assert/strict'
import { test } from 'node:test'

let registration: {
  id: string
  factory: (require: (id: string) => unknown) => {
    inject: string[]
    apply: (ctx: unknown, options?: unknown) => void
    __test: {
      APPS_STORAGE_KEY: string
      PREFERENCES_STORAGE_KEY: string
      createAppStore: (storage?: Storage) => {
        getSnapshot(): readonly { id: string; bundleId: string; displayName: string }[]
        add(app: unknown): { added: boolean; reason?: string }
        remove(id: string): void
      }
      createPreferencesStore: (storage?: Storage) => {
        getSnapshot(): {
          autoFocusOnHover: boolean
          previewEnabled: boolean
          windowDragMode: string
          returnToPreviousPanel: boolean
        }
        subscribe(listener: () => void): () => void
        setAutoFocusOnHover(enabled: boolean): void
        setPreviewEnabled(enabled: boolean): void
        setWindowDragMode(mode: string): void
        setReturnToPreviousPanel(enabled: boolean): void
        sync(): void
      }
      createOptionsDelivery: (preferences: unknown, api: { setOptions: (options: unknown) => Promise<unknown> }) => {
        getSnapshot(): { key: string; retrying: boolean } | null
        subscribe(listener: () => void): () => void
        send(changed?: string): Promise<void>
        delivered(options: unknown): void
      }
      createProjectionRuntimeStore: () => {
        getSnapshot(): unknown
        getActiveActions(): { sessionId: string; appName: string; realign: () => Promise<void>; popOut: () => Promise<void> } | null
        subscribe(listener: () => void): () => void
        publish(next: unknown): void
        registerActiveActions(actions: { sessionId: string; appName: string; realign: () => Promise<void>; popOut: () => Promise<void> }): () => void
        dispose(): void
      }
      createSessionFocusBridge: (ctx: unknown) => {
        suspendIfNeeded(): boolean
        restoreIfNeeded(options?: { readonly revealConversation?: boolean }): boolean
        getSuspendedSessionId(): string | null
        dispose(): void
      }
      KEEP_ALIVE_SOURCE: string
      canReleasePanel: (snapshot: unknown, sessionId: string) => boolean
      statusToneForPanel: (snapshot: unknown, sessionId: string, active: boolean) => string | null
    }
  }
}

;(globalThis as unknown as { window: unknown }).window = {
  __ModuleLoader__: {
    load(entry: typeof registration) {
      registration = entry
    },
  },
}
await import('../client.js')

assert.equal(registration!.id, '@miorin/dsh-macos-window-projection')
const plugin = registration!.factory((id) => {
  if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') }
  if (id === 'react-dom') return { createPortal: (node: unknown) => node }
  if (id === 'react') {
    return {
      createElement: () => null,
      useCallback: (fn: unknown) => fn,
      useEffect: () => {},
      useMemo: (fn: () => unknown) => fn(),
      useRef: (v: unknown) => ({ current: v }),
      useState: (v: unknown) => [v, () => {}],
      useSyncExternalStore: (_sub: unknown, getSnap: () => unknown) => getSnap(),
    }
  }
  if (id === '@deepseek-ai/dsh-client-ui-primitives') {
    return {
      Button: () => null,
      Input: () => null,
      MenuItemButton: () => null,
      SegmentedControl: () => null,
      Switch: () => null,
      Tag: () => null,
      Tooltip: ({ children }: { children?: unknown }) => children ?? null,
      IconCheckOutlineRegular: () => null,
      IconPlusOutlineRegular: () => null,
      IconRefreshOutlineRegular: () => null,
      IconRightUpOutlineRegular: () => null,
      IconSearchOutlineRegular: () => null,
      IconSettingsOutlineRegular: () => null,
      IconTrashOutlineRegular: () => null,
    }
  }
  throw new Error(`Unexpected runtime require: ${id}`)
})

function makeMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() { return data.size },
    clear() { data.clear() },
    getItem(key: string) { return data.get(key) ?? null },
    key(index: number) { return [...data.keys()][index] ?? null },
    removeItem(key: string) { data.delete(key) },
    setItem(key: string, value: string) { data.set(key, value) },
  }
}

function fakeContext(
  localeCode: 'zh' | 'en' = 'zh',
  options?: {
    rejectPanels?: ReadonlySet<string>
    services?: Readonly<Record<string, unknown>>
  },
) {
  const effects: { label?: string; dispose: () => void }[] = []
  const locales = new Map<string, Record<string, Record<string, string>>>()
  const slots = new Map<string, { options: Record<string, unknown>; component: unknown }[]>()
  const selectedPanels: (string | null)[] = []
  const panelListeners = new Set<() => void>()
  let activePanelId: string | null = null

  const notifyPanelListeners = () => {
    for (const listener of panelListeners) {
      listener()
    }
  }

  const ctx = {
    ...(options?.services !== undefined ? { get: (name: string) => options.services?.[name] } : {}),
    effect(install: () => () => void, label?: string) {
      const dispose = install()
      effects.push({ label, dispose })
      return dispose
    },
    locale: {
      register(namespace: string, labels: Record<string, Record<string, string>>) {
        locales.set(namespace, labels)
        return () => {
          locales.delete(namespace)
        }
      },
      bind(namespace: string) {
        return (key: string, params?: Record<string, unknown>) => {
          let text = locales.get(namespace)?.[localeCode]?.[key] ?? key
          if (params) {
            for (const [k, v] of Object.entries(params)) {
              text = text.replaceAll(`{${k}}`, String(v))
            }
          }
          return text
        }
      },
    },
    slots: {
      inject(_name: string, register: () => () => void) {
        return register()
      },
      register(options: { name: string } & Record<string, unknown>, component: unknown) {
        const list = slots.get(options.name) ?? []
        const entry = { options, component }
        list.push(entry)
        slots.set(options.name, list)
        return () => {
          const current = slots.get(options.name) ?? []
          slots.set(options.name, current.filter((item) => item !== entry))
        }
      },
    },
    layout: {
      panelInfo: {
        getSnapshot: () => ({ activePanelId }),
        subscribe(listener: () => void) {
          panelListeners.add(listener)
          return () => {
            panelListeners.delete(listener)
          }
        },
      },
      selectPanel(id: string | null) {
        if (id !== null && options?.rejectPanels?.has(id)) {
          throw new Error(`Unknown panel: ${id}`)
        }
        activePanelId = id
        selectedPanels.push(id)
        notifyPanelListeners()
      },
    },
  }

  return {
    ctx,
    effects,
    locales,
    slots,
    selectedPanels,
    getActivePanel: () => activePanelId,
    setActivePanel(id: string | null) {
      activePanelId = id
      notifyPanelListeners()
    },
  }
}

const FINDER_APP = {
  id: 'com.apple.finder',
  query: 'Finder',
  displayName: 'Finder',
  bundleId: 'com.apple.finder',
  appPath: '/System/Library/CoreServices/Finder.app',
}

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject), 'inject must be an array')
  assert.deepEqual([...plugin.inject].sort(), ['layout', 'locale', 'slots'])
})

test('registers detail settings, dynamic per-app sidebar launchers, handles removal & teardown', () => {
  const storage = makeMemoryStorage()
  const { ctx, effects, locales, slots } = fakeContext('zh')
  const detachedCalls: unknown[] = []
  const fakeApi = {
    status: async () => ({
      supported: true,
      platform: 'darwin',
      state: 'idle',
      permissions: { accessibility: true, screenRecording: false },
      dshPid: 1000,
      dshWindowFound: true,
      session: null,
      minSize: null,
      previewFrame: null,
      lastError: null,
    }),
    subscribe: () => () => {},
    requestPermissions: async () => ({}),
    setOptions: async () => ({ ok: true }),
    detach: async (arg: unknown) => {
      detachedCalls.push(arg)
      return {}
    },
    resolveApp: async () => ({ found: false, query: 'Finder' }),
  }

  plugin.apply(ctx, { storage, api: fakeApi })

  // 8-locale dictionary registered
  assert.ok(locales.has('dsh-macos-window-projection'))
  const registeredLocales = locales.get('dsh-macos-window-projection')!
  assert.equal(Object.keys(registeredLocales).length, 8)
  for (const [code, dict] of Object.entries(registeredLocales)) {
    assert.ok(typeof dict.actionRelease === 'string' && dict.actionRelease.length > 0, `${code} missing actionRelease`)
    assert.ok(typeof dict.actionReleaseTooltip === 'string' && dict.actionReleaseTooltip.length > 0, `${code} missing actionReleaseTooltip`)
    assert.ok(typeof dict.hintSuspendedApp === 'string' && dict.hintSuspendedApp.length > 0, `${code} missing hintSuspendedApp`)
    assert.equal('settingReset' in dict, false, `${code} should not carry removed settingReset`)
    assert.ok(typeof dict.settingTitle === 'string' && dict.settingTitle.length > 0, `${code} missing settingTitle`)
    assert.ok(typeof dict.settingInputDesc === 'string' && dict.settingInputDesc.length > 0, `${code} missing settingInputDesc`)
    assert.ok(typeof dict.settingPlaceholder === 'string' && dict.settingPlaceholder.length > 0, `${code} missing settingPlaceholder`)
    assert.ok(typeof dict.settingEmpty === 'string' && dict.settingEmpty.length > 0, `${code} missing settingEmpty`)
    assert.ok(
      typeof dict.settingReturnPreviousLabel === 'string' && dict.settingReturnPreviousLabel.length > 0,
      `${code} missing settingReturnPreviousLabel`,
    )
    assert.ok(
      typeof dict.settingReturnPreviousDesc === 'string' && dict.settingReturnPreviousDesc.length > 0,
      `${code} missing settingReturnPreviousDesc`,
    )
  }

  // Plugin Detail settings and sidebar More menu actions registered
  const configEntries = slots.get('plugins.bundle.config') ?? []
  assert.equal(configEntries.length, 1)
  assert.equal(configEntries[0]!.options.key, '@miorin/dsh-macos-window-projection')

  const actionEntries = slots.get('sidebar.panellist.actions') ?? []
  assert.equal(actionEntries.length, 1)
  assert.equal(actionEntries[0]!.options.id, 'dsh-macos-window-projection:actions')

  // A fresh install, unreadable data, and blocked storage all start without any app
  assert.equal((slots.get('sidebar.panellist') ?? []).length, 0)
  assert.equal((slots.get('main') ?? []).length, 0)
  assert.equal(storage.getItem(plugin.__test.APPS_STORAGE_KEY), null)
  const corrupt = makeMemoryStorage()
  corrupt.setItem(plugin.__test.APPS_STORAGE_KEY, '{')
  for (const unreadable of [corrupt, undefined]) {
    assert.deepEqual(plugin.__test.createAppStore(unreadable).getSnapshot(), [])
  }

  const secondStore = plugin.__test.createAppStore(storage)
  assert.equal(secondStore.add(FINDER_APP).added, true)
  const addResult = secondStore.add({
    id: 'com.apple.calculator',
    query: '计算器',
    displayName: '计算器',
    bundleId: 'com.apple.calculator',
    appPath: '/System/Applications/Calculator.app',
  })
  assert.equal(addResult.added, true)
  // Duplicate bundleId must be rejected
  const dupResult = secondStore.add({
    id: 'com.apple.calculator',
    query: 'Calculator',
    displayName: 'Calculator',
    bundleId: 'com.apple.calculator',
    appPath: '/System/Applications/Calculator.app',
  })
  assert.equal(dupResult.added, false)
  assert.equal(dupResult.reason, 'duplicate')

  // Saved apps, including a Finder entry kept from earlier versions, register below Plugins in order
  const storeCtx = fakeContext('zh')
  plugin.apply(storeCtx.ctx, { storage, api: fakeApi })
  const twoPanels = storeCtx.slots.get('sidebar.panellist') ?? []
  assert.equal(twoPanels.length, 2)
  assert.equal(twoPanels[0]!.options.id, 'external-app:com.apple.finder')
  assert.equal(twoPanels[0]!.options.order, 1)
  assert.equal((twoPanels[0]!.options.label as () => string)(), '打开 Finder')
  assert.equal(twoPanels[1]!.options.id, 'external-app:com.apple.calculator')
  assert.equal(twoPanels[1]!.options.order, 1.01)
  assert.equal((twoPanels[1]!.options.label as () => string)(), '打开 计算器')

  // Removing an active app navigates back to conversation and cleans up slots
  storeCtx.setActivePanel('external-app:com.apple.finder')
  for (const effect of storeCtx.effects) effect.dispose()
  assert.deepEqual(storeCtx.selectedPanels, [null])
  assert.equal((storeCtx.slots.get('sidebar.panellist') ?? []).length, 0)
  assert.equal((storeCtx.slots.get('main') ?? []).length, 0)
  for (const effect of effects) effect.dispose()
  assert.equal(locales.has('dsh-macos-window-projection'), false)
  assert.equal((slots.get('plugins.bundle.config') ?? []).length, 0)
  assert.equal((slots.get('sidebar.panellist.actions') ?? []).length, 0)
  assert.equal((slots.get('sidebar.panellist') ?? []).length, 0)
  assert.equal((slots.get('main') ?? []).length, 0)

  assert.equal(detachedCalls.length, 0)
})

test('preferences store defaults hover focus on, preview/return off, and drag mode lock; persists toggles cleanly', () => {
  const storage = makeMemoryStorage()
  const store = plugin.__test.createPreferencesStore(storage)
  assert.equal(store.getSnapshot().autoFocusOnHover, true)
  assert.equal(store.getSnapshot().previewEnabled, false)
  assert.equal(store.getSnapshot().windowDragMode, 'lock')
  assert.equal(store.getSnapshot().returnToPreviousPanel, false)

  let notifications = 0
  const unsub = store.subscribe(() => {
    notifications += 1
  })
  store.setAutoFocusOnHover(false)
  assert.equal(store.getSnapshot().autoFocusOnHover, false)
  assert.equal(store.getSnapshot().previewEnabled, false)
  assert.equal(store.getSnapshot().windowDragMode, 'lock')
  assert.equal(store.getSnapshot().returnToPreviousPanel, false)
  assert.equal(notifications, 1)
  assert.equal(
    storage.getItem(plugin.__test.PREFERENCES_STORAGE_KEY),
    JSON.stringify({
      autoFocusOnHover: false,
      previewEnabled: false,
      windowDragMode: 'lock',
      returnToPreviousPanel: false,
    }),
  )

  // Setting the same value is a no-op
  store.setAutoFocusOnHover(false)
  assert.equal(notifications, 1)

  store.setPreviewEnabled(true)
  assert.equal(store.getSnapshot().previewEnabled, true)
  assert.equal(notifications, 2)

  store.setWindowDragMode('moveHost')
  assert.equal(store.getSnapshot().windowDragMode, 'moveHost')
  assert.equal(notifications, 3)

  store.setReturnToPreviousPanel(true)
  assert.equal(store.getSnapshot().returnToPreviousPanel, true)
  assert.equal(notifications, 4)

  // New instance reads persisted toggles and syncs external updates
  const second = plugin.__test.createPreferencesStore(storage)
  assert.equal(second.getSnapshot().autoFocusOnHover, false)
  assert.equal(second.getSnapshot().previewEnabled, true)
  assert.equal(second.getSnapshot().windowDragMode, 'moveHost')
  assert.equal(second.getSnapshot().returnToPreviousPanel, true)
  store.setWindowDragMode('free')
  store.setReturnToPreviousPanel(false)
  second.sync()
  assert.equal(second.getSnapshot().windowDragMode, 'free')
  assert.equal(second.getSnapshot().returnToPreviousPanel, false)

  // Legacy JSON missing new fields inherits safe defaults
  storage.setItem(plugin.__test.PREFERENCES_STORAGE_KEY, JSON.stringify({ autoFocusOnHover: false }))
  second.sync()
  assert.deepEqual(second.getSnapshot(), {
    autoFocusOnHover: false,
    previewEnabled: false,
    windowDragMode: 'lock',
    returnToPreviousPanel: false,
  })

  // Invalid windowDragMode and non-boolean returnToPreviousPanel fall back to defaults while keeping valid flags
  storage.setItem(
    plugin.__test.PREFERENCES_STORAGE_KEY,
    JSON.stringify({
      autoFocusOnHover: false,
      previewEnabled: true,
      windowDragMode: 'bogus',
      returnToPreviousPanel: 'yes',
    }),
  )
  second.sync()
  assert.deepEqual(second.getSnapshot(), {
    autoFocusOnHover: false,
    previewEnabled: true,
    windowDragMode: 'lock',
    returnToPreviousPanel: false,
  })

  // Corrupted storage falls back safely to defaults
  storage.setItem(plugin.__test.PREFERENCES_STORAGE_KEY, '{not-json')
  second.sync()
  assert.deepEqual(second.getSnapshot(), {
    autoFocusOnHover: true,
    previewEnabled: false,
    windowDragMode: 'lock',
    returnToPreviousPanel: false,
  })

  unsub()
})

test('runtime store manages active actions safely and maps sidebar status tones', () => {
  const runtime = plugin.__test.createProjectionRuntimeStore()
  const baseSnap = {
    supported: true,
    platform: 'darwin',
    state: 'liveAttached',
    permissions: { accessibility: true, screenRecording: false },
    dshPid: 1000,
    dshWindowFound: true,
    session: {
      sessionId: 'external-app:com.apple.finder',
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

  assert.equal(plugin.__test.statusToneForPanel(null, 'external-app:com.apple.finder', false), null)
  assert.equal(plugin.__test.statusToneForPanel(null, 'external-app:com.apple.finder', true), null)
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, supported: false }, 'external-app:com.apple.finder', false), null)
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, supported: false }, 'external-app:com.apple.finder', true), null)
  assert.equal(plugin.__test.statusToneForPanel(baseSnap, 'external-app:com.apple.finder', false), 'recognized')
  assert.equal(plugin.__test.statusToneForPanel(baseSnap, 'external-app:com.apple.calculator', false), null)
  assert.equal(
    plugin.__test.statusToneForPanel({
      ...baseSnap,
      state: 'idle',
      session: null,
      managedSessionIds: ['external-app:com.apple.finder'],
    }, 'external-app:com.apple.finder', false),
    'recognized',
  )
  assert.equal(
    plugin.__test.statusToneForPanel({
      ...baseSnap,
      state: 'suspended',
      session: null,
      managedSessionIds: ['external-app:com.apple.finder'],
    }, 'external-app:com.apple.finder', false),
    'recognized',
  )
  assert.equal(
    plugin.__test.statusToneForPanel({
      ...baseSnap,
      state: 'liveAttached',
      managedSessionIds: ['external-app:com.apple.finder', 'external-app:com.apple.calculator'],
    }, 'external-app:com.apple.calculator', false),
    'recognized',
  )
  assert.equal(
    plugin.__test.statusToneForPanel({
      ...baseSnap,
      state: 'liveAttached',
      managedSessionIds: ['external-app:com.apple.finder', 'external-app:com.apple.calculator'],
    }, 'external-app:com.apple.calculator', true),
    'recognized',
  )
  assert.equal(
    plugin.__test.statusToneForPanel({
      ...baseSnap,
      state: 'idle',
      session: null,
      managedSessionIds: ['external-app:com.apple.finder'],
    }, 'external-app:com.apple.finder', true),
    'recognized',
  )
  assert.equal(
    plugin.__test.statusToneForPanel({
      ...baseSnap,
      state: 'idle',
      session: null,
      managedSessionIds: [],
    }, 'external-app:com.apple.finder', true),
    null,
  )
  assert.equal(
    plugin.__test.statusToneForPanel({
      ...baseSnap,
      state: 'idle',
      session: null,
      managedSessionIds: [],
    }, 'external-app:com.apple.finder', false),
    null,
  )
  assert.equal(plugin.__test.statusToneForPanel(baseSnap, 'external-app:com.apple.finder', true), 'live')
  assert.equal(plugin.__test.statusToneForPanel(baseSnap, 'external-app:com.apple.calculator', true), null)
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'hostActive' }, 'external-app:com.apple.finder', true), 'active')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'attaching' }, 'external-app:com.apple.finder', true), 'attaching')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'permissionRequired' }, 'external-app:com.apple.finder', true), 'warn')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'suspended' }, 'external-app:com.apple.finder', true), 'warn')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'error' }, 'external-app:com.apple.finder', true), 'error')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'detached', session: null }, 'external-app:com.apple.finder', true), null)
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'detached', session: null }, 'external-app:com.apple.finder', false), null)

  assert.equal(plugin.__test.canReleasePanel(null, 'external-app:com.apple.finder'), false)
  assert.equal(plugin.__test.canReleasePanel({ ...baseSnap, supported: false }, 'external-app:com.apple.finder'), false)
  assert.equal(plugin.__test.canReleasePanel(baseSnap, 'external-app:com.apple.calculator'), false)
  assert.equal(plugin.__test.canReleasePanel(baseSnap, 'external-app:com.apple.finder'), true)
  assert.equal(plugin.__test.canReleasePanel({ ...baseSnap, state: 'attaching' }, 'external-app:com.apple.finder'), true)
  assert.equal(plugin.__test.canReleasePanel({ ...baseSnap, state: 'hostActive' }, 'external-app:com.apple.finder'), true)
  assert.equal(plugin.__test.canReleasePanel({ ...baseSnap, state: 'suspended' }, 'external-app:com.apple.finder'), true)
  assert.equal(plugin.__test.canReleasePanel({ ...baseSnap, state: 'idle' }, 'external-app:com.apple.finder'), false)
  assert.equal(plugin.__test.canReleasePanel({ ...baseSnap, state: 'detached' }, 'external-app:com.apple.finder'), false)
  assert.equal(plugin.__test.canReleasePanel({ ...baseSnap, state: 'error' }, 'external-app:com.apple.finder'), false)
  assert.equal(plugin.__test.canReleasePanel({ ...baseSnap, state: 'detached', session: null }, 'external-app:com.apple.finder'), false)
  assert.equal(
    plugin.__test.canReleasePanel({
      ...baseSnap,
      state: 'suspended',
      session: null,
      managedSessionIds: ['external-app:com.apple.finder', 'external-app:com.apple.calculator'],
    }, 'external-app:com.apple.finder'),
    true,
  )
  assert.equal(
    plugin.__test.canReleasePanel({
      ...baseSnap,
      state: 'liveAttached',
      managedSessionIds: ['external-app:com.apple.calculator'],
    }, 'external-app:com.apple.finder'),
    false,
  )
  assert.equal(
    plugin.__test.canReleasePanel({
      ...baseSnap,
      state: 'liveAttached',
      managedSessionIds: ['external-app:com.apple.calculator'],
    }, 'external-app:com.apple.calculator'),
    true,
  )

  let notifications = 0
  runtime.subscribe(() => {
    notifications += 1
  })
  runtime.publish(baseSnap)
  assert.equal(runtime.getSnapshot(), baseSnap)
  assert.equal(notifications, 1)

  const disposeFinder = runtime.registerActiveActions({
    sessionId: 'external-app:com.apple.finder',
    appName: 'Finder',
    realign: async () => {},
    popOut: async () => {},
  })
  assert.equal(runtime.getActiveActions()?.appName, 'Finder')

  const disposeCalc = runtime.registerActiveActions({
    sessionId: 'external-app:com.apple.calculator',
    appName: 'Calculator',
    realign: async () => {},
    popOut: async () => {},
  })
  assert.equal(runtime.getActiveActions()?.appName, 'Calculator')

  // Stale cleanup for previous panel must not clear newer panel's actions.
  disposeFinder()
  assert.equal(runtime.getActiveActions()?.appName, 'Calculator')

  disposeCalc()
  assert.equal(runtime.getActiveActions(), null)
  runtime.dispose()
})

test('auto-selects panel when activationRequest arrives and deduplicates seq', () => {
  const storage = makeMemoryStorage()
  plugin.__test.createAppStore(storage).add(FINDER_APP)
  const { ctx, effects, selectedPanels } = fakeContext('zh')
  const runtimeStore = plugin.__test.createProjectionRuntimeStore()
  const fakeApi = {
    status: async () => ({
      supported: true,
      platform: 'darwin',
      state: 'idle',
      permissions: { accessibility: true, screenRecording: false },
      dshPid: 1000,
      dshWindowFound: true,
      session: null,
      managedSessionIds: [],
      activationRequest: null,
      minSize: null,
      previewFrame: null,
      lastError: null,
    }),
    subscribe: () => () => {},
    requestPermissions: async () => ({}),
    setOptions: async () => ({ ok: true }),
    detach: async () => ({}),
    resolveApp: async () => ({ found: false, query: 'Finder' }),
  }

  plugin.apply(ctx, { storage, api: fakeApi, runtimeStore })

  const base = {
    supported: true,
    platform: 'darwin',
    state: 'liveAttached',
    permissions: { accessibility: true, screenRecording: false },
    dshPid: 1000,
    dshWindowFound: true,
    session: null,
    managedSessionIds: ['external-app:com.apple.finder'],
    minSize: null,
    previewFrame: null,
    lastError: null,
  }

  runtimeStore.publish({
    ...base,
    activationRequest: { sessionId: 'external-app:com.apple.finder', seq: 1 },
  })
  assert.deepEqual(selectedPanels, ['external-app:com.apple.finder'])

  // Duplicate seq or already-selected panel must not re-select.
  runtimeStore.publish({
    ...base,
    activationRequest: { sessionId: 'external-app:com.apple.finder', seq: 1 },
  })
  assert.deepEqual(selectedPanels, ['external-app:com.apple.finder'])

  // Unmounted sessionId is ignored cleanly.
  runtimeStore.publish({
    ...base,
    activationRequest: { sessionId: 'external-app:com.example.missing', seq: 2 },
  })
  assert.deepEqual(selectedPanels, ['external-app:com.apple.finder'])

  for (const effect of effects) effect.dispose()
  assert.deepEqual(selectedPanels, ['external-app:com.apple.finder', null])
  runtimeStore.publish({
    ...base,
    activationRequest: { sessionId: 'external-app:com.apple.finder', seq: 3 },
  })
  assert.deepEqual(selectedPanels, ['external-app:com.apple.finder', null])
  runtimeStore.dispose()
})

test('returns to previous non-external DSH panel on hostFocusRequest when toggle enabled', () => {
  const storage = makeMemoryStorage()
  plugin.__test.createAppStore(storage).add(FINDER_APP)
  storage.setItem(
    plugin.__test.PREFERENCES_STORAGE_KEY,
    JSON.stringify({ returnToPreviousPanel: false }),
  )
  const appStore = plugin.__test.createAppStore(storage)
  appStore.add({
    id: 'com.apple.calculator',
    query: 'Calculator',
    displayName: 'Calculator',
    bundleId: 'com.apple.calculator',
    appPath: '/System/Applications/Calculator.app',
  })

  const storageListeners = new Set<(event: { key: string | null }) => void>()
  const prevWindow = (globalThis as unknown as { window: Record<string, unknown> }).window
  prevWindow.addEventListener = (type: string, listener: (event: { key: string | null }) => void) => {
    if (type === 'storage') storageListeners.add(listener)
  }
  prevWindow.removeEventListener = (type: string, listener: (event: { key: string | null }) => void) => {
    if (type === 'storage') storageListeners.delete(listener)
  }

  try {
    const rejectPanels = new Set(['stale-panel'])
    const { ctx, effects, selectedPanels, setActivePanel, getActivePanel } = fakeContext('zh', { rejectPanels })
    const runtimeStore = plugin.__test.createProjectionRuntimeStore()
    const fakeApi = {
      status: async () => ({
        supported: true,
        platform: 'darwin',
        state: 'idle',
        permissions: { accessibility: true, screenRecording: false },
        dshPid: 1000,
        dshWindowFound: true,
        session: null,
        managedSessionIds: [],
        activationRequest: null,
        hostFocusRequest: null,
        minSize: null,
        previewFrame: null,
        lastError: null,
      }),
      subscribe: () => () => {},
      requestPermissions: async () => ({}),
      setOptions: async () => ({ ok: true }),
      detach: async () => ({}),
      resolveApp: async () => ({ found: false, query: 'Finder' }),
    }

    plugin.apply(ctx, { storage, api: fakeApi, runtimeStore })

    const base = {
      supported: true,
      platform: 'darwin',
      state: 'hostActive',
      permissions: { accessibility: true, screenRecording: false },
      dshPid: 1000,
      dshWindowFound: true,
      session: null,
      managedSessionIds: ['external-app:com.apple.finder', 'external-app:com.apple.calculator'],
      minSize: null,
      previewFrame: null,
      lastError: null,
    }

    // Disabled toggle ignores hostFocusRequest and consumes seq so enabling later does not replay it.
    setActivePanel('external-app:com.apple.finder')
    runtimeStore.publish({
      ...base,
      hostFocusRequest: { sessionId: 'external-app:com.apple.finder', seq: 1 },
    })
    assert.deepEqual(selectedPanels, [])
    assert.equal(getActivePanel(), 'external-app:com.apple.finder')

    // Enable toggle live via storage sync event + verify stale seq 1 is not replayed.
    storage.setItem(
      plugin.__test.PREFERENCES_STORAGE_KEY,
      JSON.stringify({ returnToPreviousPanel: true }),
    )
    for (const listener of storageListeners) {
      listener({ key: plugin.__test.PREFERENCES_STORAGE_KEY })
    }
    runtimeStore.publish({
      ...base,
      hostFocusRequest: { sessionId: 'external-app:com.apple.finder', seq: 1 },
    })
    assert.deepEqual(selectedPanels, [])

    // Next sequence event now jumps directly back to remembered Conversation (null).
    runtimeStore.publish({
      ...base,
      hostFocusRequest: { sessionId: 'external-app:com.apple.finder', seq: 2 },
    })
    assert.deepEqual(selectedPanels, [null])
    assert.equal(getActivePanel(), null)

    // Re-test live tracking of non-external panel ('plugins') & multi-app switching.
    for (const effect of effects) effect.dispose()
    runtimeStore.dispose()

    const liveRuntime = plugin.__test.createProjectionRuntimeStore()
    const second = fakeContext('zh', { rejectPanels })
    second.setActivePanel('plugins')
    plugin.apply(second.ctx, { storage, api: fakeApi, runtimeStore: liveRuntime })

    // Switching through two external apps must NOT overwrite the remembered non-external panel ('plugins').
    second.setActivePanel('external-app:com.apple.finder')
    second.setActivePanel('external-app:com.apple.calculator')

    // Mismatched sessionId must not navigate away.
    liveRuntime.publish({
      ...base,
      hostFocusRequest: { sessionId: 'external-app:com.apple.finder', seq: 1 },
    })
    assert.deepEqual(second.selectedPanels, [])

    // Matching hostFocusRequest returns directly to 'plugins'.
    liveRuntime.publish({
      ...base,
      hostFocusRequest: { sessionId: 'external-app:com.apple.calculator', seq: 2 },
    })
    assert.deepEqual(second.selectedPanels, ['plugins'])
    assert.equal(second.getActivePanel(), 'plugins')

    // Conversation (null) is preserved across external app switches.
    second.setActivePanel(null)
    second.setActivePanel('external-app:com.apple.finder')
    liveRuntime.publish({
      ...base,
      hostFocusRequest: { sessionId: 'external-app:com.apple.finder', seq: 3 },
    })
    assert.deepEqual(second.selectedPanels, ['plugins', null])

    // Works when external panel was entered via activationRequest auto-select from 'plugins'.
    second.setActivePanel('plugins')
    liveRuntime.publish({
      ...base,
      state: 'liveAttached',
      activationRequest: { sessionId: 'external-app:com.apple.finder', seq: 1 },
    })
    assert.equal(second.getActivePanel(), 'external-app:com.apple.finder')
    liveRuntime.publish({
      ...base,
      hostFocusRequest: { sessionId: 'external-app:com.apple.finder', seq: 4 },
    })
    assert.equal(second.getActivePanel(), 'plugins')

    // Fallback to Conversation (null) if a remembered panel throws when selected (e.g. removed panel).
    second.setActivePanel('stale-panel')
    second.setActivePanel('external-app:com.apple.finder')
    liveRuntime.publish({
      ...base,
      hostFocusRequest: { sessionId: 'external-app:com.apple.finder', seq: 5 },
    })
    assert.equal(second.getActivePanel(), null)

    for (const effect of second.effects) effect.dispose()
    liveRuntime.dispose()
  } finally {
    delete prevWindow.addEventListener
    delete prevWindow.removeEventListener
  }
})

function createFakeSessionEnv(options?: {
  initialSessionId?: string
  selectPanel?: (id: string | null) => void
  subagentAddresses?: Readonly<Record<string, unknown>>
}) {
  const counts = new Map<string, Map<string, number>>()
  const retiredIds: string[] = []
  const retainCalls: { target: unknown; source: string }[] = []
  const openSessionCalls: unknown[] = []
  const sessionIds = new Set<string>(['session-1', 'session-2', ...(options?.initialSessionId ? [options.initialSessionId] : [])])
  const archivedSessionIds: string[] = []
  const sessionListeners = new Set<() => void>()
  const workspaceListeners = new Set<() => void>()

  const retainedByRecord = (id: string): Record<string, number> => {
    const map = counts.get(id)
    if (!map) return {}
    const out: Record<string, number> = {}
    for (const [source, count] of map.entries()) {
      if (count > 0) out[source] = count
    }
    return out
  }

  const totalCount = (id: string): number => {
    let sum = 0
    for (const count of counts.get(id)?.values() ?? []) {
      sum += count
    }
    return sum
  }

  const buildSessionsSnapshot = () => {
    const byId: Record<string, { id: string; retainedBy: Record<string, number> }> = {}
    for (const id of sessionIds) {
      byId[id] = { id, retainedBy: retainedByRecord(id) }
    }
    return { byId }
  }

  const notifySessions = () => {
    for (const listener of sessionListeners) listener()
  }

  const notifyWorkspaces = () => {
    for (const listener of workspaceListeners) listener()
  }

  const targetSessionId = (target: unknown): string => {
    if (typeof target === 'string') return target
    if (typeof target === 'object' && target !== null && 'subagentId' in target) {
      const subId = (target as { subagentId: unknown }).subagentId
      if (typeof subId === 'string') return subId
    }
    throw new Error(`Unsupported target: ${String(target)}`)
  }

  const sessions = {
    list: {
      getSnapshot: buildSessionsSnapshot,
      subscribe(listener: () => void) {
        sessionListeners.add(listener)
        return () => {
          sessionListeners.delete(listener)
        }
      },
    },
    retain(target: unknown, { source }: { readonly source: string }) {
      const id = targetSessionId(target)
      sessionIds.add(id)
      retainCalls.push({ target, source })
      let map = counts.get(id)
      if (!map) {
        map = new Map<string, number>()
        counts.set(id, map)
      }
      map.set(source, (map.get(source) ?? 0) + 1)
      let released = false
      const ref = {
        sessionId: id,
        release() {
          if (released) return
          released = true
          const cur = map.get(source) ?? 0
          if (cur <= 1) map.delete(source)
          else map.set(source, cur - 1)
          if (totalCount(id) === 0) {
            retiredIds.push(id)
          }
          notifySessions()
        },
      }
      notifySessions()
      return ref
    },
    ...(options?.subagentAddresses !== undefined
      ? { subagentAddress: (id: string) => options.subagentAddresses?.[id] }
      : {}),
  }

  const workspaces = {
    list: {
      getSnapshot: () => ({ archivedSessionIds: [...archivedSessionIds] }),
      subscribe(listener: () => void) {
        workspaceListeners.add(listener)
        return () => {
          workspaceListeners.delete(listener)
        }
      },
    },
  }

  const uiWorkspace: {
    mainReference: { readonly sessionId: string; release(): void } | undefined
    openSession(target: unknown): void
  } = {
    mainReference: undefined,
    openSession(target: unknown) {
      openSessionCalls.push(target)
      const next = sessions.retain(target, { source: 'mainView' })
      const prev = uiWorkspace.mainReference
      uiWorkspace.mainReference = next
      prev?.release()
      options?.selectPanel?.(null)
    },
  }

  if (options?.initialSessionId !== undefined) {
    uiWorkspace.mainReference = sessions.retain(options.initialSessionId, { source: 'mainView' })
  }

  return {
    services: { uiWorkspace, sessions, workspaces },
    uiWorkspace,
    sessions,
    workspaces,
    retiredIds,
    retainCalls,
    openSessionCalls,
    retainedByRecord,
    totalCount,
    archiveSession(id: string) {
      if (!archivedSessionIds.includes(id)) {
        archivedSessionIds.push(id)
      }
      if (uiWorkspace.mainReference?.sessionId === id) {
        const prev = uiWorkspace.mainReference
        uiWorkspace.mainReference = undefined
        prev.release()
      }
      notifyWorkspaces()
    },
    deleteSession(id: string) {
      sessionIds.delete(id)
      notifySessions()
    },
  }
}

test('sessionFocusBridge suspends mainView while keeping session retained and handles invalidations safely', () => {
  const addr = { parentSessionId: 'session-1', subagentId: 'sub-1' }
  const env = createFakeSessionEnv({
    initialSessionId: 'session-1',
    subagentAddresses: { 'sub-1': addr },
  })
  const bridge = plugin.__test.createSessionFocusBridge({
    get: (name: string) => (env.services as Record<string, unknown>)[name],
  })

  // Suspending clears mainView without ever dropping referenceCount to 0.
  assert.equal(bridge.suspendIfNeeded(), true)
  assert.equal(env.uiWorkspace.mainReference, undefined)
  assert.equal(bridge.getSuspendedSessionId(), 'session-1')
  assert.deepEqual(env.retainedByRecord('session-1'), { [plugin.__test.KEEP_ALIVE_SOURCE]: 1 })
  assert.equal(env.totalCount('session-1'), 1)
  assert.deepEqual(env.retiredIds, [])

  // Idempotent while already suspended.
  assert.equal(bridge.suspendIfNeeded(), false)

  // Restoring reveals Conversation via openSession and releases keep-alive after mainView is held.
  assert.equal(bridge.restoreIfNeeded({ revealConversation: true }), true)
  assert.equal(bridge.getSuspendedSessionId(), null)
  assert.deepEqual(env.openSessionCalls, ['session-1'])
  assert.equal(env.uiWorkspace.mainReference?.sessionId, 'session-1')
  assert.deepEqual(env.retainedByRecord('session-1'), { mainView: 1 })
  assert.deepEqual(env.retiredIds, [])

  // Preserves subagent address target across suspend/restore.
  env.uiWorkspace.openSession(addr)
  assert.equal(env.uiWorkspace.mainReference?.sessionId, 'sub-1')
  assert.equal(bridge.suspendIfNeeded(), true)
  assert.deepEqual(env.retainedByRecord('sub-1'), { [plugin.__test.KEEP_ALIVE_SOURCE]: 1 })
  assert.equal(bridge.restoreIfNeeded({ revealConversation: false }), true)
  assert.equal(env.openSessionCalls.length, 2) // revealConversation: false must not call openSession
  assert.equal(env.uiWorkspace.mainReference?.sessionId, 'sub-1')
  assert.deepEqual(env.retainedByRecord('sub-1'), { mainView: 1 })

  // Switching explicitly to another session while suspended drops keep-alive without overwriting the new session.
  env.uiWorkspace.openSession('session-1')
  assert.equal(bridge.suspendIfNeeded(), true)
  env.uiWorkspace.openSession('session-2')
  assert.equal(bridge.getSuspendedSessionId(), null)
  assert.deepEqual(env.retainedByRecord('session-1'), {})
  assert.equal(env.uiWorkspace.mainReference?.sessionId, 'session-2')
  assert.equal(bridge.restoreIfNeeded({ revealConversation: true }), false)

  // Archiving or deleting the suspended session drops keep-alive and does not reopen it.
  env.uiWorkspace.openSession('session-1')
  assert.equal(bridge.suspendIfNeeded(), true)
  env.archiveSession('session-1')
  assert.equal(bridge.getSuspendedSessionId(), null)
  assert.equal(bridge.restoreIfNeeded({ revealConversation: true }), false)
  assert.equal(env.uiWorkspace.mainReference, undefined)

  env.uiWorkspace.openSession('session-2')
  assert.equal(bridge.suspendIfNeeded(), true)
  env.deleteSession('session-2')
  assert.equal(bridge.getSuspendedSessionId(), null)
  assert.equal(bridge.restoreIfNeeded({ revealConversation: true }), false)
  bridge.dispose()

  // Incompatible read-only uiWorkspace must fail closed without releasing mainRef or keeping stale keep-alive.
  const incompatibleEnv = createFakeSessionEnv({ initialSessionId: 'session-1' })
  let storedMain = incompatibleEnv.uiWorkspace.mainReference
  const readonlyUiWorkspace = {
    get mainReference() {
      return storedMain
    },
    set mainReference(_val: unknown) {
      throw new Error('readonly')
    },
    openSession: incompatibleEnv.uiWorkspace.openSession.bind(incompatibleEnv.uiWorkspace),
  }
  const origWarn = console.warn
  const warnings: unknown[] = []
  console.warn = (...args: unknown[]) => {
    warnings.push(args)
  }
  try {
    const safeBridge = plugin.__test.createSessionFocusBridge({
      get: (name: string) => (name === 'uiWorkspace' ? readonlyUiWorkspace : (incompatibleEnv.services as Record<string, unknown>)[name]),
    })
    assert.equal(safeBridge.suspendIfNeeded(), false)
    assert.equal(safeBridge.suspendIfNeeded(), false)
    assert.equal(warnings.length, 1) // warns at most once
    assert.equal(storedMain?.sessionId, 'session-1')
    assert.deepEqual(incompatibleEnv.retainedByRecord('session-1'), { mainView: 1 })
    storedMain = undefined
    safeBridge.dispose()
  } finally {
    console.warn = origWarn
  }
})

test('suspends DSH session focus on liveAttached external app and restores on return to conversation or unload', () => {
  const storage = makeMemoryStorage()
  plugin.__test.createAppStore(storage).add(FINDER_APP)
  const appStore = plugin.__test.createAppStore(storage)
  appStore.add({
    id: 'com.apple.calculator',
    query: 'Calculator',
    displayName: 'Calculator',
    bundleId: 'com.apple.calculator',
    appPath: '/System/Applications/Calculator.app',
  })

  let contextSelectPanel: ((id: string | null) => void) | undefined
  const env = createFakeSessionEnv({
    initialSessionId: 'session-1',
    selectPanel: (id) => contextSelectPanel?.(id),
  })
  const { ctx, effects, setActivePanel, getActivePanel } = fakeContext('zh', { services: env.services })
  contextSelectPanel = ctx.layout.selectPanel.bind(ctx.layout)
  const runtimeStore = plugin.__test.createProjectionRuntimeStore()
  const fakeApi = {
    status: async () => ({
      supported: true,
      platform: 'darwin',
      state: 'idle',
      permissions: { accessibility: true, screenRecording: false },
      dshPid: 1000,
      dshWindowFound: true,
      session: null,
      managedSessionIds: [],
      activationRequest: null,
      hostFocusRequest: null,
      minSize: null,
      previewFrame: null,
      lastError: null,
    }),
    subscribe: () => () => {},
    requestPermissions: async () => ({}),
    setOptions: async () => ({ ok: true }),
    detach: async () => ({}),
    resolveApp: async () => ({ found: false, query: 'Finder' }),
  }

  plugin.apply(ctx, { storage, api: fakeApi, runtimeStore })

  const finderSession = {
    sessionId: 'external-app:com.apple.finder',
    bundleId: 'com.apple.finder',
    pid: 770,
    cgWindowId: 42,
    ownership: 'attached',
    capability: { movable: true, resizable: true },
  }
  const calcSession = {
    sessionId: 'external-app:com.apple.calculator',
    bundleId: 'com.apple.calculator',
    pid: 771,
    cgWindowId: 43,
    ownership: 'attached',
    capability: { movable: true, resizable: true },
  }
  const baseSnap = {
    supported: true,
    platform: 'darwin',
    permissions: { accessibility: true, screenRecording: false },
    dshPid: 1000,
    dshWindowFound: true,
    minSize: null,
    previewFrame: null,
    lastError: null,
  }

  // Navigating to Finder while still attaching / hostActive keeps session-1 focused under mainView.
  setActivePanel('external-app:com.apple.finder')
  runtimeStore.publish({
    ...baseSnap,
    state: 'attaching',
    session: finderSession,
    managedSessionIds: [finderSession.sessionId],
  })
  assert.equal(env.uiWorkspace.mainReference?.sessionId, 'session-1')
  assert.deepEqual(env.retainedByRecord('session-1'), { mainView: 1 })

  // Once Finder reaches liveAttached, mainView drops to 0 while session-1 remains retained in memory.
  runtimeStore.publish({
    ...baseSnap,
    state: 'liveAttached',
    session: finderSession,
    managedSessionIds: [finderSession.sessionId],
  })
  assert.equal(env.uiWorkspace.mainReference, undefined)
  assert.deepEqual(env.retainedByRecord('session-1'), { [plugin.__test.KEEP_ALIVE_SOURCE]: 1 })

  // Switching to hostActive (e.g. hover sidebar or 3rd-party app) or another external app keeps session-1 unfocused.
  runtimeStore.publish({
    ...baseSnap,
    state: 'hostActive',
    session: finderSession,
    managedSessionIds: [finderSession.sessionId],
  })
  setActivePanel('external-app:com.apple.calculator')
  runtimeStore.publish({
    ...baseSnap,
    state: 'liveAttached',
    session: calcSession,
    managedSessionIds: [finderSession.sessionId, calcSession.sessionId],
  })
  assert.equal(env.uiWorkspace.mainReference, undefined)
  assert.deepEqual(env.retainedByRecord('session-1'), { [plugin.__test.KEEP_ALIVE_SOURCE]: 1 })

  // Returning to Conversation (null) restores session-1's mainView cleanly without retirement.
  setActivePanel(null)
  assert.equal(env.uiWorkspace.mainReference?.sessionId, 'session-1')
  assert.deepEqual(env.retainedByRecord('session-1'), { mainView: 1 })
  assert.deepEqual(env.retiredIds, [])

  // Works automatically with returnToPreviousPanel + hostFocusRequest too.
  storage.setItem(plugin.__test.PREFERENCES_STORAGE_KEY, JSON.stringify({ returnToPreviousPanel: true }))
  const secondRuntime = plugin.__test.createProjectionRuntimeStore()
  const secondEnv = createFakeSessionEnv({
    initialSessionId: 'session-1',
    selectPanel: (id) => secondCtx.ctx.layout.selectPanel(id),
  })
  const secondCtx = fakeContext('zh', { services: secondEnv.services })
  plugin.apply(secondCtx.ctx, { storage, api: fakeApi, runtimeStore: secondRuntime })

  secondCtx.setActivePanel('external-app:com.apple.finder')
  secondRuntime.publish({
    ...baseSnap,
    state: 'liveAttached',
    session: finderSession,
    managedSessionIds: [finderSession.sessionId],
  })
  assert.equal(secondEnv.uiWorkspace.mainReference, undefined)

  secondRuntime.publish({
    ...baseSnap,
    state: 'hostActive',
    session: finderSession,
    managedSessionIds: [finderSession.sessionId],
    hostFocusRequest: { sessionId: finderSession.sessionId, seq: 1 },
  })
  assert.equal(secondCtx.getActivePanel(), null)
  assert.equal(secondEnv.uiWorkspace.mainReference?.sessionId, 'session-1')
  assert.deepEqual(secondEnv.retainedByRecord('session-1'), { mainView: 1 })

  // Disposing plugin while user is on 'plugins' restores mainReference without leaving 'plugins'.
  secondCtx.setActivePanel('external-app:com.apple.finder')
  secondRuntime.publish({
    ...baseSnap,
    state: 'liveAttached',
    session: finderSession,
    managedSessionIds: [finderSession.sessionId],
  })
  secondCtx.setActivePanel('plugins')
  assert.equal(secondEnv.uiWorkspace.mainReference, undefined)
  for (const effect of secondCtx.effects) effect.dispose()
  assert.equal(secondCtx.getActivePanel(), 'plugins')
  assert.equal(secondEnv.uiWorkspace.mainReference?.sessionId, 'session-1')
  assert.deepEqual(secondEnv.retainedByRecord('session-1'), { mainView: 1 })

  for (const effect of effects) effect.dispose()
  assert.equal(getActivePanel(), null)
  runtimeStore.dispose()
  secondRuntime.dispose()
})

test('pushes configured apps on macOS startup and re-syncs roster changes into runtimeStore', async () => {
  const storage = makeMemoryStorage()
  const storageListeners = new Set<(event: { key: string | null }) => void>()
  const prevWindow = (globalThis as unknown as { window: Record<string, unknown> }).window
  const prevDoc = (globalThis as unknown as { document?: unknown }).document
  prevWindow.addEventListener = (type: string, listener: (event: { key: string | null }) => void) => {
    if (type === 'storage') storageListeners.add(listener)
  }
  prevWindow.removeEventListener = (type: string, listener: (event: { key: string | null }) => void) => {
    if (type === 'storage') storageListeners.delete(listener)
  }
  ;(globalThis as unknown as { document: unknown }).document = {
    documentElement: { dataset: { platform: 'darwin' } },
  }

  try {
    const syncCalls: { apps: readonly { sessionId: string; bundleId: string; appPath?: string }[] }[] = []
    const { ctx, effects } = fakeContext('zh')
    const runtimeStore = plugin.__test.createProjectionRuntimeStore()
    const fakeApi = {
      status: async () => ({
        supported: true,
        platform: 'darwin',
        state: 'idle',
        permissions: { accessibility: true, screenRecording: false },
        dshPid: 1000,
        dshWindowFound: true,
        session: null,
        managedSessionIds: [],
        activationRequest: null,
        hostFocusRequest: null,
        minSize: null,
        previewFrame: null,
        lastError: null,
      }),
      subscribe: () => () => {},
      requestPermissions: async () => ({}),
      setOptions: async () => ({ ok: true }),
      detach: async () => ({}),
      resolveApp: async () => ({ found: false, query: 'Finder' }),
      syncApps: async (input: { apps: readonly { sessionId: string; bundleId: string; appPath?: string }[] }) => {
        syncCalls.push(input)
        return {
          supported: true,
          platform: 'darwin',
          state: 'idle',
          permissions: { accessibility: true, screenRecording: false },
          dshPid: 1000,
          dshWindowFound: true,
          session: null,
          managedSessionIds: input.apps.map((app) => app.sessionId),
          minSize: null,
          previewFrame: null,
          lastError: null,
        }
      },
    }

    plugin.apply(ctx, { storage, api: fakeApi, runtimeStore })
    await Promise.resolve()

    // An empty roster leaves the native helper unstarted.
    assert.equal(syncCalls.length, 0)
    const externalStore = plugin.__test.createAppStore(storage)
    const notifyStorage = async () => {
      for (const listener of storageListeners) listener({ key: plugin.__test.APPS_STORAGE_KEY })
      await Promise.resolve()
    }

    // The first app syncs at once and makes its pre-existing open window releasable.
    externalStore.add(FINDER_APP)
    await notifyStorage()
    assert.equal(syncCalls.length, 1)
    assert.deepEqual(syncCalls[0]?.apps.map((a) => a.bundleId), ['com.apple.finder'])
    assert.equal(plugin.__test.canReleasePanel(runtimeStore.getSnapshot(), 'external-app:com.apple.finder'), true)

    // Adding an app via storage sync pushes the updated roster automatically.
    externalStore.add({
      id: 'com.apple.calculator',
      query: 'Calculator',
      displayName: 'Calculator',
      bundleId: 'com.apple.calculator',
      appPath: '/System/Applications/Calculator.app',
    })
    await notifyStorage()

    assert.equal(syncCalls.length, 2)
    assert.deepEqual(syncCalls[1]?.apps.map((a) => a.bundleId), ['com.apple.finder', 'com.apple.calculator'])
    assert.equal(plugin.__test.canReleasePanel(runtimeStore.getSnapshot(), 'external-app:com.apple.calculator'), true)

    // Clearing the list still reaches the host, so it can drop the removed apps.
    externalStore.remove('com.apple.finder')
    externalStore.remove('com.apple.calculator')
    await notifyStorage()
    assert.deepEqual(syncCalls.at(-1)?.apps, [])

    for (const effect of effects) effect.dispose()
    runtimeStore.dispose()

    // A saved roster syncs on startup.
    externalStore.add(FINDER_APP)
    const nextCtx = fakeContext('zh')
    const nextRuntime = plugin.__test.createProjectionRuntimeStore()
    syncCalls.length = 0
    plugin.apply(nextCtx.ctx, { storage, api: fakeApi, runtimeStore: nextRuntime })
    await Promise.resolve()
    assert.deepEqual(syncCalls.map((call) => call.apps.map((a) => a.bundleId)), [['com.apple.finder']])
    for (const effect of nextCtx.effects) effect.dispose()
    nextRuntime.dispose()
  } finally {
    delete prevWindow.addEventListener
    delete prevWindow.removeEventListener
    if (prevDoc === undefined) {
      delete (globalThis as unknown as { document?: unknown }).document
    } else {
      ;(globalThis as unknown as { document?: unknown }).document = prevDoc
    }
  }
})

test('apply ignores non-option SyncedConfig proxies passed by DSH 0.2.3 client boot', () => {
  const { ctx, effects } = fakeContext('zh')
  const syncedConfigProxy = new Proxy({}, {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined
      return new Proxy({}, {})
    },
  })
  const prevDoc = (globalThis as unknown as { document?: unknown }).document
  ;(globalThis as unknown as { document?: unknown }).document = {
    dataset: { platform: 'darwin' },
    documentElement: { dataset: { platform: 'darwin' } },
    head: null,
  }
  try {
    assert.doesNotThrow(() => {
      plugin.apply(ctx, syncedConfigProxy as never)
    })
    for (const effect of effects.reverse()) effect.dispose()
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as unknown as { document?: unknown }).document
    } else {
      ;(globalThis as unknown as { document?: unknown }).document = prevDoc
    }
  }
})

function idleDarwinSnapshot(managedSessionIds: readonly string[] = []) {
  return {
    supported: true,
    platform: 'darwin',
    state: 'idle',
    permissions: { accessibility: true, screenRecording: false },
    dshPid: 1000,
    dshWindowFound: true,
    session: null,
    managedSessionIds,
    minSize: null,
    previewFrame: null,
    lastError: null,
  }
}

function loadPluginWithRenderProbe() {
  const pendingEffects: (() => void)[] = []
  const node = (type: unknown, props: Record<string, unknown> | null) => ({ type, props: props ?? {} })
  const primitive = (props?: { children?: unknown }) => props?.children ?? null
  const renderedPlugin = registration!.factory((id) => {
    if (id === 'react/jsx-runtime') return { jsx: node, jsxs: node, Fragment: Symbol('Fragment') }
    if (id === 'react-dom') return { createPortal: (v: unknown) => v }
    if (id === 'react') {
      return {
        createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) =>
          node(type, { ...(props ?? {}), ...(children.length > 0 ? { children } : {}) }),
        useCallback: (fn: unknown) => fn,
        useEffect: (fn: () => void) => { pendingEffects.push(fn) },
        useMemo: (fn: () => unknown) => fn(),
        useRef: (v: unknown) => ({ current: v }),
        useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
        useSyncExternalStore: (_sub: unknown, getSnap: () => unknown) => getSnap(),
      }
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') {
      return new Proxy({}, { get: () => primitive })
    }
    throw new Error(`Unexpected runtime require: ${id}`)
  })

  const collectText = (tree: unknown): string => {
    if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
    if (Array.isArray(tree)) return tree.map(collectText).join(' ')
    if (tree !== null && typeof tree === 'object') {
      const el = tree as { type?: unknown; props?: Record<string, unknown> }
      if (typeof el.type === 'function') return collectText((el.type as (p: unknown) => unknown)(el.props ?? {}))
      if (el.props !== undefined) {
        return ['children', 'heading', 'title', 'description']
          .map((key) => collectText(el.props![key]))
          .join(' ')
      }
    }
    return ''
  }

  const flushEffects = () => {
    const cleanups: (() => void)[] = []
    for (const run of pendingEffects.splice(0)) {
      const cleanup = run()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    }
    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }

  return { renderedPlugin, collectText, flushEffects }
}

test('skips projection requests and unusable settings in macOS web browsers and non-darwin desktops while keeping saved apps removable', async () => {
  const prevWindow = (globalThis as unknown as { window: Record<string, unknown> }).window
  const prevDoc = (globalThis as unknown as { document?: unknown }).document
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

  prevWindow.addEventListener = () => {}
  prevWindow.removeEventListener = () => {}
  Object.defineProperty(globalThis, 'navigator', {
    value: { platform: 'MacIntel' },
    configurable: true,
    enumerable: true,
  })

  const environments: readonly { readonly label: string; readonly dataset: Record<string, string | undefined> }[] = [
    { label: 'macOS web browser (no data-platform)', dataset: {} },
    { label: 'Windows DSH desktop', dataset: { platform: 'win32' } },
    { label: 'Linux DSH desktop', dataset: { platform: 'linux' } },
  ]

  try {
    for (const env of environments) {
      ;(globalThis as unknown as { document: unknown }).document = {
        documentElement: { dataset: env.dataset, getAttribute: () => null },
      }
      const { renderedPlugin, collectText, flushEffects } = loadPluginWithRenderProbe()
      const storage = makeMemoryStorage()
      renderedPlugin.__test.createAppStore(storage).add(FINDER_APP)
      const { ctx, effects, slots } = fakeContext('zh')
      const runtimeStore = renderedPlugin.__test.createProjectionRuntimeStore()
      const calls: string[] = []
      const fakeApi = {
        status: async () => { calls.push('status'); return idleDarwinSnapshot() },
        connect: async () => { calls.push('connect'); return idleDarwinSnapshot() },
        subscribe: () => { calls.push('subscribe'); return () => {} },
        requestPermissions: async () => idleDarwinSnapshot(),
        setOptions: async () => { calls.push('setOptions'); return { ok: true } },
        detach: async () => { calls.push('detach'); return idleDarwinSnapshot() },
        resolveApp: async () => { calls.push('resolveApp'); return { found: false, query: 'Finder' } },
        syncApps: async () => { calls.push('syncApps'); return idleDarwinSnapshot() },
      }

      renderedPlugin.apply(ctx, { storage, api: fakeApi, runtimeStore })
      await Promise.resolve()

      const sidebarEntries = slots.get('sidebar.panellist') ?? []
      const mainEntries = slots.get('main') ?? []
      const configEntries = slots.get('plugins.bundle.config') ?? []
      assert.equal(sidebarEntries.length, 1, env.label)
      assert.equal(sidebarEntries[0]!.options.id, 'external-app:com.apple.finder', env.label)
      assert.equal(mainEntries.length, 1, env.label)
      assert.equal(configEntries.length, 1, env.label)
      assert.deepEqual(calls, [], `${env.label}: expected zero startup projection calls`)

      const translate = ctx.locale.bind('dsh-macos-window-projection')

      // Sidebar launcher icon must not subscribe to SSE in unsupported environments.
      collectText((sidebarEntries[0]!.component as (p: Record<string, unknown>) => unknown)({ size: 16, active: false, t: translate }))
      flushEffects()()
      assert.deepEqual(calls, [], `${env.label}: sidebar icon must not subscribe`)

      // Main panel shows desktop-only guidance without firing host requests.
      const mainText = collectText((mainEntries[0]!.component as (p: Record<string, unknown>) => unknown)({ t: translate }))
      flushEffects()()
      assert.ok(mainText.includes(translate('hintDesktopOnlyTitle')), `${env.label}: missing desktop-only title`)
      assert.ok(mainText.includes(translate('hintDesktopOnlyDesc')), `${env.label}: missing desktop-only desc`)
      assert.deepEqual(calls, [], `${env.label}: main panel must skip host requests`)

      // Plugin details shows desktop-only permission guidance without calling status/SSE.
      const renderSettings = () => {
        const text = collectText((configEntries[0]!.component as (p: Record<string, unknown>) => unknown)({ view: 'page', t: translate }))
        flushEffects()()
        return text
      }
      const settingsText = renderSettings()
      assert.ok(settingsText.includes(translate('hintDesktopOnlyTitle')), `${env.label}: missing desktop-only title in settings`)
      assert.ok(settingsText.includes(translate('hintDesktopOnlyDesc')), `${env.label}: missing desktop-only desc in settings`)
      // A saved app stays listed so it can be removed; controls that cannot take effect are absent.
      assert.ok(settingsText.includes('Finder'), `${env.label}: saved app must stay removable`)
      for (const key of ['settingFocusTitle', 'settingAutoFocusLabel', 'settingDragModeLabel', 'settingInputDesc', 'settingAdd']) {
        assert.ok(!settingsText.includes(translate(key)), `${env.label}: ${key} cannot take effect here`)
      }
      assert.deepEqual(calls, [], `${env.label}: settings page must skip status/SSE`)

      for (const effect of effects) effect.dispose()
      runtimeStore.dispose()
    }
  } finally {
    delete prevWindow.addEventListener
    delete prevWindow.removeEventListener
    if (prevDoc === undefined) {
      delete (globalThis as unknown as { document?: unknown }).document
    } else {
      ;(globalThis as unknown as { document?: unknown }).document = prevDoc
    }
    if (prevNavigatorDesc === undefined) {
      delete (globalThis as unknown as { navigator?: unknown }).navigator
    } else {
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc)
    }
  }
})

test('remembers a preference the Host did not receive until a later request delivers it', async () => {
  const { createPreferencesStore, createOptionsDelivery } = registration!.factory(() => ({})).__test
  const preferences = createPreferencesStore(makeMemoryStorage())
  const requests: { readonly options: unknown; readonly settle: (ok: boolean) => void }[] = []
  const delivery = createOptionsDelivery(preferences, {
    setOptions: options => new Promise((resolve, reject) => {
      requests.push({ options, settle: ok => { ok ? resolve({ ok: true }) : reject(new Error('offline')) } })
    }),
  })
  const change = (enabled: boolean) => {
    preferences.setPreviewEnabled(enabled)
    return delivery.send('previewEnabled')
  }

  const lost = change(true)
  requests[0]!.settle(false)
  await lost
  assert.deepEqual(delivery.getSnapshot(), { key: 'previewEnabled', retrying: false })

  // A failed retry keeps the notice, and the next change carries the lost one along.
  const retry = delivery.send()
  assert.deepEqual(delivery.getSnapshot(), { key: 'previewEnabled', retrying: true })
  requests[1]!.settle(false)
  await retry
  assert.deepEqual(delivery.getSnapshot(), { key: 'previewEnabled', retrying: false })
  preferences.setWindowDragMode('free')
  const next = delivery.send('windowDragMode')
  assert.deepEqual(requests[2]!.options, {
    autoFocusOnHover: true, previewEnabled: true, windowDragMode: 'free', returnToPreviousPanel: false,
  })
  requests[2]!.settle(true)
  await next
  assert.equal(delivery.getSnapshot(), null)

  // Only the outcome for the current preferences counts, whichever request settles last.
  const stale = change(false)
  const current = change(true)
  requests[4]!.settle(true)
  await current
  requests[3]!.settle(false)
  await stale
  assert.equal(delivery.getSnapshot(), null, 'a superseded failure raises no notice')
  const superseded = change(false)
  const failing = change(true)
  requests[6]!.settle(false)
  await failing
  requests[5]!.settle(true)
  await superseded
  assert.equal(delivery.getSnapshot()?.key, 'previewEnabled', 'a superseded success hides no notice')

  // An app sync delivers the same options, but only if they are still current.
  delivery.delivered({ ...preferences.getSnapshot() })
  assert.notEqual(delivery.getSnapshot(), null)
  delivery.delivered(preferences.getSnapshot())
  assert.equal(delivery.getSnapshot(), null)
})

test('the focus settings say where they are saved and offer a retry when the Host does not receive a change', async () => {
  const prevDoc = (globalThis as unknown as { document?: unknown }).document
  ;(globalThis as unknown as { document: unknown }).document = {
    documentElement: { dataset: { platform: 'darwin' }, getAttribute: () => null },
  }
  try {
    const { renderedPlugin, collectText } = loadPluginWithRenderProbe()
    const { ctx, effects, slots } = fakeContext('zh')
    const runtimeStore = renderedPlugin.__test.createProjectionRuntimeStore()
    let online = false
    const sent: Record<string, unknown>[] = []
    renderedPlugin.apply(ctx, {
      storage: makeMemoryStorage(),
      runtimeStore,
      api: {
        status: async () => idleDarwinSnapshot(),
        subscribe: () => () => {},
        detach: async () => idleDarwinSnapshot(),
        setOptions: async (options: Record<string, unknown>) => {
          sent.push(options)
          if (!online) throw new Error('offline')
          return { ok: true }
        },
      },
    })
    const translate = ctx.locale.bind('dsh-macos-window-projection')
    const settings = slots.get('plugins.bundle.config')![0]!.component as (p: Record<string, unknown>) => unknown
    const render = () => settings({ view: 'page', t: translate })
    const find = (tree: unknown, matches: (props: Record<string, unknown>) => boolean): Record<string, unknown> | undefined => {
      if (Array.isArray(tree)) return tree.map(child => find(child, matches)).find(found => found !== undefined)
      if (tree === null || typeof tree !== 'object') return undefined
      const { type, props = {} } = tree as { type?: unknown; props?: Record<string, unknown> }
      if (matches(props)) return props
      const nested = [props.children, props.control]
      if (typeof type === 'function') nested.push((type as (p: unknown) => unknown)(props))
      return find(nested, matches)
    }
    const settle = () => new Promise(resolve => setImmediate(resolve))
    const notice = translate('settingUndelivered')

    assert.ok(collectText(render()).includes(translate('localOnly')))
    assert.ok(!collectText(render()).includes(notice))

    const toggle = find(render(), props => props.label === translate('settingAutoFocusLabel') && 'checked' in props)!
    assert.equal(toggle.checked, true)
    ;(toggle.onChange as (next: boolean) => void)(false)
    await settle()
    assert.ok(collectText(render()).includes(notice), 'a lost change is reported')

    online = true
    const retry = find(render(), props => 'data-dsh-wp-retry' in props)!
    ;(retry.onClick as () => void)()
    await settle()
    assert.ok(!collectText(render()).includes(notice), 'a delivered retry clears the report')
    assert.deepEqual(sent.map(options => options.autoFocusOnHover), [false, false])

    for (const effect of effects) effect.dispose()
    runtimeStore.dispose()
  } finally {
    if (prevDoc === undefined) delete (globalThis as unknown as { document?: unknown }).document
    else (globalThis as unknown as { document?: unknown }).document = prevDoc
  }
})
