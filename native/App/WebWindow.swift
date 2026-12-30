import AppKit
import WebKit

/// Only the blank parts of the frame should move the window. WebKit keeps
/// buttons, scrolling and text selection, and AppKit keeps the resize edges.
@MainActor
final class WindowDragArea: NSView {
    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    struct Layout: Decodable {
        let headerHeight, navigationInset, tabWidth, bottomInset, homeLeft, homeRight: CGFloat
    }
    var metrics: Layout?

    override func hitTest(_ point: NSPoint) -> NSView? {
        let p = convert(point, from: superview)
        guard let m = metrics, bounds.insetBy(dx: 5, dy: 5).contains(p) else { return nil }
        if p.y < m.headerHeight && p.x < bounds.width - m.navigationInset {
            if p.x >= m.homeLeft && p.x < m.homeRight { return nil }
            return abs(p.x - bounds.midX) <= m.tabWidth / 2 ? nil : self
        }
        if p.y > bounds.height - m.bottomInset { return self }
        // Keep the scrollbar on secondary pages usable.
        if p.x < 16 || (m.bottomInset > 0 && p.x > bounds.width - 16) { return self }
        return nil
    }

    override func mouseDown(with event: NSEvent) {
        guard let window, !window.styleMask.contains(.fullScreen) else { return }
        // performDrag returns immediately. The window server owns the drag
        // even if queued mouseDragged events still reach this view.
        window.performDrag(with: event)
    }
}

@MainActor
final class WebWindow: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, NSWindowDelegate {
    let window: NSWindow
    let web: WKWebView
    #if TOE_SMOKE
    let clipboard = NSPasteboard.withUniqueName()
    #endif
    private let dragArea = WindowDragArea()
    private let entry: URL
    private var ready = false
    private var pendingShow: [String: String]?
    private var pendingConfirmation: UUID?
    // One editor per main window. Keep its unsaved note across WebKit process
    // restarts, but never serialize it to preferences or write it back on reload.
    private var openedNote: (folder: String, file: String, version: String)?
    private var noteDraft: (doc: VaultDocument, body: String)?
    private var tasks: [Int: Task<Any, Error>] = [:]
    private var recognitionTasks = Set<Int>()
    private var recordingMonitor: Any?
    private var restoreAfterCapture = false
    var shortcuts: Shortcuts?
    private let trigger: EntryPoint
    private let preferences: Preferences
    private let capture: CaptureService
    enum Change: String { case settings, actions, memory, vault, usage }
    var onChange: (Change) -> Void = { _ in }
    var onPanelClose: (WebWindow) -> Void = { _ in }
    weak var mainWindow: WebWindow?

    init(preferences: Preferences, capture: CaptureService,
         trigger: EntryPoint = .workbench, panel: [String: String]? = nil) {
        self.trigger = trigger
        self.preferences = preferences
        self.capture = capture
        #if TOE_SMOKE
        entry = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("dist/index.html")
        #else
        entry = Bundle.main.resourceURL!.appendingPathComponent("web/index.html")
        #endif
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        if let panel {
            window = ToolPanel(title: panel["title"] ?? "问答")
            pendingShow = panel
            config.userContentController.addUserScript(WKUserScript(source: "window.toeToolPanel = true",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        } else {
            window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 700),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        }
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        if panel == nil { configureMainWindow() }
        window.delegate = self
        let content = window.contentView!
        web.frame = content.bounds
        web.autoresizingMask = [.width, .height]
        content.addSubview(web, positioned: .below, relativeTo: nil)
        web.navigationDelegate = self
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "toe")
        web.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
    }

    private func configureMainWindow() {
        window.isReleasedWhenClosed = false
        window.title = AppBrand.name
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.toolbarStyle = .unified
        window.toolbar = NSToolbar(identifier: "ToE.Main")
        window.contentMinSize = CGSize(width: 820, height: 560)
        let content = window.contentView!
        dragArea.frame = content.bounds
        dragArea.autoresizingMask = [.width, .height]
        content.addSubview(dragArea)
        window.center()
        if NSApp.activationPolicy() != .prohibited { window.setFrameAutosaveName("ToE.Main") }
    }

    func showPanel(at point: NSPoint) {
        guard let panel = window as? ToolPanel else { return }
        panel.place(at: point)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(web)
    }

    func refresh(_ change: Change) {
        if change == .settings || change == .actions || change == .memory { pendingConfirmation = nil }
        if ready { send(["change": change.rawValue]) }
    }

    private func configurationChanged(_ change: Change) {
        pendingConfirmation = nil
        onChange(change)
    }

