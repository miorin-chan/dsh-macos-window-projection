/**
 * Browser half of `dsh-window-projection`.
 *
 * Registers the "Open external app" entry immediately below Plugins in the
 * left sidebar (`sidebar.panellist`, `order: 5`) and mounts the main-column
 * projection viewport (`main` keyed slot) that connects to Finder on macOS.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { ExternalAppPage } from './ExternalAppPage.js'
import { ExternalAppPanelIcon } from './ExternalAppPanelIcon.js'
import { LABELS, type ExternalAppLocaleKey } from './locales.js'

export const NS = 'dsh-window-projection'
export const PANEL_ID = 'external-app' as MainPanelId
/** Sits immediately below Plugins (order 0) and above Task manager (order 10). */
export const PANEL_ORDER = 5

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-window-projection': ExternalAppLocaleKey
  }
}

export const inject = ['locale', 'slots', 'layout']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, LABELS), `${NS}: locale`)
  const t = ctx.locale.bind(NS)

  ctx.effect(
    () => ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      locale: NS,
    }, ExternalAppPage)),
    `${NS}: main`,
  )

  ctx.effect(
    () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: PANEL_ORDER,
      label: () => t('panel'),
      locale: NS,
    }, ExternalAppPanelIcon)),
    `${NS}: sidebar`,
  )
}
