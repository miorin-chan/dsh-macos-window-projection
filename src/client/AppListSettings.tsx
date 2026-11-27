/**
 * Plugin detail configuration view (`plugins.bundle.config`) allowing users
 * to request macOS permissions, configure bidirectional hover-to-focus, look up
 * macOS applications by Spotlight name, and maintain sidebar launchers.
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  Button,
  IconCheckOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconSettingsOutlineRegular,
  IconTrashOutlineRegular,
  Input,
  SegmentedControl,
  Switch,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { PermissionStatus, WindowDragMode } from '../lib/protocol.js'
import { ProjectionApiError, type WindowProjectionApi } from './api.js'
import type { AppStore } from './app-store.js'
import type { ExternalAppLocaleKey } from './locales.js'
import type { PreferencesStore } from './preferences.js'

const SETTINGS_CSS = `
.dsh-wp-cfg {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
}

.dsh-wp-cfg-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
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

.dsh-wp-cfg-label-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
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

.dsh-wp-cfg-apps-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.dsh-wp-cfg-form {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin-top: 4px;
}

.dsh-wp-cfg .dsh-wp-cfg-search-input {
  display: flex;
  flex: 1;
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  gap: 8px;
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l4));
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2));
  transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}

.dsh-wp-cfg .dsh-wp-cfg-search-input:focus-within {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-state-business-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent);
}

.dsh-wp-cfg .dsh-wp-cfg-search-input input {
  font-size: 13px;
  line-height: 20px;
}

.dsh-wp-cfg .dsh-wp-cfg-search-input input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.dsh-wp-cfg .dsh-wp-cfg-search-input:has(input[aria-invalid='true']) {
  border-color: var(--dsw-alias-state-error, #ef4444);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-error, #ef4444) 14%, transparent);
}

.dsh-wp-cfg .dsh-wp-cfg-add-btn {
  flex: none;
  height: 36px;
  padding: 0 14px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}

.dsh-wp-cfg-error {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error, #ef4444);
  overflow-wrap: anywhere;
}

.dsh-wp-cfg-app-card {
  display: flex;
  flex-direction: column;
  margin-top: 4px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1, transparent);
  overflow: hidden;
}

.dsh-wp-cfg-app-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 10px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
}

.dsh-wp-cfg-app-row:last-child {
  border-bottom: none;
}

@media (hover: hover) {
  .dsh-wp-cfg-app-row:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.dsh-wp-cfg-app-icon {
  flex: none;
  width: 24px;
  height: 24px;
  align-self: center;
  object-fit: contain;
  border-radius: 5px;
}

.dsh-wp-cfg-app-meta {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.dsh-wp-cfg-app-name {
  font-size: 13.5px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-wp-cfg-app-path {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-wp-cfg-control {
  display: inline-flex;
  flex: none;
  align-items: center;
}

.dsh-wp-cfg .dsh-wp-cfg-remove-btn {
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--dsw-alias-label-tertiary);
  border-radius: var(--dsw-radius-sm, 6px);
}

@media (hover: hover) {
  .dsh-wp-cfg .dsh-wp-cfg-remove-btn:not(:disabled):hover {
    color: var(--dsw-alias-state-error, #ef4444);
    background: color-mix(in srgb, var(--dsw-alias-state-error, #ef4444) 10%, transparent);
  }
}

.dsh-wp-cfg .dsh-wp-cfg-remove-btn:focus-visible {
  color: var(--dsw-alias-state-error, #ef4444);
  background: color-mix(in srgb, var(--dsw-alias-state-error, #ef4444) 10%, transparent);
}

.dsh-wp-cfg-empty-box {
  margin-top: 4px;
  padding: 20px 16px;
  border: 0.5px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  text-align: center;
}

@container (max-width: 520px) {
  .dsh-wp-cfg-form {
    flex-direction: column;
    align-items: stretch;
  }
  .dsh-wp-cfg-row {
    flex-wrap: wrap;
  }
}

@media (pointer: coarse) {
  .dsh-wp-cfg input {
    font-size: 16px;
  }
}
`

export type AppListSettingsProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<'dsh-macos-window-projection'> & {
  readonly store: AppStore
  readonly preferences: PreferencesStore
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
  preferences,
  api,
}: AppListSettingsProps): ReactNode {
  const apps = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const prefs = useSyncExternalStore(preferences.subscribe, preferences.getSnapshot, preferences.getSnapshot)
  const [query, setQuery] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [permissions, setPermissions] = useState<PermissionStatus | null>(null)
  const [desktopSupported, setDesktopSupported] = useState(true)
  const [loadingPerms, setLoadingPerms] = useState(false)
  const [requestingKind, setRequestingKind] = useState<'accessibility' | 'screenRecording' | null>(null)

  const refreshPermissions = useCallback(async (signal?: AbortSignal) => {
    setLoadingPerms(true)
    try {
      const snap = await api.status(signal)
      setDesktopSupported(snap.supported)
      setPermissions(snap.permissions)
    } catch (error) {
      if (error instanceof ProjectionApiError && error.status === 403) {
        setDesktopSupported(false)
      }
    } finally {
      setLoadingPerms(false)
    }
  }, [api])

  useEffect(() => {
    if (view !== 'page') return
    let active = true
    const controller = new AbortController()
    void refreshPermissions(controller.signal)

    const unsubscribe = typeof api.subscribe === 'function'
      ? api.subscribe((snap) => {
        if (!active) return
        setDesktopSupported(snap.supported)
        setPermissions(snap.permissions)
      })
      : () => {}

    const onWindowFocus = () => {
      if (active) void refreshPermissions()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onWindowFocus)
    }

    return () => {
      active = false
      controller.abort()
      unsubscribe()
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onWindowFocus)
      }
    }
  }, [api, refreshPermissions, view])

  if (view !== 'page') return null

  const handleRequestPermission = async (kind: 'accessibility' | 'screenRecording') => {
    if (requestingKind !== null) return
    setRequestingKind(kind)
    try {
      const snap = await api.requestPermissions(kind)
      setDesktopSupported(snap.supported)
      setPermissions(snap.permissions)
    } catch (error) {
      if (error instanceof ProjectionApiError && error.status === 403) {
        setDesktopSupported(false)
      }
    } finally {
      setRequestingKind(null)
    }
  }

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

  const axGranted = permissions?.accessibility === true
  const screenGranted = permissions?.screenRecording === true

  return (
    <div className="dsh-wp-cfg" data-dsh-macos-window-projection-settings="">
      <style>{SETTINGS_CSS}</style>

      <section className="dsh-wp-cfg-section" data-dsh-wp-permissions="">
        <div className="dsh-wp-cfg-head">
          <h4 className="dsh-wp-cfg-heading">{t('settingPermissionsTitle')}</h4>
          {desktopSupported && (
            <Button
              variant="outline"
              size="sm"
              disabled={loadingPerms}
              icon={<IconRefreshOutlineRegular size={13} />}
              onClick={() => { void refreshPermissions() }}
            >
              {t('settingRefreshStatus')}
            </Button>
          )}
        </div>

        {!desktopSupported ? (
          <p className="dsh-wp-cfg-desc">{t('settingPermDesktopOnly')}</p>
        ) : (
          <div className="dsh-wp-cfg-list">
            <div className="dsh-wp-cfg-row" data-dsh-wp-perm="accessibility">
              <div className="dsh-wp-cfg-copy">
                <div className="dsh-wp-cfg-label-row">
                  <span className="dsh-wp-cfg-label">{t('settingAxLabel')}</span>
                  {permissions !== null && (
                    <Tag tone={axGranted ? 'success' : 'warning'}>
                      {axGranted ? t('settingPermGranted') : t('settingPermRequired')}
                    </Tag>
                  )}
                </div>
                <p className="dsh-wp-cfg-desc">{t('settingAxDesc')}</p>
              </div>
              <div className="dsh-wp-cfg-control">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={requestingKind !== null}
                  icon={axGranted ? <IconCheckOutlineRegular size={13} /> : <IconSettingsOutlineRegular size={13} />}
                  onClick={() => { void handleRequestPermission('accessibility') }}
                >
                  {axGranted ? t('settingPermOpenSettings') : t('settingPermRequest')}
                </Button>
              </div>
            </div>

            <div className="dsh-wp-cfg-row" data-dsh-wp-perm="screenRecording">
              <div className="dsh-wp-cfg-copy">
                <div className="dsh-wp-cfg-label-row">
                  <span className="dsh-wp-cfg-label">{t('settingScreenLabel')}</span>
                  {permissions !== null && (
                    <Tag tone={screenGranted ? 'success' : 'neutral'}>
                      {screenGranted ? t('settingPermGranted') : t('settingPermOptional')}
                    </Tag>
                  )}
                </div>
                <p className="dsh-wp-cfg-desc">
                  {t('settingScreenDesc')}
                  {permissions !== null && !screenGranted ? ` ${t('settingPermScreenHint')}` : ''}
                </p>
              </div>
              <div className="dsh-wp-cfg-control">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={requestingKind !== null}
                  icon={screenGranted ? <IconCheckOutlineRegular size={13} /> : <IconSettingsOutlineRegular size={13} />}
                  onClick={() => { void handleRequestPermission('screenRecording') }}
                >
                  {screenGranted ? t('settingPermOpenSettings') : t('settingPermRequest')}
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="dsh-wp-cfg-section" data-dsh-wp-focus-settings="">
        <div className="dsh-wp-cfg-head">
          <h4 className="dsh-wp-cfg-heading">{t('settingFocusTitle')}</h4>
        </div>
        <div className="dsh-wp-cfg-list">
          <div className="dsh-wp-cfg-row" data-dsh-wp-auto-focus="">
            <div className="dsh-wp-cfg-copy">
              <span className="dsh-wp-cfg-label">{t('settingAutoFocusLabel')}</span>
              <p className="dsh-wp-cfg-desc">{t('settingAutoFocusDesc')}</p>
            </div>
            <div className="dsh-wp-cfg-control">
              <Switch
                checked={prefs.autoFocusOnHover}
                label={t('settingAutoFocusLabel')}
                onChange={(next) => {
                  preferences.setAutoFocusOnHover(next)
                  void api.setOptions({ autoFocusOnHover: next }).catch(() => {})
                }}
              />
            </div>
          </div>

          <div className="dsh-wp-cfg-row" data-dsh-wp-return-previous="">
            <div className="dsh-wp-cfg-copy">
              <span className="dsh-wp-cfg-label">{t('settingReturnPreviousLabel')}</span>
              <p className="dsh-wp-cfg-desc">{t('settingReturnPreviousDesc')}</p>
            </div>
            <div className="dsh-wp-cfg-control">
              <Switch
                checked={prefs.returnToPreviousPanel}
                label={t('settingReturnPreviousLabel')}
                onChange={(next) => {
                  preferences.setReturnToPreviousPanel(next)
                  void api.setOptions({ returnToPreviousPanel: next }).catch(() => {})
                }}
              />
            </div>
          </div>

          <div className="dsh-wp-cfg-row" data-dsh-wp-preview-toggle="">
            <div className="dsh-wp-cfg-copy">
              <span className="dsh-wp-cfg-label">{t('settingPreviewLabel')}</span>
              <p className="dsh-wp-cfg-desc">{t('settingPreviewDesc')}</p>
            </div>
            <div className="dsh-wp-cfg-control">
              <Switch
                checked={prefs.previewEnabled}
                label={t('settingPreviewLabel')}
                onChange={(next) => {
                  preferences.setPreviewEnabled(next)
                  void api.setOptions({ previewEnabled: next }).catch(() => {})
                }}
              />
            </div>
          </div>

          <div className="dsh-wp-cfg-row" data-dsh-wp-drag-mode="">
            <div className="dsh-wp-cfg-copy">
              <span className="dsh-wp-cfg-label">{t('settingDragModeLabel')}</span>
              <p className="dsh-wp-cfg-desc">{t('settingDragModeDesc')}</p>
            </div>
            <div className="dsh-wp-cfg-control">
              <SegmentedControl<WindowDragMode>
                id="dsh-wp-drag-mode"
                value={prefs.windowDragMode}
                label={t('settingDragModeLabel')}
                options={[
                  { value: 'lock', label: t('settingDragModeLock') },
                  { value: 'free', label: t('settingDragModeFree') },
                  { value: 'moveHost', label: t('settingDragModeMoveHost') },
                ]}
                onChange={(next) => {
                  preferences.setWindowDragMode(next)
                  void api.setOptions({ windowDragMode: next }).catch(() => {})
                }}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="dsh-wp-cfg-section" data-dsh-wp-apps="">
        <div className="dsh-wp-cfg-apps-head">
          <h4 className="dsh-wp-cfg-heading">{t('settingTitle')}</h4>
          <p className="dsh-wp-cfg-desc">{t('settingInputDesc')}</p>
        </div>

        <form className="dsh-wp-cfg-form" onSubmit={(e) => { void handleAdd(e) }}>
          <Input
            className="dsh-wp-cfg-search-input"
            icon={<IconSearchOutlineRegular size={14} />}
            value={query}
            disabled={submitting}
            aria-label={t('settingInputLabel')}
            aria-invalid={errorText !== null ? 'true' : undefined}
            placeholder={t('settingPlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && (query !== '' || errorText !== null)) {
                e.preventDefault()
                setQuery('')
                setErrorText(null)
              }
            }}
            onChange={(e) => {
              setQuery(e.target.value)
              if (errorText !== null) setErrorText(null)
            }}
          />
          <Button
            type="submit"
            variant="primary"
            size="md"
            className="dsh-wp-cfg-add-btn"
            icon={<IconPlusOutlineRegular size={14} />}
            disabled={submitting || query.trim() === ''}
          >
            {submitting ? t('settingAdding') : t('settingAdd')}
          </Button>
        </form>
        {errorText !== null && <p className="dsh-wp-cfg-error">{errorText}</p>}

        {apps.length === 0 ? (
          <div className="dsh-wp-cfg-empty-box">
            <p className="dsh-wp-cfg-desc">{t('settingEmpty')}</p>
          </div>
        ) : (
          <div className="dsh-wp-cfg-app-card">
            {apps.map((app) => (
              <div key={app.id} className="dsh-wp-cfg-app-row" data-dsh-wp-app={app.bundleId}>
                {app.iconDataUrl !== undefined ? (
                  <img className="dsh-wp-cfg-app-icon" src={app.iconDataUrl} alt="" draggable={false} />
                ) : (
                  <DefaultAppGlyph />
                )}
                <div className="dsh-wp-cfg-app-meta">
                  <span className="dsh-wp-cfg-app-name">{app.displayName}</span>
                  <span className="dsh-wp-cfg-app-path" title={app.bundleId}>{app.appPath}</span>
                </div>
                <Tooltip label={t('settingRemove')} side="left" delayMs={400} portal>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="dsh-wp-cfg-remove-btn"
                    aria-label={t('settingRemove')}
                    icon={<IconTrashOutlineRegular size={14} />}
                    onClick={() => {
                      setErrorText(null)
                      store.remove(app.id)
                    }}
                  />
                </Tooltip>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
