/**
 * LocalStorage-backed store for window projection interaction preferences.
 *
 * Keeps bidirectional hover-to-focus enabled, child-window dragging locked,
 * and background window preview disabled by default, synchronizing updates
 * across open DSH windows via the browser `storage` event.
 */

import {
  isWindowDragMode,
  type ProjectionOptions,
  type WindowDragMode,
} from '../lib/protocol.js'

export const PREFERENCES_STORAGE_KEY = 'dsh-macos-window-projection:prefs:v1'

export const DEFAULT_PROJECTION_OPTIONS: ProjectionOptions = {
  autoFocusOnHover: true,
  previewEnabled: false,
  windowDragMode: 'lock',
  returnToPreviousPanel: false,
}

export interface PreferencesStore {
  getSnapshot(): ProjectionOptions
  subscribe(listener: () => void): () => void
  setAutoFocusOnHover(enabled: boolean): void
  setPreviewEnabled(enabled: boolean): void
  setWindowDragMode(mode: WindowDragMode): void
  setReturnToPreviousPanel(enabled: boolean): void
  sync(): void
}

function readPreferences(storage: Storage | undefined): ProjectionOptions {
  if (!storage) return { ...DEFAULT_PROJECTION_OPTIONS }
  try {
    const raw = storage.getItem(PREFERENCES_STORAGE_KEY)
    if (raw === null) return { ...DEFAULT_PROJECTION_OPTIONS }
    const parsed: unknown = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      return {
        autoFocusOnHover: typeof record.autoFocusOnHover === 'boolean'
          ? record.autoFocusOnHover
          : DEFAULT_PROJECTION_OPTIONS.autoFocusOnHover,
        previewEnabled: typeof record.previewEnabled === 'boolean'
          ? record.previewEnabled
          : DEFAULT_PROJECTION_OPTIONS.previewEnabled,
        windowDragMode: isWindowDragMode(record.windowDragMode)
          ? record.windowDragMode
          : DEFAULT_PROJECTION_OPTIONS.windowDragMode,
        returnToPreviousPanel: typeof record.returnToPreviousPanel === 'boolean'
          ? record.returnToPreviousPanel
          : DEFAULT_PROJECTION_OPTIONS.returnToPreviousPanel,
      }
    }
    return { ...DEFAULT_PROJECTION_OPTIONS }
  } catch {
    return { ...DEFAULT_PROJECTION_OPTIONS }
  }
}

function writePreferences(storage: Storage | undefined, options: ProjectionOptions): void {
  if (!storage) return
  try {
    storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(options))
  } catch {
    // Ignore quota or storage restriction errors in restricted frames.
  }
}

export function createPreferencesStore(storage?: Storage): PreferencesStore {
  let snapshot: ProjectionOptions = readPreferences(storage)
  const listeners = new Set<() => void>()

  const publish = (next: ProjectionOptions, persist: boolean) => {
    if (
      snapshot.autoFocusOnHover === next.autoFocusOnHover
      && snapshot.previewEnabled === next.previewEnabled
      && snapshot.windowDragMode === next.windowDragMode
      && snapshot.returnToPreviousPanel === next.returnToPreviousPanel
    ) {
      return
    }
    snapshot = next
    if (persist) writePreferences(storage, next)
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
    setAutoFocusOnHover(enabled) {
      publish({ ...snapshot, autoFocusOnHover: enabled }, true)
    },
    setPreviewEnabled(enabled) {
      publish({ ...snapshot, previewEnabled: enabled }, true)
    },
    setWindowDragMode(mode) {
      publish({ ...snapshot, windowDragMode: mode }, true)
    },
    setReturnToPreviousPanel(enabled) {
      publish({ ...snapshot, returnToPreviousPanel: enabled }, true)
    },
    sync() {
      publish(readPreferences(storage), false)
    },
  }
}
