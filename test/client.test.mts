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
      createProjectionRuntimeStore: () => {
        getSnapshot(): unknown
        getActiveActions(): { sessionId: string; appName: string; realign: () => Promise<void>; popOut: () => Promise<void> } | null
        subscribe(listener: () => void): () => void
        publish(next: unknown): void
        registerActiveActions(actions: { sessionId: string; appName: string; realign: () => Promise<void>; popOut: () => Promise<void> }): () => void
        dispose(): void
      }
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

function fakeContext(localeCode: 'zh' | 'en' = 'zh', options?: { rejectPanels?: ReadonlySet<string> }) {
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

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject), 'inject must be an array')
  assert.deepEqual([...plugin.inject].sort(), ['layout', 'locale', 'slots'])
})

test('registers detail settings, dynamic per-app sidebar launchers, handles removal & teardown', () => {
  const storage = makeMemoryStorage()
  const { ctx, effects, locales, slots, selectedPanels, setActivePanel } = fakeContext('zh')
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

  // Initial Finder entry registered directly below Plugins (order 1)
  const initialPanels = slots.get('sidebar.panellist') ?? []
  assert.equal(initialPanels.length, 1)
  assert.equal(initialPanels[0]!.options.id, 'external-app:com.apple.finder')
  assert.equal(initialPanels[0]!.options.order, 1)
  assert.equal((initialPanels[0]!.options.label as () => string)(), '打开 Finder')

  // Adding a second app via storage + sync adds a second sidebar launcher & main panel dynamically
  const seeded = JSON.parse(storage.getItem(plugin.__test.APPS_STORAGE_KEY) ?? '[]') as unknown[]
  assert.equal(seeded.length, 0) // default is only persisted once mutated

  const secondStore = plugin.__test.createAppStore(storage)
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

  // Re-test live dynamic reconciliation through storage sync event / same store instance
  const storeCtx = fakeContext('zh')
  plugin.apply(storeCtx.ctx, { storage, api: fakeApi })
  const twoPanels = storeCtx.slots.get('sidebar.panellist') ?? []
  assert.equal(twoPanels.length, 2)
  assert.equal(twoPanels[0]!.options.id, 'external-app:com.apple.finder')
  assert.equal(twoPanels[0]!.options.order, 1)
  assert.equal(twoPanels[1]!.options.id, 'external-app:com.apple.calculator')
  assert.equal(twoPanels[1]!.options.order, 1.01)
  assert.equal((twoPanels[1]!.options.label as () => string)(), '打开 计算器')

  // Removing an active app navigates back to conversation and cleans up slots
  setActivePanel('external-app:com.apple.finder')
  for (const effect of effects) effect.dispose()
  assert.deepEqual(selectedPanels, [null])
  assert.equal(locales.has('dsh-macos-window-projection'), false)
  assert.equal((slots.get('plugins.bundle.config') ?? []).length, 0)
  assert.equal((slots.get('sidebar.panellist.actions') ?? []).length, 0)
  assert.equal((slots.get('sidebar.panellist') ?? []).length, 0)
  assert.equal((slots.get('main') ?? []).length, 0)

  for (const effect of storeCtx.effects) effect.dispose()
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

  assert.equal(plugin.__test.statusToneForPanel(baseSnap, 'external-app:com.apple.finder', false), null)
  assert.equal(plugin.__test.statusToneForPanel(baseSnap, 'external-app:com.apple.finder', true), 'live')
  assert.equal(plugin.__test.statusToneForPanel(baseSnap, 'external-app:com.apple.calculator', true), null)
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'hostActive' }, 'external-app:com.apple.finder', true), 'active')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'attaching' }, 'external-app:com.apple.finder', true), 'attaching')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'permissionRequired' }, 'external-app:com.apple.finder', true), 'warn')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'suspended' }, 'external-app:com.apple.finder', true), 'warn')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'error' }, 'external-app:com.apple.finder', true), 'error')
  assert.equal(plugin.__test.statusToneForPanel({ ...baseSnap, state: 'detached', session: null }, 'external-app:com.apple.finder', true), null)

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