    private var recognition: [String: Any] {
        ["paused": preferences.recognitionPaused, "conflicts": shortcuts?.conflicts ?? []]
    }

    func recognitionChanged() {
        if preferences.recognitionPaused {
            for id in recognitionTasks { tasks[id]?.cancel() }
        }
        if ready { send(["recognition": recognition]) }
    }

    // Only intercept key-down in this window while a shortcut field is active.
    // A registered Carbon shortcut follows the same route as a local key.
    func recordShortcut(_ binding: String) -> Bool {
        guard recordingMonitor != nil, window.isKeyWindow else { return false }
        send(["recordedShortcut": binding])
        return true
    }

    private func setRecording(_ enabled: Bool) {
        if let recordingMonitor { NSEvent.removeMonitor(recordingMonitor) }
        recordingMonitor = nil
        guard enabled, window.isKeyWindow else { return }
        recordingMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self, event.window === self.window, self.window.isKeyWindow else { return event }
            if !event.isARepeat { _ = self.recordShortcut(KeyboardShortcut.recorded(event)) }
            return nil
        }
    }

    func windowDidResignKey(_ notification: Notification) {
        if recordingMonitor != nil {
            setRecording(false)
            send(["recordedShortcut": "Escape"])
        }
    }

    private func resetDocument() {
        setRecording(false)
        ready = false
        pendingConfirmation = nil
        for task in tasks.values { task.cancel() }
        tasks.removeAll()
        recognitionTasks.removeAll()
    }

    func windowWillClose(_ notification: Notification) {
        restoreAfterCapture = false
        setRecording(false)
        guard window is ToolPanel else {
            // Closing the main window during confirmation returns the incoming panel.
            pendingConfirmation = nil
            if ready { send(["cancelHandoff": true]) }
            return
        }
        // Closing a temporary panel drops its conversation, even during generation.
        web.configuration.userContentController.removeScriptMessageHandler(forName: "toe")
        web.navigationDelegate = nil
        web.stopLoading()
        resetDocument()
        onPanelClose(self)
    }

    // Closing the main window keeps its web view alive. Quitting disposes the
    // draft, so the app delegate asks separately even if that window is hidden.
    func terminationReply(confirmDiscard: () -> Bool) -> NSApplication.TerminateReply {
        !window.isDocumentEdited || confirmDiscard() ? .terminateNow : .terminateCancel
    }

    // Reopening a hidden editor from the Dock should return to the draft. A
    // window that's still open or minimized keeps its current page.
    var reopenPage: String? {
        guard !window.isVisible, !window.isMiniaturized else { return nil }
        return window.isDocumentEdited ? "vault" : "translate"
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let allow = action.request.url?.absoluteString == entry.absoluteString && action.targetFrame?.isMainFrame == true
        decisionHandler(allow ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        resetDocument()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        if let pendingShow { send(["show": pendingShow]); self.pendingShow = nil }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if window is ToolPanel { window.close(); return }
        resetDocument()
        webView.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
    }

    func show(_ event: [String: String]? = nil) {
        restoreAfterCapture = false
        if let event {
            if ready && !web.isLoading { send(["show": event]) } else { pendingShow = event }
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

    private func acceptHandoff(_ event: [String: Any]) async -> Bool {
        show()
        guard ready, !web.isLoading else { return false }
        // WebKit awaits the JS promise while the user decides whether to replace a draft.
        let reply = try? await web.callAsyncJavaScript("return window.toeReceive({show: event, handoff: true})",
            arguments: ["event": event], contentWorld: .page)
        return reply as? Bool == true
    }

    // WebKit resolves the originating JavaScript promise, including across reloads.
    // Only streamed updates and window events travel through send().
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        let invalid: (Any?, String?) = (nil, "不支持的请求。")
        guard message.frameInfo.isMainFrame, web.url?.absoluteString == entry.absoluteString,
              let body = message.body as? [String: Any], let action = body["action"] as? String else { return invalid }
        let payload = body["payload"] as? [String: Any] ?? [:]
        if window is ToolPanel {
            switch action {
            case "closePanel": window.close(); return (nil, nil)
            case "openModels": mainWindow?.show(["page": "modelHub"]); return (nil, nil)
            case "openWorkbench":
                guard payload["text"] is String, payload["result"] is String, let mainWindow else { return invalid }
                var event = payload
                event["page"] = "translate"
                window.orderOut(nil)
                if await mainWindow.acceptHandoff(event) { window.close() }
                else if ready { window.makeKeyAndOrderFront(nil) }
                return (nil, nil)
            case "configuration", "vaultFolders", "vaultConnect", "vaultCollect",
                 "suggestMemory", "addMemory", "previewAction", "runAction", "copy", "cancel": break
            default: return invalid
            }
        }
        if action == "vaultDirty" {
            guard let dirty = payload["dirty"] as? Bool else { return invalid }
            window.isDocumentEdited = dirty
            if !dirty { noteDraft = nil }
            return (nil, nil)
        }
        if action == "vaultDraft" {
            // A delayed update must belong to the exact revision that the user
            // opened. Saving later still goes through VaultStore's disk check.
            guard window.isDocumentEdited, let openedNote,
                  let doc = payload["doc"] as? [String: String],
                  doc["folder"] == openedNote.folder, doc["file"] == openedNote.file,
                  doc["version"] == openedNote.version, let original = doc["body"],
                  let body = payload["body"] as? String, original.utf8.count <= 2_000_000,
                  body.utf8.count <= 4_000_000 else { return (false, nil) }
            let source = VaultDocument(folder: openedNote.folder, file: openedNote.file,
                                       version: openedNote.version, body: original)
            noteDraft = (source, body)
            return (true, nil)
        }
        if action == "windowLayout" {
            dragArea.metrics = try? decode(WindowDragArea.Layout.self, payload)
            return (nil, nil)
        }
        if action == "recordShortcut" {
            setRecording(payload["enabled"] as? Bool == true)
            return (nil, nil)
        }
        guard let id = body["id"] as? Int else { return invalid }
        if action == "cancel" { tasks[id]?.cancel(); return (nil, nil) }
        guard tasks[id] == nil else { return invalid }
        if ["captureForConversion", "readConversionImage"].contains(action) {
            guard !preferences.recognitionPaused else { return (nil, "识别已关闭，请在菜单栏的「\(AppBrand.name)」中开启识别。") }
            recognitionTasks.insert(id)
        }
        let task = Task {
            try Task.checkCancellation()
            let result = try await handle(action, payload, id: id)
            try Task.checkCancellation()
            return result
        }
        tasks[id] = task
        // A reloaded document can already have reused this request number.
        defer {
            if tasks[id] == task {
                tasks[id] = nil
                recognitionTasks.remove(id)
            }
        }
        do { return (try await task.value, nil) }
        catch is CancellationError { return (nil, nil) }
        catch { return (nil, error.localizedDescription) }
    }

    private func permissions() -> [String: Bool] {
        #if TOE_SMOKE
        return ["accessibility": false, "screenCapture": false]
        #else
        return ["accessibility": capture.accessibilityGranted, "screenCapture": capture.screenCaptureGranted]
        #endif
    }

    private func encode(_ value: some Encodable) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    private func decode<T: Decodable>(_ type: T.Type, _ value: Any) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: value))
    }

    private func handle(_ action: String, _ payload: [String: Any], id: Int) async throws -> Any {
        if action.hasPrefix("vault") { return try await vaultAction(action, payload) }
        if action.hasPrefix("model") { return try await modelAction(action, payload) }
        switch action {
        case "configuration":
            var result: [String: Any] = try ["settings": encode(preferences.get()),
                                             "actions": encode(preferences.catalog.actions), "recognition": recognition]
            if !(window is ToolPanel), let noteDraft {
                result["recovery"] = try ["doc": encode(noteDraft.doc), "body": noteDraft.body]
            }
            return result
        case "getSettings":
            return try encode(preferences.get((payload["provider"] as? String).flatMap(Provider.init)))
        case "saveSettings", "testConnection", "listModels":
            let draft = try decode(Settings.self, payload)
            let key = payload["apiKey"] as? String
            if action == "saveSettings" {
                let settings: Settings
                do {
                    try shortcuts?.reserveChanges(from: preferences.get(), to: draft, paused: preferences.recognitionPaused)
                    settings = try preferences.save(draft, apiKey: key)
                } catch {
                    shortcuts?.apply(preferences.get(), paused: preferences.recognitionPaused)
                    throw error
                }
                configurationChanged(.settings)
                return try encode(settings)
            }
            let service = try preferences.service(draft, apiKey: key, discovery: action == "listModels")
            if action == "listModels" { return try await preferences.translator(service).availableModels() }
            let recipe = ActionStore.builtins.first { $0.id == "translate" }!
            let input = ActionInput(id: recipe.id, text: "Good morning.", source: "en", target: .zh)
            defer { usageChanged() }
            _ = try await preferences.complete(service, messages: input.messages(for: recipe), action: "测试连接")
            return "连接成功，已收到测试译文。"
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
        case "readConversionImage":
            guard let encoded = payload["image"] as? String, encoded.utf8.count <= 16_777_216,
                  let image = Data(base64Encoded: encoded),
                  image.starts(with: [0x89, 0x50, 0x4e, 0x47]) || image.starts(with: [0xff, 0xd8, 0xff])
            else { throw ToEError("请粘贴不超过 12 MB 的 PNG 或 JPEG 图片。") }
            return try await Screenshot(image).conversionSource(local: preferences.get().provider == .local)
        case "captureForConversion":
            #if TOE_SMOKE
            let region = try await Screenshot(sampleImage(["B × L × D = B × L × h × d"]))
            #else
            guard !capture.capturing else { throw CaptureError.captureInProgress }
            capture.requestScreenCapture()
            guard capture.screenCaptureGranted else { throw CaptureError.screenDenied }
            // The user may reopen the app or close it again while Vision runs.
            // Only restore the window if this capture is what hid it.
            restoreAfterCapture = window.isVisible && !window.isMiniaturized
            window.orderOut(nil)
            defer { if restoreAfterCapture { show() } }
            let region = try await capture.captureRegion()
            #endif
            return try region.conversionSource(local: preferences.get().provider == .local)
        case "getMemories":
            return try encode(preferences.memory.list())
        case "addMemory", "changeMemory":
            let before = try payload["before"].map { try decode(Memory.self, $0) }
            let after = try payload["after"].map { try decode(Memory.self, $0) }
            guard action == "addMemory" ? before == nil && after != nil : before != nil
            else { throw ToEError("缺少记忆条目。") }
            try preferences.memory.change(before: before, after: after)
            configurationChanged(.memory)
            return true
        case "suggestMemory":
            let messages = try MemoryStore.extraction(payload["feedback"] as? String ?? "")
            let local = preferences.get(.local)
            guard local.provider == .local else { throw ToEError("偏好提炼只支持本机模型。") }
            defer { usageChanged() }
            let answer = try await preferences.complete(preferences.service(local), messages: messages, action: "提炼偏好")
            guard answer.utf16.count <= 200 else { throw ToEError("提炼结果过长，请缩短反馈或手动填写。") }
            return answer
        case "saveActions":
            try preferences.catalog.replace(decode([MicroAction].self, payload["actions"] ?? []))
            configurationChanged(.actions)
            return try encode(preferences.catalog.actions)
        case "previewAction", "runAction":
            let localOnly = payload["localOnly"] as? Bool == true
            let active = preferences.get(localOnly ? .local : nil)
            guard (!localOnly || active.provider == .local), payload["provider"] as? String == active.provider.rawValue,
                  payload["channelID"] as? String == active.channelID, payload["apiFormat"] as? String == active.format.rawValue,
                  payload["baseURL"] as? String == active.baseURL, payload["model"] as? String == active.model,
                  let data = payload["input"] as? [String: Any] else {
                throw ToEError("模型设置已变更，请重新发送请求。")
            }
            let input = try decode(ActionInput.self, data)
            if input.image != nil && (active.provider != .local || input.id != "ocr") {
                throw ToEError("原图只可用于本机的公式与表格转换。")
            }
            let messages: [ChatMessage]
            if input.id == "directQuestion", trigger == .workbench, let question = input.question {
                // Free-form Q&A stays available when its shortcut is disabled.
                messages = try question.messages()
            } else {
                let recipe = try preferences.catalog.find(input.id, at: trigger)
                let rules = try preferences.memory.rules(for: recipe, tone: input.tone)
                messages = try input.messages(for: recipe, rules: rules)
            }
            if active.provider == .cloud {
                // A change followed by a switch back can recreate identical messages.
                // Accept only this window's most recent, unused confirmation.
                if action == "previewAction" {
                    pendingConfirmation = UUID()
                    return try encode(ModelPreview(active, messages, confirmationID: pendingConfirmation))
                }
                guard let confirmationID = pendingConfirmation else {
                    throw ToEError("本次预览已失效，请重新预览并确认。")
                }
                let confirmed = try payload["confirmation"].map { try decode(ModelPreview.self, $0) }
                try ModelPreview(active, messages, confirmationID: confirmationID).requireConfirmation(confirmed)
                pendingConfirmation = nil
            }
            guard action == "runAction" else { throw ToEError("请重新检查模型设置。") }
            defer { usageChanged() }
            let name = preferences.catalog.actions.first { $0.id == input.id }?.name ?? "问答"
            return try await preferences.complete(preferences.service(active), messages: messages, image: input.image, action: name) { [weak self] value in
                if !Task.isCancelled { self?.send(["id": id, "partial": value]) }
            }
        case "copy":
            guard let text = payload["text"] as? String else { throw ToEError("没有可复制的内容。") }
            #if !TOE_SMOKE
            let clipboard = NSPasteboard.general
            #endif
            clipboard.clearContents()
            guard clipboard.setString(text, forType: .string) else { throw ToEError("复制失败。") }
            return true
        default: throw ToEError("不支持的操作。")
        }
    }
}

