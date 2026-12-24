# 实现说明

本文说明 `@miorin/dsh-macos-window-projection` 现行 `0.1.0` 版本的模块分层、同向坐标贴合、会话焦点挂起与降级边界；
产品目标与验收标准见 [DESIGN.md](../DESIGN.md)。

## 模块分层

插件由 Host 桥接层、共享协议层、Client 界面层与 macOS Swift 辅助进程四部分组成，
全部通过 DSH 公开插槽与同源本机路由协作，不修改 DSH 本体或安装包。

| 模块 | 职责与边界 |
| --- | --- |
| `src/host/index.ts` | 注入 `connection`，注册 11 条仅限本机回环访问的路由：`/api/window-projection.{status,events,resolve-app,connect,rect,focus,suspend,detach,request-permissions,options,sync-apps}`；`events` 以 SSE 推送快照并每 15 秒发送心跳。全部路由与辅助进程生命周期绑定至 `ctx.effect`，停用或重载时确定性清理。 |
| `src/lib/protocol.ts` | 定义 `SlotRect`、`ScreenFrame`、`ProjectionState`（8 态：`idle` / `permissionRequired` / `attaching` / `liveAttached` / `hostActive` / `suspended` / `detached` / `error`）、`WindowDragMode`（`lock` / `free` / `moveHost`）及请求解析与安全守卫（`isLocalDesktopRequest` 校验 loopback `Host`、`shouldTerminateOnCleanup` 仅允许终止 `owned` 进程）。 |
| `src/lib/helper-bridge.ts` | 惰性启动 `native/bin/dsh-macos-window-projection-helper`，通过 stdio JSON-RPC 收发请求并将辅助进程事件广播给 SSE 订阅者；插件停用时执行解除关联并关闭辅助进程，绝不启动或关闭外部目标应用。 |
| `src/client/index.tsx` | 注册 `plugins.bundle.config` 详情页配置入口，并在左侧栏 **插件** 按钮下方（`BASE_PANEL_ORDER = 1`、`PANEL_ORDER_STEP = 0.01`）按配置动态挂载每个应用的 `sidebar.panellist` 入口与 `main` 主舞台面板。 |
| `src/client/AppListSettings.tsx` 与 `options-delivery.ts` | 提供辅助功能与屏幕录制权限检查、Spotlight 应用检索与列表维护，以及浏览器本地存储中的四项交互偏好；偏好请求总是携带完整集合，送达失败时保留新值并提示重试，任一后续请求成功即一并补齐。 |
| `src/client/ExternalAppPage.tsx`、`ExternalAppPanelIcon.tsx` 与 `SidebarPanelActions.tsx` | 主舞台测量插槽矩形并同步给辅助进程，无多余顶栏（侧栏收起时通过 `.dsh-wp-leading-guard` 读取 `--dsh-frame-leading-clearance` 自动让出顶部红绿灯与展开按钮区域）；侧栏图标展示空心圆环/实心圆点状态，悬停或聚焦行时提供 `↗` 单点释放按钮。 |
| `src/client/session-focus-bridge.ts` | 当外部应用持有原生焦点（`liveAttached`）时，以 `windowProjectionKeepAlive` 调用 `sessions.retain(...)` 维持当前会话存活并临时挂起 `uiWorkspace.mainReference`，使后台回合完成后仍能正常触发未读提示，切回对话页时恢复原会话引用。 |
| `native/swift-helper/main.swift` | 通过 `ProjectionCoordinator` 处理 10 项 JSON-RPC 指令（`status`、`resolveApp`、`requestPermissions`、`attach`、`updateRect`、`focus`、`suspend`、`detach`、`syncApps`、`setOptions`），使用 Accessibility（AX）API 与动态解析的 `_AXUIElementGetWindow` 绑定目标应用主窗口、执行拖拽策略与事件拦截、处理 `Cmd+Tab` / Dock 两段式抬升，并在开启预览且已授屏幕录制权限时通过 ScreenCaptureKit 抓取静态 JPEG 预览帧。 |

## 坐标映射与安全约束

### 同向坐标贴合

DSH Desktop 使用无独立原生标题栏的 `hiddenInset` 布局，Web 视口坐标从主窗口左上角开始；
macOS Accessibility 与 `CGWindow` 同样使用以主屏左上角为原点、Y 轴向下的逻辑点坐标系（支持上方副屏的负 Y 值）。
因此 `computeTargetFrame` 无需做 AppKit 底左原点翻转，直接按如下关系计算目标窗口外框（宽高下限为 `120` 逻辑点）：

- `x = round(dshFrame.x + slotRect.x * zoomFactor)`
- `y = round(dshFrame.y + slotRect.y * zoomFactor + topOffset)`（当 `viewportHeight > 50`
  且 `dshFrame.height > viewportHeight + 1` 时，`topOffset = dshFrame.height - viewportHeight`）

### 进程生命周期与安全边界

- **只附着、不启停外部应用**：辅助进程仅调用 `attach` 识别和关联已有窗口，不启动未打开的应用，
  释放（`detach`）与停用插件时也绝不退出或关闭外部进程。
- **本机回环门控**：
  Host 全部 11 条路由均经 `isLocalDesktopRequest` 拦截非回环或畸形 `Host` 请求（返回 HTTP `403` `local-desktop-only`），
  防止远端或 tailnet 浏览器误控本机桌面窗口。
- **会话焦点保护**：`session-focus-bridge.ts` 对宿主服务做结构类型守卫，并在 `dispose` 时无条件释放 `keepAliveRef`，
  避免因插件卸载导致会话引用泄漏。

## 环境降级与已知限制

- **平台与访问环境**：仅 macOS 本机 Desktop 启用窗口投射；非 macOS 或远端浏览器访问时，
  详情页仅说明使用条件并隐藏无效偏好与添加入口（已保存应用仍可移除），客户端也会跳过不支持环境下的同步请求。
- **权限分级**：辅助功能权限为窗口定位与贴合必需项；屏幕录制权限仅在启用「后台静态预览」时需要。
- **窗口与空间边界**：单个应用同时只绑定一个主窗口（`Cmd+\`` 切换同应用其他窗口不自动重绑）；
  进入 macOS 原生独立全屏、跨 Space、窗口最小化/隐藏或与台前调度（Stage Manager）隔离冲突时自动暂停叠放，
  回到同一桌面后恢复。
