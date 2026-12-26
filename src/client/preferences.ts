/**
 * LocalStorage-backed store for window projection interaction preferences.
 *
 * Keeps bidirectional hover-to-focus enabled, child-window dragging locked,
 * and background window preview disabled by default, synchronizing updates
 * across open DSH windows via the browser `storage` event.
 */

import { createJsonPreferencesStore } from '@miorin/dsh-client-preferences/storage'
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

function normalizeProjectionOptions(raw: unknown): ProjectionOptions {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_PROJECTION_OPTIONS }
  }
  const record = raw as Record<string, unknown>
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

function sameProjectionOptions(left: ProjectionOptions, right: ProjectionOptions): boolean {
  return left.autoFocusOnHover === right.autoFocusOnHover
    && left.previewEnabled === right.previewEnabled
    && left.windowDragMode === right.windowDragMode
    && left.returnToPreviousPanel === right.returnToPreviousPanel
}

export function createPreferencesStore(storage?: Storage): PreferencesStore {
  const store = createJsonPreferencesStore<ProjectionOptions>({
    key: PREFERENCES_STORAGE_KEY,
    normalize: normalizeProjectionOptions,
    equals: sameProjectionOptions,
    storage: storage ?? null,
    onWriteFailure: 'temporary',
    listenStorage: false,
  })

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    setAutoFocusOnHover(enabled) {
      store.update({ autoFocusOnHover: enabled })
    },
    setPreviewEnabled(enabled) {
      store.update({ previewEnabled: enabled })
    },
    setWindowDragMode(mode) {
      store.update({ windowDragMode: mode })
    },
    setReturnToPreviousPanel(enabled) {
      store.update({ returnToPreviousPanel: enabled })
    },
    sync: store.sync,
  }
}
