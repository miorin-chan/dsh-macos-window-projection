# dsh-window-projection

[简体中文](README.zh.md)

Embeds and operates macOS external app windows inside DeepSeek Harness (Finder MVP).

## Requirements

- macOS with DeepSeek Harness 0.2.2-rc.5 or newer (local desktop only;
  remote browser sessions disable window projection).
- Xcode Command Line Tools (`swiftc`) to compile the native macOS helper when building from source.
- macOS **Accessibility** permission (required to align and focus the external window).
- macOS **Screen Recording** permission (optional; captures a static preview inside DSH
  when DSH moves to the foreground).

## Install

Run `pnpm install` in the source checkout to install development dependencies
and compile the TypeScript bundles and Swift helper.
In **Plugins** > **Add plugin**, select this directory, or run `install_bundle` on it.
The bundle appears as **External app window** (**打开外部应用**).
Disable it in **Plugins** to unload and detach cleanly.

## Use

- Click **Open external app** (**打开外部应用**) directly below **Plugins** in the left sidebar.
- The main screen area automatically opens or attaches a standard **Finder** window and aligns it 1:1 over the viewport.
- If macOS Accessibility permission is not yet granted, follow the in-panel button to enable **DeepSeek Harness**
  in System Settings and switch back (no restart required).
- When DSH becomes active (or shows dialogs/menus), click the viewport or **Focus Finder** to bring Finder back
  into interactive control; use **Pop out** to release Finder without closing it.

## Limitations

- Interactive mode keeps a 1:1 unscaled rectangular region and briefly switches the macOS top menu bar
  to Finder while Finder is focused.
- macOS native fullscreen isolates DSH in its own Space, so projection automatically pauses with a notice
  until DSH leaves native fullscreen.

[Project documentation](docs/README.md)
