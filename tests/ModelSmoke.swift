import AppKit
import WebKit

@MainActor enum ModelSmoke {
    final class Keys: SecretStore {
        var values: [String: String] = [:]
        func read(_ account: String) -> String? { values[account] }
        func write(_ key: String?, account: String) { values[account] = key }
    }

    static func run() async {
        do { try await exercise(); exit(0) }
        catch {
            print("FAIL", error, (error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? "")
            exit(1)
        }
    }

    private static func exercise() async throws {
        let suite = "snug-models-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let keys = Keys()
        let env = ProcessInfo.processInfo.environment
        let platform = "https://relay.invalid/v1"
        // Only in this test, send the approved platform request to the
        // ephemeral loopback gateway. No DNS overrides or TLS exceptions.
        let prefs = Preferences(defaults: defaults, secrets: keys, platform: platform) { service in
            guard service.settings.baseURL == platform else { return Translator(service) }
            let local = Settings(baseURL: env["TOE_TEST_RELAY_URL"]!, model: service.settings.model)
            return Translator(Service(settings: local, key: service.key))
        }
        let main = WebWindow(preferences: prefs, capture: CaptureService())
        main.window.setContentSize(NSSize(width: 1040, height: 700))
        let web = main.web
        let origin = ProcessInfo.processInfo.environment["TOE_TEST_URL"]!
        func js(_ code: String) async throws { _ = try await web.evaluateJavaScript(code) }
        func wait(_ condition: String) async throws {
            for _ in 0..<190 {
                if let ok = try? await web.evaluateJavaScript("!!(" + condition + ")") as? Bool, ok { return }
                try await Task.sleep(for: .milliseconds(35))
            }
            let text = try? await web.evaluateJavaScript("document.body.innerText.slice(0,480)")
            throw ToEError("Timeout \(condition) \(String(describing: text))")
        }
        func click(_ selector: String) async throws {
            try await wait("q('\(selector)') && !q('\(selector)').disabled")
            try await js("q('\(selector)').click()")
        }
        func layout() async throws {
            try await wait("q('.toe-home').getBoundingClientRect().right < q('.toe-tabs').getBoundingClientRect().left && q('.toe-tabs').getBoundingClientRect().right < q('.toe-header nav').getBoundingClientRect().left")
            try await wait("[...document.querySelectorAll('.model-scroll,.model-hub,.model-row,.model-tool-row,.model-usage-line,.model-picker')].every(n=>n.scrollWidth<=n.clientWidth+2)")
        }
        try await wait("document.querySelector('.action-provider')")
        try await js("""
            window.q = s => document.querySelector(s)
            window.input = (s,v) => {
                const n = q(s)
                n.value = v
                n.dispatchEvent(new Event('input',{bubbles:true}))
            }
            window.paste = (text) => {
                const e = new Event('paste', { bubbles:true, cancelable:true })
                Object.defineProperty(e, 'clipboardData', { value:{ getData: () => text } })
                q('#channel-url').dispatchEvent(e)
            }
            void 0
            """)
        try await click(".toe-tabs [title=模型]")
        try await wait("q('.model-row') && q('.model-snug')")
        try await layout()
        try await SmokeCheck.snapshot(web, "models-initial")
        try await click(".model-heading .toe-primary")
        try await wait("q('.model-form')")
        try await SmokeCheck.snapshot(web, "models-add")
        try await js("paste('sk-pasted-first')")
        try await wait("q('#channel-key').value==='sk-pasted-first' && !q('#channel-url').value")
        try await js("input('#channel-url','a')")
        try await wait("q('#channel-url').value==='a'")
        try await js("input('#channel-url','api.example.com');q('#channel-url').blur()")
        try await wait("q('#channel-key').value==='sk-pasted-first'")
        try await js("input('#channel-url','')")
        try await wait("!q('#channel-key').value")
        try await js("paste('ccswitch://v1/import?resource=provider&app=claude&endpoint=https%3A%2F%2Fapi.anthropic.com&apiKey=sk-test%2Bpaste')")
        try await wait("q('#channel-key').value==='sk-test+paste' && q('.model-advanced').innerText.includes('Anthropic')")
        try await click("dialog footer .toe-outlined")
        try await click(".model-heading .toe-primary")
        try await wait("q('.model-form') && !q('#channel-key').value")
        try await js("paste('接口地址：\(origin)/chat/completions\\n密钥：test-only')")
        try await wait("q('#channel-key').type==='password' && q('#channel-key').value==='test-only'")
        try await click(".model-advanced")
        try await js("input('.model-form-row input','我的本地服务')")
        try await click("dialog footer .toe-primary")
        try await wait("!q('dialog') && q('.model-heading h1')?.textContent === '我的本地服务'")
        guard prefs.get().model == "qwen3:8b", prefs.get().provider == .local else { throw ToEError("Discovery selected wrong model") }
        try await click(".model-actions button:first-child")
        try await wait("q('.model-toast')?.innerText.includes('2 个模型')")
        try await click(".model-row:nth-child(3) .toe-icon[aria-pressed]")
        try await wait("q('.model-row .toe-icon[aria-pressed=true]')")
        try await click(".model-list-heading button")
        try await wait("document.querySelectorAll('.model-row').length===1 && q('.model-row').textContent.includes('gemma-3-27b')")
        try await click(".model-row .toe-outlined")
        try await wait("q('.model-row strong')")
        try await click(".model-actions button:nth-child(2)")
        try await wait("q('#channel-key').value==='' && q('#channel-key').placeholder.includes('钥匙串')")
        try await js("input('#channel-key','draft-secret');input('#channel-url','https://other.invalid')")
        try await wait("!q('#channel-key').value && !q('#channel-key').placeholder.includes('钥匙串')")
        try await click("dialog footer .toe-outlined")
        try await click(".toe-tabs [title=工作台]")
        try await wait("q('.action-provider').textContent.includes('gemma-3-27b')")
        try await click(".action-provider")
        try await wait("q('.model-pick-item[aria-pressed=true]')")
        try await SmokeCheck.snapshot(web, "models-picker-workbench")
        try await click(".model-picker footer button:first-child")
        try await wait("q('#channel-url')")
        try await js("paste('平台地址：https://chat.example.com/v1\\nAPI Key：sk-smoke-demo\\n模型：deepseek-chat')")
        try await wait("q('.model-form textarea')?.value==='deepseek-chat' && q('#channel-key').value==='sk-smoke-demo'")
        try await js("input('.model-form-row input','测试渠道');input('.model-form textarea','deepseek-chat,claude-demo,gemini-demo')")
        try await click(".model-check input")
        try await click("dialog footer .toe-primary")
        try await wait("!q('dialog') && q('.model-heading h1')?.textContent === '测试渠道'")
        guard prefs.get().provider == .cloud && keys.values.count == 2 else { throw ToEError("Expected 2 independent credentials") }
        try await click("[data-tab=service]")
        try await wait("document.querySelectorAll('.model-row').length===7")
        try await SmokeCheck.snapshot(web, "models-services")
        try await click("[data-tab=tools]")
        try await wait("q('.model-tool-row') && !q('.model-tool-host p').textContent.includes('正在检测')")
        try await SmokeCheck.snapshot(web, "models-tools")
        try await layout()
        if ModelTools.installed != nil {
            _ = try ModelTools.receiver()
            try await click("[aria-label=\"配置 Codex\"]")
            try await wait("q('dialog')?.textContent.includes('CC Switch') && !q('dialog')?.textContent.includes('sk-smoke-demo')")
            try await click("dialog footer .toe-outlined")
            print("PASS verified installed CC Switch signature and stopped before transfer")
        }
        main.window.setContentSize(main.window.contentMinSize)
        try await wait("innerWidth===820 && innerHeight===560")
        try await layout()
        try await click("[data-tab=service]")
        try await wait("q('.model-row')")
        try await layout()
        try await SmokeCheck.snapshot(web, "models-compact")
        try await click(".toe-tabs [title=问答]")
        try await wait("q('.qa-meta button').textContent.includes('deepseek-chat')")
        try await js("input('.qa-composer textarea','测试本地模型')")
        try await click(".qa-submit")
        try await wait("q('dialog')?.textContent.includes('https://chat.example.com/v1') && q('dialog')?.textContent.includes('测试本地模型')")
        try await click("dialog footer .toe-outlined")
        try await click(".qa-meta button")
        try await wait("q('.model-pick-item')")
        try await layout()
        try await SmokeCheck.snapshot(web, "models-picker-chat")
        try await js("input('.model-picker input','gemma')")
        try await wait("document.querySelectorAll('.model-pick-item').length===1")
        try await click(".model-pick-item")
        try await wait("!q('dialog') && q('.qa-meta').textContent.includes('gemma-3-27b')")
        try await click(".qa-submit")
        try await wait("q('.qa-answer')?.innerText.includes('本机成功')")
        try await click(".toe-tabs [title=模型]")
        try await click("[data-tab=usage]")
        try await wait("q('.model-usage')?.innerText.includes('gemma-3-27b') && !q('.model-usage')?.innerText.includes('测试本地模型')")
        try await layout()
        try await SmokeCheck.snapshot(web, "models-usage")
        try await click(".model-usage .toe-outlined")
        try await click("dialog footer .toe-primary")
        try await wait("q('.model-usage .model-empty')")
        try await click(".model-side-list button:last-child")
        try await click(".model-actions button:last-child")
        try await click("dialog footer .toe-primary")
        try await wait("!q('dialog') && document.querySelectorAll('.model-side-list button').length===2")
        guard keys.values.count == 1 && prefs.usage.isEmpty && prefs.get().model == "gemma-3-27b"
        else { throw ToEError("Unexpected state after removal") }
        print("PASS native smart paste, discovery and refresh, filtering and favorite, both pickers, cloud cancellation, local request, usage and deletion")
        let issued = env["TOE_TEST_RELAY_KEY"]!
        try await click(".model-snug button")
        try await wait("q('#channel-url').readOnly && q('#channel-url').value==='\(platform)'")
        try await wait("document.activeElement===q('#channel-key')")
        try await js("input('#channel-key','sk-invalid-user-key')")
        try await click("dialog footer .toe-primary")
        try await wait("q('.model-form [role=alert]') && !q('.model-quota')")
        guard keys.values.count == 1 && prefs.get().model == "gemma-3-27b"
        else { throw ToEError("Failed discovery must keep the previous configuration") }
        try await js("input('#channel-key','\(issued)')")
        try await js("q('#channel-key').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))")
        try await wait("q('.model-quota') && q('.model-row').innerText.includes('demo-model')")
        try await click(".model-quota button")
        try await wait("q('.model-quota b')?.textContent==='5'")
        try await click(".toe-tabs [title=问答]")
        try await click(".qa-new")
        try await wait("q('.qa-meta button').textContent.includes('云端 · demo-model') && !q('.qa-log')")
        try await js("input('.qa-composer textarea','测试中转模型')")
        try await click(".qa-submit")
        try await wait("q('dialog')?.textContent.includes('\(platform)') && q('dialog')?.textContent.includes('测试中转模型')")
        try await click("dialog footer .toe-primary")
        try await wait("q('.qa-answer')?.innerText.includes('中转成功')")
        try await click(".toe-tabs [title=模型]")
        try await click(".model-side-list button:last-child")
        try await click(".model-quota button")
        try await wait("q('.model-quota b')?.textContent==='4'")
        try await layout()
        try await SmokeCheck.snapshot(web, "models-relay")
        let persisted = String(decoding: defaults.data(forKey: "services.v1")!, as: UTF8.self)
        guard !persisted.contains(issued), !persisted.contains("测试中转模型"), prefs.get().provider == .cloud
        else { throw ToEError("Unexpected data in model profile") }
        print("PASS desktop + gateway + upstream integration, prefilled address, confirmation, stream and 5 → 4 calls")
    }
}
