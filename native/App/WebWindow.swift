import AppKit
import WebKit

@MainActor
final class WebWindow: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    let window: NSWindow
    let web: WKWebView
    private let entry: URL
    private var ready = false
    private var pendingShow: [String: String]?
    private var tasks: [Int: Task<Void, Never>] = [:]
    private let preferences: Preferences
    private let capture: CaptureService
    var didSave: () -> Void = {}

    init(preferences: Preferences, capture: CaptureService) {
        self.preferences = preferences
        self.capture = capture
        entry = Bundle.main.resourceURL!.appendingPathComponent("web/index.html")
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        web = WKWebView(frame: .zero, configuration: config)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 700),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        super.init()
        window.isReleasedWhenClosed = false
        window.title = "ToE"
        window.contentMinSize = CGSize(width: 820, height: 560)
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("ToE.Main")
        web.navigationDelegate = self
        web.configuration.userContentController.add(self, name: "toe")
        web.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allow = action.request.url?.absoluteString == entry.absoluteString && action.targetFrame?.isMainFrame == true
        decisionHandler(allow ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        if let pendingShow { send(["show": pendingShow]); self.pendingShow = nil }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        for task in tasks.values { task.cancel() }
        tasks.removeAll()
        webView.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
    }

    func show(_ event: [String: String]? = nil) {
        if let event {
            if ready { send(["show": event]) } else { pendingShow = event }
        }
        NSApp.activate(ignoringOtherApps: true)
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
    }

    private func send(_ message: [String: Any]) {
        // Passing structured arguments avoids interpolating model output into JS.
        web.callAsyncJavaScript("window.toeReceive(message)", arguments: ["message": message],
                                in: nil, in: .page, completionHandler: nil)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, web.url?.absoluteString == entry.absoluteString,
              let body = message.body as? [String: Any], let id = body["id"] as? Int,
              let action = body["action"] as? String else { return }
        if action == "cancel" { tasks[id]?.cancel(); return }
        let payload = body["payload"] as? [String: Any] ?? [:]
        guard tasks[id] == nil else { return }
        tasks[id] = Task {
            defer { tasks[id] = nil }
            do {
                let value = try await handle(action, payload, id: id)
                try Task.checkCancellation()
                send(["id": id, "value": value])
            } catch is CancellationError {
                send(["id": id, "cancelled": true])
            } catch {
                send(["id": id, "error": error.localizedDescription])
            }
        }
    }

    private func permissions() -> [String: Bool] {
        ["accessibility": capture.accessibilityGranted, "screenCapture": capture.screenCaptureGranted]
    }

    private func encode(_ settings: Settings) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(settings))
    }

    private func handle(_ action: String, _ payload: [String: Any], id: Int) async throws -> Any {
        switch action {
        case "getSettings":
            let provider = (payload["provider"] as? String).flatMap(Provider.init(rawValue:))
            return try encode(preferences.get(provider))
        case "saveSettings", "testConnection", "listModels":
            let draft = try JSONDecoder().decode(Settings.self, from: JSONSerialization.data(withJSONObject: payload))
            let key = payload["apiKey"] as? String
            if action == "listModels" {
                let service = try preferences.service(draft, apiKey: key)
                return try await Translator(service).availableModels()
            }
            if action == "testConnection" {
                let service = try preferences.service(draft, apiKey: key)
                _ = try await Translator(service).translate("Good morning.", source: "en", target: .zh)
                return "连接成功，已收到测试译文。"
            }
            let settings = try preferences.save(draft, apiKey: key)
            didSave()
            return try encode(settings)
        case "getPermissions":
            return permissions()
        case "requestPermission":
            let screen = payload["kind"] as? String == "screenCapture"
            if screen { capture.requestScreenCapture() } else { capture.requestAccessibility() }
            if !(screen ? capture.screenCaptureGranted : capture.accessibilityGranted) {
                let section = screen ? "ScreenCapture" : "Accessibility"
                if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(section)") {
                    NSWorkspace.shared.open(url)
                }
            }
            return permissions()
        case "capture":
            if !capture.screenCaptureGranted { capture.requestScreenCapture() }
            guard capture.screenCaptureGranted else { throw CaptureError.screenDenied }
            window.orderOut(nil)
            defer { show() }
            try await Task.sleep(for: .milliseconds(160))
            return try await capture.captureText()
        case "translate":
            guard let text = payload["text"] as? String, let source = payload["source"] as? String,
                  let raw = payload["target"] as? String, let target = Target(rawValue: raw) else {
                throw ToEError("请检查原文和目标语言。")
            }
            return try await Translator(preferences.service()).translate(text, source: source, target: target) { [weak self] value in
                if !Task.isCancelled { self?.send(["id": id, "partial": value]) }
            }
        case "paste":
            return NSPasteboard.general.string(forType: .string) ?? ""
        case "copy":
            guard let text = payload["text"] as? String else { throw ToEError("没有可复制的内容。") }
            NSPasteboard.general.clearContents()
            guard NSPasteboard.general.setString(text, forType: .string) else { throw ToEError("复制失败。") }
            return true
        default: throw ToEError("不支持的操作。")
        }
    }
}
