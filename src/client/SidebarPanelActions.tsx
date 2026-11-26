/**
 * Low-frequency window projection actions (`Realign`, `Pop out`) placed in
 * DSH's native sidebar `More` menu (`sidebar.panellist.actions`) so the main
 * projection canvas stays free of a top chrome bar.
 */

import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import {
  IconRefreshOutlineRegular,
  IconRightUpOutlineRegular,
  MenuItemButton,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ProjectionRuntimeStore } from './runtime-store.js'

export type SidebarPanelActionsProps =
  PropsRuntime<'sidebar.panellist.actions'>
  & PropsLocale<'dsh-macos-window-projection'>
  & {
    readonly runtimeStore: ProjectionRuntimeStore
  }

export function SidebarPanelActions({
  onDismiss,
  t,
  runtimeStore,
}: SidebarPanelActionsProps): ReactNode {
  const snapshot = useSyncExternalStore(
    runtimeStore.subscribe,
    runtimeStore.getSnapshot,
    runtimeStore.getSnapshot,
  )
  const activeActions = useSyncExternalStore(
    runtimeStore.subscribe,
    runtimeStore.getActiveActions,
    runtimeStore.getActiveActions,
  )

  if (
    activeActions === null
    || snapshot === null
    || !snapshot.supported
    || (snapshot.session !== null && snapshot.session.sessionId !== activeActions.sessionId)
    || snapshot.state === 'idle'
    || snapshot.state === 'detached'
    || snapshot.state === 'permissionRequired'
    || snapshot.state === 'error'
  ) {
    return null
  }

  return (
    <>
      <MenuItemButton
        icon={<IconRefreshOutlineRegular size={16} />}
        separatorBefore
        onSelect={() => {
          onDismiss()
          void activeActions.realign()
        }}
      >
        {t('actionSyncApp', { name: activeActions.appName })}
      </MenuItemButton>
      <MenuItemButton
        icon={<IconRightUpOutlineRegular size={16} />}
        onSelect={() => {
          onDismiss()
          void activeActions.popOut()
        }}
      >
        {t('actionPopOutApp', { name: activeActions.appName })}
      </MenuItemButton>
    </>
  )
}
