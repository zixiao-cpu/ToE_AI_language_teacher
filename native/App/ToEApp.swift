import AppKit

@main
enum ToEApp {
    @MainActor static func main() {
        let app = NSApplication.shared
        let controller = Controller()
        app.delegate = controller
        app.setActivationPolicy(.regular)
        withExtendedLifetime(controller) { app.run() }
    }
}

@MainActor
private final class Controller: NSObject, NSApplicationDelegate {
    private let preferences = Preferences(secrets: Keychain())
    private let capture = CaptureService()
    private let overlay = Overlay()
    private lazy var main = WebWindow(preferences: preferences, capture: capture)
    private let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private var shortcuts: Shortcuts?
    private var popupTask: Task<Void, Never>?
    private var paused = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        overlay.onCancel = { [weak self] in self?.popupTask?.cancel() }
        overlay.onOpen = { [weak self] in
            guard let self else { return }
            let data = overlay.error.isEmpty
                ? ["page": "translate", "text": overlay.source, "result": overlay.result, "target": overlay.target.rawValue]
                : ["page": "settings"]
            overlay.dismiss()
            main.show(data)
        }
        #if TOE_SMOKE
        var testSettings = Settings()
        testSettings.baseURL = ProcessInfo.processInfo.environment["TOE_TEST_URL"] ?? testSettings.baseURL
        testSettings.model = ProcessInfo.processInfo.environment["TOE_TEST_MODEL"] ?? ""
        testSettings.selectionMode = .shortcut
        _ = try! preferences.save(testSettings, apiKey: nil)
        #endif
        main.didSave = { [weak self] in
            self?.overlay.dismiss()
            self?.updateSelection()
        }
        installMenu()
        shortcuts = Shortcuts { [weak self] id in self?.invoke(screenshot: id == 2) }
        updateSelection()
        main.show()
        #if TOE_SMOKE
        SmokeCheck.run(main, hotkeysOK: shortcuts?.conflicts.isEmpty == true, overlay: overlay) { text, point in
            self.translateSelection(text, at: point)
        }
        #endif
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        main.show()
        return true
    }

    private func updateSelection() {
        let setting = preferences.get()
        let enabled = !paused && setting.selectionMode != .shortcut
        capture.setMonitoring(enabled) { [weak self] text, point in
            guard let self, !paused, !text.isEmpty else { return }
            let current = preferences.get()
            if current.selectionMode == .auto && current.provider == .local {
                translateSelection(text, at: point)
            } else if current.selectionMode == .button {
                overlay.dismiss()
                overlay.onTranslate = { [weak self] in self?.translateSelection(text, at: point) }
                overlay.display(at: point, button: true)
            }
        }
        let menu = NSMenu()
        menu.addItem(item("打开 ToE", #selector(openMain)))
        menu.addItem(.separator())
        menu.addItem(item("翻译选中文字      ⌥ D", #selector(selection)))
        menu.addItem(item("截图翻译             ⌥ S", #selector(screenshot)))
        if let conflicts = shortcuts?.conflicts, !conflicts.isEmpty {
            menu.addItem(NSMenuItem(title: "快捷键被占用  " + conflicts.joined(separator: " / "), action: nil, keyEquivalent: ""))
        }
        if setting.selectionMode != .shortcut {
            menu.addItem(item(paused ? "恢复鼠标划词" : "暂停鼠标划词", #selector(togglePause)))
        }
        menu.addItem(.separator())
        menu.addItem(item("设置…", #selector(settings), key: ","))
        menu.addItem(item("退出 ToE", #selector(quit), key: "q"))
        status.button?.image = NSImage(systemSymbolName: paused ? "pause.circle" : "character.bubble",
                                       accessibilityDescription: "ToE 翻译")
        if status.button?.image == nil { status.button?.title = "ToE" }
        status.button?.toolTip = "ToE 翻译"
        status.menu = menu
    }

    private func invoke(screenshot: Bool) {
        overlay.dismiss()
        popupTask = Task {
            do {
                let text: String
                if screenshot {
                    if !capture.screenCaptureGranted { capture.requestScreenCapture() }
                    text = try await capture.captureText()
                } else {
                    if !capture.accessibilityGranted { capture.requestAccessibility() }
                    text = try await capture.selectedText()
                }
                try Task.checkCancellation()
                await render(text, at: NSEvent.mouseLocation)
            } catch {
                guard !Task.isCancelled, !(error is CancellationError) else { return }
                overlay.title = screenshot ? "截图翻译" : "划词翻译"
                overlay.error = error.localizedDescription
                overlay.display(at: NSEvent.mouseLocation)
            }
        }
    }

    private func translateSelection(_ text: String, at point: NSPoint, target: Target? = nil) {
        overlay.dismiss()
        popupTask = Task { await render(text, at: point, target: target) }
    }

    private func render(_ text: String, at point: NSPoint, target: Target? = nil) async {
        guard !Task.isCancelled else { return }
        let target = target ?? preferences.get().target
        overlay.title = target == .zh ? "ToE  ·  中文" : "ToE  ·  English"
        overlay.target = target
        overlay.onSwitchTarget = { [weak self] in
            self?.translateSelection(text, at: point, target: target == .zh ? .en : .zh)
        }
        overlay.busy = true
        overlay.source = text
        overlay.display(at: point)
        do {
            let result = try await Translator(preferences.service()).translate(text, source: "auto", target: target) { [weak self] value in
                if !Task.isCancelled { self?.overlay.result = value }
            }
            try Task.checkCancellation()
            overlay.result = result
        } catch {
            guard !Task.isCancelled else { return }
            overlay.result = ""
            overlay.error = error.localizedDescription
        }
        overlay.busy = false
    }

    @objc private func togglePause() { paused.toggle(); overlay.dismiss(); updateSelection() }
    @objc private func selection() { invoke(screenshot: false) }
    @objc private func screenshot() { invoke(screenshot: true) }
    @objc private func openMain() { main.show(["page": "translate"]) }
    @objc private func settings() { main.show(["page": "settings"]) }
    @objc private func quit() { NSApp.terminate(nil) }

    private func item(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    private func installMenu() {
        let menu = NSMenu()
        let app = NSMenu(title: "ToE")
        app.addItem(item("设置…", #selector(settings), key: ","))
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 ToE", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(item("退出 ToE", #selector(quit), key: "q"))
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = app
        let edit = NSMenu(title: "编辑")
        for (label, command, key) in [("撤销", "undo:", "z"), ("重做", "redo:", "Z"),
            ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: label, action: Selector(command), keyEquivalent: key)
        }
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = edit
        let window = NSMenu(title: "窗口")
        window.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        window.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        window.addItem(item("打开 ToE", #selector(openMain), key: "0"))
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = window
        NSApp.mainMenu = menu
        NSApp.windowsMenu = window
    }
}
