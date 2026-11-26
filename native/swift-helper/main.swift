import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit

private let kDshBundleId = "com.deepseek.dsh"
private let kDefaultTargetBundleId = "com.apple.finder"
private let kAxTimeoutSeconds: Float = 0.25

private typealias AXGetWindowFn = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError

private let resolvedAXGetWindow: AXGetWindowFn? = {
  guard let handle = dlopen(nil, RTLD_LAZY) else { return nil }
  guard let sym = dlsym(handle, "_AXUIElementGetWindow") else { return nil }
  return unsafeBitCast(sym, to: AXGetWindowFn.self)
}()

// MARK: - JSON Output

private let stdoutLock = NSLock()

private func emitJSON(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object, options: []),
        let line = String(data: data, encoding: .utf8)
  else { return }
  stdoutLock.lock()
  if let out = (line + "\n").data(using: .utf8) {
    FileHandle.standardOutput.write(out)
  }
  fflush(stdout)
  stdoutLock.unlock()
}

private func emitEvent(_ method: String, params: [String: Any]) {
  emitJSON([
    "jsonrpc": "2.0",
    "method": method,
    "params": params,
  ])
}

private func emitResponse(id: Any?, result: Any? = nil, error: [String: Any]? = nil) {
  guard let id else { return }
  var payload: [String: Any] = ["jsonrpc": "2.0", "id": id]
  if let error {
    payload["error"] = error
  } else {
    payload["result"] = result ?? [String: Any]()
  }
  emitJSON(payload)
}

// MARK: - AX Utilities

private func copyAXAttribute(_ element: AXUIElement, _ attribute: CFString) -> CFTypeRef? {
  var value: CFTypeRef?
  let err = AXUIElementCopyAttributeValue(element, attribute, &value)
  return err == .success ? value : nil
}

private func axString(_ element: AXUIElement, _ attribute: CFString) -> String? {
  copyAXAttribute(element, attribute) as? String
}

private func axBool(_ element: AXUIElement, _ attribute: CFString) -> Bool? {
  if let num = copyAXAttribute(element, attribute) as? NSNumber {
    return num.boolValue
  }
  return nil
}

private func axPoint(_ element: AXUIElement, _ attribute: CFString) -> CGPoint? {
  guard let raw = copyAXAttribute(element, attribute),
        CFGetTypeID(raw) == AXValueGetTypeID()
  else { return nil }
  let axVal = unsafeBitCast(raw, to: AXValue.self)
  guard AXValueGetType(axVal) == .cgPoint else { return nil }
  var pt = CGPoint.zero
  return AXValueGetValue(axVal, .cgPoint, &pt) ? pt : nil
}

private func axSize(_ element: AXUIElement, _ attribute: CFString) -> CGSize? {
  guard let raw = copyAXAttribute(element, attribute),
        CFGetTypeID(raw) == AXValueGetTypeID()
  else { return nil }
  let axVal = unsafeBitCast(raw, to: AXValue.self)
  guard AXValueGetType(axVal) == .cgSize else { return nil }
  var size = CGSize.zero
  return AXValueGetValue(axVal, .cgSize, &size) ? size : nil
}

private func axFrame(_ element: AXUIElement) -> CGRect? {
  guard let pos = axPoint(element, kAXPositionAttribute as CFString),
        let size = axSize(element, kAXSizeAttribute as CFString)
  else { return nil }
  return CGRect(origin: pos, size: size)
}

private func isSettable(_ element: AXUIElement, _ attribute: CFString) -> Bool {
  var settable = DarwinBoolean(false)
  let err = AXUIElementIsAttributeSettable(element, attribute, &settable)
  return err == .success && settable.boolValue
}

@discardableResult
private func setAXPoint(_ element: AXUIElement, _ point: CGPoint) -> AXError {
  var mutable = point
  guard let val = AXValueCreate(.cgPoint, &mutable) else { return .failure }
  return AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, val)
}

@discardableResult
private func setAXSize(_ element: AXUIElement, _ size: CGSize) -> AXError {
  var mutable = size
  guard let val = AXValueCreate(.cgSize, &mutable) else { return .failure }
  return AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, val)
}