private extension WebWindow {
    func usageChanged() {
        if window is ToolPanel { onChange(.usage) } else { refresh(.usage) }
    }

    func modelAction(_ action: String, _ payload: [String: Any]) async throws -> Any {
        let id = payload["id"] as? String ?? ""
        let before = preferences.get()
        switch action {
        case "modelState": break
        case "modelConnect":
            try await preferences.connect(decode(ChannelDraft.self, payload))
        case "modelRefresh": try await preferences.refreshModels(id)
        case "modelRemove": try preferences.removeChannel(id)
        case "modelSelect":
            try preferences.choose(decode(ModelChoice.self, payload), localOnly: payload["localOnly"] as? Bool == true)
        case "modelFavorite": try preferences.favorite(decode(ModelChoice.self, payload))
        case "modelUsage": return try encode(preferences.usage)
        case "modelAllowance":
            let channel = try preferences.snapshot.directory.channel(id)
            guard channel.platform, channel.provider == .cloud else { throw ToEError("该渠道不支持查询额度。") }
            let input = channel.applying(to: preferences.get(), model: "")
            let translator = try preferences.translator(preferences.service(input, discovery: true))
            return try await encode(translator.allowance())
        case "modelClearUsage":
            preferences.clearUsage()
            return true
        case "modelTools": return ModelTools.availability()
        case "modelExport":
            guard let tool = (payload["tool"] as? String).flatMap(CodingTool.init) else {
                throw ToEError("请选择支持的编程工具。")
            }
            try await ModelTools.send(to: tool, choice: decode(ModelChoice.self, payload), preferences: preferences)
            return true
        default: throw ToEError("不支持的模型操作。")
        }
        // Replacing a key need not change any of the public profile fields.
        if before != preferences.get() || (action == "modelConnect" && id == before.channelID) {
            configurationChanged(.settings)
        }
        return try encode(preferences.snapshot)
    }

