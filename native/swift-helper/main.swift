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

// MARK: - Spotlight / Application Resolution

private struct AppCandidate {
  let url: URL
  let displayName: String
  let bundleName: String
  let bundleId: String
  let aliases: Set<String>
  let fromSpotlight: Bool
}

private func stripDotApp(_ value: String) -> String {
  if value.lowercased().hasSuffix(".app") {
    return String(value.dropLast(4))
  }
  return value
}

private func addLocalizedAliases(fromPlist dict: NSDictionary, into aliases: inout Set<String>) {
  for key in ["CFBundleDisplayName", "CFBundleName"] {
    if let val = dict[key] as? String {
      let trimmed = stripDotApp(val).trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmed.isEmpty {
        aliases.insert(trimmed)
      }
    }
  }
}

private func collectAliases(for appUrl: URL, bundle: Bundle?, displayName: String) -> Set<String> {
  var aliases = Set<String>()
  let fileStem = stripDotApp(appUrl.deletingPathExtension().lastPathComponent)
  if !fileStem.isEmpty { aliases.insert(fileStem) }
  if !displayName.isEmpty { aliases.insert(displayName) }

  if let info = bundle?.infoDictionary as NSDictionary? {
    addLocalizedAliases(fromPlist: info, into: &aliases)
  }
  if let locInfo = bundle?.localizedInfoDictionary as NSDictionary? {
    addLocalizedAliases(fromPlist: locInfo, into: &aliases)
  }
  if let bid = bundle?.bundleIdentifier, !bid.isEmpty {
    aliases.insert(bid)
  }

  let resourcesUrl = appUrl.appendingPathComponent("Contents/Resources", isDirectory: true)
  let loctableUrl = resourcesUrl.appendingPathComponent("InfoPlist.loctable", isDirectory: false)
  if let loctable = NSDictionary(contentsOf: loctableUrl) {
    for (_, localeValue) in loctable {
      if let localeDict = localeValue as? NSDictionary {
        addLocalizedAliases(fromPlist: localeDict, into: &aliases)
      }
    }
  }

  for lproj in ["zh_CN.lproj", "zh-Hans.lproj", "zh_TW.lproj", "zh_HK.lproj", "en.lproj", "Base.lproj", "ja.lproj"] {
    let stringsUrl = resourcesUrl.appendingPathComponent(lproj).appendingPathComponent("InfoPlist.strings")
    if let dict = NSDictionary(contentsOf: stringsUrl) {
      addLocalizedAliases(fromPlist: dict, into: &aliases)
    }
  }

  return aliases
}

private func scanApplicationsDirectory(_ root: URL, maxDepth: Int, into results: inout [URL]) {
  let fm = FileManager.default
  guard fm.fileExists(atPath: root.path) else { return }

  func walk(_ dir: URL, depth: Int) {
    guard depth <= maxDepth,
          let entries = try? fm.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
          )
    else { return }

    for entry in entries {
      if entry.pathExtension.lowercased() == "app" {
        results.append(entry)
        continue
      }
      if depth < maxDepth {
        let isDir = (try? entry.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
        if isDir {
          walk(entry, depth: depth + 1)
        }
      }
    }
  }

  walk(root, depth: 0)
}

private func querySpotlightApplications(_ query: String) -> [URL] {
  let escaped = query
    .replacingOccurrences(of: "\\", with: "\\\\")
    .replacingOccurrences(of: "\"", with: "\\\"")
  let predicate = "kMDItemContentType == 'com.apple.application-bundle' && (kMDItemDisplayName == \"*\(escaped)*\"cdw || kMDItemFSName == \"*\(escaped)*\"cdw || kMDItemAlternateNames == \"*\(escaped)*\"cdw || kMDItemCFBundleIdentifier == \"\(escaped)\"c)"

  let proc = Process()
  proc.executableURL = URL(fileURLWithPath: "/usr/bin/mdfind")
  proc.arguments = [predicate]
  let pipe = Pipe()
  proc.standardOutput = pipe
  proc.standardError = Pipe()

  do {
    try proc.run()
  } catch {
    return []
  }

  let deadline = Date().addingTimeInterval(1.2)
  while proc.isRunning && Date() < deadline {
    Thread.sleep(forTimeInterval: 0.03)
  }
  if proc.isRunning {
    proc.terminate()
  }

  let data = pipe.fileHandleForReading.readDataToEndOfFile()
  guard let text = String(data: data, encoding: .utf8) else { return [] }
  return text
    .split(separator: "\n")
    .map { URL(fileURLWithPath: String($0).trimmingCharacters(in: .whitespacesAndNewlines)) }
    .filter { $0.pathExtension.lowercased() == "app" }
}

private func scoreCandidate(_ candidate: AppCandidate, queryLower: String, runningBundleIds: Set<String>) -> Int {
  var best = candidate.fromSpotlight ? 55 : 0
  let words = CharacterSet.alphanumerics.inverted

  for alias in candidate.aliases {
    let lower = alias.lowercased()
    if lower == queryLower {
      best = max(best, 100)
      break
    }
    let tokens = lower.components(separatedBy: words).filter { !$0.isEmpty }
    if tokens.contains(queryLower) {
      best = max(best, 85)
    } else if lower.hasPrefix(queryLower) {
      best = max(best, 75)
    } else if lower.contains(queryLower) {
      best = max(best, 60)
    }
  }

  if best < 55 { return 0 }

  let path = candidate.url.path
  if path.hasPrefix("/Applications/")
    || path.hasPrefix("/System/Applications/")
    || path.hasPrefix("/System/Library/CoreServices/")
    || path.hasPrefix(FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path + "/")
  {
    best += 5
  }
  if path.contains(".app/Contents/") {
    best -= 20
  }
  if runningBundleIds.contains(candidate.bundleId) {
    best += 2
  }
  return best
}

private func renderAppIconDataUrl(at appPath: String) -> String? {
  let icon = NSWorkspace.shared.icon(forFile: appPath)
  let targetSize = NSSize(width: 36, height: 36)
  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: 36,
    pixelsHigh: 36,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
  ) else { return nil }

  NSGraphicsContext.saveGraphicsState()
  if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
    NSGraphicsContext.current = ctx
    ctx.imageInterpolation = .high
    icon.draw(in: NSRect(origin: .zero, size: targetSize), from: .zero, operation: .copy, fraction: 1.0)
  }
  NSGraphicsContext.restoreGraphicsState()

  guard let pngData = rep.representation(using: .png, properties: [:]) else { return nil }
  return "data:image/png;base64," + pngData.base64EncodedString()
}

