import AppKit
import Carbon
import WebKit

// Non-activating native host with isolated settings and no user permissions.
@MainActor enum OfflineChecks {
    struct NoSecrets: SecretStore {
        func read(_ account: String) throws -> String? { throw ToEError("Unexpected credential read") }
        func write(_ key: String?, account: String) throws {
            guard key == "test-only" else { throw ToEError("Unexpected credential write") }
        }
    }

    static func run() async {
        do {
            try await check()
            exit(0)
        } catch {
            print("FAIL", error, (error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? "")
            exit(1)
        }
    }

    private static func check() async throws {
        // Inspect a synthetic event without registering a hotkey, dispatching
        // keystrokes, requesting permissions, or depending on the active layout.
        let flags: NSEvent.ModifierFlags = [.control, .option, .shift, .command, .capsLock]
        guard let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
            timestamp: 0, windowNumber: 0, context: nil, characters: "ø", charactersIgnoringModifiers: "d",
            isARepeat: false, keyCode: UInt16(kVK_ANSI_D)) else { throw ToEError("Could not create local event") }
        let binding = KeyboardShortcut.recorded(event)
        guard binding == "Control+Alt+Shift+Meta+KeyD",
              let recorded = KeyboardShortcut(.selection, overrides: ["selection": binding]),
              recorded.carbonFlags == UInt32(controlKey | optionKey | shiftKey | cmdKey) else {
            throw ToEError("Incorrect physical key or Carbon modifier flags")
        }
        print("PASS local physical key and Carbon modifier mapping")

        let suite = "ToE-offline-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let prefs = Preferences(defaults: defaults, secrets: NoSecrets())
        let env = ProcessInfo.processInfo.environment
        let live = CommandLine.arguments.contains("--local-workspace")
        guard let origin = env["TOE_TEST_URL"], let model = env["TOE_TEST_MODEL"],
              !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !live || origin == "http://127.0.0.1:1234/v1" else {
            throw ToEError("请明确提供本机 TOE_TEST_URL 和已加载的 TOE_TEST_MODEL。")
        }
        _ = try prefs.save(Settings(baseURL: origin, model: model), apiKey: nil)
        let fixture = LocalFiles.home.appendingPathComponent("Notes")
        let archive = LocalFiles.home.appendingPathComponent("Archive")
        defer { try? FileManager.default.removeItem(at: LocalFiles.home) }
        for folder in [fixture, archive] {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            _ = try await prefs.vault.connect(folder)
        }
        let main = WebWindow(preferences: prefs, capture: CaptureService())
        let web = main.web
        func js(_ code: String) async throws { _ = try await web.evaluateJavaScript(code) }
        func wait(_ condition: String, attempts: Int = 240) async throws {
            for _ in 0..<attempts {
                if let ok = try? await web.evaluateJavaScript("!!(" + condition + ")") as? Bool, ok { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            let notice = try? await web.evaluateJavaScript("document.body.innerText.slice(0,350)")
            throw ToEError("Timeout \(condition) \(String(describing: notice))")
        }
        func click(_ selector: String) async throws {
            try await wait("q('\(selector)')")
            try await js("q('\(selector)').click()")
        }
        func checkExit(dirty: Bool) async throws {
            for _ in 0..<120 where main.window.isDocumentEdited != dirty {
                try await Task.sleep(for: .milliseconds(20))
            }
            var prompted = false
            let cancel = main.terminationReply { prompted = true; return false }
            if !main.window.isVisible && !main.window.isMiniaturized {
                guard main.reopenPage == (dirty ? "vault" : "translate") else {
                    throw ToEError("Hidden window reopened away from the note draft")
                }
            }
            if !dirty {
                let released = try await web.callAsyncJavaScript("""
                    const next = await window.webkit.messageHandlers.toe.postMessage({ action:'configuration', id:9913, payload:{} })
                    return !next.recovery
                    """, arguments: [:], contentWorld: .page)
                guard released as? Bool == true else { throw ToEError("Clean note retained a recovery copy") }
            }
            guard main.window.isDocumentEdited == dirty, prompted == dirty,
                  cancel == (dirty ? .terminateCancel : .terminateNow),
                  main.terminationReply(confirmDiscard: { true }) == .terminateNow else {
                throw ToEError("Vault quit protection mismatch")
            }
        }
        func ready(recovering: Bool = false) async throws {
            let target = recovering ? ".vault:not([hidden]) .vault-editor" : ".toe-translator:not([hidden]) textarea"
            try await wait("!window.reloading && document.querySelector('\(target)')")
            try await js("""
                window.q = selector => document.querySelector(selector)
                window.press = (code, flags = {}, target = window) =>
                    target.dispatchEvent(new KeyboardEvent('keydown',{code, key:code, bubbles:true, cancelable:true, ...flags}))
                window.input = (selector, value) => {
                    const el = q(selector)
                    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
                    el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))
                }
                void 0
                """)
        }
        func checkLocalWorkspace() async throws {
            guard NSApp.activationPolicy() == .prohibited, !main.window.isVisible else {
                throw ToEError("本机实测需要离屏窗口。")
            }
            // With a real local model, interrupt an active request, retry the
            // same text, then verify both the saved note and the history entry.
            let source = "The release was delayed by two weeks.\n\nThe team will use the extra time to test the new version."
            _ = try await web.callAsyncJavaScript("input('.toe-input textarea', text)",
                                                  arguments: ["text": source], contentWorld: .page)
            try await click(".toe-input .toe-primary:enabled")
            try await wait("q('.toe-output').ariaBusy === 'true' || q('.toe-result') || q('.toe-output [role=alert]')")
            try await Task.sleep(for: .seconds(1))
            let stopped = try await web.evaluateJavaScript("""
                (() => {
                    const stop = q('.toe-input .toe-primary')
                    if (stop.textContent !== '停止') return false
                    stop.click()
                    return true
                })()
                """) as? Bool == true
            if stopped {
                try await wait("q('.toe-output').ariaBusy === 'false' && !q('.reply-clock') && !q('.toe-result')")
                guard try await web.evaluateJavaScript("q('.toe-input textarea').value") as? String == source else {
                    throw ToEError("停止时原文丢失。")
                }
                for _ in 0..<100 where prefs.usage.isEmpty { try await Task.sleep(for: .milliseconds(25)) }
                guard prefs.usage.first?.status == "cancelled" else { throw ToEError("本机请求未取消。") }
                print("PASS local request stopped, original paragraphs retained")
                try await click(".toe-input .toe-primary:enabled")
                try await wait("q('.toe-output').ariaBusy === 'true' || q('.toe-result') || q('.toe-output [role=alert]')")
            }
            let start = ContinuousClock.now
            var timed = false
            while try await web.evaluateJavaScript("q('.toe-output').ariaBusy === 'true'") as? Bool == true {
                if start.duration(to: .now) > .seconds(1210) { throw ToEError("本机翻译未在时限内完成。") }
                if !timed, try await web.evaluateJavaScript("!!q('.toe-output .reply-clock')") as? Bool == true {
                    timed = true
                    try await SmokeCheck.snapshot(web, "local-wait")
                }
                try await Task.sleep(for: .milliseconds(250))
            }
            guard let answer = try await web.evaluateJavaScript("q('.toe-result')?.textContent ?? ''") as? String,
                  answer.range(of: #"(两|二|2)\s*个?\s*(周|星期|礼拜)|(14|十四)\s*天"#, options: .regularExpression) != nil,
                  answer.contains("测试"), !answer.contains("<think>") else {
                throw ToEError("请检查两段译文和本机模型服务。")
            }
            try await wait("!q('.reply-clock') && !q('.toe-output [role=alert]')")
            try await SmokeCheck.snapshot(web, "local-translation")
            try await click(".toe-swap")
            try await wait("q('.toe-result')?.textContent.includes('two weeks')")
            try await click("nav [aria-label=本次记录]")
            try await click(".toe-restore")
            try await wait("q('.toe-input textarea').value.includes('two weeks')")
            guard try await web.evaluateJavaScript("q('.toe-result').textContent") as? String == answer else {
                throw ToEError("历史记录未还原完整译文。")
            }
            try await click(".toe-output .save-clip")
            try await wait("q('dialog input')")
            try await js("input('dialog input','发布计划')")
            try await click("dialog .toe-primary:enabled")
            try await wait("!q('dialog')")
            let note = try String(contentsOf: fixture.appendingPathComponent("发布计划.md"), encoding: .utf8)
            guard note.contains(source), note.contains(answer), !main.window.isVisible, !NSApp.isActive else {
                throw ToEError("Markdown 归档失败，或窗口意外激活。")
            }
            guard let final = prefs.usage.first, final.status == "success", final.model == model,
                  prefs.usage.count == (stopped ? 2 : 1) else { throw ToEError("模型记录与操作次数不符。") }
            print("PASS hidden WKWebView, local translation, history and Markdown.", final.elapsed / 1000,
                  "s. Wait label observed:", timed)
        }
        try await ready()
        if live {
            try await checkLocalWorkspace()
            return
        }
        if CommandLine.arguments.contains("--chat-only") {
            try await SmokeCheck.checkQuestions(main)
            return
        }
        guard main.window.title == "toe-AI", AppBrand.menuIcon.isTemplate else {
            throw ToEError("Unexpected window title or menu bar icon")
        }
        try await wait("document.title === 'toe-AI 工作台' && q('.toe-brand').textContent === 'toe-AI' && q('.toe-brand img').naturalWidth > 0")
        try await wait("[...document.querySelectorAll('.toe-tabs button')].map(b=>b.textContent).join(',')==='问答,工作台,记忆,箱子,模型'")
        try await js("input('.toe-input textarea','Draft')")
        try await click(".toe-tabs [title^=问答]")
        try await wait("q('.qa:not([hidden]) .qa-composer textarea') && !/截图取文|添加原文/.test(q('.qa').innerText)")
        try await click(".toe-header [aria-label=设置]")
        try await wait("q('[data-shortcut=toggle]')?.textContent==='⌥⇧ D'")
        try await SmokeCheck.snapshot(web, "shortcuts")
        try await click("[data-shortcut=toggle]")
        try await js("press('KeyD', {altKey:true})")
        try await wait("q('.toe-shortcuts [role=alert]')?.textContent.includes('划词动作')")
        try await js("press('Escape')")
        try await wait("q('[data-shortcut=toggle]').textContent==='⌥⇧ D'")
        try await click("[data-shortcut=capture]")
        try await js("press('Backspace')")
        try await wait("q('[data-shortcut=capture]').textContent==='未设置'")
        try await click(".toe-shortcuts .toe-link")
        try await wait("q('[data-shortcut=capture]').textContent==='⌥ S'")
        try await click("[data-shortcut=run]")
        try await js("press('Enter', {ctrlKey:true, shiftKey:true})")
        try await wait("q('[data-shortcut=run]').textContent==='⌃⇧ ↵' && q('.toe-actions').innerText.includes('未保存')")
        try await click("[data-shortcut=selection]")
        try await js("window.toeReceive({recordedShortcut:'Alt+KeyG'})")
        try await js("input('#toe-selection','shortcut')")
        try await wait("q('#toe-selection').parentElement.textContent.includes('⌥ G')")
        try await wait("[...document.querySelectorAll('[data-shortcut]')].map(b=>b.dataset.shortcut).join(',')==='run,selection,capture,toggle' && !q('.toe-shortcuts details')")
        try await click(".toe-panel input[type=checkbox]")
        try await click(".toe-actions [type=submit]")
        try await wait("q('.toe-actions')?.innerText.includes('设置已保存')")
        guard prefs.get().menuOnly == true, prefs.get().shortcut(.run)?.binding == "Control+Shift+Enter",
              prefs.get().shortcut(.selection)?.binding == "Alt+KeyG" else { throw ToEError("Settings not saved") }
        try await click(".toe-tabs [title=工作台]")
        try await wait("q('.toe-input textarea').value==='Draft'")
        // Model the native panel's asynchronous request without showing a window.
        for accept in [false, true] {
            try await js("""
                window.accepted = null
                void Promise.resolve(window.toeReceive({handoff:true, show:{
                  page:'translate', text:'Panel source', result:'浮窗译文', actionID:'translate'
                }})).then(value => { window.accepted = value })
                """)
            try await wait("q('dialog[open]') && window.accepted === null && q('.toe-input textarea').value==='Draft'")
            if !accept { try await SmokeCheck.snapshot(web, "handoff-confirm") }
            try await click(accept ? "dialog .toe-destructive" : "dialog .toe-outlined")
            try await wait("!q('dialog') && window.accepted === \(accept)")
            try await wait(accept ? "q('.toe-input textarea').value==='Panel source' && q('.toe-result')?.innerText==='浮窗译文'"
                : "q('.toe-input textarea').value==='Draft' && !q('.toe-result')")
        }
        print("PASS panel handoff waits for consent, cancellation preserves unsent text, confirmation adopts result")
        try await js("window.reloading=true")
        web.reload()
        try await ready()
        try await wait("q('.toe-input textarea').value==='' && q('.toe-input kbd').textContent==='⌃⇧ ↵'")
        try await js("""
            for (const code of ['Digit1','Digit2','Digit3','Digit4','Comma']) {
                if (!press(code, {metaKey:true})) throw Error('Removed navigation shortcut intercepted')
            }
            """)
        try await wait("q('.toe-translator:not([hidden])') && !q('.toe-header [aria-keyshortcuts]')")
        try await click(".toe-tabs [title=问答]")
        try await wait("q('.qa:not([hidden]) [aria-label=发送问题]')?.title==='发送问题'")
        prefs.recognitionPaused = true
        main.recognitionChanged()
        try await js("input('.qa-composer textarea','仍能手动提问')")
        try await wait("q('.qa-composer [aria-label=发送问题]:enabled')")
        try await js("""
            if (!press('Enter', {}, q('.qa-composer textarea'))) throw Error('Return should insert a newline')
            """)
        try await wait("!q('.qa-turn,.qa-composer [aria-keyshortcuts]') && q('.qa-composer textarea').value==='仍能手动提问'")
        for action in ["captureForConversion", "readConversionImage"] {
            let blocked = try await web.callAsyncJavaScript("""
                try { await window.webkit.messageHandlers.toe.postMessage({action, id:9999}) }
                catch (error) { return String(error).includes('识别已关闭') }
                return false
                """, arguments: ["action": action], contentWorld: .page)
            guard blocked as? Bool == true else { throw ToEError("Recognition still enabled: " + action) }
        }
        try await click(".toe-tabs [title=工作台]")
        try await click(".action-bar button:nth-child(4)")
        try await wait("q('.toe-input footer .toe-text-button')?.disabled")
        prefs.recognitionPaused = false
        main.recognitionChanged()
        try await wait("q('.toe-input footer .toe-text-button:enabled')")
        print("PASS four shortcut controls, recording, conflict, reset, no navigation or send bindings, pause and capture guards")
        try await click(".action-bar button:nth-child(2)")
        try await wait("q('.action-select')")
        try await js("input('.action-select','email'); input('.toe-input textarea','Send the report.')")
        try await js("""
            const editor = q('.toe-input textarea')
            if (!press('Enter',{metaKey:true},editor) || !press('Enter',{ctrlKey:true,shiftKey:true,isComposing:true},editor))
                throw Error('Old shortcut or IME triggered an action')
            press('Enter',{ctrlKey:true,shiftKey:true},editor)
            """)
        try await wait("q('.toe-result ins') && q('.toe-result del')")
        try await SmokeCheck.snapshot(web, "rewrite")
        main.window.setContentSize(main.window.contentMinSize)
        try await wait("innerWidth===820 && document.querySelectorAll('.toe-editor footer').length === 2")
        try await wait("q('.toe-home').getBoundingClientRect().right < q('.toe-tabs').getBoundingClientRect().left")
        try await wait("[...document.querySelectorAll('.toe-editor footer,.action-bar,.toe-editor-head')].every(e => e.scrollWidth<=e.clientWidth+1)")
        try await SmokeCheck.snapshot(web, "rewrite-compact")
        main.window.setContentSize(NSSize(width: 1040, height: 700))
        try await click(".diff-control button:last-child")
        try await wait("q('.toe-result').textContent==='Send the report.'")
        try await click(".diff-control button:last-child")
        try await wait("q('.toe-result').textContent==='Please send the report.'")
        for confirm in [false, true] {
            try await click(".toe-output .remember")
            try await wait("q('dialog textarea')")
            try await js("input('dialog textarea','以后直接一点')")
            try await click("dialog .toe-primary:enabled")
            try await wait("q('[aria-label=风格偏好]')?.value==='邮件直接说明目的。'")
            guard try prefs.memory.list().isEmpty else { throw ToEError("Wrote memory without confirmation") }
            if confirm {
                try await js("input('[aria-label=风格偏好]','邮件开头直接说明目的。')")
                try await click("dialog .toe-primary")
            } else { try await click("dialog .toe-outlined") }
            try await wait("!q('dialog')")
        }
        guard try prefs.memory.list().first?.scope == .email else { throw ToEError("Lost email scope") }
        try await click(".toe-input .toe-primary")
        try await wait("q('.toe-result ins') && q('.toe-result del')")
        try await click(".action-bar button:nth-child(3)")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("q('.toe-result')?.textContent==='第一点'")
        try await wait("!q('.action-bar').textContent.includes('随时问答') && q('.action-bar button:nth-child(4)').textContent==='公式与表格'")
        try await click(".action-bar button:nth-child(4)")
        try await js("input('[aria-label=转换格式]', 'text');input('.toe-input textarea', 'Line\\none')")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("q('.conversion-source')?.value==='Line one'")
        try await click("[aria-label=清空原文]")
        try await js("input('[aria-label=转换格式]', 'auto')")
        try await click(".toe-input footer .toe-text-button")
        try await wait("q('.conversion-image')?.naturalWidth>0 && !q('.toe-input .toe-primary').disabled", attempts: 600)
        try await click(".toe-input .toe-primary:enabled")
        try await wait("q('.conversion-source')?.value==='B \\\\times L \\\\times D = B \\\\times L \\\\times h \\\\times d'")
        try await SmokeCheck.snapshot(web, "formula")
        try await js("input('.conversion-source', 'D = h \\\\cdot d')")
        try await click(".toe-output footer .toe-copy")
        try await wait("q('.toe-output footer .toe-copy').innerText.includes('已复制')")
        guard main.clipboard.string(forType: .string) == "D = h \\cdot d" else { throw ToEError("LaTeX copy failed") }
        try await click(".toe-output header .toe-copy")
        try await wait("q('.toe-output header .toe-copy').innerText.includes('已复制')")
        guard main.clipboard.string(forType: .string) == "$$\nD = h \\cdot d\n$$" else { throw ToEError("Markdown copy failed") }
        try await js("window.png = q('.conversion-image').src.split(',')[1]; void 0")
        try await click("[aria-label=转换来源] button:last-child")
        try await wait("!q('.conversion-image') && q('.conversion-source').value==='D = h \\\\cdot d'")
        try await click("[aria-label=清空原文]")
        try await js("""
            (() => {
                const bytes = Uint8Array.from(atob(window.png), c => c.charCodeAt(0))
                const paste = new Event('paste',{bubbles:true,cancelable:true})
                const file = new File([bytes], 'math.png', {type:'image/png'})
                Object.defineProperty(paste, 'clipboardData', {value:{files:[file]}})
                q('.toe-input textarea').dispatchEvent(paste)
            })()
            """)
        try await wait("q('.conversion-image')?.naturalWidth>0 && q('.conversion-image').src.endsWith(window.png)")
        try await click("[aria-label=清空原文]")
        try await js("input('[aria-label=转换格式]', 'table');input('.toe-input textarea','季度 营收 备注\\nQ1 1200\\nQ2 1500 新增')")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("document.querySelectorAll('.conversion-grid input').length===9")
        try await js("input('.conversion-grid tr:nth-child(2) td:nth-child(2) input', '1250')")
        try await click(".toe-output footer .toe-copy")
        try await wait("q('.toe-output footer .toe-copy').innerText.includes('已复制')")
        guard main.clipboard.string(forType: .string) == "季度\t营收\t备注\nQ1\t1250\t\nQ2\t1500\t新增" else {
            throw ToEError("Edited table copy lost cells")
        }
        try await SmokeCheck.snapshot(web, "table")
        // A translation preference must not invalidate the active conversion.
        let revenue = ".conversion-grid tr:nth-child(2) td:nth-child(2) input"
        for target in ["en", "zh"] {
            try await click(".toe-header [aria-label=设置]")
            try await wait("q('#toe-target')")
            try await js("input('#toe-target','\(target)')")
            try await click(".toe-actions [type=submit]")
            try await wait("q('.toe-actions')?.innerText.includes('设置已保存')")
            guard prefs.get().target.rawValue == target else { throw ToEError("Target was not saved") }
            try await click(".toe-tabs [title=工作台]")
            try await wait("q('.toe-translator:not([hidden])') && q('\(revenue)')?.value==='1250'")
        }
        try await click("nav [aria-label=本次记录]")
        try await wait("q('.toe-restore')?.textContent.includes('1250')")
        try await click(".toe-record:nth-of-type(2) .toe-restore")
        try await wait("q('.conversion-source')?.value==='D = h \\\\cdot d' && !q('.conversion-image')")
        try await click("nav [aria-label=本次记录]")
        try await click(".toe-restore")
        try await wait("q('\(revenue)')?.value==='1250'")
        try await js("input('\(revenue)','1251')")
        try await click("nav [aria-label=本次记录]")
        try await wait("q('.toe-restore')?.textContent.includes('1251')")
        try await click(".toe-restore")
        try await wait("q('\(revenue)')?.value==='1251'")
        try await click(".toe-output footer .toe-copy")
        try await wait("q('.toe-output footer .toe-copy').innerText.includes('已复制')")
        guard main.clipboard.string(forType: .string) == "季度\t营收\t备注\nQ1\t1251\t\nQ2\t1500\t新增" else {
            throw ToEError("Restored table copy lost the edit or the empty cell")
        }
        try await click(".toe-output .save-clip")
        try await wait("q('dialog input')")
        try await js("input('dialog input','Edited table')")
        try await click("dialog .toe-primary:enabled")
        try await wait("!q('dialog')")
        let tableNote = fixture.appendingPathComponent("Edited table.md")
        let savedTable = try String(contentsOf: tableNote, encoding: .utf8)
        guard savedTable.contains("| Q1 | 1251 |  |"), !savedTable.contains("base64") else { throw ToEError("Wrong table in vault") }
        try FileManager.default.removeItem(at: tableNote)
        print("PASS target preference isolation, distinct revised formula/table history, re-edit, clipboard and Markdown note")
        try await js("input('.toe-input textarea','列一\\t列二\\n1\\t2')")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("document.querySelectorAll('.conversion-grid input').length===4")
        // A rerun on the identical input must not deduplicate away a manual correction.
        try await js("input('\(revenue)','3')")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("q('\(revenue)')?.value==='2'")
        try await click("nav [aria-label=本次记录]")
        try await wait("q('.toe-restore span span')?.textContent.endsWith('1\\t2') && q('.toe-record:nth-of-type(2) .toe-restore')?.textContent.includes('| 1 | 3 |')")
        try await click(".toe-record:nth-of-type(2) .toe-restore")
        try await wait("q('\(revenue)')?.value==='3' && q('.toe-input textarea').value.endsWith('1\\t2')")
        print("PASS local image request, editable LaTeX, Markdown, editable table, TSV clipboard and model-free table paste")
        try await click("[aria-label=清空原文]")
        try await js(#"input('[aria-label=转换格式]', 'auto');input('.toe-input textarea','\\frac{a}{b}')"#)
        try await click(".toe-input .toe-primary:enabled")
        try await wait(#"q('.conversion-source')?.value==='\\frac{a}{b}'"#)
        try await js(#"input('.toe-input textarea','## Results\n\nThe estimator is \\frac{a}{b}.\n\nAccuracy improved by 10%.')"#)
        try await click(".toe-input .toe-primary:enabled")
        try await wait(#"q('.conversion-source')?.value==='## Results\n\nThe estimator is $\\frac{a}{b}$.\n\nAccuracy improved by 10%.'"#)
        try await click(".toe-output footer .toe-copy")
        try await wait("q('.toe-output footer .toe-copy').innerText.includes('已复制')")
        guard main.clipboard.string(forType: .string) == "## Results\n\nThe estimator is $\\frac{a}{b}$.\n\nAccuracy improved by 10%."
        else { throw ToEError("Mixed prose was copied as a single display formula") }
        print("PASS automatic format converts standalone LaTeX locally and sends mixed English prose for Markdown conversion")
        try await click(".toe-header [aria-label=设置]")
        try await click(".toe-settings-nav [data-section=actions]")
        try await wait("q('.toe-panel h1')?.textContent==='微动作' && !q('.toe-actions')")
        try await SmokeCheck.snapshot(web, "settings-actions")
        try await click("[aria-label=编辑润色改写]")
        try await wait("q('dialog [aria-label=适用范围]')?.value==='writing'")
        try await wait("document.querySelectorAll('.action-memory input:checked').length===3")
        try await click(".action-memory [value=personality]")
        try await wait("document.querySelectorAll('.action-memory input:checked').length===2")
        try await SmokeCheck.snapshot(web, "action-editor")
        main.window.setContentSize(main.window.contentMinSize)
        try await wait("innerWidth===820 && q('dialog').scrollWidth<=q('dialog').clientWidth+1 && q('dialog').scrollHeight<=q('dialog').clientHeight+1")
        try await SmokeCheck.snapshot(web, "action-editor-compact")
        main.window.setContentSize(NSSize(width: 1040, height: 700))
        try await click(".action-memory [value=shortTerm]")
        try await click(".action-memory [value=longTerm]")
        try await wait("!q('.action-memory input:checked') && !q('dialog [aria-label=适用范围]')")
        try await click("dialog .toe-outlined")
        try await wait("!q('dialog')")
        guard try prefs.catalog.find("rewrite", at: .workbench).memoryKinds.count == 3 else { throw ToEError("Cancel changed memory kinds") }
        try await click(".toe-settings-nav [data-section=general]")
        try await js("input('#toe-target','en')")
        try await js("window.toeReceive({show:{page:'actions'}})")
        try await wait("q('.toe-settings-nav [aria-current]').textContent==='微动作'")
        try await click(".manager .toe-page-heading .toe-primary")
        try await wait("q('dialog input')")
        try await wait("document.querySelectorAll('.action-memory input').length===3 && !q('.action-memory input:checked')")
        try await click(".action-memory [value=longTerm]")
        try await click(".action-memory [value=shortTerm]")
        try await js("input('dialog [aria-label=适用范围]','email')")
        try await js("input('dialog input','标题');input('dialog textarea','仅输出一个标题')")
        try await click("dialog .toe-primary:enabled")
        try await wait("q('[aria-label=上移标题]')")
        try await click("[aria-label=上移标题]")
        try await wait("q('.manager-row:nth-last-child(2) [aria-label=启用标题]:enabled')")
        try await click("[aria-label=启用标题]")
        try await wait("q('[aria-label=启用标题]').ariaChecked==='false'")
        try await click("[aria-label=启用标题]:enabled")
        try await wait("q('[aria-label=启用标题]').ariaChecked==='true'")
        try await click(".toe-settings-nav [data-section=general]")
        try await wait("q('#toe-target')?.value==='en'")
        guard prefs.get().target == .zh else { throw ToEError("Action controls submitted the pending settings draft") }
        try await js("window.reloading=true")
        web.reload()
        try await ready()
        try await wait("q('.action-bar button:nth-child(4)').textContent==='标题'")
        try await click(".action-bar button:nth-child(4)")
        try await js("input('.toe-input textarea','会议计划')")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("q('.toe-result')?.textContent==='工作安排'")
        try await click(".save-clip")
        try await wait("q('dialog input')?.value==='会议计划'")
        try await js("input('dialog input','Title'); input('dialog label:last-of-type input','work, testing')")
        try await click("dialog .toe-primary:enabled")
        try await wait("!q('dialog')")
        try await click(".toe-tabs [title^=箱子]")
        try await wait("q('.vault-index .vault-list button')")
        try await click(".vault aside .vault-list button[aria-current=true]:enabled")
        try await wait("q('.vault-index .vault-list button') && !q('.vault-reader header')")
        print("PASS re-entering the current folder preserves its unfiltered file list")
        try await click(".vault-index .vault-list button")
        try await wait("q('.md-body')?.innerText.includes('工作安排')")
        try await click(".vault-reader footer button")
        try await wait("q('.vault-editor')?.value.includes('个人备注')")
        try await js("input('.vault-editor', q('.vault-editor').value + 'Safe **note** <img src=x>')")
        try await checkExit(dirty: true)
        try await click(".toe-tabs [title=工作台]")
        try await click(".toe-tabs [title=箱子]")
        try await wait("document.activeElement === q('.vault-editor')")
        try await js("press('KeyS',{metaKey:true, repeat:true},q('.vault-editor'))")
        try await checkExit(dirty: true)
        try await js("press('KeyS',{metaKey:true},q('.vault-editor'))")
        try await wait("q('.vault-editor')?.value.includes('Safe **note**') && q('.vault-reader [aria-label=删除文件]:enabled')")
        try await checkExit(dirty: false)
        try await js("input('.vault-editor', q('.vault-editor').value + '\\n')")
        try await click(".vault-reader > footer .toe-primary")
        try await wait("q('.md-body strong')?.textContent==='note' && !q('.md-body img')")
        try await checkExit(dirty: false)
        // Large notes stay plain text, with the draft protected until discard is confirmed.
        try await click(".vault-reader header button:first-of-type")
        try await wait("q('.vault-editor')")
        try await js("input('.vault-editor', '**large**\\r\\n'.repeat(3001))")
        try await click(".vault-reader header button:first-of-type")
        try await wait("q('.md-body')?.textContent.startsWith('**large**') && !q('.md-body strong') && q('[aria-label=删除文件]').disabled")
        try await checkExit(dirty: true)
        try await click(".vault-reader footer button:first-child")
        try await click("dialog .toe-primary:enabled")
        try await wait("!q('dialog') && q('.md-body strong')?.textContent==='note'")
        try await checkExit(dirty: false)
        print("PASS quit guard follows unsaved changes through editing, preview, save and discard")
        print("PASS large Markdown fallback, unsaved edit guard and confirmed discard")
        try await js("input('.vault-index input','unmatched')")
        try await wait("!q('.vault-index .vault-list button')")
        try await js("input('.vault-index input','safe')")
        try await wait("q('.vault-index .vault-list button')")
        try await SmokeCheck.snapshot(web, "vault")
        try await click(".vault-reader header button:nth-child(3)")
        try await wait("q('dialog select')")
        try await js("input('dialog select',q('dialog select').options[1].value);input('dialog input','Moved')")
        try await click("dialog .toe-primary:enabled")
        try await wait("q('.vault-reader header strong')?.textContent==='Moved.md'")
        // Even with a cloud profile active, vault questions must use the local profile.
        _ = try prefs.save(Settings(provider: .cloud, baseURL: "https://preview.invalid", model: "example"), apiKey: "test-only")
        try await js("window.reloading=true")
        web.reload()
        try await ready()
        try await click(".toe-tabs [title^=箱子]")
        try await click(".vault aside .vault-list button:nth-child(2)")
        try await click(".vault-index .vault-list button")
        try await wait("q('.vault-reader header strong')?.textContent==='Moved.md'")
        try await click(".vault-reader footer button:last-child")
        try await wait("q('.qa:not([hidden]) textarea.qa-source')?.value.includes('Safe **note**')")
        try await js("input('.qa-composer textarea','笔记的内容是什么？')")
        try await click("[aria-label=发送问题]:enabled")
        // WebKit versions differ on layout line breaks around Markdown paragraphs.
        // Compare the complete reply only after streaming has finished.
        let finishedAnswer = "q('.qa-log[aria-busy=false] .qa-answer')?.textContent"
        try await wait("\(finishedAnswer)==='本机笔记回答'")
        try await click(".qa-new")
        try await wait("!q('.qa-source') && q('.qa-meta button').innerText.includes('云端')")
        try await click(".qa-threads button")
        try await wait("\(finishedAnswer)==='本机笔记回答' && q('.qa-meta button').innerText.includes('本地')")
        try await click(".toe-tabs [title^=箱子]")
        try await click("[aria-label=删除文件]")
        try await click("dialog .toe-destructive")
        try await wait("!q('.vault-reader header') && !q('.vault-index .vault-list button')")
        print("PASS save from workbench, safe Markdown, notes, search, rename, move, local Q&A handoff and deletion")
        // A second editor can rename, remove, or replace a note outside the app.
        let originalNote = archive.appendingPathComponent("Original.md")
        let renamedNote = archive.appendingPathComponent("Renamed.md")
        let duplicate = archive.appendingPathComponent("Renamed 副本.md")
        let savedDraft = archive.appendingPathComponent("Recovered.md")
        try Data("Original".utf8).write(to: originalNote)
        try await click("[aria-label=刷新文件列表]")
        try await click(".vault-index [title=\"Original.md\"]:enabled")
        try await click(".vault-reader header button:first-of-type")
        try await wait("q('.vault-editor')?.value==='Original'")
        func noteRecoveryChecks() async throws {
            try await js("input('.vault-editor','本次未保存的笔记')")
            try await wait("q('.note-draft')?.textContent.includes('本次运行')")
            try await checkExit(dirty: true)
            try await js("window.reloading=true")
            web.reload()
            try await ready(recovering: true)
            try await wait("q('.vault-editor').value==='本次未保存的笔记' && q('.note-draft')?.textContent.includes('已恢复')")
            try await js("input('.vault-editor','正文'.repeat(40000)+'第一版')")
            try await js("input('.vault-editor','正文'.repeat(40000)+'第二版')")
            try await js("input('.vault-editor','正文'.repeat(40000)+'最后一版')")
            try await click(".toe-tabs [title=工作台]")
            try await wait("q('.note-draft')?.textContent.includes('本次运行')")
            try await js("window.reloading=true")
            web.reload()
            try await ready(recovering: true)
            try await wait("q('.vault-editor').value==='正文'.repeat(40000)+'最后一版'")
            guard try String(contentsOf: originalNote, encoding: .utf8) == "Original" else {
                throw ToEError("A draft was written to disk without clicking Save")
            }
            try await js("input('.vault-editor','正文'.repeat(40000)+'取消前')")
            try await js("input('.vault-editor','正文'.repeat(40000)+'不应恢复')")
            try await js("input('.vault-editor','Original')")
            try await Task.sleep(for: .milliseconds(320))
            try await checkExit(dirty: false)
            try await wait("!q('.note-draft') && q('.vault-reader [aria-label=删除文件]:enabled')")
            print("PASS in-memory note recovery after reload, latest large draft, unchanged disk and undo invalidation")
        }
        try await noteRecoveryChecks()
        try await js("input('.vault-editor','Unsaved')")
        try FileManager.default.moveItem(at: originalNote, to: renamedNote)
        try await click(".vault-reader footer .toe-primary:enabled")
        try await wait("q('.vault-reader [role=alert]') && q('.vault-editor:enabled')?.value==='Unsaved'")
        try await click(".vault-reader footer button:first-child")
        try await click("dialog .toe-outlined")
        try await wait("!q('dialog') && q('.vault-editor').value==='Unsaved'")
        try await click(".vault-reader footer button:first-child")
        try await click("dialog .toe-primary:enabled")
        try await wait("!q('dialog,.vault-editor') && q('.vault aside .vault-list button:enabled')")
        try await click(".vault-index [title=\"Renamed.md\"]:enabled")
        try await click(".vault-reader header button:first-of-type")
        try await wait("q('.vault-editor')?.value==='Original'")
        try await js("input('.vault-editor','---\\ntitle: 记录\\n---\\n\\n## 已校对\\n')")
        try FileManager.default.removeItem(at: renamedNote)
        try Data("Existing".utf8).write(to: duplicate)
        try await click(".vault-reader footer .toe-primary:enabled")
        try await wait("q('.vault-reader [role=alert]') && q('.vault-editor:enabled')?.value.includes('已校对')")
        try await click(".vault-reader footer button:nth-child(2)")
        try await wait("q('dialog input')?.value==='Renamed 副本.md'")
        try await click("dialog .toe-primary:enabled")
        try await wait("q('dialog [role=alert]') && q('dialog input:enabled')")
        try await js("input('dialog input','Recovered')")
        try await click("dialog .toe-primary:enabled")
        try await wait("!q('dialog') && q('.vault-reader header strong')?.innerText==='Recovered.md'")
        guard try String(contentsOf: duplicate, encoding: .utf8) == "Existing",
              try String(contentsOf: savedDraft, encoding: .utf8) == "---\ntitle: 记录\n---\n\n## 已校对\n",
              !FileManager.default.fileExists(atPath: renamedNote.path) else { throw ToEError("Draft copy changed a note") }
        try await click(".vault-reader header button:first-of-type")
        try await wait("q('.vault-editor')")
        try await js("input('.vault-editor','Draft 2')")
        try Data("External edit".utf8).write(to: savedDraft, options: .atomic)
        try await click(".vault-reader footer .toe-primary:enabled")
        try await wait("q('.vault-reader [role=alert]') && q('.vault-editor:enabled')?.value==='Draft 2'")
        try await click(".vault-reader footer button:first-child")
        try await click("dialog .toe-primary:enabled")
        try await wait("!q('dialog') && q('.vault-reader .md-body')?.innerText.includes('External edit')")
        print("PASS external rename, cancelled/confirmed discard, unlock, deleted note, exact Markdown copy, collision and external replacement")
        func longNoteChecks() async throws {
            let longNote = String(repeating: "甲", count: 8000) + String(repeating: "乙", count: 493)
            try Data(longNote.utf8).write(to: archive.appendingPathComponent("Long.md"))
            try await click("[aria-label=刷新文件列表]")
            try await click(".vault-index [title=\"Long.md\"]:enabled")
            try await wait("q('.vault-reader header strong')?.textContent==='Long.md'")
            try await click(".vault-reader footer button:last-child")
            try await wait("q('.qa .passages select')?.length === 2 && q('.qa-source').value === '甲'.repeat(8000)")
            try await wait("q('.qa-meta button')?.textContent.includes('本地') && q('.qa-prompts button:enabled')")
            try await js("input('.qa-composer textarea','首段提问')")
            try await click(".qa [aria-label=下一段]:enabled")
            try await wait("q('.qa-composer textarea').value==='' && q('.qa .passages option').textContent.includes('草稿')")
            try await click(".qa [aria-label=上一段]:enabled")
            try await wait("q('.qa-composer textarea').value==='首段提问'")
            try await SmokeCheck.snapshot(web, "qa-long-note")
            try await js("press('Enter',{metaKey:true, isComposing:true},q('.qa-composer textarea'))")
            try await wait("q('.qa .qa-submit:enabled') && !q('.qa-log')")
            try await click(".qa .qa-submit:enabled")
            try await wait("\(finishedAnswer)==='首段回答'")
            try await click(".qa [aria-label=下一段]:enabled")
            try await wait("q('.qa-source')?.value==='乙'.repeat(493) && !q('.qa-answer')")
            try await js("input('.qa-composer textarea','尾段提问')")
            try await click(".qa .qa-submit:enabled")
            try await wait("\(finishedAnswer)==='尾段回答'")
            try await click(".qa [aria-label=上一段]:enabled")
            try await wait("\(finishedAnswer)==='首段回答' && !q('.qa-log').textContent.includes('尾段')")
            try await click(".qa .passages .toe-text-button")
            try await wait("q('dialog .passage-full:read-only')?.value.length===8493")
            try await click("dialog .toe-outlined")
            print("PASS 8,493-character Markdown note, local-only requests and independent retained conversations per passage")
        }
        try await longNoteChecks()
        try await js("window.toeReceive({show:{page:'memory'}})")
        try await wait("q('.toe-tabs [aria-pressed=true]').textContent==='记忆' && q('.memory-kinds [aria-label=个性记忆] span')?.textContent==='1'")
        try await click(".memory-page .toe-link")
        try await click("[aria-label=编辑标题]")
        try await wait("q('.action-memory [value=shortTerm]:checked') && q('.action-memory [value=longTerm]:checked') && !q('.action-memory [value=personality]:checked') && q('dialog [aria-label=适用范围]').value==='email'")
        try await click("dialog .toe-outlined")
        try await click("[aria-label=删除标题]")
        try await click("dialog .toe-destructive")
        try await wait("!q('[aria-label=删除标题]')")
        try await click(".toe-back")
        try await wait("q('.memory-empty')?.textContent.includes('退出 toe-AI') && q('.memory-page header p').textContent.includes('润色改写')")
        try await SmokeCheck.snapshot(web, "memory-empty")
        try await click(".memory-page .toe-primary")
        try await wait("q('dialog [aria-label=记忆类型]')?.value==='shortTerm'")
        try await SmokeCheck.snapshot(web, "memory-editor")
        try await js("input('dialog textarea','这封邮件写给新同事。')")
        try await click("dialog .toe-primary:enabled")
        try await wait("q('.manager-row strong')?.textContent==='这封邮件写给新同事。'")
        try await click(".memory-kinds [aria-label=长期记忆]")
        try await click(".memory-page .toe-primary")
        try await wait("q('dialog [aria-label=记忆类型]')?.value==='longTerm'")
        try await js("input('dialog textarea','团队例会在周三。')")
        try await click("dialog .toe-primary:enabled")
        try await wait("q('.manager-row strong')?.textContent==='团队例会在周三。'")
        try await click(".memory-kinds [aria-label=个性记忆]")
        try await wait("q('.manager-row strong')?.textContent==='邮件开头直接说明目的。'")
        try await click(".manager .toe-page-heading .toe-primary")
        try await wait("q('dialog textarea')")
        try await js("input('dialog textarea','不要用套话')")
        try await click("dialog .toe-primary:enabled")
        try await wait("q('.manager-row strong')?.textContent==='不要用套话'")
        try await click("[aria-label^=编辑记忆]")
        try await wait("q('dialog textarea')")
        try await js("input('dialog textarea','停用偏好不可发送')")
        try await click("dialog .toe-primary")
        try await wait("q('.manager-row strong')?.textContent==='停用偏好不可发送'")
        try await click("[aria-label^=启用记忆]")
        try await wait("q('[aria-label^=启用记忆]').ariaChecked==='false'")
        try await js("input('[aria-label=搜索记忆]','邮件')")
        try await wait("document.querySelectorAll('.manager-row').length===1 && q('.manager-row strong').textContent==='邮件开头直接说明目的。'")
        try await js("input('[aria-label=搜索记忆]','')")
        try await wait("document.querySelectorAll('.manager-row').length===2")
        try await SmokeCheck.snapshot(web, "memories")
        main.window.setContentSize(main.window.contentMinSize)
        try await wait("innerWidth===820 && [...document.querySelectorAll('.memory-toolbar,.memory-page,.manager-row')].every(el=>el.scrollWidth<=el.clientWidth+1)")
        try await SmokeCheck.snapshot(web, "memories-compact")
        main.window.setContentSize(NSSize(width: 1040, height: 700))
        try await click(".toe-tabs [title=工作台]")
        try await click(".action-bar button:nth-child(2)")
        try await wait("q('.action-select')")
        try await js("input('.action-select','email'); input('.toe-input textarea','PRIVATE SAMPLE')")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("q('.qa-preview')?.textContent.includes('邮件开头直接说明目的。') && q('.qa-preview').textContent.includes('PRIVATE SAMPLE') && !q('.qa-preview').textContent.includes('停用偏好')")
        try await wait("q('.qa-preview').textContent.includes('【短期记忆】这封邮件写给新同事。') && q('.qa-preview').textContent.includes('【长期记忆】团队例会在周三。')")
        try await SmokeCheck.snapshot(web, "memory-preview")
        try await click("dialog .toe-outlined")
        try await wait("!q('dialog') && !q('.toe-output [role=alert]') && q('.toe-output').ariaBusy==='false'")
        try await click(".toe-tabs [title=记忆]")
        try await click(".memory-page .toe-link")
        try await click("[aria-label=编辑润色改写]")
        try await click(".action-memory [value=personality]")
        try await click("dialog .toe-primary")
        try await wait("!q('dialog') && q('.manager').textContent.includes('短期记忆、长期记忆')")
        try await click("[aria-label=编辑润色改写]")
        try await wait("document.querySelectorAll('.action-memory input:checked').length===2 && !q('.action-memory [value=personality]').checked")
        try await click("dialog .toe-link")
        try await wait("document.querySelectorAll('.action-memory input:checked').length===3")
        try await click("dialog .toe-outlined")
        try await click(".toe-back")
        try await wait("q('.memory-page header p')?.textContent.includes('还没有微动作使用个性记忆')")
        try await click(".toe-tabs [title=工作台]")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("q('.qa-preview')?.textContent.includes('这封邮件写给新同事。') && q('.qa-preview').textContent.includes('团队例会在周三。') && !q('.qa-preview').textContent.includes('邮件开头直接说明目的。')")
        try await click("dialog .toe-outlined")
        try await wait("!q('dialog') && q('.toe-output').ariaBusy==='false'")
        print("PASS per-action memory multi-select, cancel, reset, persistence, memory page and filtered cloud preview")
        try await click(".action-bar button:nth-child(4)")
        try await click(".toe-input footer .toe-text-button")
        try await wait("q('.toe-input textarea').value.includes('D') && !q('.conversion-image') && q('.toe-input .toe-primary:enabled')")
        try await click(".toe-input .toe-primary:enabled")
        try await wait("q('.qa-preview')?.textContent.includes('忠实转写') && !q('.qa-preview').textContent.includes('base64')")
        try await click("dialog .toe-outlined")
        try await wait("!q('dialog')")
        print("PASS cloud conversion preview contains only recognized text")
        try await click(".toe-tabs [title=记忆]")
        try await click("[aria-label^=删除记忆]")
        try await click("dialog .toe-destructive")
        try await wait("document.querySelectorAll('.manager-row').length===1")
        try await click(".memory-kinds [aria-label=短期记忆]")
        try await click("[aria-label^=编辑记忆]")
        try await js("input('dialog [aria-label=记忆类型]','longTerm')")
        try await click("dialog .toe-primary:enabled")
        try await wait("q('.memory-kinds [aria-pressed=true]').ariaLabel==='长期记忆' && document.querySelectorAll('.manager-row').length===2")
        try await click("[aria-label^=编辑记忆]")
        try await js("input('dialog [aria-label=记忆类型]','shortTerm')")
        try await wait("q('dialog .toe-danger')?.textContent.includes('退出 toe-AI')")
        try await click("dialog .toe-outlined")
        try await wait("!q('dialog') && q('.memory-kinds [aria-label=短期记忆] span').textContent==='0'")
        print("PASS micro-action settings isolation, session, personality and long-term memories, search and moves")
        print("PASS local extraction, cancel without write, confirmation, management, cloud memory preview and cancel")
        print("PASS tone, rewrite, reversible diff, OCR, summary, custom action lifecycle and persistence")
        print("PASS workbench startup, session reset, local thread isolation and menu-only preference")

        func cloudPassageChecks() async throws {
            // The active profile is still the fake cloud service. Never confirm
            // these dialogs: changing memory or leaving the page must invalidate them.
            try await click(".toe-tabs [title=工作台]")
            try await click(".action-bar button:first-child")
            try await js("window.longNote = '甲'.repeat(8000) + '乙'.repeat(493); input('.toe-input textarea', longNote)")
            try await wait("q('.toe-input .passages select')?.length===2 && q('.toe-input textarea').value==='甲'.repeat(8000)")
            try await click(".toe-input [aria-label=下一段]:enabled")
            try await wait("q('.toe-input textarea').value==='乙'.repeat(493)")
            try await click(".toe-input .toe-primary:enabled")
            try await wait("q('.qa-preview')?.textContent.includes('乙'.repeat(493)) && !q('.qa-preview').textContent.includes('甲')")
            try await js("window.dispatchEvent(new Event('memorychange'))")
            try await wait("!q('dialog') && q('.toe-output').ariaBusy==='false' && q('.toe-input textarea').value==='乙'.repeat(493)")
            try await click(".toe-input .toe-primary:enabled")
            try await wait("q('dialog .qa-preview')")
            try await js("window.toeReceive({show:{page:'ask'}})")
            try await wait("!q('dialog') && q('.toe-output').ariaBusy==='false' && q('.qa:not([hidden])')")
            try await click(".toe-tabs [title=工作台]")
            try await click(".toe-input .passages .toe-text-button")
            try await wait("q('.passage-full')?.value===longNote")
            try await SmokeCheck.snapshot(web, "passage-picker")
            try await js("input('.passage-offsets label:first-child input','1')")
            try await wait("q('dialog [role=alert]') && q('dialog .toe-primary:disabled')")
            try await js("input('.passage-offsets label:first-child input','7999'); input('.passage-offsets label:last-child input','8002')")
            try await click("dialog .toe-primary:enabled")
            try await wait("q('.toe-input textarea').value==='甲甲乙乙'")
            try await click(".toe-input .toe-primary:enabled")
            try await wait("q('.qa-preview')?.textContent.includes('甲甲乙乙') && !q('.qa-preview').textContent.includes('乙乙乙')")
            try await click("dialog .toe-outlined")
            try await click("[aria-label=清空原文]")
            try await wait("q('dialog[aria-label=\"清空全文？\"]')")
            try await click("dialog .toe-outlined")
            try await wait("q('.toe-input textarea').value==='甲甲乙乙'")
            print("PASS cloud previews contain only the selected range and close safely on memory or destination changes")
        }
        try await cloudPassageChecks()

        func longTranslationChecks() async throws {
            try await prefs.connect(ChannelDraft(name: "离线双模型", provider: .local, baseURL: origin,
                apiFormat: .chat, manual: ["offline-fixture", "next-fixture"], discover: false, platform: false))
            try await js("window.reloading=true")
            web.reload()
            try await ready()
            try await js("input('.toe-input textarea','甲'.repeat(8000)+'乙'.repeat(493))")
            try await click(".toe-input [aria-label=下一段]:enabled")
            try await click(".toe-input .toe-primary:enabled")
            try await wait("q('.toe-result')?.textContent==='译文第二段' && q('.toe-output').ariaBusy==='false'")
            try await click(".toe-input [aria-label=上一段]:enabled")
            try await wait("!q('.toe-result') && q('.toe-input textarea').value==='甲'.repeat(8000)")
            try await click(".toe-input [aria-label=下一段]:enabled")
            try await wait("q('.toe-result')?.textContent==='译文第二段' && q('.toe-input textarea').value==='乙'.repeat(493)")
            print("PASS workbench translates a single segment and restores its result without resending")
        }
        try await longTranslationChecks()

        func backgroundChecks() async throws {
            try await click(".toe-tabs [title=问答]")
            try await js("input('.qa-composer textarea','后台测试')")
            try await click(".qa-submit:enabled")
            try await wait("q('.qa-answer')?.innerText.includes('开始回复')")
            try await click(".qa-new")
            try await click(".qa-meta button")
            try await click(".model-pick-item[title^=next-fixture]:enabled")
            try await wait("!q('dialog') && q('.qa-meta button').innerText.includes('next-fixture') && q('.qa-threads .toe-spinner')")
            _ = try await URLSession.shared.data(from: URL(string: origin + "/models")!)
            try await wait("!q('.qa-threads .toe-spinner')")
            try await click(".qa-threads [title=后台测试]")
            try await wait("\(finishedAnswer)==='开始回复，后台完成'")
            try await wait("q('.qa .previous-model')?.textContent.includes('offline-fixture')")
            try await click(".toe-tabs [title=工作台]")
            try await wait("q('.toe-output .previous-model')?.textContent.includes('offline-fixture') && q('.toe-result')?.textContent==='译文第二段'")
            try await click(".toe-tabs [title=问答]")
            try await click(".qa-new")
            try await click(".qa-meta button")
            try await click(".model-pick-item[title^=offline-fixture]:enabled")
            try await wait("!q('dialog') && q('.qa-meta button').innerText.includes('offline-fixture')")
            try await js("input('.qa-composer textarea','停止测试')")
            try await click(".qa-submit:enabled")
            try await wait("q('.qa-answer')?.innerText.includes('保留半句')")
            try await click(".qa [aria-label=停止回答]")
            try await wait("q('.qa-stopped')?.innerText.includes('保留半句') && q('.qa-composer textarea').value==='停止测试'")
            try await click(".qa-meta button")
            try await click(".model-pick-item[title^=next-fixture]:enabled")
            try await wait("!q('dialog') && q('.qa-interrupted')?.textContent.includes('next-fixture')")
            try await click(".qa-meta button")
            try await click(".model-pick-item[title^=offline-fixture]:enabled")
            try await wait("!q('dialog') && q('.qa-meta button').innerText.includes('offline-fixture')")
            try await click(".qa-interrupted button")
            try await wait("\(finishedAnswer)==='重试成功' && !q('.qa-interrupted')")
            print("PASS model switch preserves an in-flight background response and explicit stop preserves partial text and retry")
        }
        try await backgroundChecks()
        func passageHistoryChecks() async throws {
            try await click(".toe-tabs [title=工作台]")
            try await click(".toe-input [aria-label=上一段]:enabled")
            try await js("input('[aria-label=译文语言]', q('[aria-label=译文语言]').value==='zh' ? 'en' : 'zh')")
            try await click(".toe-input [aria-label=下一段]:enabled")
            try await wait("!q('.toe-result') && q('.toe-input textarea').value==='乙'.repeat(493)")
            try await click(".action-bar button:nth-child(2)")
            try await click(".toe-input .toe-primary:enabled")
            try await wait("q('.toe-result ins')?.textContent.includes('新结论') && q('.toe-output').ariaBusy==='false'")
            try await click(".toe-input [aria-label=上一段]:enabled")
            try await wait("!q('.toe-result')")
            try await click(".toe-input [aria-label=下一段]:enabled")
            try await wait("q('.toe-result ins')?.textContent.includes('新结论')")
            try await SmokeCheck.snapshot(web, "rewrite-long")
            try await click(".toe-input .passages .toe-text-button")
            try await js("input('.passage-full','甲'.repeat(8000)+'修改')")
            try await click("dialog .toe-primary:enabled")
            try await click(".toe-input [aria-label=下一段]:enabled")
            try await wait("!q('.toe-result') && q('.toe-input textarea').value==='修改'")
            for accept in [false, true] {
                try await click("nav [aria-label=本次记录]")
                try await wait("q('.toe-restore strong')?.textContent==='乙'.repeat(493)")
                try await click(".toe-restore")
                try await click(accept ? "dialog .toe-destructive" : "dialog .toe-outlined")
                try await wait(accept
                    ? "!q('dialog') && q('.toe-input textarea').value==='乙'.repeat(493) && q('.toe-result ins')?.textContent.includes('新结论')"
                    : "!q('dialog') && q('.toe-input textarea').value==='修改' && !q('.toe-result')")
            }
            try await wait("q('.toe-input .passages select')?.value==='1'")
            try await click(".toe-input [aria-label=上一段]:enabled")
            try await wait("q('.toe-input textarea').value==='甲'.repeat(8000) && !q('.toe-result')")
            try await click(".toe-input [aria-label=下一段]:enabled")
            try await wait("q('.toe-result ins')?.textContent.includes('新结论')")
            try await click(".toe-input .passages .toe-text-button")
            try await js("input('.passage-full','未应用的修改')")
            try await click("dialog .toe-outlined")
            try await click("dialog[aria-label=\"放弃全文修改？\"] .toe-outlined")
            try await wait("q('.passage-full')?.value==='未应用的修改'")
            try await click("dialog .toe-outlined")
            try await click("dialog[aria-label=\"放弃全文修改？\"] .toe-destructive")
            try await wait("!q('dialog') && q('.toe-input textarea').value==='乙'.repeat(493)")
            try await js("""
                void window.toeReceive({handoff:true, show:{page:'translate', text:'甲'.repeat(8000)+'乙'.repeat(493),
                  passage:{start:8000,end:8493}, result:'浮窗译文第二段', actionID:'translate'}})
                """)
            try await click("dialog .toe-destructive")
            try await wait("q('.toe-input .passages select')?.value==='1' && q('.toe-result')?.textContent==='浮窗译文第二段'")
            try await click(".toe-input [aria-label=上一段]:enabled")
            try await wait("q('.toe-input textarea').value==='甲'.repeat(8000) && !q('.toe-result')")
            print("PASS language and source invalidate older results, per-passage rewrite, guarded history and full panel handoff")
        }
        try await passageHistoryChecks()
        try await panelChecks(prefs)
    }

    private static func panelChecks(_ prefs: Preferences) async throws {
        let note = String(repeating: "甲", count: 8000) + String(repeating: "乙", count: 493)
        var setting = Settings(provider: .cloud, baseURL: "https://preview.invalid", model: "first-preview")
        _ = try prefs.save(setting, apiKey: "test-only")
        for page in ["translate", "ask"] {
            let panel = WebWindow(preferences: prefs, capture: CaptureService(), trigger: .selection,
                panel: ["title": page, "page": page, "actionID": page, "text": note, "trigger": "selection"])
            defer { panel.window.close() }
            panel.window.setContentSize(panel.window.contentMinSize)
            let web = panel.web
            func js(_ source: String) async throws { _ = try await web.evaluateJavaScript(source) }
            func wait(_ condition: String) async throws {
                for _ in 0..<240 {
                    if let ok = try? await web.evaluateJavaScript("!!(" + condition + ")") as? Bool, ok { return }
                    try await Task.sleep(for: .milliseconds(25))
                }
                throw ToEError("Panel timeout \(page) \(condition)")
            }
            try await wait("document.querySelector('.passages select')?.length===2 && innerWidth===360")
            try await js("window.q=selector=>document.querySelector(selector);void 0")
            try await wait("!q('dialog') && q('textarea').value==='甲'.repeat(8000) && q('textarea').clientHeight >= 44")
            try await js("q('[aria-label=下一段]').click()")
            try await wait("q('textarea').value==='乙'.repeat(493)")
            try await SmokeCheck.snapshot(web, page + "-panel-long")
            guard !panel.window.isVisible else { throw ToEError("Offline panel became visible") }
            if page == "ask" { continue }
            try await js("q('.toe-output .toe-primary').click()")
            try await wait("q('dialog')?.textContent.includes('first-preview') && !q('.qa-preview').textContent.includes('甲')")
            setting.model = "next-preview"
            _ = try prefs.save(setting, apiKey: "test-only")
            panel.refresh(.settings)
            try await wait("!q('dialog') && q('.toe-output').ariaBusy==='false' && q('textarea').value==='乙'.repeat(493)")
            try await js("q('.toe-output .toe-primary').click()")
            try await wait("q('dialog')?.textContent.includes('next-preview')")
            panel.refresh(.memory)
            try await wait("!q('dialog') && q('.toe-output').ariaBusy==='false'")

            // A client retaining the original payload cannot reuse an outdated
            // confirmation even if the visible settings and messages match.
            _ = try await web.callAsyncJavaScript("""
                const host = window.webkit.messageHandlers.toe
                const {settings} = await host.postMessage({id:9900, action:'configuration'})
                const payload = {...settings, input:{id:'translate', target:'zh', text:'test'}}
                const confirmation = await host.postMessage({id:9901, action:'previewAction', payload})
                window.stale = { ...payload, confirmation }
                """, arguments: [:], contentWorld: .page)
            panel.refresh(.settings)
            let denied = try await web.callAsyncJavaScript("""
                try { await window.webkit.messageHandlers.toe.postMessage({id:9902, action:'runAction', payload:window.stale}) }
                catch (error) { return String(error).includes('预览已失效') }
                return false
                """, arguments: [:], contentWorld: .page)
            guard denied as? Bool == true else { throw ToEError("Accepted expired preview") }
        }
        print("PASS offscreen long-source panels and invalidation on model, memory and native configuration changes")
    }
}
