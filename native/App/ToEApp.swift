import AppKit

@main
enum ToEApp {
    @MainActor static func main() {
        let app = NSApplication.shared
        if CommandLine.arguments.contains("--self-test") {
            app.setActivationPolicy(.prohibited)
            guard CommandLine.arguments.count == 2, app.activationPolicy() == .prohibited else { exit(64) }
            // The WebKit process can stop replying even to evaluateJavaScript.
            // Bound the diagnostic independently from its main run loop.
            DispatchQueue.global().asyncAfter(deadline: .now() + 65) {
                fputs("toe-AI macOS 自检超时，请检查 WebKit 和本机可用资源。\n", stderr)
                exit(25)
            }
            Task { exit(await DesktopCheck.run()) }
            app.run()
            return
        }
        #if TOE_SMOKE
        if CommandLine.arguments.contains("--models-smoke") {
            app.setActivationPolicy(.prohibited)
            Task { await ModelSmoke.run() }
            app.run()
            return
        }
        if CommandLine.arguments.contains("--offline-smoke") {
            app.setActivationPolicy(.prohibited)
            Task { await OfflineChecks.run() }
            app.run()
            return
        }
        #endif
        let controller = Controller()
        app.delegate = controller
        app.setActivationPolicy(controller.menuOnly ? .accessory : .regular)
        withExtendedLifetime(controller) { app.run() }
    }
}

@MainActor
private final class Controller: NSObject, NSApplicationDelegate {
    #if TOE_SMOKE
    private let preferences = Preferences(defaults: UserDefaults(suiteName: "ToE-testid-" + UUID().uuidString)!, secrets: OfflineChecks.NoSecrets())
    #else
    private let preferences = Preferences(secrets: Keychain())
    #endif
    var menuOnly: Bool { preferences.get().menuOnly == true }
    private let capture = CaptureService()
    private let overlay = Overlay()
    private lazy var main = WebWindow(preferences: preferences, capture: capture)
    private var panels = Set<WebWindow>()
    private weak var automaticPanel: WebWindow?
    private let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private lazy var shortcuts = Shortcuts { [weak self] id, binding in
        guard let self, !main.recordShortcut(binding) else { return }
        switch id {
        case .selection: selection()
        case .capture: screenshot()
        case .toggle: togglePause()
        case .run: break
        }
    }
    private var popupTask: Task<Void, Never>?

    func applicationDidFinishLaunching(_ notification: Notification) {
        overlay.onCancel = { [weak self] in self?.popupTask?.cancel() }
        #if TOE_SMOKE
        var testSettings = Settings()
        testSettings.baseURL = ProcessInfo.processInfo.environment["TOE_TEST_URL"] ?? testSettings.baseURL
        testSettings.model = ProcessInfo.processInfo.environment["TOE_TEST_MODEL"] ?? ""
        testSettings.selectionMode = .shortcut
        _ = try! preferences.save(testSettings, apiKey: nil)
        #endif
        main.onChange = { [weak self] change in
            guard let self else { return }
            if change == .memory {
                panels.forEach { $0.refresh(.memory) }
                return
            }
            guard change == .actions || change == .settings else { return }
            overlay.dismiss()
            panels.forEach { $0.refresh(change) }
            if change == .settings {
                NSApp.setActivationPolicy(menuOnly ? .accessory : .regular)
                updateSelection()
            }
        }
        main.shortcuts = shortcuts
        installMenu()
        updateSelection()
        if !menuOnly { main.show() }
        #if TOE_SMOKE
        SmokeCheck.run(main, hotkeysOK: shortcuts.conflicts.isEmpty, overlay: overlay,
                       chooseAction: { self.chooseAction($0, at: $1, trigger: .capture, region: $2) })
        #endif
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let reply = main.terminationReply {
            let alert = NSAlert()
            alert.messageText = "箱子里有未保存的修改"
            alert.informativeText = "退出会丢失这次编辑。你可以返回箱子保存修改，或另存副本。"
            alert.alertStyle = .warning
            alert.addButton(withTitle: "返回编辑")
            alert.addButton(withTitle: "放弃修改并退出").hasDestructiveAction = true
            return alert.runModal() == .alertSecondButtonReturn
        }
        if reply == .terminateCancel { openVault() }
        return reply
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        main.show(main.reopenPage.map { ["page": $0] })
        return true
    }

