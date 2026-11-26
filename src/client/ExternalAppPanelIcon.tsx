/**
 * Sidebar navigation glyph for one configured macOS external app launcher,
 * overlaid with the live projection status indicator when the panel is active.
 */

import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import {
  statusToneForPanel,
  type PanelStatusTone,
  type ProjectionRuntimeStore,
} from './runtime-store.js'

export type ExternalAppPanelIconProps = PropsRuntime<'sidebar.panellist'> & {
  readonly iconDataUrl?: string
  readonly sessionId: string
  readonly runtimeStore: ProjectionRuntimeStore
}

function dotColorForTone(tone: PanelStatusTone): string | null {
  switch (tone) {
    case 'live':
      return 'var(--dsw-alias-state-success, #22c55e)'
    case 'active':
      return 'var(--dsw-alias-state-business-primary, #3b82f6)'
    case 'warn':
      return 'var(--dsw-alias-state-warning, #f59e0b)'
    case 'error':
      return 'var(--dsw-alias-state-error, #ef4444)'
    case 'attaching':
      return 'var(--dsw-alias-label-tertiary, #9ca3af)'
    default:
      return null
  }
}

export function ExternalAppPanelIcon({
  size,
  active,
  iconDataUrl,
  sessionId,
  runtimeStore,
}: ExternalAppPanelIconProps): ReactNode {
  const snapshot = useSyncExternalStore(
    runtimeStore.subscribe,
    runtimeStore.getSnapshot,
    runtimeStore.getSnapshot,
  )
  const tone = statusToneForPanel(snapshot, sessionId, active)
  const dotColor = dotColorForTone(tone)
  const dotSize = size >= 20 ? 7 : 6

  return (
    <span
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        flexShrink: 0,
      }}
    >
      {iconDataUrl !== undefined ? (
        <img
          src={iconDataUrl}
          width={size}
          height={size}
          alt=""
          draggable={false}
          style={{
            display: 'block',
            width: size,
            height: size,
            objectFit: 'contain',
            borderRadius: 3,
          }}
        />
      ) : (
        <svg
          width={size}
          height={size}
          viewBox="0 0 20 20"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <rect
            x="2.75"
            y="3.75"
            width="14.5"
            height="12.5"
            rx="2.6"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M3 7.25H17"
            stroke="currentColor"
            strokeWidth="1.35"
          />
          <path
            d="M8.75 13.25L13.25 9.25M13.25 9.25H9.75M13.25 9.25V12.5"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      {dotColor !== null && tone !== null && (
        <span
          data-dsh-wp-status-dot={tone}
          aria-hidden="true"
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: dotSize,
            height: dotSize,
            borderRadius: '999px',
            background: dotColor,
            boxShadow: '0 0 0 1.5px var(--dsw-alias-bg-sidebar, var(--dsw-alias-bg-base))',
            pointerEvents: 'none',
          }}
        />
      )}
    </span>
  )
}
