/**
 * Plugin detail configuration view (`plugins.bundle.config`) allowing users
 * to look up macOS applications by Spotlight name and maintain the list of
 * apps exposed as top-left sidebar launchers.
 */

import { useState, useSyncExternalStore } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  Button,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconTrashOutlineRegular,
  Input,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { WindowProjectionApi } from './api.js'
import type { AppStore } from './app-store.js'
import type { ExternalAppLocaleKey } from './locales.js'

const SETTINGS_CSS = `
.dsh-wp-cfg {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
}

[data-dsh-aggregate-member] .dsh-wp-cfg-head {
  display: none;
}

.dsh-wp-cfg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.dsh-wp-cfg-heading {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dsh-wp-cfg-list {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.dsh-wp-cfg-row {
  display: flex;
  align-items: center;
  gap: 10px 12px;
  min-width: 0;
  padding: 12px 0;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
}

.dsh-wp-cfg-row:first-child {
  padding-top: 4px;
}

.dsh-wp-cfg-row:last-child {
  padding-bottom: 4px;
  border-bottom: none;
}

.dsh-wp-cfg-add-row {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}

.dsh-wp-cfg-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.dsh-wp-cfg-label {
  font-size: 13.5px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.dsh-wp-cfg-desc {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}

.dsh-wp-cfg-form {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dsh-wp-cfg-input-wrap {
  flex: 1;
  min-width: 0;
}

.dsh-wp-cfg-input-wrap :has(input[aria-invalid='true']) {
  border-color: var(--dsw-alias-state-error, #ef4444);
}

.dsh-wp-cfg-error {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error, #ef4444);
  overflow-wrap: anywhere;
}

.dsh-wp-cfg-app-icon {
  flex: none;
  width: 20px;
  height: 20px;
  align-self: flex-start;
  margin-top: 2px;
  object-fit: contain;
  border-radius: 4px;
}

.dsh-wp-cfg-control {
  display: inline-flex;
  flex: none;
  align-items: center;
}

.dsh-wp-cfg-danger {
  color: var(--dsw-alias-state-error, #ef4444);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error, #ef4444) 30%, transparent);
}

@media (hover: hover) {
  .dsh-wp-cfg-danger:not(:disabled):hover {
    background: color-mix(in srgb, var(--dsw-alias-state-error, #ef4444) 8%, transparent);
  }
}

.dsh-wp-cfg-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0 4px;
}

@container (max-width: 520px) {
  .dsh-wp-cfg-form {
    flex-direction: column;
    align-items: stretch;
  }
  .dsh-wp-cfg-row:not(.dsh-wp-cfg-add-row),
  .dsh-wp-cfg-empty {
    flex-wrap: wrap;
  }
  .dsh-wp-cfg-row:not(.dsh-wp-cfg-add-row) > .dsh-wp-cfg-control {
    padding-left: 32px;
  }
}

@media (pointer: coarse) {
  .dsh-wp-cfg input {
    font-size: 16px;
  }
}
`

export type AppListSettingsProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<'dsh-window-projection'> & {
  readonly store: AppStore
  readonly api: WindowProjectionApi
}

function DefaultAppGlyph(): ReactNode {
  return (
    <svg className="dsh-wp-cfg-app-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2.6" stroke="currentColor" strokeWidth="1.4" />
      <path d="M3 7.25H17" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  )
}

export function AppListSettings({
  view,
  t,
  store,
  api,
}: AppListSettingsProps): ReactNode {
  const apps = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [query, setQuery] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  if (view !== 'page') return null

  const handleAdd = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = query.trim()
    if (trimmed === '' || submitting) return

    setSubmitting(true)
    setErrorText(null)
    try {
      const resolved = await api.resolveApp(trimmed)
      if (!resolved.found) {
        setErrorText(t('settingNotFound' satisfies ExternalAppLocaleKey, { query: trimmed }))
        return
      }
      const outcome = store.add({
        id: resolved.bundleId,
        query: trimmed,
        displayName: resolved.displayName,
        bundleId: resolved.bundleId,
        appPath: resolved.appPath,
        ...(resolved.iconDataUrl !== undefined ? { iconDataUrl: resolved.iconDataUrl } : {}),
      })
      if (!outcome.added && outcome.reason === 'duplicate') {
        setErrorText(t('settingDuplicate', { name: resolved.displayName }))
        return
      }
      setQuery('')
    } catch {
      setErrorText(t('settingResolveError'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="dsh-wp-cfg" data-dsh-window-projection-settings="">
      <style>{SETTINGS_CSS}</style>
      <div className="dsh-wp-cfg-head">
        <h4 className="dsh-wp-cfg-heading">{t('settingTitle')}</h4>
        {apps.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            icon={<IconRefreshOutlineRegular size={13} />}
            onClick={() => {
              setErrorText(null)
              store.reset()
            }}
          >
            {t('settingReset')}
          </Button>
        )}
      </div>

      <div className="dsh-wp-cfg-list">
        <div className="dsh-wp-cfg-row dsh-wp-cfg-add-row">
          <div className="dsh-wp-cfg-copy">
            <span className="dsh-wp-cfg-label">{t('settingInputLabel')}</span>
            <p className="dsh-wp-cfg-desc">{t('settingInputDesc')}</p>
          </div>
          <form className="dsh-wp-cfg-form" onSubmit={(e) => { void handleAdd(e) }}>
            <div className="dsh-wp-cfg-input-wrap">
              <Input
                value={query}
                disabled={submitting}
                aria-label={t('settingInputLabel')}
                aria-invalid={errorText !== null ? 'true' : undefined}
                placeholder={t('settingPlaceholder')}
                onChange={(e) => {
                  setQuery(e.target.value)
                  if (errorText !== null) setErrorText(null)
                }}
              />
            </div>
            <div className="dsh-wp-cfg-control">
              <Button
                type="submit"
                variant="outline"
                size="sm"
                icon={<IconPlusOutlineRegular size={13} />}
                disabled={submitting || query.trim() === ''}
              >
                {submitting ? t('settingAdding') : t('settingAdd')}
              </Button>
            </div>
          </form>
          {errorText !== null && <p className="dsh-wp-cfg-error">{errorText}</p>}
        </div>

        {apps.length === 0 ? (
          <div className="dsh-wp-cfg-empty">
            <p className="dsh-wp-cfg-desc">{t('settingEmpty')}</p>
            <div className="dsh-wp-cfg-control">
              <Button
                variant="outline"
                size="sm"
                icon={<IconRefreshOutlineRegular size={13} />}
                onClick={() => {
                  setErrorText(null)
                  store.reset()
                }}
              >
                {t('settingReset')}
              </Button>
            </div>
          </div>
        ) : (
          apps.map((app) => (
            <div key={app.id} className="dsh-wp-cfg-row" data-dsh-wp-app={app.bundleId}>
              {app.iconDataUrl !== undefined ? (
                <img className="dsh-wp-cfg-app-icon" src={app.iconDataUrl} alt="" draggable={false} />
              ) : (
                <DefaultAppGlyph />
              )}
              <div className="dsh-wp-cfg-copy">
                <span className="dsh-wp-cfg-label">{app.displayName}</span>
                <p className="dsh-wp-cfg-desc">{app.bundleId} · {app.appPath}</p>
              </div>
              <div className="dsh-wp-cfg-control">
                <Button
                  variant="outline"
                  size="sm"
                  className="dsh-wp-cfg-danger"
                  icon={<IconTrashOutlineRegular size={13} />}
                  onClick={() => {
                    setErrorText(null)
                    store.remove(app.id)
                  }}
                >
                  {t('settingRemove')}
                </Button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