    private func updateSelection() {
        let setting = preferences.get()
        let paused = preferences.recognitionPaused
        shortcuts.apply(setting, paused: paused)
        main.recognitionChanged()
        let enabled = !paused && setting.selectionMode != .shortcut
        capture.setMonitoring(enabled) { [weak self] text, point in
            guard let self, !preferences.recognitionPaused, !text.isEmpty else { return }
            let current = preferences.get()
            if current.selectionMode == .auto, current.provider == .local,
               let translation = try? preferences.catalog.find("translate", at: .selection) {
                automaticPanel?.window.close()
                automaticPanel = openPanel(translation, text: text, at: point, trigger: .selection)
            } else {
                chooseAction(text, at: point, trigger: .selection)
            }
        }
        func command(_ title: String, _ action: Selector, _ id: ShortcutID) -> NSMenuItem {
            let hint = setting.shortcut(id).map { "    " + $0.label } ?? ""
            return item(title + hint, action)
        }
        let menu = NSMenu()
        menu.addItem(item("打开工作台", #selector(openMain)))
        menu.addItem(item("问答", #selector(openQuestions)))
        menu.addItem(item("箱子", #selector(openVault)))
        menu.addItem(item("记忆", #selector(openMemory)))
        menu.addItem(item("模型", #selector(openModels)))
        menu.addItem(.separator())
        menu.addItem(command(paused ? "开启识别" : "关闭识别", #selector(togglePause), .toggle))
        if !paused {
            menu.addItem(command("处理选中文字", #selector(selection), .selection))
            menu.addItem(command("截图取文与处理", #selector(screenshot), .capture))
        }
        if !shortcuts.conflicts.isEmpty {
            menu.addItem(NSMenuItem(title: "快捷键被占用  " + shortcuts.conflicts.joined(separator: " / "), action: nil, keyEquivalent: ""))
        }
        menu.addItem(.separator())
        menu.addItem(item("设置…", #selector(settings)))
        menu.addItem(item("退出 \(AppBrand.name)", #selector(quit), key: "q"))
        let description = AppBrand.name + (paused ? " · 识别已关闭" : " · 识别已开启")
        status.button?.image = paused
            ? NSImage(systemSymbolName: "pause.circle", accessibilityDescription: description)
            : AppBrand.menuIcon
        status.button?.toolTip = description
        status.button?.setAccessibilityLabel(description)
        status.menu = menu
    }

    private func invoke(screenshot: Bool) {
        // Dismissing the overlay cancels its task. A second key press during
        // the system picker must not tear down the original capture.
        guard !preferences.recognitionPaused, !capture.capturing else { return }
        overlay.dismiss()
        popupTask = Task { [self] in
            do {
                try Task.checkCancellation()
                let text: String
                var region: Screenshot?
                if screenshot {
                    capture.requestScreenCapture()
                    let shot = try await capture.captureRegion()
                    text = shot.text
                    region = shot
                    if text.isEmpty {
                        guard shot.canUseImage, preferences.get().provider == .local,
                              (try? preferences.catalog.find("ocr", at: .capture)) != nil else { throw CaptureError.noText }
                    }
                } else {
                    capture.requestAccessibility()
                    text = try await capture.selectedText()
                }
                try Task.checkCancellation()
                let point = NSEvent.mouseLocation
                chooseAction(text, at: point, trigger: screenshot ? .capture : .selection, region: region)
            } catch {
                guard !Task.isCancelled, !(error is CancellationError) else { return }
                overlay.display(at: NSEvent.mouseLocation, text: error.localizedDescription, actions: [],
                                title: "取文失败", onChoose: { _ in }, manage: { [weak self] in self?.settings() })
            }
        }
    }

    private func chooseAction(_ text: String, at point: NSPoint, trigger: EntryPoint, region: Screenshot? = nil) {
        overlay.dismiss()
        var actions = preferences.catalog.actions.filter { $0.available(at: trigger) }
        if trigger == .capture {
            let first = ["translate", "ask", "ocr"]
            actions.sort { (first.firstIndex(of: $0.id) ?? 3) < (first.firstIndex(of: $1.id) ?? 3) }
        }
        let save = MicroAction(id: "save", name: "存到箱子", enabled: true, triggers: [trigger], prompt: "",
                               memoryKinds: [], memoryScope: .general, outputMode: .stream)
        actions.insert(save, at: trigger == .capture ? min(3, actions.count) : actions.count)
        if text.isEmpty { actions.removeAll { $0.id != "ocr" } }
        let source = trigger == .capture ? "截图文字" : "所选文字"
        let model = preferences.get().provider == .local ? "本机" : "云端 · 发送前确认"
        overlay.display(at: point, text: text.isEmpty ? "未识别出文字，可用本机看图模型直接转写原图。" : text,
            actions: actions, title: source + " · " + model,
            onChoose: { [weak self] in self?.openPanel($0, text: text, at: point, trigger: trigger, region: region) },
            manage: { [weak self] in self?.openActions() })
    }

    @discardableResult private func openPanel(_ action: MicroAction, text: String, at point: NSPoint, trigger: EntryPoint,
                                              region: Screenshot? = nil) -> WebWindow {
        overlay.dismiss()
        var event = ["page": action.id == "save" ? "save" : action.outputMode == .chat ? "ask" : "translate", "text": text,
                     "actionID": action.id, "title": action.name, "trigger": trigger.rawValue]
        if action.id == "ocr", let source = try? region?.conversionSource(local: preferences.get().provider == .local) {
            event.merge(source) { _, value in value }
        }
        let panel = WebWindow(preferences: preferences, capture: capture, trigger: trigger, panel: event)
        panels.insert(panel)
        panel.onPanelClose = { [weak self] panel in self?.panels.remove(panel) }
        panel.onChange = { [weak self] change in
            guard let self else { return }
            main.refresh(change)
            if change == .memory { panels.forEach { $0.refresh(.memory) } }
        }
        panel.mainWindow = main
        panel.showPanel(at: point)
        return panel
    }

    @objc private func togglePause() {
        preferences.recognitionPaused.toggle()
        overlay.dismiss()
        updateSelection()
    }
    @objc private func selection() { invoke(screenshot: false) }
    @objc private func screenshot() { invoke(screenshot: true) }
    @objc private func openMain() { main.show(["page": "translate"]) }
    @objc private func openQuestions() { main.show(["page": "ask"]) }
    @objc private func openVault() { main.show(["page": "vault"]) }
    @objc private func openMemory() { main.show(["page": "memory"]) }
    @objc private func openModels() { main.show(["page": "modelHub"]) }
    @objc private func openActions() { main.show(["page": "actions"]) }
    @objc private func settings() { main.show(["page": "settings"]) }
    @objc private func quit() { NSApp.terminate(nil) }

    private func item(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    private func installMenu() {
        let menu = NSMenu()
        let app = NSMenu(title: AppBrand.name)
        app.addItem(item("设置…", #selector(settings)))
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 \(AppBrand.name)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(item("退出 \(AppBrand.name)", #selector(quit), key: "q"))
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
        window.addItem(item("工作台", #selector(openMain)))
        window.addItem(item("问答", #selector(openQuestions)))
        window.addItem(item("箱子", #selector(openVault)))
        window.addItem(item("记忆", #selector(openMemory)))
        window.addItem(item("模型", #selector(openModels)))
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = window
        NSApp.mainMenu = menu
        NSApp.windowsMenu = window
    }
}
