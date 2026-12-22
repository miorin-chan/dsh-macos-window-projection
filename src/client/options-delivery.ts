/**
 * Delivers interaction preferences to the Host and remembers a change that did not arrive.
 *
 * Preferences live in browser storage, so a switch moves even when the Host never hears of it.
 * Every request carries the full set, so one later success also delivers the changes lost before it.
 */

import type { ProjectionOptions } from '../lib/protocol.js'
import type { WindowProjectionApi } from './api.js'
import type { PreferencesStore } from './preferences.js'

export type OptionKey = keyof ProjectionOptions

export interface UndeliveredOption {
  readonly key: OptionKey
  readonly retrying: boolean
}

export interface OptionsDelivery {
  /** The latest changed preference the Host has not received, or `null` when it is up to date. */
  getSnapshot(): UndeliveredOption | null
  subscribe(listener: () => void): () => void
  /** Send all current preferences; `changed` names the one the user just moved. */
  send(changed?: OptionKey): Promise<void>
  /** Record that another request already carried these preferences to the Host. */
  delivered(options: ProjectionOptions): void
}

export function createOptionsDelivery(
  preferences: PreferencesStore,
  api: Pick<WindowProjectionApi, 'setOptions'>,
): OptionsDelivery {
  let undelivered: UndeliveredOption | null = null
  const listeners = new Set<() => void>()

  const publish = (next: UndeliveredOption | null) => {
    if (undelivered === next) return
    undelivered = next
    for (const listener of listeners) listener()
  }

  // Outcomes of superseded preferences say nothing about the current ones.
  const isCurrent = (options: ProjectionOptions) => options === preferences.getSnapshot()

  const delivered = (options: ProjectionOptions) => {
    if (isCurrent(options)) publish(null)
  }

  return {
    getSnapshot: () => undelivered,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async send(changed) {
      const options = preferences.getSnapshot()
      const key = changed ?? undelivered?.key
      if (undelivered !== null) publish({ ...undelivered, retrying: true })
      try {
        await api.setOptions(options)
      } catch {
        if (isCurrent(options)) publish(key === undefined ? null : { key, retrying: false })
        return
      }
      delivered(options)
    },
    delivered,
  }
}