private func cgWindowIdForAXWindow(_ window: AXUIElement, pid: pid_t) -> CGWindowID? {
  if let fn = resolvedAXGetWindow {
    var wid: CGWindowID = 0
    if fn(window, &wid) == .success, wid != 0 {
      return wid
    }
  }
  guard let targetFrame = axFrame(window) else { return nil }
  let targetTitle = axString(window, kAXTitleAttribute as CFString) ?? ""
  let options: CGWindowListOption = [.optionAll, .excludeDesktopElements]
  guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    return nil
  }

  var bestMatch: (wid: CGWindowID, score: Double)?
  for entry in infoList {
    guard let ownerPid = entry[kCGWindowOwnerPID as String] as? pid_t,
          ownerPid == pid,
          let layer = entry[kCGWindowLayer as String] as? Int,
          layer == 0,
          let widNumber = entry[kCGWindowNumber as String] as? NSNumber,
          let boundsDict = entry[kCGWindowBounds as String] as? NSDictionary,
          let bounds = CGRect(dictionaryRepresentation: boundsDict)
    else { continue }

    let delta = abs(bounds.origin.x - targetFrame.origin.x)
      + abs(bounds.origin.y - targetFrame.origin.y)
      + abs(bounds.width - targetFrame.width)
      + abs(bounds.height - targetFrame.height)
    let title = entry[kCGWindowName as String] as? String ?? ""
    let titlePenalty = (!targetTitle.isEmpty && title == targetTitle) ? 0.0 : 2.0
    let score = Double(delta) + titlePenalty
    if bestMatch == nil || score < bestMatch!.score {
      bestMatch = (CGWindowID(widNumber.uint32Value), score)
    }
  }
  return bestMatch?.wid
}

private func standardWindows(for pid: pid_t) -> [AXUIElement] {
  let appEl = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(appEl, kAxTimeoutSeconds)
  guard let rawList = copyAXAttribute(appEl, kAXWindowsAttribute as CFString) as? [AXUIElement] else {
    return []
  }
  return rawList.filter { win in
    let role = axString(win, kAXRoleAttribute as CFString)
    let subrole = axString(win, kAXSubroleAttribute as CFString)
    guard role == kAXWindowRole, subrole == kAXStandardWindowSubrole else { return false }
    if let size = axSize(win, kAXSizeAttribute as CFString) {
      return size.width >= 100 && size.height >= 100
    }
    return true
  }
}

private func findDshApplication(hintPid: pid_t?) -> NSRunningApplication? {
  if let hintPid,
     let app = NSRunningApplication(processIdentifier: hintPid),
     app.bundleIdentifier == kDshBundleId
  {
    return app
  }
  let running = NSRunningApplication.runningApplications(withBundleIdentifier: kDshBundleId)
  return running.first(where: { $0.isActive }) ?? running.first
}

// MARK: - Models

private struct SlotRect {
  var x: Double
  var y: Double
  var width: Double
  var height: Double
}

private enum ProjectionState: String {
  case idle
  case permissionRequired
  case attaching
  case liveAttached
  case hostActive
  case suspended
  case detached
  case error
}

// MARK: - Coordinator

final class ProjectionCoordinator: @unchecked Sendable {
  let axQueue = DispatchQueue(label: "dsh.ax.worker")
  private var parentWatchdog: DispatchSourceProcess?

  private var state: ProjectionState = .idle
  private var sessionId = "s1"

  private var dshPid: pid_t?
  private var dshAppElement: AXUIElement?
  private var dshWindow: AXUIElement?
  private var dshObserver: AXObserver?

  private var targetBundleId = kDefaultTargetBundleId
  private var targetPid: pid_t?
  private var targetAppElement: AXUIElement?
  private var targetWindow: AXUIElement?
  private var targetWindowId: CGWindowID?
  private var targetObserver: AXObserver?
  private var targetMovable = true
  private var targetResizable = true

  private var latestSlotRect: SlotRect?
  private var zoomFactor: Double = 1.0
  private var viewportHeight: Double?

  private var lastWrittenFrame: CGRect?
  private var suppressEchoUntil: DispatchTime = .now()
  private var pendingSyncWork: DispatchWorkItem?
  private var pendingSnapBackWork: DispatchWorkItem?
  private var lastPreviewAt: Date = .distantPast
  private var previewInFlight = false
  private var permissionTimer: DispatchSourceTimer?

  func start() {
    let parentPid = getppid()
    let source = DispatchSource.makeProcessSource(identifier: parentPid, eventMask: .exit, queue: axQueue)
    source.setEventHandler { [weak self] in
      self?.cleanupObservers()
      exit(0)
    }
    source.resume()
    parentWatchdog = source

    let center = NSWorkspace.shared.notificationCenter
    center.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification,
      object: nil,
      queue: nil
    ) { [weak self] note in
      guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
      let activePid = app.processIdentifier
      self?.axQueue.async {
        self?.handleApplicationActivated(pid: activePid)
      }
    }

