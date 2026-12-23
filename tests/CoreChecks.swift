import Foundation

private func check(_ value: Bool, file: StaticString = #file, line: UInt = #line) {
    precondition(value, "Check failed", file: file, line: line)
}
private func rejects(_ operation: () throws -> Void) {
    do { try operation(); preconditionFailure("Expected rejection") } catch {}
}
private final class MemorySecrets: SecretStore {
    var keys = [String: String]()
    var locked = false
    func read(_ account: String) -> String? { keys[account] }
    func write(_ key: String?, account: String) throws {
        if locked { throw ToEError("Locked") }
        keys[account] = key
    }
}

@main struct CoreChecks {
    @MainActor static func main() async throws {
        var local = Settings()
        for base in ["http://127.0.0.1:1234", "http://localhost:1234/v1/", "http://[::1]:1234/v1/chat/completions"] {
            local.baseURL = base
            try check(local.endpoint().path == "/v1/chat/completions")
            try check(local.endpoint("models").path == "/v1/models")
        }
        for invalid in ["http://example.org", "https://example.com/v1", "http://localhost.example.org",
                        "http://localhost@elsewhere", "http://127.0.0.1:9000/v1?api_key=example",
                        "file:///dev/null", "http://localhost/#secret", "http://user@localhost"] {
            local.baseURL = invalid
            rejects { try local.validate() }
        }
        var cloud = Settings.cloud
        cloud.baseURL = "http://example.com"
        rejects { try cloud.validate() }
        cloud.baseURL = "https://provider.example/openai/v1"
        try check(cloud.endpoint().path == "/openai/v1/chat/completions")
        cloud.selectionMode = .auto
        rejects { try cloud.validate() }
        local = Settings(model: "demo:cloud")
        rejects { try local.validate() }
        print("PASS endpoint validation and local/cloud isolation")

        let suite = "com.zixiaocpu.toe.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let keys = MemorySecrets()
        let prefs = Preferences(defaults: defaults, secrets: keys)
        try check(prefs.service().key == "")
        let saved = try prefs.save(.cloud, apiKey: "synthetic-test-key")
        try check(saved.hasKey && prefs.service().key == "synthetic-test-key")
        check(!String(decoding: defaults.data(forKey: "services.v1")!, as: UTF8.self).contains("synthetic-test-key"))
        var changed = saved
        changed.baseURL = "https://another.example/v1"
        rejects { _ = try prefs.service(changed) }
        keys.locked = true
        rejects { _ = try prefs.save(changed, apiKey: "another-test-value") }
        check(prefs.get() == saved)
        keys.locked = false
        _ = try prefs.save(Settings(), apiKey: nil)
        try check(prefs.service().key.isEmpty && prefs.get(.cloud).hasKey)
        _ = try prefs.save(Settings(), apiKey: "local-test-value")
        _ = try prefs.save(Settings(), apiKey: "")
        try check(prefs.service().key.isEmpty)
        print("PASS settings persistence, endpoint-bound keys and failed saves")

        func parse(_ source: String, streaming: Bool = true) throws -> String {
            var parser = TranslationStream(streaming: streaming)
            for byte in source.utf8 {
                _ = try parser.push(byte)
                if parser.done { break }
            }
            return try parser.finish()
        }
        let value = #"{"choices":[{"delta":{"content":"译文"}}]}"#
        let event = "data: \(value)\r\n\r\n"
        try check(parse(": ping\r\n\r\n" + event + "data: [DONE]") == "译文")
        try check(parse("data: {\"choices\":\ndata: [{\"delta\":{\"content\":\"A\"},\"finish_reason\":\"stop\"}]}\n\n") == "A")
        try check(parse(#"{"choices":[{"message":{"content":"<think>ignored</think>您好"}}]}"#, streaming: false) == "您好")
        try check(parse(#"{"choices":[{"text":"完成","finish_reason":"stop"}]}"#, streaming: false) == "完成")
        rejects { _ = try parse(event) }
        rejects { _ = try parse("data: [DONE]\n\n") }
        rejects { _ = try parse("data: broken\n\n") }
        rejects { _ = try parse(#"{"choices":[{"message":{"content":"x"},"finish_reason":"length"}]}"#, streaming: false) }
        let screen = CGRect(x: -1600, y: -120, width: 1600, height: 900)
        let size = CGSize(width: 390, height: 260)
        let origin = ScreenGeometry.popupOrigin(anchor: CGRect(x: -4, y: 0, width: 0, height: 0), size: size, visibleFrame: screen)
        check(screen.contains(CGRect(origin: origin, size: size)))
        print("PASS partial and complete responses, CRLF, errors and negative display origin")

        guard let url = ProcessInfo.processInfo.environment["TOE_TEST_URL"] else { return }
        func client(_ model: String = "") -> Translator {
            Translator(Service(settings: Settings(baseURL: url, model: model), key: "local-fixture"))
        }
        let streamed = try await client().translate("Test", source: "auto", target: .zh)
        check(streamed == "测试")
        let result = try await client("plain").translate("你好", source: "zh", target: .en)
        check(result == "Hello")
        let muse = "muse-glimmer-1.5-30b-mlx"
        let sample = "Test <|start|><image><video>"
        check(Translator.completionForTemplateError(provider: .cloud, model: muse, instruction: "", text: sample) == nil)
        for id in [muse, muse + "-json"] {
            let recovered = try await client(id).translate(sample, source: "auto", target: .zh)
            check(recovered == "测试")
        }
        for (model, expected) in [("other", "对话模板"), (muse + "-partial", "对话模板"),
                                  (muse + "-fail", "对话模板"), (muse + "-context", "上下文长度")] {
            do {
                _ = try await client(model).translate(sample, source: "auto", target: .zh)
                preconditionFailure("Provider error accepted")
            } catch {
                check(error.localizedDescription.contains(expected))
                check(!error.localizedDescription.contains("PRIVATE_DETAIL"))
            }
        }
        print("PASS SSE and JSON model errors, restricted one-time retry and safe messages")
        for (model, expected) in [("reject", "401"), ("busy", "429"), ("redirect", "307"),
                                  ("truncated", "断开"), ("invalid", "不兼容")] {
            do {
                _ = try await client(model).translate("Test", source: "en", target: .zh)
                preconditionFailure("Provider error accepted")
            } catch { check(error.localizedDescription.contains(expected)) }
        }
        let task = Task { try await client("slow").translate("Test", source: "en", target: .zh) }
        try await Task.sleep(for: .milliseconds(150))
        task.cancel()
        do { _ = try await task.value; preconditionFailure("Cancellation ignored") }
        catch is CancellationError {}
        print("PASS loopback discovery, streaming, HTTP/JSON failures, redirect rejection and cancellation")
    }
}
