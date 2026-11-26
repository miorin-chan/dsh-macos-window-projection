import assert from 'node:assert/strict'
import { test } from 'node:test'

/** Capture the module registration the browser module loader would receive. */
let registration: { id: string; factory: (require: (id: string) => unknown) => { inject: string[]; apply: (ctx: unknown) => void } }
;(globalThis as unknown as { window: unknown }).window = {
  __ModuleLoader__: {
    load(entry: typeof registration) {
      registration = entry
    },
  },
}
await import('../client.js')

assert.equal(registration!.id, '@miorin/dsh-window-projection')
const plugin = registration!.factory((id) => {
  if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') }
  if (id === 'react') return {
    useCallback: (fn: unknown) => fn,
    useEffect: () => {},
    useMemo: (fn: () => unknown) => fn(),
    useRef: (v: unknown) => ({ current: v }),
    useState: (v: unknown) => [v, () => {}],
  }
  throw new Error(`Unexpected runtime require: ${id}`)
})

function fakeContext(localeCode: 'zh' | 'en' = 'zh') {
  const effects: { label?: string; dispose: () => void }[] = []
  const locales = new Map<string, Record<string, Record<string, string>>>()
  const slots = new Map<string, { options: Record<string, unknown>; component: unknown }[]>()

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
        return (key: string) => locales.get(namespace)?.[localeCode]?.[key] ?? key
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
      selectPanel() {},
    },
  }

  return { ctx, effects, locales, slots }
}

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject), 'inject must be an array')
  assert.deepEqual([...plugin.inject].sort(), ['layout', 'locale', 'slots'])
})

test('registers sidebar entry directly below Plugins (order 5) and main panel, then cleans up on dispose', () => {
  const { ctx, effects, locales, slots } = fakeContext('zh')
  plugin.apply(ctx)

  assert.ok(locales.has('dsh-window-projection'))
  assert.equal(Object.keys(locales.get('dsh-window-projection')!).length, 8)

  const panelListEntries = slots.get('sidebar.panellist') ?? []
  assert.equal(panelListEntries.length, 1)
  const sidebarEntry = panelListEntries[0]!.options
  assert.equal(sidebarEntry.id, 'external-app')
  assert.equal(sidebarEntry.order, 5)
  assert.equal((sidebarEntry.label as () => string)(), '打开外部应用')

  const mainEntries = slots.get('main') ?? []
  assert.equal(mainEntries.length, 1)
  assert.equal(mainEntries[0]!.options.key, 'external-app')

  for (const effect of effects) effect.dispose()
  assert.equal(locales.has('dsh-window-projection'), false)
  assert.equal((slots.get('sidebar.panellist') ?? []).length, 0)
  assert.equal((slots.get('main') ?? []).length, 0)
})
