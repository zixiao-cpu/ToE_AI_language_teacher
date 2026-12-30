import AppKit
import WebKit

/// Exercise the released app's own resources in a hidden, nonpersistent web view.
/// No menu, keyboard hooks, keychain, system clipboard, active screen or user files.
@MainActor enum DesktopCheck {
    private struct NoKeys: SecretStore {
        func read(_ account: String) throws -> String? { throw ToEError("不允许访问钥匙串。") }
        func write(_ key: String?, account: String) throws { throw ToEError("不允许修改钥匙串。") }
    }

    /// Registered only on the diagnostic URLSession. All requests terminate here.
    private final class Sample: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}
        override func startLoading() {
            guard let url = request.url, url.absoluteString == "http://127.0.0.1:1234/v1/chat/completions",
                  request.httpMethod == "POST", request.value(forHTTPHeaderField: "Authorization") == nil,
                  let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                      headerFields: ["Content-Type": "text/event-stream"]) else {
                client?.urlProtocol(self, didFailWithError: URLError(.badURL))
                return
            }
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            for token in ["桌面", "检查通过"] {
                let event = "data: {\"choices\":[{\"delta\":{\"content\":\"\(token)\"}}]}\r\n\r\n"
                client?.urlProtocol(self, didLoad: Data(event.utf8))
            }
            client?.urlProtocol(self, didLoad: Data("data: [DONE]\n\n".utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    static func run() async -> Int32 {
        var stage: Int32 = 20
        let suite = "toe-AI-self-check-" + UUID().uuidString
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(suite)
        guard let defaults = UserDefaults(suiteName: suite) else { return stage }
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: folder)
        }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
            let prefs = Preferences(defaults: defaults, secrets: NoKeys(), platform: nil, directory: folder) { service in
                let config = URLSessionConfiguration.ephemeral
                config.protocolClasses = [Sample.self]
                return Translator(service, configuration: config)
            }
            _ = try prefs.save(Settings(baseURL: "http://127.0.0.1:1234/v1", model: "self-test"), apiKey: nil)
            stage = 21
            let main = WebWindow(preferences: prefs, capture: CaptureService())
            let web = main.web
            func wait(_ condition: String) async throws {
                for _ in 0..<300 {
                    if (try? await web.evaluateJavaScript("!!(" + condition + ")") as? Bool) == true { return }
                    try await Task.sleep(for: .milliseconds(50))
                }
                throw ToEError("启动自检超时。")
            }
            try await wait("""
                document.title === 'toe-AI 工作台' && document.querySelector('.toe-brand')?.textContent === 'toe-AI' &&
                document.querySelector('.toe-brand img')?.naturalWidth > 0 &&
                document.querySelectorAll('.toe-tabs button').length === 5 &&
                document.querySelector('.toe-input textarea')?.offsetHeight > 0 &&
                typeof window.toeReceive === 'function' && document.styleSheets.length > 0
                """)
            stage = 22
            _ = try await web.evaluateJavaScript("""
                (() => {
                    const input = document.querySelector('.toe-input textarea')
                    input.value = '甲'.repeat(8000) + '乙'.repeat(493)
                    input.dispatchEvent(new Event('input', {bubbles:true}))
                })()
                """)
            try await wait("document.querySelector('.toe-input .passages select')?.length === 2")
            _ = try await web.evaluateJavaScript("document.querySelector('.toe-input [aria-label=下一段]').click()")
            try await wait("document.querySelector('.toe-input textarea').value === '乙'.repeat(493)")
            stage = 23
            _ = try await web.evaluateJavaScript("document.querySelector('.toe-input .toe-primary:enabled').click()")
            try await wait("document.querySelector('.toe-result')?.textContent === '桌面检查通过' && document.querySelector('.toe-output').ariaBusy === 'false'")
            stage = 24
            guard !main.window.isVisible, !main.window.isKeyWindow, prefs.usage.count == 1 else { return stage }
            print("PASS toe-AI macOS bundled WKWebView, native bridge, paragraphs and offline SSE")
            return 0
        } catch {
            print("toe-AI macOS 自检未通过，阶段 \(stage)")
            return stage
        }
    }
}