    center.addObserver(
      forName: NSWorkspace.didTerminateApplicationNotification,
      object: nil,
      queue: nil
    ) { [weak self] note in
      guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
      let termPid = app.processIdentifier
      self?.axQueue.async {
        self?.handleApplicationTerminated(pid: termPid)
      }
    }
  }

  func handleCommand(_ payload: [String: Any]) {
    let reqId = payload["id"]
    guard let method = payload["method"] as? String else {
      emitResponse(id: reqId, error: ["code": -32600, "message": "Missing RPC method"])
      return
    }
    let params = payload["params"] as? [String: Any] ?? [:]

    switch method {
    case "status":
      emitResponse(id: reqId, result: currentStatusPayload())

    case "requestPermissions":
      let kind = params["kind"] as? String ?? "accessibility"
      requestPermission(kind: kind)
      emitResponse(id: reqId, result: currentStatusPayload())

    case "attach":
      handleAttach(reqId: reqId, params: params)

    case "updateRect":
      handleUpdateRect(reqId: reqId, params: params)

    case "focus":
      let force = params["force"] as? Bool ?? true
      handleFocus(reqId: reqId, force: force)

    case "suspend":
      handleSuspend(reqId: reqId)

    case "detach":
      handleDetach(reqId: reqId)

    default:
      emitResponse(id: reqId, error: ["code": -32601, "message": "Unknown method: \(method)"])
    }
  }

  // MARK: - Status & Permissions

  private func currentPermissionPayload() -> [String: Any] {
    [
      "accessibility": AXIsProcessTrusted(),
      "screenRecording": CGPreflightScreenCaptureAccess(),
    ]
  }

  private func currentStatusPayload() -> [String: Any] {
    var dshFound = false
    if let dshWin = dshWindow, axFrame(dshWin) != nil {
      dshFound = true
    } else if let pid = dshPid, !standardWindows(for: pid).isEmpty {
      dshFound = true
    } else if let app = findDshApplication(hintPid: dshPid), !standardWindows(for: app.processIdentifier).isEmpty {
      dshFound = true
    }

    var session: [String: Any]?
    if let targetPid, let targetWindowId {
      session = [
        "sessionId": sessionId,
        "bundleId": targetBundleId,
        "pid": Int(targetPid),
        "cgWindowId": Int(targetWindowId),
        "ownership": "attached",
        "capability": [
          "movable": targetMovable,
          "resizable": targetResizable,
        ],
      ]
    }

    return [
      "state": state.rawValue,
      "permissions": currentPermissionPayload(),
      "dshPid": dshPid.map { Int($0) } as Any,
      "dshWindowFound": dshFound,
      "session": session as Any,
    ]
  }

  private func requestPermission(kind: String) {
    if kind == "screenRecording" {
      if #available(macOS 10.15, *) {
        _ = CGRequestScreenCaptureAccess()
      }
      if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
        DispatchQueue.main.async {
          NSWorkspace.shared.open(url)
        }
      }
    } else {
      let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
      _ = AXIsProcessTrustedWithOptions(opts)
      if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
        DispatchQueue.main.async {
          NSWorkspace.shared.open(url)
        }
      }
    }
    startPermissionPolling()
  }

  private func startPermissionPolling() {
    guard permissionTimer == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: axQueue)
    timer.schedule(deadline: .now() + .milliseconds(800), repeating: .milliseconds(800))
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let trusted = AXIsProcessTrusted()
      emitEvent("permissionStatus", params: self.currentPermissionPayload())
      if trusted {
        self.stopPermissionPolling()
        if self.state == .permissionRequired {
          self.transition(to: .idle)
        }
      }
    }
    timer.resume()
    permissionTimer = timer
  }

  private func stopPermissionPolling() {
    permissionTimer?.cancel()
    permissionTimer = nil
  }

  // MARK: - Attach / Bind

  private func parseSlotRect(_ raw: [String: Any]?) -> SlotRect? {
    guard let raw,
          let x = (raw["x"] as? NSNumber)?.doubleValue,
          let y = (raw["y"] as? NSNumber)?.doubleValue,
          let w = (raw["width"] as? NSNumber)?.doubleValue,
          let h = (raw["height"] as? NSNumber)?.doubleValue,
          x.isFinite, y.isFinite, w.isFinite, h.isFinite,
          w > 1, h > 1
    else { return nil }
    return SlotRect(x: x, y: y, width: w, height: h)
  }

  private func handleAttach(reqId: Any?, params: [String: Any]) {
    guard AXIsProcessTrusted() else {
      transition(to: .permissionRequired)
      startPermissionPolling()
      emitEvent("permissionStatus", params: currentPermissionPayload())
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }

    stopPermissionPolling()
    cleanupTargetObserver()
    cleanupDshObserver()

    if let sid = params["sessionId"] as? String, !sid.isEmpty {
      sessionId = sid
    }
    targetBundleId = (params["bundleId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? kDefaultTargetBundleId

    if let rect = parseSlotRect(params["rect"] as? [String: Any]) {
      latestSlotRect = rect
    }
    if let zoom = (params["zoomFactor"] as? NSNumber)?.doubleValue, zoom.isFinite, zoom > 0.1 {
      zoomFactor = zoom
    }
    if let vh = (params["viewportHeight"] as? NSNumber)?.doubleValue, vh.isFinite, vh > 50 {
      viewportHeight = vh
    }

    let hintPid = (params["dshPid"] as? NSNumber).map { pid_t($0.int32Value) }
    guard let dshApp = findDshApplication(hintPid: hintPid) else {
      emitError("dsh-not-found", "Could not locate running DeepSeek Harness application.")
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }

    dshPid = dshApp.processIdentifier
    let dshAx = AXUIElementCreateApplication(dshApp.processIdentifier)
    AXUIElementSetMessagingTimeout(dshAx, kAxTimeoutSeconds)
    dshAppElement = dshAx

    guard let dshWin = pickMainWindow(for: dshApp.processIdentifier, appElement: dshAx) else {
      emitError("dsh-window-not-found", "Could not locate a standard DeepSeek Harness window.")
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    dshWindow = dshWin
    installDshObserver(pid: dshApp.processIdentifier, window: dshWin)

    transition(to: .attaching)

    let autoFocus = params["autoFocus"] as? Bool ?? true
    let initialPath = params["initialPath"] as? String
    guard let targetApp = ensureTargetRunning(bundleId: targetBundleId) else {
      emitError("target-launch-failed", "Could not launch \(targetBundleId).")
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }

    targetPid = targetApp.processIdentifier
    let targetAx = AXUIElementCreateApplication(targetApp.processIdentifier)
    AXUIElementSetMessagingTimeout(targetAx, kAxTimeoutSeconds)
    targetAppElement = targetAx

    var targetWin = pickMainWindow(for: targetApp.processIdentifier, appElement: targetAx)
    if targetWin == nil && targetBundleId == kDefaultTargetBundleId {
      openDefaultFinderWindow(initialPath: initialPath)
      targetWin = waitForStandardWindow(pid: targetApp.processIdentifier, appElement: targetAx, timeoutSeconds: 2.5)
    }

    guard let boundWindow = targetWin else {
      emitError("target-window-not-found", "Target application has no standard window to embed.")
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }

    if axBool(boundWindow, kAXMinimizedAttribute as CFString) == true {
      _ = AXUIElementSetAttributeValue(boundWindow, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
    }

    bindTargetWindow(boundWindow, pid: targetApp.processIdentifier)
    syncTargetFrame(force: true)

    let activeBundle = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
    if autoFocus && (activeBundle == kDshBundleId || activeBundle == targetBundleId) {
      focusTargetWindow()
    } else if activeBundle == kDshBundleId {
      transition(to: .hostActive)
      schedulePreviewCapture(immediate: true)
    } else {
      transition(to: .hostActive)
    }

    emitResponse(id: reqId, result: currentStatusPayload())
  }

  private func ensureTargetRunning(bundleId: String) -> NSRunningApplication? {
    if let existing = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first {
      return existing
    }
    guard let appUrl = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
      return nil
    }
    let config = NSWorkspace.OpenConfiguration()
    config.activates = false
    let semaphore = DispatchSemaphore(value: 0)
    var launchedApp: NSRunningApplication?
    NSWorkspace.shared.openApplication(at: appUrl, configuration: config) { app, _ in
      launchedApp = app
      semaphore.signal()
    }
    _ = semaphore.wait(timeout: .now() + .seconds(3))
    return launchedApp ?? NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first
  }

  private func openDefaultFinderWindow(initialPath: String?) {
    let url: URL
    if let initialPath, !initialPath.isEmpty, FileManager.default.fileExists(atPath: initialPath) {
      url = URL(fileURLWithPath: initialPath, isDirectory: true)
    } else {
      url = FileManager.default.homeDirectoryForCurrentUser
    }
    guard let finderUrl = NSWorkspace.shared.urlForApplication(withBundleIdentifier: kDefaultTargetBundleId) else {
      return
    }
    let config = NSWorkspace.OpenConfiguration()
    config.activates = false
    let sem = DispatchSemaphore(value: 0)
    NSWorkspace.shared.open([url], withApplicationAt: finderUrl, configuration: config) { _, _ in
      sem.signal()
    }
    _ = sem.wait(timeout: .now() + .seconds(2))
  }

  private func waitForStandardWindow(pid: pid_t, appElement: AXUIElement, timeoutSeconds: Double) -> AXUIElement? {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while Date() < deadline {
      if let win = pickMainWindow(for: pid, appElement: appElement) {
        return win
      }
      Thread.sleep(forTimeInterval: 0.1)
    }
    return nil
  }

  private func pickMainWindow(for pid: pid_t, appElement: AXUIElement) -> AXUIElement? {
    for attr in [kAXFocusedWindowAttribute as CFString, kAXMainWindowAttribute as CFString] {
      if let raw = copyAXAttribute(appElement, attr) {
        let win = unsafeBitCast(raw, to: AXUIElement.self)
        if axString(win, kAXRoleAttribute as CFString) == kAXWindowRole,
           axString(win, kAXSubroleAttribute as CFString) == kAXStandardWindowSubrole,
           let size = axSize(win, kAXSizeAttribute as CFString),
           size.width >= 100, size.height >= 100
        {
          return win
        }
      }
    }
    let windows = standardWindows(for: pid)
    if let unminimized = windows.first(where: { axBool($0, kAXMinimizedAttribute as CFString) != true }) {
      return unminimized
    }
    return windows.first
  }

  private func bindTargetWindow(_ window: AXUIElement, pid: pid_t) {
    targetWindow = window
    targetWindowId = cgWindowIdForAXWindow(window, pid: pid)
    targetMovable = isSettable(window, kAXPositionAttribute as CFString)
    targetResizable = isSettable(window, kAXSizeAttribute as CFString)
    installTargetObserver(pid: pid, window: window)

    emitEvent("windowBound", params: [
      "sessionId": sessionId,
      "bundleId": targetBundleId,
      "pid": Int(pid),
      "cgWindowId": Int(targetWindowId ?? 0),
      "ownership": "attached",
      "capability": [
        "movable": targetMovable,
        "resizable": targetResizable,
      ],
    ])
  }

  // MARK: - Rect & Geometry Sync

  private func handleUpdateRect(reqId: Any?, params: [String: Any]) {
    guard let rect = parseSlotRect(params["rect"] as? [String: Any]) else {
      emitResponse(id: reqId, error: ["code": -32602, "message": "Invalid slot rect"])
      return
    }
    latestSlotRect = rect
    if let zoom = (params["zoomFactor"] as? NSNumber)?.doubleValue, zoom.isFinite, zoom > 0.1 {
      zoomFactor = zoom
    }
    if let vh = (params["viewportHeight"] as? NSNumber)?.doubleValue, vh.isFinite, vh > 50 {
      viewportHeight = vh
    }

    if state == .liveAttached || state == .hostActive {
      scheduleSyncTargetFrame(delayMs: 16)
    }
    emitResponse(id: reqId, result: ["ok": true])
  }

  private func scheduleSyncTargetFrame(delayMs: Int) {
    pendingSyncWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      self?.syncTargetFrame(force: false)
    }
    pendingSyncWork = work
    axQueue.asyncAfter(deadline: .now() + .milliseconds(delayMs), execute: work)
  }

  private func syncTargetFrame(force: Bool) {
    guard state != .suspended && state != .detached && state != .idle && state != .permissionRequired else {
      return
    }
    guard let dshWin = dshWindow,
          let targetWin = targetWindow,
          let slot = latestSlotRect,
          let dshFrame = axFrame(dshWin)
    else { return }

    let topOffset: Double
    if let vh = viewportHeight, vh > 50, dshFrame.height > vh + 1 {
      topOffset = dshFrame.height - vh
    } else {
      topOffset = 0
    }

    let desiredX = (Double(dshFrame.origin.x) + slot.x * zoomFactor).rounded()
    let desiredY = (Double(dshFrame.origin.y) + slot.y * zoomFactor + topOffset).rounded()
    let desiredW = max(120.0, (slot.width * zoomFactor).rounded())
    let desiredH = max(120.0, (slot.height * zoomFactor).rounded())

    let desiredRect = CGRect(x: desiredX, y: desiredY, width: desiredW, height: desiredH)
    if !force, let last = lastWrittenFrame,
       abs(last.origin.x - desiredRect.origin.x) < 0.5,
       abs(last.origin.y - desiredRect.origin.y) < 0.5,
       abs(last.width - desiredRect.width) < 0.5,
       abs(last.height - desiredRect.height) < 0.5
    {
      return
    }

    suppressEchoUntil = .now() + .milliseconds(140)
    lastWrittenFrame = desiredRect

    if targetResizable && targetMovable {
      setAXSize(targetWin, desiredRect.size)
      setAXPoint(targetWin, desiredRect.origin)
      setAXSize(targetWin, desiredRect.size)
    } else if targetMovable {
      if let actual = axSize(targetWin, kAXSizeAttribute as CFString) {
        let centeredX = desiredRect.origin.x + max(0, (desiredRect.width - actual.width) / 2.0)
        let centeredY = desiredRect.origin.y + max(0, (desiredRect.height - actual.height) / 2.0)
        setAXPoint(targetWin, CGPoint(x: centeredX.rounded(), y: centeredY.rounded()))
      } else {
        setAXPoint(targetWin, desiredRect.origin)
      }
    }

    if let actual = axSize(targetWin, kAXSizeAttribute as CFString) {
      if actual.width > desiredRect.width + 2 || actual.height > desiredRect.height + 2 {
        emitEvent("minSizeChanged", params: [
          "sessionId": sessionId,
          "minWidth": Int(ceil(actual.width)),
          "minHeight": Int(ceil(actual.height)),
        ])
      }
    }
  }

  // MARK: - Focus / Suspend / Detach

  private func handleFocus(reqId: Any?, force: Bool) {
    guard AXIsProcessTrusted() else {
      transition(to: .permissionRequired)
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    guard targetWindow != nil, targetAppElement != nil else {
      emitResponse(id: reqId, error: ["code": -32000, "message": "No active target window bound"])
      return
    }
    let activeBundle = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
    if !force && activeBundle != kDshBundleId && activeBundle != targetBundleId {
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    syncTargetFrame(force: true)
    focusTargetWindow()
    emitResponse(id: reqId, result: currentStatusPayload())
  }

  private func focusTargetWindow() {
    guard let targetWin = targetWindow, let targetApp = targetAppElement else { return }
    if axBool(targetWin, kAXMinimizedAttribute as CFString) == true {
      _ = AXUIElementSetAttributeValue(targetWin, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
    }
    _ = AXUIElementSetAttributeValue(targetApp, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    _ = AXUIElementPerformAction(targetWin, kAXRaiseAction as CFString)
    transition(to: .liveAttached)
  }

  private func handleSuspend(reqId: Any?) {
    pendingSyncWork?.cancel()
    pendingSnapBackWork?.cancel()
    if state != .idle && state != .detached {
      transition(to: .suspended)
    }
    emitResponse(id: reqId, result: currentStatusPayload())
  }

  private func handleDetach(reqId: Any?) {
    pendingSyncWork?.cancel()
    pendingSnapBackWork?.cancel()
    cleanupObservers()
    targetPid = nil
    targetAppElement = nil
    targetWindow = nil
    targetWindowId = nil
    lastWrittenFrame = nil
    transition(to: .detached)
    emitResponse(id: reqId, result: currentStatusPayload())
  }

  // MARK: - Observers & Notifications

  private func installDshObserver(pid: pid_t, window: AXUIElement) {
    var observer: AXObserver?
    let err = AXObserverCreate(pid, { _, _, notification, refcon in
      guard let refcon else { return }
      let coordinator = Unmanaged<ProjectionCoordinator>.fromOpaque(refcon).takeUnretainedValue()
      let name = notification as String
      coordinator.axQueue.async {
        coordinator.handleDshAXNotification(name)
      }
    }, &observer)
    guard err == .success, let obs = observer else { return }

    let refcon = Unmanaged.passUnretained(self).toOpaque()
    AXObserverAddNotification(obs, window, kAXWindowMovedNotification as CFString, refcon)
    AXObserverAddNotification(obs, window, kAXWindowResizedNotification as CFString, refcon)
    AXObserverAddNotification(obs, window, kAXWindowMiniaturizedNotification as CFString, refcon)
    AXObserverAddNotification(obs, window, kAXWindowDeminiaturizedNotification as CFString, refcon)

    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .defaultMode)
    dshObserver = obs
  }

  private func installTargetObserver(pid: pid_t, window: AXUIElement) {
    var observer: AXObserver?
    let err = AXObserverCreate(pid, { _, _, notification, refcon in
      guard let refcon else { return }
      let coordinator = Unmanaged<ProjectionCoordinator>.fromOpaque(refcon).takeUnretainedValue()
      let name = notification as String
      coordinator.axQueue.async {
        coordinator.handleTargetAXNotification(name)
      }
    }, &observer)
    guard err == .success, let obs = observer else { return }

    let refcon = Unmanaged.passUnretained(self).toOpaque()
    AXObserverAddNotification(obs, window, kAXUIElementDestroyedNotification as CFString, refcon)
    AXObserverAddNotification(obs, window, kAXWindowMiniaturizedNotification as CFString, refcon)
    AXObserverAddNotification(obs, window, kAXWindowDeminiaturizedNotification as CFString, refcon)
    AXObserverAddNotification(obs, window, kAXWindowMovedNotification as CFString, refcon)
    AXObserverAddNotification(obs, window, kAXWindowResizedNotification as CFString, refcon)

    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .defaultMode)
    targetObserver = obs
  }

  private func cleanupDshObserver() {
    if let obs = dshObserver {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .defaultMode)
      dshObserver = nil
    }
  }

  private func cleanupTargetObserver() {
    if let obs = targetObserver {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .defaultMode)
      targetObserver = nil
    }
  }

  private func cleanupObservers() {
    cleanupTargetObserver()
    cleanupDshObserver()
  }

  private func handleDshAXNotification(_ name: String) {
    if name == kAXWindowMiniaturizedNotification {
      transition(to: .suspended)
      return
    }
    if name == kAXWindowDeminiaturizedNotification {
      if state == .suspended {
        transition(to: .hostActive)
        syncTargetFrame(force: true)
      }
      return
    }
    if state == .liveAttached || state == .hostActive {
      syncTargetFrame(force: true)
    }
  }

  private func handleTargetAXNotification(_ name: String) {
    if name == kAXUIElementDestroyedNotification {
      cleanupTargetObserver()
      targetWindow = nil
      targetWindowId = nil
      // Short grace period in case a splash/login window just transitioned to main window.
      if let pid = targetPid, let appEl = targetAppElement,
         let replacement = waitForStandardWindow(pid: pid, appElement: appEl, timeoutSeconds: 0.8)
      {
        bindTargetWindow(replacement, pid: pid)
        syncTargetFrame(force: true)
        return
      }
      transition(to: .detached)
      emitEvent("targetClosed", params: ["sessionId": sessionId, "processExited": false])
      return
    }

    if name == kAXWindowMiniaturizedNotification {
      transition(to: .suspended)
      return
    }

    if name == kAXWindowDeminiaturizedNotification {
      if state == .suspended {
        syncTargetFrame(force: true)
        transition(to: .hostActive)
      }
      return
    }

    // Moved / Resized: suppress echoes generated by our own AX writes.
    if DispatchTime.now() < suppressEchoUntil {
      return
    }
    guard state == .liveAttached, let last = lastWrittenFrame, let targetWin = targetWindow,
          let current = axFrame(targetWin)
    else { return }

    let delta = abs(current.origin.x - last.origin.x)
      + abs(current.origin.y - last.origin.y)
      + abs(current.width - last.width)
      + abs(current.height - last.height)
    if delta <= 2.0 { return }

    pendingSnapBackWork?.cancel()
    let snapBack = DispatchWorkItem { [weak self] in
      guard let self, self.state == .liveAttached else { return }
      self.syncTargetFrame(force: true)
    }
    pendingSnapBackWork = snapBack
    axQueue.asyncAfter(deadline: .now() + .milliseconds(220), execute: snapBack)
  }

  private func handleApplicationActivated(pid: pid_t) {
    guard state == .liveAttached || state == .hostActive else { return }
    if pid == dshPid {
      if state != .hostActive {
        transition(to: .hostActive)
      }
      schedulePreviewCapture(immediate: true)
    } else if pid == targetPid {
      if state != .liveAttached {
        transition(to: .liveAttached)
      }
    } else {
      // Third-party app became frontmost: stay passive and never steal focus.
      if state == .liveAttached {
        transition(to: .hostActive)
        schedulePreviewCapture(immediate: false)
      }
    }
  }

  private func handleApplicationTerminated(pid: pid_t) {
    if pid == targetPid {
      cleanupTargetObserver()
      targetPid = nil
      targetAppElement = nil
      targetWindow = nil
      targetWindowId = nil
      transition(to: .detached)
      emitEvent("targetClosed", params: ["sessionId": sessionId, "processExited": true])
    }
  }

  // MARK: - ScreenCaptureKit Preview Snapshot (Optional)

  private func schedulePreviewCapture(immediate: Bool) {
    guard CGPreflightScreenCaptureAccess(),
          let wid = targetWindowId,
          wid != 0,
          !previewInFlight
    else { return }

    if !immediate && Date().timeIntervalSince(lastPreviewAt) < 0.25 {
      return
    }
    guard #available(macOS 14.0, *) else { return }

    previewInFlight = true
    lastPreviewAt = Date()
    let maxWidth = max(320, min(1440, Int((latestSlotRect?.width ?? 800) * 1.5)))
    let maxHeight = max(240, min(1080, Int((latestSlotRect?.height ?? 600) * 1.5)))
    let currentSessionId = sessionId

    Task { [weak self] in
      defer {
        self?.axQueue.async {
          self?.previewInFlight = false
        }
      }
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let scWindow = content.windows.first(where: { $0.windowID == wid }) else { return }
        let filter = SCContentFilter(desktopIndependentWindow: scWindow)
        let config = SCStreamConfiguration()
        config.showsCursor = false
        let srcW = max(1, Int(scWindow.frame.width))
        let srcH = max(1, Int(scWindow.frame.height))
        let scale = min(1.0, min(Double(maxWidth) / Double(srcW), Double(maxHeight) / Double(srcH)))
        config.width = max(160, Int((Double(srcW) * scale).rounded()))
        config.height = max(120, Int((Double(srcH) * scale).rounded()))

        let cgImage = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        let rep = NSBitmapImageRep(cgImage: cgImage)
        guard let jpegData = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.78]) else { return }
        let dataUrl = "data:image/jpeg;base64," + jpegData.base64EncodedString()
        emitEvent("previewFrame", params: [
          "sessionId": currentSessionId,
          "mime": "image/jpeg",
          "width": cgImage.width,
          "height": cgImage.height,
          "dataUrl": dataUrl,
        ])
      } catch {
        // ScreenCaptureKit failure must never degrade core AX projection.
      }
    }
  }

  private func transition(to next: ProjectionState) {
    state = next
    emitEvent("stateChanged", params: currentStatusPayload())
  }

  private func emitError(_ code: String, _ message: String) {
    state = .error
    emitEvent("error", params: [
      "sessionId": sessionId,
      "code": code,
      "message": message,
    ])
    emitEvent("stateChanged", params: currentStatusPayload())
  }
}

