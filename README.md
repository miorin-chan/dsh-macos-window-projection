# dsh-macos-window-projection

[简体中文](README.zh.md)

Configure macOS applications by Spotlight name in the plugin detail page, add a quick launcher
for each app below **Plugins** in the left sidebar, and operate their live windows inside DeepSeek Harness.

## Requirements

- macOS with DeepSeek Harness 0.2.2-rc.5 or newer (local desktop only;
  remote browser sessions disable window projection).
- Xcode Command Line Tools (`swiftc`) to compile the native macOS helper when building from source.
- macOS **Accessibility** permission (required to align and focus external windows).
- macOS **Screen Recording** permission (optional; captures a static preview inside DSH when DSH moves
  to the foreground — background preview is off by default and can be enabled in Plugin Details).

## Install

Run `pnpm install` in the source checkout to install development dependencies
and compile the TypeScript bundles and Swift helper.
In **Plugins** > **Add plugin**, select this directory, or run `install_bundle` on it.
The bundle appears as **Open macOS external apps** (**打开 macOS 外部应用**).
Disable it in **Plugins** to unload and detach cleanly.

## Use

- Open the **dsh-macos-window-projection** detail page under **Plugins** to check or request macOS **Accessibility**
  and optional **Screen Recording** permissions, toggle hover-to-focus, return-to-previous-view on focus,
  and background preview, choose child-window drag behavior (**Locked** / **Free move** / **Drag DSH**),
  and add macOS apps by Spotlight name (for example `Finder`, `访达`, `Calculator`, `计算器`, `Cursor`, `WeChat`).
- Each configured app appears as **Open <App>** directly below **Plugins** in the top-left sidebar with its macOS icon,
  a hollow status ring while recognized in the background that becomes a solid projection status dot when selected,
  and a hover-revealed **Release** icon button (`↗`) while associated so you can stop window association cleanly
  at any time without closing the app.
- Click any launcher to open or attach
  that app's window full-bleed inside DSH's main screen area (automatically yielding top clearance only
  while the left sidebar is collapsed).
- Event-driven macOS workspace tracking automatically recognizes already-open windows of configured apps
  when DSH starts (and when configured apps are added or opened natively later, without auto-launching closed apps),
  keeping each unreleased app associated even when you switch between multiple apps or return to chat/plugins:
  switching natively via `Cmd+Tab` / Dock / Mission Control back to any managed app automatically raises DSH behind it
  and selects its DSH panel via a two-phase activation handshake, while `Cmd+H` hide/unhide, window minimization,
  and Space changes pause and resume cleanly (until you click **Release** `↗`).
- While a projected app holds live native focus, DSH temporarily clears active session focus
  without unloading the session (so background turns still raise unread completion indicators),
  and restores it automatically when you return to Conversation.
- With hover-to-focus enabled (on by default), moving the pointer onto exposed DSH UI pre-activates DSH
  so your first click acts immediately, and resting back inside the main viewport returns focus to the external app.
- Hover **Open <App>** to click the **Release** icon (`↗`), or use **More (`...`)** beneath the sidebar launcher list
  to **Realign <App>** or **Pop out <App>** back to its own desktop window without terminating the app.

## Limitations

- Interactive mode keeps a 1:1 unscaled rectangular region and briefly switches the macOS top menu bar
  to the target app while it is focused.
- Each projection session binds one primary window per app (switching sibling windows
  with `Cmd+`` inside the same app does not rebind automatically).
- Cross-Space separation (including DSH native fullscreen or moving the target window
  to another Space) pauses projection until both windows return to the same Space,
  because macOS Accessibility cannot pull windows across Spaces.
- macOS Stage Manager isolates separate apps into distinct stage groups, conflicting with dual-window stacking
  unless both apps share a group or Stage Manager is disabled.

[Project documentation](docs/README.md)
