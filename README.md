# dsh-macos-window-projection

[简体中文](README.zh.md)

Configure macOS applications by Spotlight name in plugin details, add a launcher for each app below **Plugins**
in the left sidebar, and operate their live windows 1:1 inside DeepSeek Harness.

## Requirements and install

- Local macOS Desktop with DeepSeek Harness `0.2.2-rc.5` or newer (remote browser sessions disable projection).
- Xcode Command Line Tools (`swiftc`) when building from source.
- macOS **Accessibility** permission (required) and optional **Screen Recording** permission
  (for background static previews).

Run `pnpm install` in this directory to build the TypeScript bundles and Swift helper,
then select it in **Plugins → Add plugin** (or via `install_bundle`).
The bundle appears as **Open macOS external apps**; disable it in **Plugins** to release all windows cleanly.

## Use and limits

- Open **Plugins → Open macOS external apps** to grant permissions, toggle hover-to-focus
  or background preview, choose child-window drag mode (**Locked** / **Free move** / **Drag DSH**),
  and add apps by Spotlight name (such as `Finder`, `Calculator`, `Cursor`).
- Click a sidebar entry to attach
  that app's existing window inside DSH's main area (closed apps are never auto-launched).
  Hover an entry and click **Release** (`↗`), or use **More (`...`)** to realign or pop out without quitting the app.
- Switching back to a managed app with `Cmd+Tab` or the Dock restores its DSH tab; while a projected app is focused,
  DSH temporarily suspends active session focus without unloading background turns.
- Interactive mode binds one main window per app
  in a 1:1 unscaled rectangle (the macOS top menu bar follows the focused app),
  pauses across Spaces or native fullscreen, and conflicts with macOS Stage Manager isolation.

[Project documentation](docs/README.md)
