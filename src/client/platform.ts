/**
 * Whether the client runs inside the local macOS DSH Desktop shell.
 *
 * DSH's Electron preload marks `<html>` with `data-platform="<process.platform>"`
 * (`darwin` on macOS Desktop); plain web browsers never set `data-platform`.
 */
export function isDarwinDesktop(): boolean {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.platform === 'darwin'
}
