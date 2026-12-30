import AppKit
@preconcurrency import ApplicationServices
import Carbon

enum CaptureError: LocalizedError {
    case accessibilityDenied, screenDenied, protectedContent, noSelection
    case captureInProgress, screenshotFailed, recognitionFailed, noText

    var errorDescription: String? {
        switch self {
        case .accessibilityDenied: return "请在「系统设置 → 隐私与安全性 → 辅助功能」中允许「\(AppBrand.name)」读取所选文字。"
        case .screenDenied: return "请在「系统设置 → 隐私与安全性 → 屏幕录制」中允许「\(AppBrand.name)」截图，必要时退出并重新打开应用。"
        case .protectedContent: return "为保护隐私，已跳过安全输入框或受保护的应用。"
        case .noSelection: return "未能读取选中文字。请在原应用中重新选中后按快捷键，或改用截图翻译。"
        case .captureInProgress: return "正在截图，请先完成框选或按 Esc 取消。"
        case .screenshotFailed: return "无法截取所选区域。请检查屏幕录制权限后重试。"
        case .recognitionFailed: return "本机文字识别失败，请缩小截图区域后重试。"
        case .noText: return "没有识别到文字。请放大原文后重新框选。"
        }
    }
}

@MainActor
final class CaptureService {
    private var mouseMonitor: Any?
    private var dragStart: SelectionGesture?
    private var pendingSelection: Task<Void, Never>?
    private(set) var capturing = false

    var accessibilityGranted: Bool { AXIsProcessTrusted() }
    var screenCaptureGranted: Bool { CGPreflightScreenCaptureAccess() }

    func requestAccessibility() {
        guard !accessibilityGranted else { return }
        let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
    }

    func requestScreenCapture() {
        guard !screenCaptureGranted else { return }
        _ = CGRequestScreenCaptureAccess()
    }

    func selectedText() async throws -> String {
        pendingSelection?.cancel()
        dragStart = nil
        guard !capturing else { throw CaptureError.captureInProgress }
        return try await readSelection(from: sourcePID(), at: nil)
    }

    /// The system picker reports Esc as CancellationError, not an OCR failure.
    func captureRegion() async throws -> Screenshot {
        try await withRegionCapture {
            guard screenCaptureGranted else { throw CaptureError.screenDenied }
            let image = try await Screenshot.pickRegion()
            try Task.checkCancellation()
            return try await Screenshot(image)
        }
    }

    func withRegionCapture<Value>(_ work: () async throws -> Value) async throws -> Value {
        try Task.checkCancellation()
        guard !capturing else { throw CaptureError.captureInProgress }
        pendingSelection?.cancel()
        dragStart = nil
        capturing = true
        defer { capturing = false }
        let result = try await work()
        try Task.checkCancellation()
        return result
    }

    /// Mouse-only, opt-in. Never simulates copying or reads the clipboard.
    func setMonitoring(_ enabled: Bool, onSelection: @escaping (String, NSPoint) -> Void) {
        if let mouseMonitor { NSEvent.removeMonitor(mouseMonitor) }
        mouseMonitor = nil
        pendingSelection?.cancel()
        pendingSelection = nil
        dragStart = nil
        guard enabled else { return }

        mouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) {
            [weak self] event in
            guard let self, !self.capturing else { return }
            // Use the event's own timestamped location if available. The global
            // pointer may have moved again before this monitor gets scheduled.
            let top = NSScreen.screens.first?.frame.maxY ?? 0
            let point = event.cgEvent.map { Self.flipped($0.location, top: top) } ?? NSEvent.mouseLocation
            if event.type == .leftMouseDown {
                self.pendingSelection?.cancel()
                self.dragStart = SelectionGesture(start: point, pid: try? self.frontmostSourcePID(), flags: event.modifierFlags)
                return
            }
            defer { self.dragStart = nil }
            guard let gesture = self.dragStart,
                  gesture.accepts(end: point, clicks: event.clickCount, pid: try? self.frontmostSourcePID(),
                                  flags: event.modifierFlags) else { return }

            let hitPoint = Self.flipped(gesture.start, top: top)
            self.pendingSelection = Task { [weak self] in
                // Let the source app commit its selection, coalescing rapid clicks.
                try? await Task.sleep(nanoseconds: 100_000_000)
                guard !Task.isCancelled, let self,
                      let text = try? await self.readSelection(from: gesture.pid, at: hitPoint),
                      !Task.isCancelled else { return }
                onSelection(text, point)
            }
        }
    }

    // AppKit and Accessibility use opposite Y directions on the primary display.
    nonisolated static func flipped(_ point: NSPoint, top: CGFloat) -> NSPoint {
        NSPoint(x: point.x, y: top - point.y)
    }

    struct SelectionGesture {
        let start: NSPoint
        let pid: pid_t
        private static let blocked: NSEvent.ModifierFlags = [.command, .control, .option]

        init?(start: NSPoint, pid: pid_t?, flags: NSEvent.ModifierFlags) {
            guard let pid, flags.isDisjoint(with: Self.blocked) else { return nil }
            self.start = start
            self.pid = pid
        }

        func accepts(end: NSPoint, clicks: Int, pid: pid_t?, flags: NSEvent.ModifierFlags) -> Bool {
            guard self.pid == pid, flags.isDisjoint(with: Self.blocked) else { return false }
            return clicks >= 2 || hypot(end.x - start.x, end.y - start.y) >= 4
        }
    }

    private func sourcePID() throws -> pid_t {
        guard accessibilityGranted else { throw CaptureError.accessibilityDenied }
        return try frontmostSourcePID()
    }

    // Mouse-down and mouse-up need a consistent owner, but ordinary clicks
    // should not have to query Accessibility permission or the target process.
    private func frontmostSourcePID() throws -> pid_t {
        guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != getpid() else {
            throw CaptureError.noSelection
        }
        guard !IsSecureEventInputEnabled(), !SelectionReader.isProtected(app.bundleIdentifier) else {
            throw CaptureError.protectedContent
        }
        return app.processIdentifier
    }

    private func readSelection(from pid: pid_t, at point: CGPoint?) async throws -> String {
        try Task.checkCancellation()
        guard try sourcePID() == pid else { throw CancellationError() }
        let text = try await SelectionReader.read(pid: pid, at: point)
        try Task.checkCancellation()
        guard !capturing, try sourcePID() == pid else { throw CancellationError() }
        return text
    }

    deinit {
        pendingSelection?.cancel()
        if let mouseMonitor { NSEvent.removeMonitor(mouseMonitor) }
    }
}