    func vaultAction(_ action: String, _ payload: [String: Any]) async throws -> Any {
        let vault = preferences.vault
        func opened(_ doc: VaultDocument, saved: Bool = false) throws -> Any {
            // An old page can finish its filesystem request after WebKit has
            // reloaded. Never invalidate the new editor's recovery state.
            try Task.checkCancellation()
            let response = try encode(doc)
            if saved {
                noteDraft = nil
                window.isDocumentEdited = false
            }
            openedNote = (doc.folder, doc.file, doc.version)
            return response
        }
        let folder = payload["folder"] as? String ?? ""
        let file = payload["file"] as? String ?? ""
        let version = payload["version"] as? String ?? ""
        let value: Any
        switch action {
        case "vaultFolders": return try await encode(vault.folders())
        case "vaultConnect":
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.canCreateDirectories = true
            panel.prompt = "关联箱子"
            panel.message = "允许「\(AppBrand.name)」读写所选文件夹中的 Markdown 文件"
            guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else { return NSNull() }
            value = try await encode(vault.connect(url))
        case "vaultDisconnect":
            try await vault.disconnect(folder)
            if openedNote?.folder == folder { openedNote = nil }
            value = true
        case "vaultSearch":
            return try await vault.search(folder: folder, query: payload["query"] as? String ?? "")
        case "vaultRead":
            return try await opened(vault.read(folder: folder, file: file))
        case "vaultCollect":
            let clip = try decode(VaultClip.self, payload)
            _ = try await vault.collect(folder: folder, clip: clip)
            value = true
        case "vaultUpdate":
            let document = try decode(VaultDocument.self, payload)
            value = try await opened(vault.update(document), saved: true)
        case "vaultCreate":
            guard let body = payload["body"] as? String else { throw ToEError("缺少笔记正文。") }
            value = try await opened(vault.create(folder: folder, file: file, body: body), saved: true)
        case "vaultMove":
            value = try await opened(vault.move(folder: folder, file: file, version: version,
                to: payload["destination"] as? String ?? "", name: payload["name"] as? String ?? ""))
        case "vaultDelete":
            try await vault.delete(folder: folder, file: file, version: version)
            if openedNote?.folder == folder && openedNote?.file == file { openedNote = nil }
            value = true
        default: throw ToEError("不支持的箱子操作。")
        }
        onChange(.vault)
        return value
    }
}
