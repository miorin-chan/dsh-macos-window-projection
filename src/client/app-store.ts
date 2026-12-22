/**
 * LocalStorage-backed store for user-configured macOS external apps.
 *
 * The list starts empty and only holds apps the user adds.
 */

import { normalizeConfiguredApps, type ConfiguredApp } from '../lib/protocol.js'

export const APPS_STORAGE_KEY = 'dsh-macos-window-projection:apps:v1'

export interface AppStore {
  getSnapshot(): readonly ConfiguredApp[]
  subscribe(listener: () => void): () => void
  add(app: ConfiguredApp): { readonly added: boolean; readonly reason?: 'duplicate' }
  remove(id: string): void
  sync(): void
}

function readFromStorage(storage: Storage | undefined): ConfiguredApp[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(APPS_STORAGE_KEY)
    return raw === null ? [] : normalizeConfiguredApps(JSON.parse(raw))
  } catch {
    return []
  }
}

function writeToStorage(storage: Storage | undefined, apps: readonly ConfiguredApp[]): void {
  if (!storage) return
  try {
    storage.setItem(APPS_STORAGE_KEY, JSON.stringify(apps))
  } catch {
    // Ignore quota or storage restriction errors in restricted frames.
  }
}

function sameApps(a: readonly ConfiguredApp[], b: readonly ConfiguredApp[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.id !== right.id
      || left.bundleId !== right.bundleId
      || left.displayName !== right.displayName
      || left.appPath !== right.appPath
      || left.query !== right.query
      || left.iconDataUrl !== right.iconDataUrl
    ) {
      return false
    }
  }
  return true
}

export function createAppStore(storage?: Storage): AppStore {
  let snapshot: readonly ConfiguredApp[] = readFromStorage(storage)
  const listeners = new Set<() => void>()

  const publish = (next: readonly ConfiguredApp[], persist: boolean) => {
    if (sameApps(snapshot, next)) return
    snapshot = next
    if (persist) writeToStorage(storage, next)
    for (const listener of listeners) {
      listener()
    }
  }

  return {
    getSnapshot() {
      return snapshot
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    add(app) {
      if (snapshot.some((item) => item.bundleId === app.bundleId || item.id === app.id)) {
        return { added: false, reason: 'duplicate' }
      }
      publish([...snapshot, app], true)
      return { added: true }
    },
    remove(id) {
      publish(snapshot.filter((item) => item.id !== id && item.bundleId !== id), true)
    },
    sync() {
      publish(readFromStorage(storage), false)
    },
  }
}