private func resolveApplication(query rawQuery: String) -> [String: Any] {
  let query = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !query.isEmpty else {
    return ["found": false, "query": rawQuery]
  }

  let queryLower = query.lowercased()
  var spotlightSet = Set<String>()
  var urlByPath = [String: URL]()

  func addUrl(_ url: URL, fromSpotlight: Bool = false) {
    let standardized = url.standardizedFileURL
    guard standardized.pathExtension.lowercased() == "app",
          FileManager.default.fileExists(atPath: standardized.path)
    else { return }
    urlByPath[standardized.path] = standardized
    if fromSpotlight {
      spotlightSet.insert(standardized.path)
    }
  }

  var runningBundleIds = Set<String>()
  for app in NSWorkspace.shared.runningApplications {
    if let bid = app.bundleIdentifier { runningBundleIds.insert(bid) }
    if let url = app.bundleURL { addUrl(url) }
  }

  if query.contains("."),
     let directUrl = NSWorkspace.shared.urlForApplication(withBundleIdentifier: query)
  {
    addUrl(directUrl)
  }

  let homeApps = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true)
  let roots: [(URL, Int)] = [
    (URL(fileURLWithPath: "/Applications", isDirectory: true), 2),
    (URL(fileURLWithPath: "/System/Applications", isDirectory: true), 2),
    (URL(fileURLWithPath: "/System/Library/CoreServices", isDirectory: true), 0),
    (homeApps, 2),
  ]
  for (root, depth) in roots {
    var scanned: [URL] = []
    scanApplicationsDirectory(root, maxDepth: depth, into: &scanned)
    for url in scanned { addUrl(url) }
  }

  for spotUrl in querySpotlightApplications(query) {
    addUrl(spotUrl, fromSpotlight: true)
  }

  var best: (candidate: AppCandidate, score: Int)?
  for (path, url) in urlByPath {
    guard let bundle = Bundle(url: url),
          let bundleId = bundle.bundleIdentifier,
          !bundleId.isEmpty
    else { continue }

    let rawDisplay = stripDotApp(FileManager.default.displayName(atPath: path))
    let fallbackName = stripDotApp(url.deletingPathExtension().lastPathComponent)
    let displayName = rawDisplay.isEmpty ? fallbackName : rawDisplay
    let infoBundleName = (bundle.infoDictionary?["CFBundleDisplayName"] as? String)
      ?? (bundle.infoDictionary?["CFBundleName"] as? String)
      ?? fallbackName
    let aliases = collectAliases(for: url, bundle: bundle, displayName: displayName)

    let candidate = AppCandidate(
      url: url,
      displayName: displayName,
      bundleName: stripDotApp(infoBundleName),
      bundleId: bundleId,
      aliases: aliases,
      fromSpotlight: spotlightSet.contains(path)
    )

    let score = scoreCandidate(candidate, queryLower: queryLower, runningBundleIds: runningBundleIds)
    if score >= 55 {
      if best == nil || score > best!.score || (score == best!.score && candidate.url.path.count < best!.candidate.url.path.count) {
        best = (candidate, score)
      }
    }
  }

  guard let winner = best?.candidate else {
    return ["found": false, "query": query]
  }

  var payload: [String: Any] = [
    "found": true,
    "query": query,
    "displayName": winner.displayName,
    "bundleName": winner.bundleName,
    "bundleId": winner.bundleId,
    "appPath": winner.url.path,
  ]
  if let iconUrl = renderAppIconDataUrl(at: winner.url.path) {
    payload["iconDataUrl"] = iconUrl
  }
  return payload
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

