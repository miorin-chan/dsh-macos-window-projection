import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertEightLocaleParity,
  createMemoryStorage,
  createObservableSource,
  createTestContext,
  installDomEnvironment,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'

interface ClientPluginExport {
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

const bundle = loadClientBundle<ClientPluginExport>(new URL('../client.js', import.meta.url), {
  expectedId: '@miorin/dsh-macos-window-projection',
})
const plugin = bundle.plugin

function fakeContext(
  localeCode: 'zh' | 'en' = 'zh',
  options?: {
    rejectPanels?: ReadonlySet<string>
    services?: Readonly<Record<string, unknown>>
  },
) {
  const selectedPanels: (string | null)[] = []
  const panelInfo = createObservableSource<{ activePanelId: string | null }>({ activePanelId: null })
  const layout = {
    panelInfo,
    selectPanel(id: string | null) {
      if (id !== null && options?.rejectPanels?.has(id)) {
        throw new Error(`Unknown panel: ${id}`)
      }
      panelInfo.set({ activePanelId: id })
      selectedPanels.push(id)
    },
  }
  const ctx = createTestContext({
    activeLocale: localeCode,
    services: {
      ...options?.services,
      layout,
    },
  })

  return {
    ctx,
    panelInfo,
    selectedPanels,
    getActivePanel: () => panelInfo.getSnapshot().activePanelId,
    setActivePanel(id: string | null) {
      panelInfo.set({ activePanelId: id })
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
  const storage = createMemoryStorage()
  const { ctx, panelInfo } = fakeContext('zh')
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
  assert.ok(ctx.locale.hasNamespace('dsh-macos-window-projection'))
  const registeredLocales = ctx.locale.getNamespace('dsh-macos-window-projection')!
  assertEightLocaleParity(registeredLocales)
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
  const configEntries = ctx.slots.entries('plugins.bundle.config')
  assert.equal(configEntries.length, 1)
  assert.equal(configEntries[0]!.options.key, '@miorin/dsh-macos-window-projection')

  const actionEntries = ctx.slots.entries('sidebar.panellist.actions')
  assert.equal(actionEntries.length, 1)
  assert.equal(actionEntries[0]!.options.id, 'dsh-macos-window-projection:actions')

  // A fresh install, unreadable data, and blocked storage all start without any app
  assert.equal(ctx.slots.entries('sidebar.panellist').length, 0)
  assert.equal(ctx.slots.entries('main').length, 0)
  assert.equal(storage.getItem(plugin.__test.APPS_STORAGE_KEY), null)
  const corrupt = createMemoryStorage()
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
  const twoPanels = storeCtx.ctx.slots.entries('sidebar.panellist')
  assert.equal(twoPanels.length, 2)
  assert.equal(twoPanels[0]!.options.id, 'external-app:com.apple.finder')
  assert.equal(twoPanels[0]!.options.order, 1)
  assert.equal((twoPanels[0]!.options.label as () => string)(), '打开 Finder')
  assert.equal(twoPanels[1]!.options.id, 'external-app:com.apple.calculator')
  assert.equal(twoPanels[1]!.options.order, 1.01)
  assert.equal((twoPanels[1]!.options.label as () => string)(), '打开 计算器')

  // Removing an active app navigates back to conversation and cleans up slots
  storeCtx.setActivePanel('external-app:com.apple.finder')
  storeCtx.ctx.disposeSync()
  assert.deepEqual(storeCtx.selectedPanels, [null])
  assert.equal(storeCtx.ctx.slots.entries('sidebar.panellist').length, 0)
  assert.equal(storeCtx.ctx.slots.entries('main').length, 0)
  storeCtx.ctx.assertClean([storeCtx.panelInfo])
  ctx.disposeSync()
  assert.equal(ctx.locale.hasNamespace('dsh-macos-window-projection'), false)
  assert.equal(ctx.slots.entries('plugins.bundle.config').length, 0)
  assert.equal(ctx.slots.entries('sidebar.panellist.actions').length, 0)
  assert.equal(ctx.slots.entries('sidebar.panellist').length, 0)
  assert.equal(ctx.slots.entries('main').length, 0)
  ctx.assertClean([panelInfo])

  assert.equal(detachedCalls.length, 0)
})

test('preferences store defaults hover focus on, preview/return off, and drag mode lock; persists toggles cleanly', () => {
  const storage = createMemoryStorage()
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
  const storage = createMemoryStorage()
  plugin.__test.createAppStore(storage).add(FINDER_APP)
  const { ctx, panelInfo, selectedPanels } = fakeContext('zh')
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

  ctx.disposeSync()
  ctx.assertClean([panelInfo])
  assert.deepEqual(selectedPanels, ['external-app:com.apple.finder', null])
  runtimeStore.publish({
    ...base,
    activationRequest: { sessionId: 'external-app:com.apple.finder', seq: 3 },
  })
  assert.deepEqual(selectedPanels, ['external-app:com.apple.finder', null])
  runtimeStore.dispose()
})

test('returns to previous non-external DSH panel on hostFocusRequest when toggle enabled', (t) => {
  const storage = createMemoryStorage()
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

  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  t.after(dom.restore)

  const rejectPanels = new Set(['stale-panel'])
  const { ctx, panelInfo, selectedPanels, setActivePanel, getActivePanel } = fakeContext('zh', { rejectPanels })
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
  dom.dispatchStorageEvent({ key: plugin.__test.PREFERENCES_STORAGE_KEY })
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
  ctx.disposeSync()
  ctx.assertClean([panelInfo])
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

  second.ctx.disposeSync()
  second.ctx.assertClean([second.panelInfo])
  liveRuntime.dispose()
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
  const storage = createMemoryStorage()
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
  const { ctx, panelInfo, setActivePanel, getActivePanel } = fakeContext('zh', { services: env.services })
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
  secondCtx.ctx.disposeSync()
  secondCtx.ctx.assertClean([secondCtx.panelInfo])
  assert.equal(secondCtx.getActivePanel(), 'plugins')
  assert.equal(secondEnv.uiWorkspace.mainReference?.sessionId, 'session-1')
  assert.deepEqual(secondEnv.retainedByRecord('session-1'), { mainView: 1 })

  ctx.disposeSync()
  ctx.assertClean([panelInfo])
  assert.equal(getActivePanel(), null)
  runtimeStore.dispose()
  secondRuntime.dispose()
})

test('pushes configured apps on macOS startup and re-syncs roster changes into runtimeStore', async (t) => {
  const storage = createMemoryStorage()
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  t.after(dom.restore)
  dom.document.documentElement.dataset.platform = 'darwin'

  const syncCalls: { apps: readonly { sessionId: string; bundleId: string; appPath?: string }[] }[] = []
  const { ctx, panelInfo } = fakeContext('zh')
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
    dom.dispatchStorageEvent({ key: plugin.__test.APPS_STORAGE_KEY })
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

  ctx.disposeSync()
  ctx.assertClean([panelInfo])
  runtimeStore.dispose()

  // A saved roster syncs on startup.
  externalStore.add(FINDER_APP)
  const nextCtx = fakeContext('zh')
  const nextRuntime = plugin.__test.createProjectionRuntimeStore()
  syncCalls.length = 0
  plugin.apply(nextCtx.ctx, { storage, api: fakeApi, runtimeStore: nextRuntime })
  await Promise.resolve()
  assert.deepEqual(syncCalls.map((call) => call.apps.map((a) => a.bundleId)), [['com.apple.finder']])
  nextCtx.ctx.disposeSync()
  nextCtx.ctx.assertClean([nextCtx.panelInfo])
  nextRuntime.dispose()
})

test('apply ignores non-option SyncedConfig proxies passed by DSH 0.2.3 client boot', (t) => {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  t.after(dom.restore)
  dom.document.documentElement.dataset.platform = 'darwin'
  Object.defineProperty(dom.document, 'head', { value: null, configurable: true })
  const { ctx, panelInfo } = fakeContext('zh')
  const syncedConfigProxy = new Proxy({}, {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined
      return new Proxy({}, {})
    },
  })
  assert.doesNotThrow(() => {
    plugin.apply(ctx, syncedConfigProxy as never)
  })
  ctx.disposeSync()
  ctx.assertClean([panelInfo])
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

function projectionPanel(t: import('node:test').TestContext, api: {
  status(): Promise<unknown>
  connect(input: { sessionId: string }): Promise<unknown>
  focus?(): Promise<unknown>
  requestPermissions?(kind: string): Promise<unknown>
  detach?(): Promise<unknown>
}, preferences?: { previewEnabled: boolean }) {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  dom.document.documentElement.dataset.platform = 'darwin'
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 800, 600)
  const storage = createMemoryStorage()
  if (preferences) storage.setItem(plugin.__test.PREFERENCES_STORAGE_KEY, JSON.stringify(preferences))
  const apps = plugin.__test.createAppStore(storage)
  apps.add(FINDER_APP)
  apps.add({
    id: 'com.apple.calculator', query: 'Calculator', displayName: 'Calculator',
    bundleId: 'com.apple.calculator', appPath: '/System/Applications/Calculator.app',
  })
  const { ctx, panelInfo } = fakeContext('zh')
  const runtimeStore = plugin.__test.createProjectionRuntimeStore()
  const roots = bundle.createRootManager()
  t.after(async () => {
    await roots.unmountAllAsync()
    ctx.disposeSync()
    dom.restore()
    ctx.assertClean([panelInfo])
  })
  plugin.apply(ctx, {
    storage, runtimeStore,
    api: { subscribe: () => () => {}, suspend: async () => {}, detach: async () => {}, ...api },
  })
  return {
    roots, runtimeStore,
    translate: ctx.locale.bind('dsh-macos-window-projection'),
    mount: (bundleId = FINDER_APP.bundleId) => {
      const entry = ctx.slots.entries('main').find(item => item.options.key === `external-app:${bundleId}`)
      assert.ok(entry)
      return roots.mountSlotAsync(entry, { locale: ctx.locale })
    },
  }
}

function liveWindow(bundleId = FINDER_APP.bundleId) {
  return {
    ...idleDarwinSnapshot(), state: 'liveAttached',
    session: { sessionId: `external-app:${bundleId}`, bundleId },
  }
}

function activateButton(button: HTMLButtonElement, key: 'Enter' | ' ') {
  button.focus()
  const down = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  assert.ok(button.dispatchEvent(down), `${button.textContent} should keep its native ${JSON.stringify(key)} action`)
  // jsdom does not synthesize the native button click from keyboard events.
  if (key === 'Enter') button.click()
  button.dispatchEvent(new window.KeyboardEvent('keyup', { key, bubbles: true }))
  if (key === ' ') button.click()
}

test('projection leaves keyboard activation of nested buttons to the browser', async (t) => {
  const active = { ...liveWindow(), state: 'hostActive' }
  const calls: string[] = []
  const { mount, roots, translate } = projectionPanel(t, {
    status: async () => idleDarwinSnapshot(),
    connect: async () => active,
    focus: async () => { calls.push('focus'); return active },
    requestPermissions: async (kind) => { calls.push(kind); return active },
  }, { previewEnabled: true })
  const { container } = await mount()
  for (const key of ['Enter', ' '] as const) {
    for (const [label, action] of [
      [translate('actionGrantScreen'), 'screenRecording'],
      [translate('actionFocusApp', { name: 'Finder' }), 'focus'],
    ]) {
      const button = [...container.querySelectorAll('button')].find(el => el.textContent === label)
      assert.ok(button)
      await roots.act(async () => activateButton(button, key))
      assert.deepEqual(calls.splice(0), [action])
    }
  }
})

test('projection takes only fresh unmodified activation keys on the viewport itself', async (t) => {
  const active = { ...liveWindow(), state: 'hostActive' }
  let focuses = 0
  const { mount, roots } = projectionPanel(t, {
    status: async () => idleDarwinSnapshot(),
    connect: async () => active,
    focus: async () => { focuses++; return active },
  })
  const { container } = await mount()
  const viewport = container.querySelector<HTMLElement>('.dsh-wp-viewport[role="button"]')
  assert.ok(viewport)
  assert.equal(viewport.tabIndex, 0)
  viewport.focus()
  for (const key of ['Enter', ' ']) {
    for (const init of [
      { altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true },
      { isComposing: true }, { keyCode: 229 }, { repeat: true }, { key: 'Escape' },
    ]) {
      const down = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
      await roots.act(async () => { viewport.dispatchEvent(down) })
      assert.equal(down.defaultPrevented, false, JSON.stringify(init))
    }
    const canceled = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    canceled.preventDefault()
    await roots.act(async () => { viewport.dispatchEvent(canceled) })
    assert.equal(focuses, 0)
    const down = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    await roots.act(async () => { viewport.dispatchEvent(down) })
    assert.equal(down.defaultPrevented, true)
    assert.equal(focuses, 1)
    focuses = 0
  }
})

test('projection waits for a live window belonging to the selected app', async (t) => {
  const status = Promise.withResolvers<unknown>()
  const connect = Promise.withResolvers<unknown>()
  const { mount, roots, runtimeStore, translate } = projectionPanel(t, {
    status: () => status.promise, connect: () => connect.promise,
  })
  const { container } = await mount()
  const hint = () => container.querySelector('.dsh-wp-card-desc')?.textContent
  const waiting = translate('statusAttaching')
  assert.equal(hint(), waiting, 'no snapshot')
  await roots.act(async () => status.resolve(idleDarwinSnapshot()))
  for (const snapshot of [
    idleDarwinSnapshot(),
    liveWindow('com.apple.calculator'),
    { ...liveWindow(), session: null },
    { ...liveWindow(), state: 'attaching' },
  ]) {
    await roots.act(async () => runtimeStore.publish(snapshot))
    assert.equal(hint(), waiting, `${snapshot.state} for ${snapshot.session?.bundleId}`)
  }
  await roots.act(async () => connect.resolve(liveWindow()))
  assert.equal(hint(), translate('hintLiveApp', { name: 'Finder' }))
})

test('projection offers a retry after status and connection failures, then clears the error', async (t) => {
  const retry = Promise.withResolvers<unknown>()
  let attempts = 0
  const { mount, roots, translate } = projectionPanel(t, {
    status: async () => { throw new Error('status unavailable') },
    connect: async () => {
      if (++attempts === 1) throw new Error('connection unavailable')
      return retry.promise
    },
  })
  const { container } = await mount()
  for (const [error, key] of [['status unavailable', 'Enter'], ['connection unavailable', ' ']] as const) {
    assert.equal(container.querySelector('[role="alert"]')?.textContent, error)
    assert.ok(container.textContent.includes(translate('statusError')))
    const button = container.querySelector('button')
    assert.ok(button)
    assert.equal(button.textContent, translate('actionReconnectApp', { name: 'Finder' }))
    const before = attempts
    await roots.act(async () => activateButton(button, key))
    assert.equal(attempts, before + 1)
  }
  assert.ok(container.textContent.includes(translate('statusAttaching')))
  await roots.act(async () => retry.resolve(liveWindow()))
  assert.ok(container.textContent.includes(translate('hintLiveApp', { name: 'Finder' })))
  assert.ok(!container.textContent.includes('unavailable'))
})

test('projection clears a failed connection when the live snapshot arrives by subscription', async (t) => {
  const { mount, roots, runtimeStore, translate } = projectionPanel(t, {
    status: async () => idleDarwinSnapshot(),
    connect: async () => { throw new Error('response lost') },
  })
  const { container } = await mount()
  assert.ok(container.textContent.includes('response lost'))
  await roots.act(async () => runtimeStore.publish(liveWindow()))
  assert.ok(container.textContent.includes(translate('hintLiveApp', { name: 'Finder' })))
  assert.ok(!container.textContent.includes('response lost'))
})

for (const pending of ['status', 'connect']) {
  test(`projection ignores a late ${pending} failure after going live but keeps action errors`, async (t) => {
    const response = Promise.withResolvers<unknown>()
    const { mount, roots, runtimeStore, translate } = projectionPanel(t, {
      status: async () => pending === 'status' ? response.promise : idleDarwinSnapshot(),
      connect: () => response.promise,
      detach: async () => { throw new Error('release failed') },
    })
    const { container } = await mount()
    await roots.act(async () => runtimeStore.publish(liveWindow()))
    await roots.act(async () => runtimeStore.getActiveActions()!.popOut())
    await roots.act(async () => response.reject(new Error('stale response')))
    assert.ok(container.textContent.includes(translate('hintLiveApp', { name: 'Finder' })))
    assert.ok(!container.textContent.includes('stale response'))
    assert.ok(container.textContent.includes('release failed'))
  })
}

test('projection ignores stale requests after switching apps or connecting on resize', async (t) => {
  const first = Promise.withResolvers<unknown>()
  const secondStatus = Promise.withResolvers<unknown>()
  const calculator = 'com.apple.calculator'
  let initial = true
  const { mount, roots, runtimeStore, translate } = projectionPanel(t, {
    status: async () => initial ? idleDarwinSnapshot() : secondStatus.promise,
    connect: async ({ sessionId }) => sessionId === `external-app:${calculator}` ? liveWindow(calculator) : first.promise,
  })
  await mount()
  initial = false
  await roots.unmountAllAsync()
  const { container } = await mount(calculator)
  await roots.act(async () => { window.dispatchEvent(new Event('resize')) })
  const live = translate('hintLiveApp', { name: 'Calculator' })
  assert.ok(container.textContent.includes(live))
  await roots.act(async () => secondStatus.reject(new Error('stale status')))
  assert.ok(!container.textContent.includes('stale status'))
  await roots.act(async () => first.resolve(liveWindow()))
  assert.deepEqual(runtimeStore.getSnapshot(), liveWindow(calculator))
  assert.ok(container.textContent.includes(live))
})

test('skips projection requests and unusable settings in macOS web browsers and non-darwin desktops while keeping saved apps removable', async () => {
  const environments: readonly { readonly label: string; readonly platform?: string }[] = [
    { label: 'macOS web browser (no data-platform)' },
    { label: 'Windows DSH desktop', platform: 'win32' },
    { label: 'Linux DSH desktop', platform: 'linux' },
  ]

  for (const env of environments) {
    const dom = installDomEnvironment({ fromUrl: import.meta.url })
    try {
      Object.defineProperty(dom.window.navigator, 'platform', {
        value: 'MacIntel',
        configurable: true,
      })
      if (env.platform !== undefined) {
        dom.document.documentElement.dataset.platform = env.platform
      }
      const storage = createMemoryStorage()
      plugin.__test.createAppStore(storage).add(FINDER_APP)
      const { ctx, panelInfo } = fakeContext('zh')
      const runtimeStore = plugin.__test.createProjectionRuntimeStore()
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

      plugin.apply(ctx, { storage, api: fakeApi, runtimeStore })
      await Promise.resolve()

      const sidebarEntries = ctx.slots.entries('sidebar.panellist')
      const mainEntries = ctx.slots.entries('main')
      const configEntries = ctx.slots.entries('plugins.bundle.config')
      assert.equal(sidebarEntries.length, 1, env.label)
      assert.equal(sidebarEntries[0]!.options.id, 'external-app:com.apple.finder', env.label)
      assert.equal(mainEntries.length, 1, env.label)
      assert.equal(configEntries.length, 1, env.label)
      assert.deepEqual(calls, [], `${env.label}: expected zero startup projection calls`)

      const translate = ctx.locale.bind('dsh-macos-window-projection')
      const roots = bundle.createRootManager()
      try {
        // Sidebar launcher icon must not subscribe to SSE in unsupported environments.
        const sidebarView = roots.mountSlot(sidebarEntries[0]!, {
          locale: ctx.locale,
          ownerProps: { size: 16, active: false },
        })
        sidebarView.unmount()
        assert.deepEqual(calls, [], `${env.label}: sidebar icon must not subscribe`)

        // Main panel shows desktop-only guidance without firing host requests.
        const mainView = roots.mountSlot(mainEntries[0]!, { locale: ctx.locale })
        const mainText = mainView.container.textContent ?? ''
        mainView.unmount()
        assert.ok(mainText.includes(translate('hintDesktopOnlyTitle')), `${env.label}: missing desktop-only title`)
        assert.ok(mainText.includes(translate('hintDesktopOnlyDesc')), `${env.label}: missing desktop-only desc`)
        assert.deepEqual(calls, [], `${env.label}: main panel must skip host requests`)

        // Plugin details shows desktop-only permission guidance without calling status/SSE.
        const settingsView = roots.mountSlot(configEntries[0]!, {
          locale: ctx.locale,
          ownerProps: { view: 'page' },
        })
        const settingsText = settingsView.container.textContent ?? ''
        settingsView.unmount()
        assert.ok(settingsText.includes(translate('hintDesktopOnlyTitle')), `${env.label}: missing desktop-only title in settings`)
        assert.ok(settingsText.includes(translate('hintDesktopOnlyDesc')), `${env.label}: missing desktop-only desc in settings`)
        // A saved app stays listed so it can be removed; controls that cannot take effect are absent.
        assert.ok(settingsText.includes('Finder'), `${env.label}: saved app must stay removable`)
        for (const key of ['settingFocusTitle', 'settingAutoFocusLabel', 'settingDragModeLabel', 'settingInputDesc', 'settingAdd']) {
          assert.ok(!settingsText.includes(translate(key)), `${env.label}: ${key} cannot take effect here`)
        }
        assert.deepEqual(calls, [], `${env.label}: settings page must skip status/SSE`)
      } finally {
        roots.unmountAll()
      }

      ctx.disposeSync()
      ctx.assertClean([panelInfo])
      runtimeStore.dispose()
    } finally {
      dom.restore()
    }
  }
})

test('remembers a preference the Host did not receive until a later request delivers it', async () => {
  const { createPreferencesStore, createOptionsDelivery } = plugin.__test
  const preferences = createPreferencesStore(createMemoryStorage())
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

test('the focus settings say where they are saved and offer a retry when the Host does not receive a change', async (t) => {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  t.after(dom.restore)
  dom.document.documentElement.dataset.platform = 'darwin'

  const { ctx, panelInfo } = fakeContext('zh')
  const runtimeStore = plugin.__test.createProjectionRuntimeStore()
  let online = false
  const sent: Record<string, unknown>[] = []
  plugin.apply(ctx, {
    storage: createMemoryStorage(),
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
  const roots = bundle.createRootManager()
  try {
    const view = await roots.mountSlotAsync(ctx.slots.require('plugins.bundle.config'), {
      locale: ctx.locale,
      ownerProps: { view: 'page' },
    })
    const settle = () => new Promise(resolve => setImmediate(resolve))
    const notice = translate('settingUndelivered')

    assert.ok((view.container.textContent ?? '').includes(translate('localOnly')))
    assert.ok(!(view.container.textContent ?? '').includes(notice))

    const toggle = view.container.querySelector<HTMLButtonElement>(
      `[role="switch"][aria-label="${translate('settingAutoFocusLabel')}"]`,
    )
    assert.ok(toggle)
    assert.equal(toggle.getAttribute('aria-checked'), 'true')
    await roots.act(async () => {
      toggle.click()
      await settle()
    })
    assert.ok((view.container.textContent ?? '').includes(notice), 'a lost change is reported')

    online = true
    const retry = view.container.querySelector<HTMLButtonElement>('[data-dsh-wp-retry]')
    assert.ok(retry)
    await roots.act(async () => {
      retry.click()
      await settle()
    })
    assert.ok(!(view.container.textContent ?? '').includes(notice), 'a delivered retry clears the report')
    assert.deepEqual(sent.map(options => options.autoFocusOnHover), [false, false])
  } finally {
    await roots.unmountAllAsync()
    ctx.disposeSync()
    ctx.assertClean([panelInfo])
    runtimeStore.dispose()
  }
})
