/** Sidebar navigation glyph for one configured macOS external app launcher. */

import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export type ExternalAppPanelIconProps = PropsRuntime<'sidebar.panellist'> & {
  readonly iconDataUrl?: string
}

export function ExternalAppPanelIcon({ size, iconDataUrl }: ExternalAppPanelIconProps): ReactNode {
  if (iconDataUrl !== undefined) {
    return (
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
    )
  }

  return (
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
  )
}