private func eligibleWindows(for pid: pid_t, strictStandardOnly: Bool) -> [AXUIElement] {
  let appEl = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(appEl, kAxTimeoutSeconds)
  guard let rawList = copyAXAttribute(appEl, kAXWindowsAttribute as CFString) as? [AXUIElement] else {
    return []
  }

  let standard = rawList.filter { win in
    let role = axString(win, kAXRoleAttribute as CFString)
    let subrole = axString(win, kAXSubroleAttribute as CFString)
    guard role == kAXWindowRole, subrole == kAXStandardWindowSubrole else { return false }
    if let size = axSize(win, kAXSizeAttribute as CFString) {
      return size.width >= 100 && size.height >= 100
    }
    return true
  }
  if !standard.isEmpty || strictStandardOnly {
    return standard
  }

  // Fallback for non-standard commercial/cross-platform windows (e.g. Qt/Java/frameless).
  let excludedSubroles: Set<String> = [
    kAXSystemDialogSubrole as String,
    kAXDialogSubrole as String,
    "AXSheet",
    kAXFloatingWindowSubrole as String,
  ]
  return rawList.filter { win in
    let role = axString(win, kAXRoleAttribute as CFString)
    guard role == kAXWindowRole else { return false }
    if let subrole = axString(win, kAXSubroleAttribute as CFString), excludedSubroles.contains(subrole) {
      return false
    }
    guard let size = axSize(win, kAXSizeAttribute as CFString), size.width >= 120, size.height >= 120 else {
      return false
    }
    return isSettable(win, kAXPositionAttribute as CFString)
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

private func currentPointerLocationQuartz() -> CGPoint? {
  CGEvent(source: nil)?.location
}

private func anyMouseButtonPressed() -> Bool {
  CGEventSource.buttonState(.combinedSessionState, button: .left)
    || CGEventSource.buttonState(.combinedSessionState, button: .right)
    || CGEventSource.buttonState(.combinedSessionState, button: .center)
}

private func topmostWindowAt(_ point: CGPoint) -> (pid: pid_t, layer: Int)? {
  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    return nil
  }
  for entry in infoList {
    if let alpha = (entry[kCGWindowAlpha as String] as? NSNumber)?.doubleValue, alpha <= 0.01 {
      continue
    }
    guard let ownerPid = entry[kCGWindowOwnerPID as String] as? pid_t,
          let layer = entry[kCGWindowLayer as String] as? Int,
          layer >= 0, layer < 1000,
          let boundsDict = entry[kCGWindowBounds as String] as? NSDictionary,
          let bounds = CGRect(dictionaryRepresentation: boundsDict),
          bounds.width > 1, bounds.height > 1,
          bounds.contains(point)
    else { continue }
    return (ownerPid, layer)
  }
  return nil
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

private enum WindowDragMode: String {
  case lock
  case free
  case moveHost
}

private enum SuspendReason: Hashable {
  case panelHidden
  case dshMinimized
  case targetMinimized
  case dshHidden
  case targetHidden
  case differentSpace
}

private let kSyntheticDragAbortUserData: Int64 = 0x44534855

private func dragEventTapCallback(
  proxy: CGEventTapProxy,
  type: CGEventType,
  event: CGEvent,
  refcon: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
  guard let refcon else { return Unmanaged.passUnretained(event) }
  let coordinator = Unmanaged<ProjectionCoordinator>.fromOpaque(refcon).takeUnretainedValue()
  return coordinator.handleDragTapEvent(type: type, event: event)
}

// MARK: - Coordinator

final class ProjectionCoordinator: @unchecked Sendable {
  let axQueue = DispatchQueue(label: "dsh.ax.worker")
  private var parentWatchdog: DispatchSourceProcess?

  private var state: ProjectionState = .idle
  private var sessionId = "external-app:com.apple.finder"

  private var dshPid: pid_t?
  private var dshAppElement: AXUIElement?
  private var dshWindow: AXUIElement?
  private var dshWindowId: CGWindowID?
  private var dshObserver: AXObserver?

  private var targetBundleId = kDefaultTargetBundleId
  private var targetAppPath: String?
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
  private var lastTargetBounds: CGRect?
  private var suppressEchoUntil: DispatchTime = .now()
  private var suppressDshEchoUntil: DispatchTime = .now()
  private var pendingSyncWork: DispatchWorkItem?
  private var pendingSnapBackWork: DispatchWorkItem?
  private var pendingMoveHostSettleWork: DispatchWorkItem?
  private var pendingConjoinedRaiseWork: DispatchWorkItem?
  private var pendingSpaceCheckWork: DispatchWorkItem?
  private var lastPreviewAt: Date = .distantPast
  private var previewInFlight = false
  private var permissionTimer: DispatchSourceTimer?
  private var permissionPollKind: String = "accessibility"
  private var permissionPollDeadline: Date = .distantPast

  private var suspendReasons = Set<SuspendReason>()
  private var lastFrontmostPid: pid_t?
  private var conjoinedRaisePending = false
  private var conjoinedRaiseUntil: DispatchTime = .now()

  private var autoFocusOnHover: Bool = true
  private var previewEnabled: Bool = false
  private var windowDragMode: WindowDragMode = .lock
  private var pointerMonitorTimer: DispatchSourceTimer?
  private var hoverDshSince: DispatchTime?
  private var lastPointerLocation: CGPoint?
  private var lastPointerSampleTime: DispatchTime?
  private var hoverCooldownUntil: DispatchTime = .now()
  private var hoverBackArmed: Bool = true

  private let dragTapLock = NSLock()
  private var dragAbortActive: Bool = false
  private var dragTapPort: CFMachPort?
  private var dragTapSource: CFRunLoopSource?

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
      forName: NSWorkspace.didHideApplicationNotification,
      object: nil,
      queue: nil
    ) { [weak self] note in
      guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
      let hiddenPid = app.processIdentifier
      self?.axQueue.async {
        self?.handleApplicationHidden(pid: hiddenPid)
      }
    }

    center.addObserver(
      forName: NSWorkspace.didUnhideApplicationNotification,
      object: nil,
      queue: nil
    ) { [weak self] note in
      guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
      let unhiddenPid = app.processIdentifier
      self?.axQueue.async {
        self?.handleApplicationUnhidden(pid: unhiddenPid)
      }
    }

    center.addObserver(
      forName: NSWorkspace.activeSpaceDidChangeNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      self?.axQueue.async {
        self?.handleActiveSpaceChanged()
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

    case "resolveApp":
      let query = params["query"] as? String ?? ""
      emitResponse(id: reqId, result: resolveApplication(query: query))

    case "requestPermissions":
      let kind = params["kind"] as? String ?? "accessibility"
      requestPermission(kind: kind)
      emitResponse(id: reqId, result: currentStatusPayload())

    case "attach":
      handleAttach(reqId: reqId, params: params)

    case "updateRect":
      handleUpdateRect(reqId: reqId, params: params)

    case "focus":
      handleFocus(reqId: reqId, params: params)

    case "suspend":
      handleSuspend(reqId: reqId, params: params)

    case "detach":
      handleDetach(reqId: reqId, params: params)

    case "setOptions":
      if let enabled = params["autoFocusOnHover"] as? Bool {
        autoFocusOnHover = enabled
      }
      if let preview = params["previewEnabled"] as? Bool {
        previewEnabled = preview
      }
      if let modeStr = params["windowDragMode"] as? String,
         let parsedMode = WindowDragMode(rawValue: modeStr)
      {
        windowDragMode = parsedMode
      }
      updateDragEventTap()
      updatePointerMonitor()
      emitResponse(id: reqId, result: [
        "ok": true,
        "autoFocusOnHover": autoFocusOnHover,
        "previewEnabled": previewEnabled,
        "windowDragMode": windowDragMode.rawValue,
      ])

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
    } else if let pid = dshPid, !eligibleWindows(for: pid, strictStandardOnly: true).isEmpty {
      dshFound = true
    } else if let app = findDshApplication(hintPid: dshPid),
              !eligibleWindows(for: app.processIdentifier, strictStandardOnly: true).isEmpty
    {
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
    startPermissionPolling(kind: kind)
  }

  private func startPermissionPolling(kind: String = "accessibility") {
    permissionPollKind = kind
    permissionPollDeadline = Date().addingTimeInterval(60)
    guard permissionTimer == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: axQueue)
    timer.schedule(deadline: .now() + .milliseconds(800), repeating: .milliseconds(800))
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let trusted = AXIsProcessTrusted()
      let screenGranted = CGPreflightScreenCaptureAccess()
      emitEvent("permissionStatus", params: self.currentPermissionPayload())
      if self.permissionPollKind == "screenRecording" {
        if trusted && self.state == .permissionRequired {
          self.transition(to: .idle)
        }
        if screenGranted {
          self.stopPermissionPolling()
          return
        }
      } else if trusted {
        self.stopPermissionPolling()
        if self.state == .permissionRequired {
          self.transition(to: .idle)
        }
        return
      }
      if Date() >= self.permissionPollDeadline {
        self.stopPermissionPolling()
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

  private func isStaleSessionParam(_ params: [String: Any]) -> Bool {
    guard let reqSid = params["sessionId"] as? String, !reqSid.isEmpty else { return false }
    return reqSid != sessionId
  }

  private func resolveTargetUrl(bundleId: String, appPath: String?) -> URL? {
    if let appPath, !appPath.isEmpty, FileManager.default.fileExists(atPath: appPath) {
      return URL(fileURLWithPath: appPath)
    }
    return NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
  }

  private func handleAttach(reqId: Any?, params: [String: Any]) {
    guard AXIsProcessTrusted() else {
      transition(to: .permissionRequired)
      startPermissionPolling(kind: "accessibility")
      emitEvent("permissionStatus", params: currentPermissionPayload())
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }

    stopPermissionPolling()
    pendingSyncWork?.cancel()
    pendingSnapBackWork?.cancel()
    pendingMoveHostSettleWork?.cancel()
    pendingConjoinedRaiseWork?.cancel()
    pendingConjoinedRaiseWork = nil
    pendingSpaceCheckWork?.cancel()
    pendingSpaceCheckWork = nil
    suspendReasons.removeAll()
    conjoinedRaisePending = false
    conjoinedRaiseUntil = .now()
    stopDragEventTap()
    cleanupTargetObserver()
    cleanupDshObserver()
    lastWrittenFrame = nil
    lastTargetBounds = nil

    if let hover = params["autoFocusOnHover"] as? Bool {
      autoFocusOnHover = hover
    }
    if let preview = params["previewEnabled"] as? Bool {
      previewEnabled = preview
    }
    if let modeStr = params["windowDragMode"] as? String,
       let parsedMode = WindowDragMode(rawValue: modeStr)
    {
      windowDragMode = parsedMode
    }

    if let sid = params["sessionId"] as? String, !sid.isEmpty {
      sessionId = sid
    }
    targetBundleId = (params["bundleId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? kDefaultTargetBundleId
    targetAppPath = (params["appPath"] as? String).flatMap { $0.isEmpty ? nil : $0 }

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

    guard let dshWin = pickMainWindow(for: dshApp.processIdentifier, appElement: dshAx, strictStandardOnly: true) else {
      emitError("dsh-window-not-found", "Could not locate a standard DeepSeek Harness window.")
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    dshWindow = dshWin
    dshWindowId = cgWindowIdForAXWindow(dshWin, pid: dshApp.processIdentifier)
    lastFrontmostPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
    installDshObserver(pid: dshApp.processIdentifier, window: dshWin)

    transition(to: .attaching)

    let autoFocus = params["autoFocus"] as? Bool ?? true
    let initialPath = params["initialPath"] as? String

    let wasRunning = NSRunningApplication.runningApplications(withBundleIdentifier: targetBundleId).first(where: { !$0.isTerminated })
    guard let targetApp = ensureTargetRunning(bundleId: targetBundleId, appPath: targetAppPath) else {
      emitError("target-launch-failed", "Could not launch \(targetBundleId).")
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }

    targetPid = targetApp.processIdentifier
    let targetAx = AXUIElementCreateApplication(targetApp.processIdentifier)
    AXUIElementSetMessagingTimeout(targetAx, kAxTimeoutSeconds)
    targetAppElement = targetAx

    let strictStandard = (targetBundleId == kDefaultTargetBundleId)
    var targetWin = pickMainWindow(for: targetApp.processIdentifier, appElement: targetAx, strictStandardOnly: strictStandard)

    if targetWin == nil {
      if targetBundleId == kDefaultTargetBundleId {
        openDefaultFinderWindow(initialPath: initialPath)
        targetWin = waitForWindow(pid: targetApp.processIdentifier, appElement: targetAx, strictStandardOnly: true, timeoutSeconds: 2.5)
      } else {
        if wasRunning != nil {
          reopenApplicationWindow(bundleId: targetBundleId, appPath: targetAppPath)
        }
        targetWin = waitForWindow(
          pid: targetApp.processIdentifier,
          appElement: targetAx,
          strictStandardOnly: false,
          timeoutSeconds: wasRunning == nil ? 4.5 : 3.0
        )
      }
    }

    guard let boundWindow = targetWin else {
      emitError("target-window-not-found", "Target application (\(targetBundleId)) has no open window to embed.")
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }

    if targetApp.isHidden {
      targetApp.unhide()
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

  private func ensureTargetRunning(bundleId: String, appPath: String?) -> NSRunningApplication? {
    if let existing = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first(where: { !$0.isTerminated }) {
      return existing
    }
    guard let appUrl = resolveTargetUrl(bundleId: bundleId, appPath: appPath) else {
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
    _ = semaphore.wait(timeout: .now() + .seconds(4))
    return launchedApp ?? NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first(where: { !$0.isTerminated })
  }

  private func reopenApplicationWindow(bundleId: String, appPath: String?) {
    guard let appUrl = resolveTargetUrl(bundleId: bundleId, appPath: appPath) else { return }
    let config = NSWorkspace.OpenConfiguration()
    config.activates = false
    let semaphore = DispatchSemaphore(value: 0)
    NSWorkspace.shared.openApplication(at: appUrl, configuration: config) { _, _ in
      semaphore.signal()
    }
    _ = semaphore.wait(timeout: .now() + .seconds(2))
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

  private func waitForWindow(
    pid: pid_t,
    appElement: AXUIElement,
    strictStandardOnly: Bool,
    timeoutSeconds: Double
  ) -> AXUIElement? {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while Date() < deadline {
      if let win = pickMainWindow(for: pid, appElement: appElement, strictStandardOnly: strictStandardOnly) {
        return win
      }
      Thread.sleep(forTimeInterval: 0.12)
    }
    return nil
  }

  private func pickMainWindow(for pid: pid_t, appElement: AXUIElement, strictStandardOnly: Bool) -> AXUIElement? {
    for attr in [kAXFocusedWindowAttribute as CFString, kAXMainWindowAttribute as CFString] {
      if let raw = copyAXAttribute(appElement, attr) {
        let win = unsafeBitCast(raw, to: AXUIElement.self)
        let role = axString(win, kAXRoleAttribute as CFString)
        let subrole = axString(win, kAXSubroleAttribute as CFString)
        let validRole = strictStandardOnly
          ? (role == kAXWindowRole && subrole == kAXStandardWindowSubrole)
          : (role == kAXWindowRole && subrole != kAXSystemDialogSubrole && subrole != "AXSheet")
        if validRole,
           let size = axSize(win, kAXSizeAttribute as CFString),
           size.width >= 100, size.height >= 100
        {
          return win
        }
      }
    }
    let windows = eligibleWindows(for: pid, strictStandardOnly: strictStandardOnly)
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
    suspendReasons.remove(.targetMinimized)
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
    if isStaleSessionParam(params) {
      emitResponse(id: reqId, result: ["ok": true, "ignored": true])
      return
    }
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
      let force = params["force"] as? Bool ?? false
      if force {
        pendingSyncWork?.cancel()
        syncTargetFrame(force: true)
      } else {
        scheduleSyncTargetFrame(delayMs: 16)
      }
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

  private func computeTopOffset(dshHeight: Double) -> Double {
    if let vh = viewportHeight, vh > 50, dshHeight > vh + 1 {
      return dshHeight - vh
    }
    return 0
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

    let topOffset = computeTopOffset(dshHeight: Double(dshFrame.height))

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
    lastTargetBounds = axFrame(targetWin) ?? desiredRect
  }

  // MARK: - Focus / Suspend / Detach

  private func hasBoundSession() -> Bool {
    targetPid != nil
      && targetWindow != nil
      && dshPid != nil
      && dshWindow != nil
      && state != .idle
      && state != .detached
      && state != .permissionRequired
      && state != .error
  }

  private func bothWindowsOnActiveSpace() -> Bool {
    guard let dshWid = dshWindowId, let targetWid = targetWindowId else { return true }
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]],
          !infoList.isEmpty
    else { return true }
    var ids = Set<CGWindowID>()
    for entry in infoList {
      if let widNumber = entry[kCGWindowNumber as String] as? NSNumber {
        ids.insert(CGWindowID(widNumber.uint32Value))
      }
    }
    guard !ids.isEmpty else { return true }
    return ids.contains(dshWid) && ids.contains(targetWid)
  }

  private func isDshDirectlyBehindTarget() -> Bool {
    guard let dshWid = dshWindowId,
          let dshPid,
          let targetPid,
          let dshWin = dshWindow,
          let dshFrame = axFrame(dshWin)
    else { return false }
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
      return false
    }
    for entry in infoList {
      if let alpha = (entry[kCGWindowAlpha as String] as? NSNumber)?.doubleValue, alpha <= 0.01 {
        continue
      }
      guard let layer = entry[kCGWindowLayer as String] as? Int, layer == 0,
            let widNumber = entry[kCGWindowNumber as String] as? NSNumber,
            let ownerPid = entry[kCGWindowOwnerPID as String] as? pid_t
      else { continue }
      let wid = CGWindowID(widNumber.uint32Value)
      if wid == dshWid {
        return true
      }
      if ownerPid != targetPid && ownerPid != dshPid,
         let boundsDict = entry[kCGWindowBounds as String] as? NSDictionary,
         let bounds = CGRect(dictionaryRepresentation: boundsDict),
         bounds.width > 1, bounds.height > 1,
         bounds.intersects(dshFrame)
      {
        return false
      }
    }
    return false
  }

  private func raiseDshWindowForPairing() {
    guard let dshApp = dshAppElement, let dshWin = dshWindow else { return }
    let err = AXUIElementSetAttributeValue(dshApp, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    if err != .success, let dshPid {
      DispatchQueue.main.async {
        NSRunningApplication(processIdentifier: dshPid)?.activate()
      }
    }
    _ = AXUIElementPerformAction(dshWin, kAXRaiseAction as CFString)
  }

  private func shouldAutoRestoreTargetOnDshActivate() -> Bool {
    let sinceClick = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .leftMouseDown)
    let recentClick = sinceClick < 0.30
    let mouseDown = anyMouseButtonPressed()
    if !recentClick && !mouseDown {
      return true
    }
    guard let pointer = currentPointerLocationQuartz(),
          let dshWin = dshWindow,
          let dshFrame = axFrame(dshWin)
    else { return false }
    if !dshFrame.contains(pointer) {
      return true
    }
    guard let slot = latestSlotRect else { return false }
    let topOffset = computeTopOffset(dshHeight: Double(dshFrame.height))
    let slotScreenRect = CGRect(
      x: Double(dshFrame.origin.x) + slot.x * zoomFactor,
      y: Double(dshFrame.origin.y) + slot.y * zoomFactor + topOffset,
      width: max(120.0, slot.width * zoomFactor),
      height: max(120.0, slot.height * zoomFactor)
    )
    return slotScreenRect.contains(pointer)
  }

  private func scheduleConjoinedLiftFromTarget() {
    pendingConjoinedRaiseWork?.cancel()
    conjoinedRaisePending = true
    conjoinedRaiseUntil = .now() + .milliseconds(350)
    raiseDshWindowForPairing()

    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.pendingConjoinedRaiseWork = nil
      let stillPending = self.conjoinedRaisePending
      self.conjoinedRaisePending = false
      self.conjoinedRaiseUntil = stillPending ? (.now() + .milliseconds(80)) : .now()
      guard self.hasBoundSession(), self.suspendReasons.isEmpty else { return }
      let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
      guard frontPid == self.dshPid || frontPid == self.targetPid else { return }
      if self.state == .suspended {
        self.state = .hostActive
      }
      if self.windowDragMode != .free {
        self.syncTargetFrame(force: true)
      }
      self.focusTargetWindow()
    }
    pendingConjoinedRaiseWork = work
    axQueue.asyncAfter(deadline: .now() + .milliseconds(35), execute: work)
  }

  private func handleFocus(reqId: Any?, params: [String: Any]) {
    if isStaleSessionParam(params) {
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    let force = params["force"] as? Bool ?? true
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
    suspendReasons.remove(.panelHidden)
    if force {
      if let pid = targetPid, let app = NSRunningApplication(processIdentifier: pid), app.isHidden {
        app.unhide()
        suspendReasons.remove(.targetHidden)
      }
      if let targetWin = targetWindow, axBool(targetWin, kAXMinimizedAttribute as CFString) == true {
        _ = AXUIElementSetAttributeValue(targetWin, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        suspendReasons.remove(.targetMinimized)
      }
      if bothWindowsOnActiveSpace() {
        suspendReasons.remove(.differentSpace)
      }
    } else if state == .suspended, !suspendReasons.isEmpty || !bothWindowsOnActiveSpace() {
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    if !suspendReasons.isEmpty {
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    if state == .suspended {
      state = .hostActive
    }
    syncTargetFrame(force: true)
    focusTargetWindow()
    emitResponse(id: reqId, result: currentStatusPayload())
  }

  private func focusTargetWindow() {
    guard let targetWin = targetWindow, let targetApp = targetAppElement else { return }
    if let pid = targetPid, let app = NSRunningApplication(processIdentifier: pid), app.isHidden {
      app.unhide()
    }
    if axBool(targetWin, kAXMinimizedAttribute as CFString) == true {
      _ = AXUIElementSetAttributeValue(targetWin, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
    }
    _ = AXUIElementSetAttributeValue(targetApp, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    _ = AXUIElementPerformAction(targetWin, kAXRaiseAction as CFString)
    hoverDshSince = nil
    hoverCooldownUntil = .now() + .milliseconds(220)
    refreshHoverBackArming()
    transition(to: .liveAttached)
  }

  private func refreshHoverBackArming() {
    guard let dshPid, let point = currentPointerLocationQuartz() else {
      hoverBackArmed = true
      return
    }
    if let tb = lastTargetBounds, tb.width > 12, tb.height > 12, tb.insetBy(dx: 4, dy: 4).contains(point) {
      hoverBackArmed = true
      return
    }
    if let hit = topmostWindowAt(point), hit.pid == dshPid, hit.layer == 0 {
      hoverBackArmed = false
      return
    }
    hoverBackArmed = true
  }

  private func activateDshWindow() {
    raiseDshWindowForPairing()
    if state != .hostActive {
      transition(to: .hostActive)
    }
    schedulePreviewCapture(immediate: true)
  }

  private func updatePointerMonitor() {
    guard state == .liveAttached,
          dshPid != nil,
          targetWindow != nil,
          (autoFocusOnHover || windowDragMode != .free)
    else {
      stopPointerMonitor()
      return
    }
    guard pointerMonitorTimer == nil else { return }
    if autoFocusOnHover {
      refreshHoverBackArming()
    }
    let timer = DispatchSource.makeTimerSource(queue: axQueue)
    timer.schedule(deadline: .now() + .milliseconds(16), repeating: .milliseconds(16), leeway: .milliseconds(4))
    timer.setEventHandler { [weak self] in
      self?.onLiveMonitorTick()
    }
    timer.resume()
    pointerMonitorTimer = timer
  }

  private func onLiveMonitorTick() {
    if autoFocusOnHover {
      pollPointerForHostPreActivation()
    }
    if windowDragMode == .lock || windowDragMode == .moveHost {
      if !anyMouseButtonPressed() {
        dragTapLock.lock()
        dragAbortActive = false
        dragTapLock.unlock()
      } else if state == .liveAttached, DispatchTime.now() >= suppressEchoUntil {
        handleTargetGeometryDrift()
      }
    }
  }

  func handleDragTapEvent(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      dragTapLock.lock()
      let port = dragTapPort
      dragTapLock.unlock()
      if let port {
        CGEvent.tapEnable(tap: port, enable: true)
      }
      return Unmanaged.passUnretained(event)
    }

    if event.getIntegerValueField(.eventSourceUserData) == kSyntheticDragAbortUserData {
      return Unmanaged.passUnretained(event)
    }

    dragTapLock.lock()
    var aborting = dragAbortActive
    if type == .leftMouseDown {
      dragAbortActive = false
      aborting = false
    } else if type == .leftMouseUp && aborting {
      dragAbortActive = false
    }
    dragTapLock.unlock()

    if aborting && (type == .leftMouseDragged || type == .leftMouseUp) {
      return nil
    }
    return Unmanaged.passUnretained(event)
  }

  private func updateDragEventTap() {
    guard windowDragMode == .lock,
          state == .liveAttached,
          targetWindow != nil,
          AXIsProcessTrusted()
    else {
      stopDragEventTap()
      return
    }

    dragTapLock.lock()
    let alreadyInstalled = dragTapPort != nil
    dragTapLock.unlock()
    if alreadyInstalled { return }

    let mask = (CGEventMask(1) << CGEventType.leftMouseDown.rawValue)
      | (CGEventMask(1) << CGEventType.leftMouseDragged.rawValue)
      | (CGEventMask(1) << CGEventType.leftMouseUp.rawValue)
    let refcon = Unmanaged.passUnretained(self).toOpaque()
    guard let port = CGEvent.tapCreate(
      tap: .cgSessionEventTap,
      place: .headInsertEventTap,
      options: .defaultTap,
      eventsOfInterest: mask,
      callback: dragEventTapCallback,
      userInfo: refcon
    ), let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0) else {
      return
    }

    dragTapLock.lock()
    dragAbortActive = false
    dragTapPort = port
    dragTapSource = source
    dragTapLock.unlock()

    let mainLoop = CFRunLoopGetMain()
    CFRunLoopAddSource(mainLoop, source, .commonModes)
    CGEvent.tapEnable(tap: port, enable: true)
    CFRunLoopWakeUp(mainLoop)
  }

  private func stopDragEventTap() {
    dragTapLock.lock()
    dragAbortActive = false
    let port = dragTapPort
    let source = dragTapSource
    dragTapPort = nil
    dragTapSource = nil
    dragTapLock.unlock()

    if let port {
      CGEvent.tapEnable(tap: port, enable: false)
      CFMachPortInvalidate(port)
    }
    if let source {
      let mainLoop = CFRunLoopGetMain()
      CFRunLoopRemoveSource(mainLoop, source, .commonModes)
      CFRunLoopWakeUp(mainLoop)
    }
  }

  private func stopPointerMonitor() {
    pointerMonitorTimer?.cancel()
    pointerMonitorTimer = nil
    hoverDshSince = nil
    lastPointerLocation = nil
    lastPointerSampleTime = nil
    hoverBackArmed = true
  }

  private func pollPointerForHostPreActivation() {
    guard autoFocusOnHover,
          state == .liveAttached,
          let dshPid,
          dshAppElement != nil,
          dshWindow != nil,
          AXIsProcessTrusted()
    else {
      hoverDshSince = nil
      return
    }

    guard let point = currentPointerLocationQuartz() else {
      hoverDshSince = nil
      return
    }

    let now = DispatchTime.now()
    var vy = 0.0
    if let prev = lastPointerLocation, let prevTime = lastPointerSampleTime {
      let dt = Double(now.uptimeNanoseconds - prevTime.uptimeNanoseconds) / 1_000_000_000.0
      if dt > 0.001 && dt < 0.25 {
        vy = Double(point.y - prev.y) / dt
      }
    }
    lastPointerLocation = point
    lastPointerSampleTime = now

    if let tb = lastTargetBounds, tb.width > 12, tb.height > 12, tb.insetBy(dx: 4, dy: 4).contains(point) {
      hoverBackArmed = true
      hoverDshSince = nil
      return
    }

    guard let hit = topmostWindowAt(point), hit.pid == dshPid, hit.layer == 0 else {
      hoverBackArmed = true
      hoverDshSince = nil
      return
    }

    guard hoverBackArmed else {
      hoverDshSince = nil
      return
    }

    guard now >= hoverCooldownUntil else {
      hoverDshSince = nil
      return
    }

    if anyMouseButtonPressed() {
      hoverDshSince = nil
      return
    }

    let inTopBand = lastTargetBounds.map {
      point.y < $0.minY && point.x >= $0.minX - 16 && point.x <= $0.maxX + 16
    } ?? false
    if inTopBand && vy < -220.0 {
      hoverDshSince = nil
      return
    }

    let requiredDwellMs = inTopBand ? 100.0 : 32.0
    guard let since = hoverDshSince else {
      hoverDshSince = now
      return
    }
    let elapsedMs = Double(now.uptimeNanoseconds - since.uptimeNanoseconds) / 1_000_000.0
    guard elapsedMs >= requiredDwellMs else { return }

    hoverDshSince = nil
    hoverCooldownUntil = now + .milliseconds(220)
    activateDshWindow()
  }

  private func handleSuspend(reqId: Any?, params: [String: Any]) {
    if isStaleSessionParam(params) {
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    pendingSyncWork?.cancel()
    pendingSnapBackWork?.cancel()
    pendingMoveHostSettleWork?.cancel()
    pendingConjoinedRaiseWork?.cancel()
    pendingConjoinedRaiseWork = nil
    pendingSpaceCheckWork?.cancel()
    pendingSpaceCheckWork = nil
    conjoinedRaisePending = false
    conjoinedRaiseUntil = .now()
    stopDragEventTap()
    suspendReasons.insert(.panelHidden)
    if state != .idle && state != .detached {
      transition(to: .suspended)
    }
    emitResponse(id: reqId, result: currentStatusPayload())
  }

  private func handleDetach(reqId: Any?, params: [String: Any]) {
    if isStaleSessionParam(params) {
      emitResponse(id: reqId, result: currentStatusPayload())
      return
    }
    pendingSyncWork?.cancel()
    pendingSnapBackWork?.cancel()
    pendingMoveHostSettleWork?.cancel()
    pendingConjoinedRaiseWork?.cancel()
    pendingConjoinedRaiseWork = nil
    pendingSpaceCheckWork?.cancel()
    pendingSpaceCheckWork = nil
    suspendReasons.removeAll()
    conjoinedRaisePending = false
    conjoinedRaiseUntil = .now()
    stopDragEventTap()
    stopPointerMonitor()
    cleanupObservers()
    dshWindowId = nil
    lastFrontmostPid = nil
    targetPid = nil
    targetAppElement = nil
    targetWindow = nil
    targetWindowId = nil
    lastWrittenFrame = nil
    lastTargetBounds = nil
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
    stopDragEventTap()
    cleanupTargetObserver()
    cleanupDshObserver()
  }

  private func handleDshAXNotification(_ name: String) {
    if name == kAXWindowMiniaturizedNotification {
      suspendReasons.insert(.dshMinimized)
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      conjoinedRaisePending = false
      if state != .suspended && hasBoundSession() {
        transition(to: .suspended)
      }
      return
    }
    if name == kAXWindowDeminiaturizedNotification {
      suspendReasons.remove(.dshMinimized)
      reconcileSuspensionAndResume(activatedPid: NSWorkspace.shared.frontmostApplication?.processIdentifier)
      return
    }
    if DispatchTime.now() < suppressDshEchoUntil {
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
      let strictStandard = (targetBundleId == kDefaultTargetBundleId)
      if let pid = targetPid, let appEl = targetAppElement,
         let replacement = waitForWindow(pid: pid, appElement: appEl, strictStandardOnly: strictStandard, timeoutSeconds: 1.0)
      {
        bindTargetWindow(replacement, pid: pid)
        syncTargetFrame(force: true)
        return
      }
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      pendingSpaceCheckWork?.cancel()
      pendingSpaceCheckWork = nil
      suspendReasons.removeAll()
      conjoinedRaisePending = false
      conjoinedRaiseUntil = .now()
      transition(to: .detached)
      emitEvent("targetClosed", params: ["sessionId": sessionId, "processExited": false])
      return
    }

    if name == kAXWindowMiniaturizedNotification {
      suspendReasons.insert(.targetMinimized)
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      conjoinedRaisePending = false
      if state != .suspended && hasBoundSession() {
        transition(to: .suspended)
      }
      return
    }

    if name == kAXWindowDeminiaturizedNotification {
      suspendReasons.remove(.targetMinimized)
      reconcileSuspensionAndResume(activatedPid: NSWorkspace.shared.frontmostApplication?.processIdentifier)
      return
    }

    if DispatchTime.now() < suppressEchoUntil {
      return
    }
    handleTargetGeometryDrift()
  }

  private func handleTargetGeometryDrift() {
    guard state == .liveAttached,
          DispatchTime.now() >= suppressEchoUntil,
          let last = lastWrittenFrame,
          let targetWin = targetWindow,
          let current = axFrame(targetWin)
    else { return }

    lastTargetBounds = current

    let dx = abs(current.origin.x - last.origin.x)
    let dy = abs(current.origin.y - last.origin.y)
    let dw = abs(current.width - last.width)
    let dh = abs(current.height - last.height)
    if dx + dy + dw + dh <= 1.5 { return }

    switch windowDragMode {
    case .free:
      return

    case .lock:
      abortTargetDragAndSnapBack(lastOrigin: last.origin)

    case .moveHost:
      if dw <= 2.0 && dh <= 2.0 {
        pendingSnapBackWork?.cancel()
        moveHostWithTargetFrame(current)
      } else {
        scheduleResizeSnapBack()
      }
    }
  }

  private func abortTargetDragAndSnapBack(lastOrigin: CGPoint) {
    let pressed = anyMouseButtonPressed()
    dragTapLock.lock()
    let wasAborting = dragAbortActive
    let hasTap = (dragTapPort != nil)
    if pressed && hasTap {
      dragAbortActive = true
    }
    dragTapLock.unlock()

    if hasTap && !wasAborting && pressed {
      let loc = currentPointerLocationQuartz() ?? lastOrigin
      if let upEvent = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: loc, mouseButton: .left) {
        upEvent.setIntegerValueField(.eventSourceUserData, value: kSyntheticDragAbortUserData)
        upEvent.post(tap: .cgSessionEventTap)
      }
    }

    syncTargetFrame(force: true)

    pendingSnapBackWork?.cancel()
    let delayMs = hasTap ? 40 : 140
    let snapBack = DispatchWorkItem { [weak self] in
      guard let self, self.state == .liveAttached, self.windowDragMode == .lock else { return }
      self.syncTargetFrame(force: true)
    }
    pendingSnapBackWork = snapBack
    axQueue.asyncAfter(deadline: .now() + .milliseconds(delayMs), execute: snapBack)
  }

  private func moveHostWithTargetFrame(_ current: CGRect) {
    guard let dshWin = dshWindow,
          let slot = latestSlotRect,
          let dshFrame = axFrame(dshWin)
    else { return }

    let topOffset = computeTopOffset(dshHeight: Double(dshFrame.height))
    let desiredDshX = (Double(current.origin.x) - slot.x * zoomFactor).rounded()
    let desiredDshY = (Double(current.origin.y) - slot.y * zoomFactor - topOffset).rounded()

    suppressDshEchoUntil = .now() + .milliseconds(160)
    setAXPoint(dshWin, CGPoint(x: desiredDshX, y: desiredDshY))
    lastWrittenFrame = current
    lastTargetBounds = current

    scheduleMoveHostSettle(delayMs: 140)
  }

  private func scheduleMoveHostSettle(delayMs: Int) {
    pendingMoveHostSettleWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.state == .liveAttached, self.windowDragMode == .moveHost else { return }
      if anyMouseButtonPressed() {
        self.scheduleMoveHostSettle(delayMs: 100)
        return
      }
      self.syncTargetFrame(force: true)
    }
    pendingMoveHostSettleWork = work
    axQueue.asyncAfter(deadline: .now() + .milliseconds(delayMs), execute: work)
  }

  private func scheduleResizeSnapBack(delayMs: Int = 180) {
    pendingSnapBackWork?.cancel()
    let snapBack = DispatchWorkItem { [weak self] in
      guard let self, self.state == .liveAttached, self.windowDragMode == .moveHost else { return }
      if anyMouseButtonPressed() {
        self.scheduleResizeSnapBack(delayMs: 100)
        return
      }
      self.syncTargetFrame(force: true)
    }
    pendingSnapBackWork = snapBack
    axQueue.asyncAfter(deadline: .now() + .milliseconds(delayMs), execute: snapBack)
  }

  private func handleApplicationHidden(pid: pid_t) {
    guard hasBoundSession() else { return }
    if pid == dshPid {
      suspendReasons.insert(.dshHidden)
    } else if pid == targetPid {
      suspendReasons.insert(.targetHidden)
    } else {
      return
    }
    pendingConjoinedRaiseWork?.cancel()
    pendingConjoinedRaiseWork = nil
    conjoinedRaisePending = false
    if state != .suspended {
      transition(to: .suspended)
    }
  }

  private func handleApplicationUnhidden(pid: pid_t) {
    guard hasBoundSession() else { return }
    if pid == dshPid {
      suspendReasons.remove(.dshHidden)
    } else if pid == targetPid {
      suspendReasons.remove(.targetHidden)
    } else {
      return
    }
    reconcileSuspensionAndResume(activatedPid: NSWorkspace.shared.frontmostApplication?.processIdentifier)
  }

  private func handleActiveSpaceChanged() {
    guard hasBoundSession() else { return }
    checkSpacePresence()
    pendingSpaceCheckWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.pendingSpaceCheckWork = nil
      self.checkSpacePresence()
    }
    pendingSpaceCheckWork = work
    axQueue.asyncAfter(deadline: .now() + .milliseconds(260), execute: work)
  }

  private func checkSpacePresence() {
    guard hasBoundSession() else { return }
    if suspendReasons.contains(.dshHidden)
      || suspendReasons.contains(.targetHidden)
      || suspendReasons.contains(.dshMinimized)
      || suspendReasons.contains(.targetMinimized)
    {
      return
    }
    if bothWindowsOnActiveSpace() {
      if suspendReasons.remove(.differentSpace) != nil {
        reconcileSuspensionAndResume(activatedPid: NSWorkspace.shared.frontmostApplication?.processIdentifier)
      }
    } else {
      suspendReasons.insert(.differentSpace)
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      conjoinedRaisePending = false
      if state != .suspended {
        transition(to: .suspended)
      }
    }
  }

  private func reconcileSuspensionAndResume(activatedPid: pid_t?) {
    guard hasBoundSession(), suspendReasons.isEmpty, state == .suspended else { return }
    if !bothWindowsOnActiveSpace() {
      suspendReasons.insert(.differentSpace)
      return
    }
    if activatedPid == targetPid {
      if !isDshDirectlyBehindTarget() {
        scheduleConjoinedLiftFromTarget()
      } else {
        state = .hostActive
        if windowDragMode != .free {
          syncTargetFrame(force: true)
        }
        refreshHoverBackArming()
        transition(to: .liveAttached)
      }
    } else if activatedPid == dshPid {
      state = .hostActive
      if windowDragMode != .free {
        syncTargetFrame(force: true)
      }
      transition(to: .hostActive)
      schedulePreviewCapture(immediate: true)
    } else {
      transition(to: .hostActive)
    }
  }

  private func handleApplicationActivated(pid: pid_t) {
    let previousPid = lastFrontmostPid
    lastFrontmostPid = pid
    guard hasBoundSession() else { return }

    if pid == dshPid && DispatchTime.now() < conjoinedRaiseUntil {
      conjoinedRaisePending = false
      conjoinedRaiseUntil = .now()
      return
    }

    if pid != dshPid && pid != targetPid {
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      conjoinedRaisePending = false
      conjoinedRaiseUntil = .now()
      if state == .liveAttached {
        transition(to: .hostActive)
        schedulePreviewCapture(immediate: false)
      }
      return
    }

    if pid == dshPid, !(NSRunningApplication(processIdentifier: pid)?.isHidden ?? false) {
      suspendReasons.remove(.dshHidden)
    } else if pid == targetPid, !(NSRunningApplication(processIdentifier: pid)?.isHidden ?? false) {
      suspendReasons.remove(.targetHidden)
    }

    if suspendReasons.contains(.differentSpace) && bothWindowsOnActiveSpace() {
      suspendReasons.remove(.differentSpace)
    }
    if !suspendReasons.isEmpty {
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      conjoinedRaisePending = false
      if state != .suspended {
        transition(to: .suspended)
      }
      return
    }

    if !bothWindowsOnActiveSpace() {
      suspendReasons.insert(.differentSpace)
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      conjoinedRaisePending = false
      if state != .suspended {
        transition(to: .suspended)
      }
      pendingSpaceCheckWork?.cancel()
      let work = DispatchWorkItem { [weak self] in
        guard let self else { return }
        self.pendingSpaceCheckWork = nil
        self.checkSpacePresence()
      }
      pendingSpaceCheckWork = work
      axQueue.asyncAfter(deadline: .now() + .milliseconds(260), execute: work)
      return
    }

    let cameFromExternal = (previousPid != nil && previousPid != dshPid && previousPid != targetPid)

    if pid == targetPid {
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      if cameFromExternal || !isDshDirectlyBehindTarget() {
        scheduleConjoinedLiftFromTarget()
      } else {
        if state == .suspended {
          state = .hostActive
        }
        if windowDragMode != .free {
          syncTargetFrame(force: true)
        }
        refreshHoverBackArming()
        if state != .liveAttached {
          transition(to: .liveAttached)
        }
      }
      return
    }

    // pid == dshPid
    pendingConjoinedRaiseWork?.cancel()
    pendingConjoinedRaiseWork = nil
    if cameFromExternal && shouldAutoRestoreTargetOnDshActivate() {
      if state != .hostActive {
        transition(to: .hostActive)
      }
      let work = DispatchWorkItem { [weak self] in
        guard let self else { return }
        self.pendingConjoinedRaiseWork = nil
        guard self.hasBoundSession(),
              self.suspendReasons.isEmpty,
              !anyMouseButtonPressed(),
              NSWorkspace.shared.frontmostApplication?.processIdentifier == self.dshPid
        else { return }
        if self.windowDragMode != .free {
          self.syncTargetFrame(force: true)
        }
        self.focusTargetWindow()
      }
      pendingConjoinedRaiseWork = work
      axQueue.asyncAfter(deadline: .now() + .milliseconds(35), execute: work)
    } else {
      if state != .hostActive {
        transition(to: .hostActive)
      }
      schedulePreviewCapture(immediate: true)
    }
  }

  private func handleApplicationTerminated(pid: pid_t) {
    if pid == targetPid {
      pendingConjoinedRaiseWork?.cancel()
      pendingConjoinedRaiseWork = nil
      pendingSpaceCheckWork?.cancel()
      pendingSpaceCheckWork = nil
      suspendReasons.removeAll()
      conjoinedRaisePending = false
      conjoinedRaiseUntil = .now()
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
    guard previewEnabled,
          CGPreflightScreenCaptureAccess(),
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
    updateDragEventTap()
    updatePointerMonitor()
    emitEvent("stateChanged", params: currentStatusPayload())
  }

  private func emitError(_ code: String, _ message: String) {
    state = .error
    updateDragEventTap()
    updatePointerMonitor()
    emitEvent("error", params: [
      "sessionId": sessionId,
      "code": code,
      "message": message,
    ])
    emitEvent("stateChanged", params: currentStatusPayload())
  }
}

// MARK: - Probe / Resolve CLI & Entrypoint

private func runProbe() -> Never {
  let finderApp = NSRunningApplication.runningApplications(withBundleIdentifier: kDefaultTargetBundleId).first
  let trusted = AXIsProcessTrusted()
  let standardCount: Int
  if trusted, let pid = finderApp?.processIdentifier {
    standardCount = eligibleWindows(for: pid, strictStandardOnly: true).count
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

if let idx = CommandLine.arguments.firstIndex(of: "--resolve"), idx + 1 < CommandLine.arguments.count {
  let query = CommandLine.arguments[idx + 1]
  emitJSON(resolveApplication(query: query))
  exit(0)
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
