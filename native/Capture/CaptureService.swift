import AppKit
@preconcurrency import ApplicationServices
import Carbon

enum CaptureError: LocalizedError {
    case accessibilityDenied, screenDenied, protectedContent, noSelection
    case captureInProgress, screenshotFailed, recognitionFailed, noText

    var errorDescription: String? {
        switch self {
        case .accessibilityDenied:
            return "请在「系统设置 → 隐私与安全性 → 辅助功能」中允许 ToE 读取所选文字。"
        case .screenDenied:
            return "请在「系统设置 → 隐私与安全性 → 屏幕录制」中允许 ToE 截图，必要时退出并重新打开应用。"
        case .protectedContent:
            return "为保护隐私，已跳过安全输入框或受保护的应用。"
        case .noSelection:
            return "未能读取选中文字。请在原应用中重新选中后按快捷键，或改用截图翻译。"
        case .captureInProgress:
            return "正在截图，请先完成框选或按 Esc 取消。"
        case .screenshotFailed:
            return "无法截取所选区域。请检查屏幕录制权限后重试。"
        case .recognitionFailed:
            return "本机文字识别失败，请缩小截图区域后重试。"
        case .noText:
            return "没有识别到文字。请放大原文后重新框选。"
        }
    }
}

@MainActor
final class CaptureService: NSObject {
    private var mouseMonitor: Any?
    private var dragStart: NSPoint?
    private var pendingSelection: Task<Void, Never>?
    private var capturing = false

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
        guard !capturing else { throw CaptureError.captureInProgress }
        return try await readSelection(from: sourcePID(), at: nil)
    }

    /// The system picker reports Esc as CancellationError, not an OCR failure.
    func captureText() async throws -> String {
        guard !capturing else { throw CaptureError.captureInProgress }
        guard screenCaptureGranted else { throw CaptureError.screenDenied }
        pendingSelection?.cancel()
        dragStart = nil
        capturing = true
        defer { capturing = false }
        let image = try await Screenshot.pickRegion()
        try Task.checkCancellation()
        return try await Screenshot.recognize(image)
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
            let point = NSEvent.mouseLocation
            if event.type == .leftMouseDown {
                self.pendingSelection?.cancel()
                self.dragStart = event.modifierFlags.isDisjoint(with: [.command, .control, .option]) ? point : nil
                return
            }
            defer { self.dragStart = nil }
            guard let start = self.dragStart,
                  Self.isSelectionGesture(start: start, end: point, clicks: event.clickCount),
                  let pid = try? self.sourcePID() else { return }

            // AX coordinates have their origin at the top left of the primary display.
            let hitPoint = CGPoint(x: start.x, y: (NSScreen.screens.first?.frame.maxY ?? 0) - start.y)
            self.pendingSelection = Task { [weak self] in
                // Let the source app commit its selection, coalescing rapid clicks.
                try? await Task.sleep(nanoseconds: 100_000_000)
                guard !Task.isCancelled, let self,
                      let text = try? await self.readSelection(from: pid, at: hitPoint),
                      !Task.isCancelled else { return }
                onSelection(text, point)
            }
        }
    }

    nonisolated static func isSelectionGesture(start: NSPoint, end: NSPoint, clicks: Int) -> Bool {
        clicks >= 2 || hypot(end.x - start.x, end.y - start.y) >= 4
    }

    private func sourcePID() throws -> pid_t {
        guard accessibilityGranted else { throw CaptureError.accessibilityDenied }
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
