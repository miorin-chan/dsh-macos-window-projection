/**
 * Sidebar navigation glyph for one configured macOS external app launcher,
 * overlaid with a hollow standby ring while recognized in the background or a
 * solid projection status dot when active, plus an inline Release button inside
 * expanded sidebar rows when associated.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconRightUpOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { WindowProjectionApi } from './api.js'
import type { ExternalAppLocaleKey } from './locales.js'
import {
  canReleasePanel,
  statusToneForPanel,
  type PanelStatusTone,
  type ProjectionRuntimeStore,
} from './runtime-store.js'

export type ExternalAppPanelIconProps =
  PropsRuntime<'sidebar.panellist'>
  & PropsLocale<'dsh-macos-window-projection'>
  & {
    readonly appName: string
    readonly iconDataUrl?: string
    readonly sessionId: string
    readonly runtimeStore: ProjectionRuntimeStore
    readonly api: WindowProjectionApi
  }

interface ReleasePortalTarget {
  readonly container: HTMLElement
  readonly hasUnpin: boolean
}

function isDarwinClient(): boolean {
  if (typeof document === 'undefined') return false
  const explicit = document.documentElement.dataset.platform
  if (explicit !== undefined) return explicit === 'darwin'
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)
}

interface StatusIndicatorStyle {
  readonly kind: 'dot' | 'ring'
  readonly color: string
}

function indicatorForTone(tone: PanelStatusTone): StatusIndicatorStyle | null {
  switch (tone) {
    case 'live':
      return { kind: 'dot', color: 'var(--dsw-alias-state-success, #22c55e)' }
    case 'active':
      return { kind: 'dot', color: 'var(--dsw-alias-state-business-primary, #3b82f6)' }
    case 'warn':
      return { kind: 'dot', color: 'var(--dsw-alias-state-warning, #f59e0b)' }
    case 'error':
      return { kind: 'dot', color: 'var(--dsw-alias-state-error, #ef4444)' }
    case 'attaching':
      return { kind: 'dot', color: 'var(--dsw-alias-label-tertiary, #9ca3af)' }
    case 'recognized':
      return {
        kind: 'ring',
        color: 'color-mix(in srgb, var(--dsw-alias-label-tertiary, #9ca3af) 72%, var(--dsw-alias-bg-sidebar, var(--dsw-alias-bg-base, #808080)))',
      }
    default:
      return null
  }
}

export function ExternalAppPanelIcon({
  size,
  active,
  appName,
  iconDataUrl,
  sessionId,
  runtimeStore,
  api,
  t,
}: ExternalAppPanelIconProps): ReactNode {
  const snapshot = useSyncExternalStore(
    runtimeStore.subscribe,
    runtimeStore.getSnapshot,
    runtimeStore.getSnapshot,
  )
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const [portalTarget, setPortalTarget] = useState<ReleasePortalTarget | null>(null)
  const [releasing, setReleasing] = useState(false)

  const tone = statusToneForPanel(snapshot, sessionId, active)
  const indicator = indicatorForTone(tone)
  const isRing = indicator?.kind === 'ring'
  const indicatorSize = isRing ? (size >= 20 ? 8 : 7) : (size >= 20 ? 7 : 6)
  const sidebarBackdrop = 'var(--dsw-alias-bg-sidebar, var(--dsw-alias-bg-base))'
  const canRelease = canReleasePanel(snapshot, sessionId)

  useEffect(() => {
    if (!isDarwinClient()) return
    runtimeStore.ensureSubscribed(api)
  }, [api, runtimeStore])

  useEffect(() => {
    if (!canRelease || size > 16) {
      setPortalTarget(null)
      return
    }
    const anchor = anchorRef.current
    if (!anchor || anchor.closest('[role="menu"]') !== null) {
      setPortalTarget(null)
      return
    }
    const rowButton = anchor.closest('button')
    if (!rowButton || rowButton.closest('nav') === null) {
      setPortalTarget(null)
      return
    }
    const rowContainer = rowButton.parentElement
    if (!(rowContainer instanceof HTMLElement)) {
      setPortalTarget(null)
      return
    }
    const hasUnpin = Array.from(rowContainer.children).some(
      (child) => child !== rowButton && !child.classList.contains('dsh-wp-release-btn'),
    )
    setPortalTarget({ container: rowContainer, hasUnpin })
  }, [canRelease, size])

  const handleRelease = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (releasing) return
    setReleasing(true)
    const activeActions = runtimeStore.getActiveActions()
    const work = activeActions?.sessionId === sessionId
      ? activeActions.popOut()
      : api.detach({ popOut: true, sessionId }).then((next) => {
          runtimeStore.publish(next)
        })
    void work.catch(() => {}).finally(() => {
      setReleasing(false)
    })
  }

  const releaseTooltip = t('actionReleaseTooltip', { name: appName })

  return (
    <>
      <span
        ref={anchorRef}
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
        {indicator !== null && tone !== null && (
          <span
            data-dsh-wp-status-dot={tone}
            aria-hidden="true"
            style={{
              position: 'absolute',
              right: -1,
              bottom: -1,
              boxSizing: 'border-box',
              width: indicatorSize,
              height: indicatorSize,
              borderRadius: '999px',
              background: isRing ? sidebarBackdrop : indicator.color,
              border: isRing ? `1.25px solid ${indicator.color}` : undefined,
              boxShadow: `0 0 0 1.5px ${sidebarBackdrop}`,
              pointerEvents: 'none',
            }}
          />
        )}
      </span>
      {canRelease && portalTarget !== null && createPortal(
        <Tooltip
          label={releaseTooltip}
          side="bottom"
          align="end"
          delayMs={500}
          portal
        >
          <button
            type="button"
            className="dsh-wp-release-btn"
            data-has-unpin={portalTarget.hasUnpin ? 'true' : 'false'}
            aria-label={releaseTooltip}
            disabled={releasing}
            onClick={handleRelease}
          >
            <IconRightUpOutlineRegular size={14} aria-hidden="true" />
          </button>
        </Tooltip>,
        portalTarget.container,
      )}
    </>
  )
}
