import AppKit
import Carbon
import WebKit

/// Runs only in the separate test executable. No global mouse monitoring, TCC
/// requests or clipboard reads. Only the app's own web view is snapshotted.
@MainActor enum SmokeCheck {
    static func run(_ main: WebWindow, hotkeysOK: Bool, overlay: Overlay,
                    chooseAction: @escaping (String, NSPoint, Screenshot?) -> Void) {
        Task {
            do {
                let web = main.web
                // Keep clicks intended for other apps out of automated model/settings changes.
                main.window.ignoresMouseEvents = true
                main.window.setContentSize(NSSize(width: 1040, height: 700))
                try await wait(web, "!!document.querySelector('.toe-input textarea')")
                let native = try await web.evaluateJavaScript("!!window.webkit?.messageHandlers?.toe && !!document.querySelector('.toe-app[data-native=true]')")
                guard native as? Bool == true else { throw ToEError("Native bridge unavailable") }
                try checkDragHandoff()
                if CommandLine.arguments.contains("--qa-smoke") {
                    try await checkQuestions(main, overlay: overlay, chooseAction: chooseAction)
                    exit(0)
                }
                try await checkWorkspace(main)
                print("PASS WKWebView and preferences bridge. Global shortcuts registered:", hotkeysOK)
                try await checkSettings(main)
                _ = try await web.evaluateJavaScript("document.querySelector('.toe-model-line button').click()")
                try await wait(web, "document.querySelectorAll('select#toe-model option').length >= 2")
                _ = try await web.evaluateJavaScript("document.querySelector('.toe-actions [type=submit]').click()")
                try await wait(web, "document.querySelector('.toe-actions').textContent.includes('已保存')")
                print("PASS local model list and settings save")
                main.show(["page": "translate", "text": "The release was delayed by two weeks."])
                try await wait(web, "document.querySelector('.toe-input textarea')?.value.includes('two weeks') && document.querySelector('.toe-translator:not([hidden]) .toe-primary:enabled') != null")
                _ = try await web.evaluateJavaScript("document.querySelector('.toe-input .toe-primary').click()")
                try await wait(web, "document.querySelector('.toe-output[aria-busy=false] .toe-result, .toe-output [role=alert]') != null", attempts: 1300)
                let translation = try await web.evaluateJavaScript("document.querySelector('.toe-result, .toe-output [role=alert]')?.textContent ?? ''")
                if let error = try await web.evaluateJavaScript("document.querySelector('.toe-output [role=alert]')?.textContent ?? ''") as? String, !error.isEmpty {
                    throw ToEError(error)
                }
                print("PASS translation from the UI:", translation as? String ?? "")
                try await snapshot(web, "translation")
                _ = try await web.evaluateJavaScript("document.querySelector('.toe-swap').click()")
                try await wait(web, "document.querySelector('.toe-result')?.textContent.includes('two weeks')")
                _ = try await web.evaluateJavaScript("document.querySelector('nav [aria-label=本次记录]').click()")
                try await wait(web, "!!document.querySelector('.toe-restore')")
                _ = try await web.evaluateJavaScript("document.querySelector('.toe-restore').click()")
                try await wait(web, "document.querySelector('.toe-input textarea').value.includes('two weeks')")
                let restored = try await web.evaluateJavaScript("document.querySelector('.toe-result')?.textContent")
                guard restored as? String == translation as? String else { throw ToEError("History restore failed") }
                print("PASS swap and restore translation from session history")
                main.window.close()
                try await Task.sleep(for: .milliseconds(120))
                guard !main.window.isVisible, NSApp.isRunning else { throw ToEError("Window did not close") }
                print("PASS close without terminating")
                exit(0)
            } catch {
                print("FAIL", error.localizedDescription)
                exit(1)
            }
        }
    }