// MARK: - Probe & Entrypoint

private func runProbe() -> Never {
  let finderApp = NSRunningApplication.runningApplications(withBundleIdentifier: kDefaultTargetBundleId).first
  let trusted = AXIsProcessTrusted()
  let standardCount: Int
  if trusted, let pid = finderApp?.processIdentifier {
    standardCount = standardWindows(for: pid).count
  } else {
    standardCount = 0
  }
  emitJSON([
    "ok": true,
    "platform": "darwin",
    "macosVersion": ProcessInfo.processInfo.operatingSystemVersionString,
    "accessibility": trusted,
    "screenRecording": CGPreflightScreenCaptureAccess(),
    "finderRunning": finderApp != nil,
    "finderPid": finderApp.map { Int($0.processIdentifier) } as Any,
    "finderStandardWindowCount": standardCount,
  ])
  exit(0)
}

if CommandLine.arguments.contains("--probe") {
  runProbe()
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

private let coordinator = ProjectionCoordinator()
coordinator.start()

DispatchQueue(label: "dsh.rpc.stdin").async {
  while let line = readLine(strippingNewline: true) {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    guard let data = trimmed.data(using: .utf8),
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      emitEvent("error", params: ["code": "invalid-json", "message": "Malformed JSON-RPC input line"])
      continue
    }
    coordinator.axQueue.async {
      coordinator.handleCommand(json)
    }
  }
  coordinator.axQueue.async {
    exit(0)
  }
}

app.run()