    static func checkQuestions(_ main: WebWindow, overlay: Overlay? = nil,
                               chooseAction: ((String, NSPoint, Screenshot?) -> Void)? = nil) async throws {
        let source = "The sea was still half asleep."
        var web = main.web
        func js(_ code: String) async throws { _ = try await web.evaluateJavaScript(code) }
        func ready(_ condition: String) async throws { try await wait(web, condition) }
        func click(_ selector: String) async throws {
            try await js("document.querySelector('\(selector)').click()")
        }
        func type(_ value: String, into selector: String = ".qa-composer textarea") async throws {
            try await js("""
                (() => {
                    const node = document.querySelector('\(selector)')
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(node,'\(value)')
                    node.dispatchEvent(new Event('input',{bubbles:true}))
                })()
                """)
        }
        func send() async throws {
            try await ready("document.querySelector('[aria-label=发送问题]:enabled')")
            try await click("[aria-label=发送问题]")
        }
        let finished = "document.querySelector('.qa-log[aria-busy=false] .qa-answer')"
        let draft = "document.querySelector('.qa-composer textarea').value"
        let original = "document.querySelector('textarea.qa-source')?.value"
        let fits = """
            [...document.querySelectorAll('.qa,.qa-page,.qa-prompts,.qa-composer footer')].every(e =>
              e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1)
            """
        try await snapshot(web, "qa-home")
        try await click(".toe-tabs [title^=问答]")
        try await ready("document.querySelector('.qa:not([hidden]) .qa-composer') && \(draft) === '' && !document.querySelector('.qa-source') && !/截图取文|添加原文/.test(document.querySelector('.qa').innerText)")
        try await snapshot(web, "qa-main")
        try await type(source + "\\n\\n这里的 still 是什么意思？")
        try await ready("\(draft).includes('still')")
        try await ready(fits)
        try await snapshot(web, "qa-manual")
        try await send()
        try await ready("\(finished)?.innerText.includes('大海')")
        try await snapshot(web, "qa-main-answer")
        try await type("暂停测试")
        try await send()
        try await ready("document.querySelector('.qa-log').innerText.includes('等候停止')")
        try await click(".qa-new")
        try await ready("!document.querySelector('.qa-log') && \(draft) === ''")
        try await type("重试测试")
        try await ready("document.querySelectorAll('.qa-threads button').length === 2 && document.querySelector('.qa-threads .toe-spinner')")
        try await click(".qa-threads [title^=The]")
        try await ready("document.querySelector('.qa-log')?.innerText.includes('等候停止')")
        try await click("[aria-label=停止回答]")
        try await ready("\(draft) === '暂停测试' && document.querySelector('.qa-interrupted') && document.querySelector('.qa-stopped')?.innerText.includes('等候停止')")
        try await snapshot(web, "qa-stopped")
        try await click(".qa-interrupted button")
        try await ready("document.querySelector('.qa-log[aria-busy=false]')?.innerText.includes('继续回答') && document.querySelectorAll('.qa-turn').length === 2")
        try await click(".qa-threads [title=重试测试]")
        try await ready("\(draft) === '重试测试' && !document.querySelector('.qa-turn')")
        try await send()
        try await ready("document.querySelector('.qa-error')?.innerText.includes('429') && \(draft) === '重试测试'")
        try await click(".qa-error button")
        try await ready("\(finished)?.textContent === '重试成功'")
        try await click("[aria-label=重新生成]")
        try await ready("document.querySelector('.qa-answer strong')?.textContent === '重试成功' && document.querySelectorAll('.qa-turn').length === 1")
        try await type("再举个例子")
        try await send()
        try await ready("document.querySelector('.qa-log[aria-busy=false]')?.innerText.includes('发布计划') && document.querySelectorAll('.qa-turn').length === 2")
        try await click("[aria-label=重命名对话]")
        try await ready("document.querySelector('dialog input')")
        try await js("document.querySelector('dialog input').value='英语练习';document.querySelector('dialog input').dispatchEvent(new Event('input',{bubbles:true}))")
        try await click("dialog .toe-primary")
        try await ready("document.querySelector('.qa-threads [title=英语练习]')")
        try await snapshot(web, "qa-threads")
        try await js("document.querySelector('.qa-search input').value='英语';document.querySelector('.qa-search input').dispatchEvent(new Event('input',{bubbles:true}))")
        try await ready("document.querySelectorAll('.qa-threads button').length === 1")
        try await click("[aria-label=收起侧栏]")
        try await ready("!document.querySelector('.qa-sidebar')")
        try await click("[aria-label=展开侧栏]")
        try await click(".toe-header [aria-label=设置]")
        main.window.setContentSize(main.window.contentMinSize)
        try await ready("innerWidth===820 && document.querySelector('.toe-back')?.innerText.includes('问答')")
        try await ready("document.querySelector('.toe-tabs').getBoundingClientRect().right < document.querySelector('.toe-header nav').getBoundingClientRect().left")
        try await click(".toe-back")
        try await ready("document.querySelector('.qa:not([hidden]) .qa-log')?.innerText.includes('发布计划')")
        try await ready(fits)
        try await snapshot(web, "qa-threads-compact")
        try await click("[aria-label=删除对话]")
        try await ready("document.querySelector('dialog .toe-destructive')")
        try await click("dialog .toe-destructive")
        try await ready("!document.querySelector('dialog') && document.querySelector('.qa-log')?.innerText.includes('继续回答')")
        try await click(".toe-tabs [title=工作台]")
        try await ready("document.querySelector('.toe-input textarea').value === '' && !document.querySelector('.qa:not([hidden])')")
        main.window.close()
        print("PASS multiple threads, drafts, background streams, stop, retry, regeneration, follow-up, rename, filter and deletion")

        // The non-activating host exercises the transcript without a chooser,
        // screen, global shortcuts or bringing any window to the foreground.
        guard let overlay, let chooseAction else { return }
        let temp = LocalFiles.home.appendingPathComponent("Clips")
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: LocalFiles.home) }
        let vault = VaultStore()
        let folder = try await vault.connect(temp)
        let frame = NSScreen.main!.visibleFrame
        let point = NSPoint(x: frame.maxX - 10, y: frame.minY + 20)
        func choose(_ id: String) throws {
            guard let item = overlay.actions.first(where: { $0.id == id }) else {
                throw ToEError("Capture chooser dismissed or missing action " + id)
            }
            overlay.choose(item)
        }
        chooseAction(source, point, nil)
        guard let card = NSApp.windows.first(where: { $0 is NSPanel && $0.isVisible })?.contentView,
              overlay.actions.prefix(4).map(\.id) == ["translate", "ask", "ocr", "save"] else { throw ToEError("No capture choices") }
        try await Task.sleep(for: .milliseconds(180))
        if let bitmap = card.bitmapImageRepForCachingDisplay(in: card.bounds) {
            card.cacheDisplay(in: card.bounds, to: bitmap)
            try bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: ".build/qa-choices.png"))
        }
        try choose("translate")
        guard let popup = NSApp.windows.first(where: { $0 is NSPanel && $0.isVisible && $0.title == "toe-AI · 翻译" }),
              let result = popup.contentView?.subviews.compactMap({ $0 as? WKWebView }).first else { throw ToEError("Missing result panel") }
        try await wait(result, "document.querySelector('.toe-result')?.innerText==='大海还没睡醒。'")
        try await snapshot(result, "popup")
        try await wait(result, "document.querySelector('.save-clip')")
        _ = try await result.evaluateJavaScript("document.querySelector('.save-clip').click()")
        try await wait(result, "document.querySelector('dialog .toe-primary:enabled')")
        _ = try await result.evaluateJavaScript("document.querySelector('dialog .toe-primary').click()")
        try await wait(result, "document.querySelector('.save-clip').title.includes('已存')")
        popup.close()
        chooseAction("Raw excerpt", point, nil)
        try choose("save")
        guard let raw = NSApp.windows.first(where: { $0 is NSPanel && $0.isVisible && $0.title.contains("存到箱子") }),
              let clip = raw.contentView?.subviews.compactMap({ $0 as? WKWebView }).first else { throw ToEError("Missing save panel") }
        try await wait(clip, "document.querySelector('dialog .toe-primary:enabled')")
        try await snapshot(clip, "save-panel")
        _ = try await clip.evaluateJavaScript("document.querySelector('dialog .toe-primary').click()")
        try await Task.sleep(for: .milliseconds(280))
        guard !raw.isVisible, !main.window.isVisible else { throw ToEError("Unexpected window after clipping") }
        chooseAction("The sea was stiii half asleep.", point, nil)
        try choose("ask")
        guard let panel = NSApp.windows.first(where: { $0 is NSPanel && $0.isVisible && $0.title.contains("问答") }),
              let chat = panel.contentView?.subviews.compactMap({ $0 as? WKWebView }).first,
              !main.window.isVisible, panel.canBecomeKey, !panel.hidesOnDeactivate, panel.isMovable,
              panel.styleMask.contains(.titled), panel.level == .floating, frame.contains(panel.frame)
        else { throw ToEError("Wrong question panel placement or activation") }
        web = chat
        panel.ignoresMouseEvents = true
        try await ready("\(original)?.includes('stiii') && document.activeElement.matches('.qa-composer textarea')")
        try await js("""
            void window.webkit.messageHandlers.toe.postMessage({ id: -1, action: 'getMemories' })
                .catch(error => { window.panelDenied = error.message.includes('不支持的请求') })
            """)
        try await ready("window.panelDenied === true")
        print("PASS temporary panel cannot list private memories")
        try await type(source, into: "textarea.qa-source")
        try await ready("\(original) === '\(source)'")
        try await ready(fits)
        try await snapshot(web, "qa-panel")
        try await type(String(repeating: "x", count: 8001), into: "textarea.qa-source")
        try await ready("document.querySelector('.qa .passages select')?.length === 2 && document.querySelector('.qa-prompts button:enabled')")
        try await click(".qa .passages [aria-label=下一段]")
        try await ready("\(original) === 'x'")
        try await click(".qa .passages .toe-text-button")
        try await ready("document.querySelector('dialog .passage-full')?.value.length === 8001")
        try await type(source, into: "dialog .passage-full")
        try await click("dialog .toe-primary")
        try await ready("!document.querySelector('dialog,.qa .passages') && \(original) === '\(source)'")
        try await ready("document.querySelector('.qa-prompts button:enabled')")
        try await click(".qa-prompts button")
        try await ready("\(finished)?.innerText.includes('大海')")
        try await type("那 still 呢？")
        try await js("""
           document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}))
           document.querySelector('.qa-composer textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,shiftKey:true}))
           """)
        try await ready("\(draft) === '那 still 呢？' && document.querySelectorAll('.qa-turn').length===1")
        try await js("""
            if (!document.querySelector('.qa-composer textarea').dispatchEvent(new KeyboardEvent('keydown',
              {key:'Enter',code:'Enter',bubbles:true,cancelable:true}))) throw Error('Panel captured Enter')
            """)
        try await ready("\(draft) === '那 still 呢？' && document.querySelectorAll('.qa-turn').length===1")
        try await send()
        try await ready("document.querySelector('.qa-log[aria-busy=false]')?.innerText.includes('仍然')")
        panel.setContentSize(NSSize(width: 456, height: 580))
        try await ready("innerHeight === 580 && \(fits)")
        try await snapshot(web, "qa-panel-answer")
        try await click(".qa-turn:last-child .save-clip")
        try await ready("document.querySelector('dialog .toe-primary:enabled')")
        try await click("dialog .toe-primary")
        try await ready("document.querySelector('.qa-turn:last-child .save-clip').title.includes('已存')")
        guard try await vault.search(folder: folder.id, query: "").count == 3,
              try await vault.search(folder: folder.id, query: "那 still 呢").count == 1,
              try await vault.search(folder: folder.id, query: "Raw excerpt").count == 1,
              try await vault.search(folder: folder.id, query: "大海还没睡醒").count == 1 else { throw ToEError("Incomplete clips") }
        print("PASS three panel save paths without opening main window")
        panel.setContentSize(panel.contentMinSize)
        try await snapshot(web, "qa-small")
        try await ready("innerWidth === 360 && \(fits)")
        try await type("暂停测试")
        try await send()
        try await ready("document.querySelector('.qa-log').innerText.includes('等候停止')")
        panel.close()
        guard !panel.isVisible, !main.window.isVisible else { throw ToEError("Panel did not close") }
        print("PASS capture chooser, translation, independent panel, OCR correction, IME, follow-up and closing while streaming")

        web = main.web
        try await type("未完成的草稿", into: ".toe-input textarea")
        try await ready("document.querySelector('.toe-input textarea').value==='未完成的草稿'")
        let shot = try await Screenshot(sampleImage(["B × L × D = B × L × h × d"]))
        chooseAction(shot.text, point, shot)
        try choose("ocr")
        guard let conversion = NSApp.windows.first(where: { $0 is NSPanel && $0.isVisible && $0.title.contains("公式与表格") }),
              let editor = conversion.contentView?.subviews.compactMap({ $0 as? WKWebView }).first
        else { throw ToEError("Missing conversion panel") }
        web = editor
        conversion.ignoresMouseEvents = true
        try await ready("document.querySelector('.conversion-image')?.naturalWidth>0 && document.querySelector('.conversion-source')?.value.includes('times')")
        try await snapshot(web, "conversion-panel")
        conversion.setContentSize(conversion.contentMinSize)
        try await ready("innerWidth===360 && [...document.querySelectorAll('.toe-editor-head, .toe-editor footer')].every(el=>el.scrollWidth<=el.clientWidth+1)")
        // Keep intentional whitespace in a correction, even when crossing WebViews.
        let correction = "D = h  \\\\cdot d"
        try await type(correction, into: ".conversion-source")
        for closeWindow in [false, true] {
            try await click("[aria-label=在工作台打开]")
            web = main.web
            try await ready("document.querySelector('dialog[open]') && document.querySelector('.toe-input textarea').value==='未完成的草稿'")
            if closeWindow { main.window.close() } else { try await click("dialog .toe-outlined") }
            try await ready("!document.querySelector('dialog') && document.querySelector('.toe-input textarea').value==='未完成的草稿'")
            for _ in 0..<80 where !conversion.isVisible { try await Task.sleep(for: .milliseconds(25)) }
            guard conversion.isVisible else { throw ToEError("Cancelled transfer lost its panel") }
            web = editor
            try await ready("document.querySelector('.conversion-source')?.value==='\(correction)'")
        }
        try await click("[aria-label=在工作台打开]")
        web = main.web
        try await ready("document.querySelector('dialog .toe-destructive')")
        try await click("dialog .toe-destructive")
        try await ready("document.querySelector('.conversion-image')?.naturalWidth>0 && document.querySelector('.conversion-source')?.value==='\(correction)'")
        guard !conversion.isVisible, main.window.isVisible else { throw ToEError("Conversion did not transfer") }
        try await click("nav [aria-label=本次记录]")
        try await ready("document.querySelector('.toe-restore')?.textContent.includes('\(correction)')")
        try await click(".toe-restore")
        try await ready("!document.querySelector('.conversion-image') && document.querySelector('.conversion-source')?.value==='\(correction)'")
        main.window.close()
        print("PASS compact popup, cancel and window close keep both drafts, confirmed handoff retains exact edits, history excludes images")

        let suite = "ToE-question-preview-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let prefs = Preferences(defaults: defaults, secrets: NoSecrets())
        _ = try prefs.save(Settings(provider: .cloud, baseURL: "https://preview.invalid", model: "fixture"), apiKey: "preview-test-only")
        let cloud = WebWindow(preferences: prefs, capture: CaptureService(), trigger: .capture, panel: ["text": source, "page": "ask"])
        web = cloud.web
        cloud.window.ignoresMouseEvents = true
        cloud.showPanel(at: point)
        try await ready("\(original) === '\(source)' && \(draft) === '' && !document.querySelector('.qa-turn')")
        try await click(".qa-prompts button")
        try await ready("document.querySelector('.qa-preview')?.innerText.includes('\(source)') && document.querySelector('dialog').innerText.includes('preview.invalid')")
        try await snapshot(web, "qa-cloud")
        try await click("dialog .toe-outlined")
        try await ready("!document.querySelector('dialog, .qa-turn, .qa-error') && \(draft).includes('这段话')")
        try await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))")
        try await Task.sleep(for: .milliseconds(180))
        guard !cloud.window.isVisible else { throw ToEError("Panel did not close on Escape") }
        print("PASS fresh conversation, cloud preview, cancellation and Escape without a cloud request")
    }

    private struct NoSecrets: SecretStore {
        func write(_ key: String?, account: String) throws {}
        func read(_ account: String) throws -> String? { throw ToEError("No external requests in preview check") }
    }

    static func snapshot(_ web: WKWebView, _ name: String) async throws {
        try await Task.sleep(for: .milliseconds(420))
        // WebKit can suspend the animation clock in an offscreen window.
        _ = try await web.evaluateJavaScript("document.getAnimations().forEach(a=>{ if(a instanceof CSSTransition) a.finish() })")
        let image = try await web.takeSnapshot(configuration: nil)
        guard let data = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data),
              let png = bitmap.representation(using: .png, properties: [:]) else {
            throw ToEError("Could not capture \(name)")
        }
        try png.write(to: URL(fileURLWithPath: ".build/\(name).png"))
    }

    // Deliver events only to this test process. No keystrokes are posted to
    // other applications and no real selection or screenshot is requested.
    private static func checkShortcuts(_ main: WebWindow) async throws {
        guard let shortcuts = main.shortcuts else { throw ToEError("Missing shortcut handler") }
        let web = main.web
        func js(_ code: String) async throws { _ = try await web.evaluateJavaScript(code) }
        func record(_ id: String, _ key: String) async throws {
            let button = "document.querySelector('[data-shortcut=\(id)]')"
            try await js("\(button).click()")
            try await wait(web, "\(button).ariaPressed === 'true'")
            if main.window.isKeyWindow, key == "L" {
                let event = NSEvent.keyEvent(with: .keyDown, location: .zero,
                    modifierFlags: [.control, .option, .shift, .command], timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: main.window.windowNumber, context: nil, characters: "L", charactersIgnoringModifiers: "L",
                    isARepeat: false, keyCode: UInt16(kVK_ANSI_L))!
                NSApp.sendEvent(event)
            } else {
                try await js("window.toeReceive({recordedShortcut:'Control+Alt+Shift+Meta+Key\(key)'})")
            }
            try await wait(web, "\(button).textContent === '⌃⌥⇧⌘ \(key)'")
        }
        func toggle() throws {
            guard var id = shortcuts.registration(.toggle) else { throw ToEError("Toggle not registered") }
            for kind in [kEventHotKeyPressed, kEventHotKeyPressed, kEventHotKeyReleased] {
                var event: EventRef?
                guard CreateEvent(nil, OSType(kEventClassKeyboard), UInt32(kind), GetCurrentEventTime(), 0, &event) == noErr,
                      let event else { throw ToEError("Could not create local event") }
                defer { ReleaseEvent(event) }
                guard SetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                    MemoryLayout<EventHotKeyID>.size, &id) == noErr,
                    SendEventToEventTarget(event, GetApplicationEventTarget()) == noErr
                else { throw ToEError("Carbon dispatch failed") }
            }
        }
        let save = "document.querySelector('.toe-actions [type=submit]').click()"
        try await record("selection", "J")
        try await record("capture", "K")
        try await record("toggle", "L")
        try await js(save)
        try await wait(web, "document.querySelector('.toe-actions').innerText.includes('已保存')")
        guard shortcuts.conflicts.isEmpty, let oldToggle = shortcuts.registration(.toggle),
              NSApp.mainMenu?.items.first?.submenu?.item(withTitle: "退出 toe-AI")?.keyEquivalent == "q",
              ["工作台", "问答", "箱子", "记忆", "模型"].allSatisfy({ NSApp.windowsMenu?.item(withTitle: $0)?.keyEquivalent == "" }),
              NSApp.mainMenu?.items.first?.submenu?.item(withTitle: "设置…")?.keyEquivalent == ""
        else { throw ToEError("Unexpected global or menu shortcut") }
        if main.window.isKeyWindow {
            try await js("document.querySelector('[data-shortcut=selection]').click()")
            try await wait(web, "document.querySelector('[data-shortcut=selection]').ariaPressed === 'true'")
            try toggle()
            try await wait(web, "document.querySelector('.toe-shortcuts [role=alert]')?.textContent.includes('开启或关闭识别')")
            try await js("window.toeReceive({recordedShortcut:'Escape'})")
            try await wait(web, "document.querySelector('[data-shortcut=selection]').ariaPressed === 'false'")
            print("PASS native recorder and registered shortcut interception")
        }
        try toggle()
        try await wait(web, "document.querySelector('.toe-shortcuts small[role=status]').innerText.includes('已关闭')")
        guard shortcuts.registration(.selection) == nil, shortcuts.registration(.capture) == nil,
              shortcuts.registration(.toggle)?.id == oldToggle.id else { throw ToEError("Pause kept capture bindings") }
        try toggle()
        try await wait(web, "document.querySelector('.toe-shortcuts small[role=status]').innerText.includes('已开启')")
        guard shortcuts.registration(.selection) != nil, shortcuts.registration(.capture) != nil else {
            throw ToEError("Resume did not restore shortcuts")
        }
        var occupied: EventHotKeyRef?
        let flags = UInt32(controlKey | optionKey | shiftKey | cmdKey)
        guard RegisterEventHotKey(UInt32(kVK_ANSI_P), flags, EventHotKeyID(signature: 1, id: 1),
                                  GetApplicationEventTarget(), 0, &occupied) == noErr, let occupied
        else { throw ToEError("Could not reserve a test shortcut") }
        defer { UnregisterEventHotKey(occupied) }
        try await record("toggle", "P")
        try await js(save)
        try await wait(web, "document.querySelector('.toe-actions').innerText.includes('占用')")
        guard shortcuts.registration(.toggle)?.id == oldToggle.id else { throw ToEError("Lost prior registration") }
        try await record("toggle", "L")
        print("PASS live Carbon registration, unbound menus, repeat suppression, pause, resume and conflict rollback")
    }

    private static func checkSettings(_ main: WebWindow) async throws {
        let web = main.web
        func select(_ title: String) async throws {
            _ = try await web.evaluateJavaScript("""
            Array.from(document.querySelectorAll('.toe-settings-nav button'))
                .find(button => button.textContent === '\(title)').click()
            """)
            try await wait(web, "document.querySelector('.toe-panel h1')?.textContent === '\(title)'")
        }
        let open = "document.querySelector('.toe-header [aria-label=设置]').click()"
        let general = "document.querySelector('.toe-settings-nav [aria-current]')?.textContent === '常规' && !!document.querySelector('#toe-selection')"
        _ = try await web.evaluateJavaScript(open)
        try await wait(web, general)
        try await checkDragAreas(main, translating: false)
        try await snapshot(web, "settings")
        try await checkShortcuts(main)
        let compact = main.window.contentMinSize
        main.window.setContentSize(compact)
        try await wait(web, "window.innerWidth === \(compact.width) && window.innerHeight === \(compact.height)")
        try await wait(web, "[...document.querySelectorAll('.toe-shortcuts,.toe-shortcuts .toe-setting-row')].every(e=>e.scrollWidth<=e.clientWidth+1)")
        try await snapshot(web, "shortcuts-compact")
        try await select("系统权限")
        try await wait(web, "!!document.querySelector('.toe-access')")
        main.window.setContentSize(NSSize(width: 1040, height: 700))
        try await select("关于")
        try await wait(web, """
            document.querySelector('.toe-profile strong')?.textContent === 'toe-AI'
            && document.querySelector('.toe-profile img')?.naturalWidth > 0
            && document.querySelector('.toe-profile img').src === document.querySelector('.toe-brand img').src
            """)
        try await snapshot(web, "settings-about")
        try await select("常规")
        try await wait(web, general)
        try await select("模型设置")
        try await snapshot(web, "settings-models")
        _ = try await web.evaluateJavaScript("document.querySelector('.toe-segment button:last-child').click()")
        try await wait(web, "document.querySelector('.toe-segment button:last-child').ariaPressed === 'true'")
        try await select("常规")
        try await wait(web, "document.querySelector('#toe-selection option[value=auto]').disabled")
        _ = try await web.evaluateJavaScript("document.querySelector('.toe-actions [type=submit]').click()")
        try await wait(web, "!!document.querySelector('.toe-service') && document.querySelector('.toe-actions').innerText.includes('API Key')")
        _ = try await web.evaluateJavaScript("document.querySelector('.toe-segment button:first-child').click()")
        try await wait(web, "!!document.querySelector('.toe-model-line button:enabled')")
        print("PASS settings navigation, default section, cloud key requirement and permission panel")
    }

    // Observe the handoff without moving the pointer or starting a system drag.
    private final class DragProbe: NSWindow {
        var handoffs: [NSEvent] = []
        var manualMoves = 0
        override func performDrag(with event: NSEvent) { handoffs.append(event) }
        override func setFrameOrigin(_ point: NSPoint) { manualMoves += 1 }
    }

    private static func checkDragHandoff() throws {
        let window = DragProbe(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 760),
                               styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        let area = WindowDragArea(frame: window.contentView!.bounds)
        window.contentView!.addSubview(area)
        func event(_ type: NSEvent.EventType, _ y: CGFloat) -> NSEvent {
            NSEvent.mouseEvent(with: type, location: NSPoint(x: 742, y: area.bounds.height - y),
                               modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                               windowNumber: window.windowNumber, context: nil, eventNumber: 1,
                               clickCount: 1, pressure: 1)!
        }
        let down = event(.leftMouseDown, 19)
        let priorMoves = window.manualMoves
        area.mouseDown(with: down)
        // Drag events can still be queued when performDrag returns.
        for y: CGFloat in [22, 41, 65, 33] { area.mouseDragged(with: event(.leftMouseDragged, y)) }
        area.mouseUp(with: event(.leftMouseUp, 33))
        guard window.handoffs.count == 1, window.handoffs.first === down else {
            throw ToEError("Expected one native window drag with the original mouse-down")
        }
        guard window.manualMoves == priorMoves else {
            throw ToEError("Native drag followed by \(window.manualMoves - priorMoves) manual window moves")
        }
        print("PASS one native drag, no manual repositioning on queued events")
    }

    private static func checkDragAreas(_ main: WebWindow, translating: Bool) async throws {
        let web = main.web
        guard let frame = main.window.contentView?.superview else { throw ToEError("Missing window frame") }
        let width = web.bounds.width, height = web.bounds.height
        func hit(_ x: CGFloat, _ y: CGFloat) -> NSView? {
            frame.hitTest(web.convert(NSPoint(x: x, y: y), to: frame.superview))
        }
        // ResizeObserver delivers the navigation width and bottom padding after layout.
        for _ in 0..<40 {
            if hit(width / 2 - 213, 28) is WindowDragArea,
               (hit(width / 2, height - 9) is WindowDragArea) == translating { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let brandRight = try await web.evaluateJavaScript("document.querySelector('.toe-home').getBoundingClientRect().right")
        guard let edge = brandRight as? Double,
              hit(width / 2 - 213, 28) is WindowDragArea,
              hit(120, 28)?.isDescendant(of: web) == true,
              hit(edge - 4, 28)?.isDescendant(of: web) == true,
              hit(edge + 8, 28) is WindowDragArea,
              hit(width / 2 + 213, 19) is WindowDragArea,
              hit(width / 2 + 55, 28)?.isDescendant(of: web) == true,
              hit(width / 2 - 50, 28)?.isDescendant(of: web) == true,
              hit(12, height / 2) is WindowDragArea,
              !(hit(2, height / 2) is WindowDragArea),
              hit(width - 34, 28)?.isDescendant(of: web) == true,
              hit(width - 105, 28)?.isDescendant(of: web) == true,
              hit(100, 150)?.isDescendant(of: web) == true else {
            throw ToEError("Window drag area conflicts with resizing, navigation or content")
        }
        let changingAreas = [hit(width - 165, 28), hit(width / 2, height - 9), hit(width - 12, height / 2)]
        guard changingAreas.allSatisfy({ translating ? $0 is WindowDragArea : $0?.isDescendant(of: web) == true }),
              hit(width / 2 - 70, height - 40)?.isDescendant(of: web) == true,
              hit(width - 70, height - 40)?.isDescendant(of: web) == true else {
            throw ToEError("Drag areas did not follow the current page")
        }
        print("PASS window drag areas and interactive controls on", translating ? "translator" : "settings")
    }

    private static func checkWorkspace(_ main: WebWindow) async throws {
        let web = main.web
        try await checkDragAreas(main, translating: true)
        let cleanLayout = try await web.evaluateJavaScript("""
        (() => {
            const app = document.querySelector('.toe-app')
            const input = app.querySelector('.toe-input').getBoundingClientRect()
            const output = app.querySelector('.toe-output').getBoundingClientRect()
            return !/截图翻译|粘贴|仅发送|划词翻译|设置划词权限/.test(app.innerText)
                && Math.abs(input.right - output.left) < 1 && input.top === output.top
                && app.querySelectorAll('.toe-header nav button').length === 2
                && app.querySelector('.toe-header nav button:last-child').textContent === '设置'
                && !app.querySelector('.toe-status, .toe-provider')
                && Math.abs(input.bottom - app.getBoundingClientRect().bottom) < 1
        })()
        """)
        guard cleanLayout as? Bool == true else { throw ToEError("Unexpected translation layout") }
        let fontSize = "parseFloat(getComputedStyle(document.querySelector('.toe-input textarea')).fontSize)"
        guard let initial = try await web.evaluateJavaScript(fontSize) as? Double else {
            throw ToEError("Cannot read translation font size")
        }
        _ = try await web.evaluateJavaScript("document.querySelector('[aria-label=放大字号]').click()")
        try await wait(web, "\(fontSize) > \(initial)")
        _ = try await web.evaluateJavaScript("document.querySelector('.toe-zoom [title=恢复默认字号]').click()")
        try await wait(web, "\(fontSize) === \(initial)")
        print("PASS split workspace, compact controls and text sizing")
    }

    private static func wait(_ web: WKWebView, _ condition: String, attempts: Int = 80) async throws {
        for _ in 0..<attempts {
            if (try? await web.evaluateJavaScript("Boolean(\(condition))")) as? Bool == true { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        let description = try await web.evaluateJavaScript("JSON.stringify([document.title, typeof window.toeReceive, document.body?.innerText.slice(0, 120), document.readyState, innerWidth, innerHeight, [...document.querySelectorAll('.qa,.qa-page,.qa-prompts,.qa-composer footer')].map(e=>[e.className,e.scrollWidth,e.clientWidth,e.scrollHeight,e.clientHeight])])")
        throw ToEError("Timeout waiting for \(condition)  \(String(describing: description))")
    }
}
