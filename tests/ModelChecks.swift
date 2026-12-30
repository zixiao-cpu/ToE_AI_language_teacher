import Foundation

private final class ChannelSecrets: SecretStore {
    var keys: [String: String] = [:]
    var locked = false
    func read(_ account: String) -> String? { keys[account] }
    func write(_ key: String?, account: String) throws {
        guard !locked else { throw ToEError("locked") }
        keys[account] = key
    }
}

// Only the isolated URLSession below uses these responses. No network or OS keys.
private final class ProtocolFixture: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let host = url.host!
        let gemini = host == "google.invalid"
        let claude = host == "claude.invalid"
        let responses = host == "responses.invalid"
        let header = gemini ? "x-goog-api-key" : claude ? "x-api-key" : "Authorization"
        precondition(request.value(forHTTPHeaderField: header) == (gemini || claude ? "unit-secret" : "Bearer unit-secret"))
        precondition(!url.absoluteString.contains("unit-secret"))
        if claude { precondition(request.value(forHTTPHeaderField: "anthropic-version") == "2023-06-01") }
        func reply(_ text: String, stream: Bool = false) {
            let headers = ["Content-Type": stream ? "text/event-stream" : "application/json"]
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                headerFields: headers)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(text.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        if request.httpMethod == "GET" {
            if url.path == "/v1/usage" { return reply(#"{"quota":100,"used":3,"remaining":97,"rpm":20}"#) }
            precondition(url.path == (gemini ? "/v1beta/models" : "/v1/models"))
            if gemini && url.query == nil {
                return reply(#"{"models":[{"name":"models/skip","supportedGenerationMethods":["embedContent"]},{"name":"models/talk","supportedGenerationMethods":["generateContent"]}],"nextPageToken":"cursor"}"#)
            }
            if claude && url.query == nil {
                return reply(#"{"data":[{"id":"talk"}],"has_more":true,"last_id":"talk"}"#)
            }
            if gemini { precondition(url.query == "pageToken=cursor") }
            if claude { precondition(url.query == "after_id=talk") }
            return reply(#"{"data":[{"id":"talk"},{"id":"unit-secret"},{"id":"text-embedding"},{"id":"more"},{"id":"talk"}],"has_more":true,"last_id":"unit-secret"}"#)
        }
        if host == "echo.invalid" {
            return reply(#"data: {"choices":[{"delta":{"content":"safe unit-"}}]}"# + "\n\n" +
                #"data: {"choices":[{"delta":{"content":"\u0073ecret"}}]}"# + "\n\ndata: [DONE]\n\n", stream: true)
        }
        var data = request.httpBody ?? Data()
        if let input = request.httpBodyStream {
            input.open()
            defer { input.close() }
            var buffer = [UInt8](repeating: 0, count: 8192)
            while input.hasBytesAvailable {
                let n = input.read(&buffer, maxLength: buffer.count)
                if n <= 0 { break }
                data.append(contentsOf: buffer.prefix(n))
            }
        }
        let body = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
        let events: [String]
        if gemini {
            precondition(url.path == "/v1beta/models/talk:streamGenerateContent" && url.query == "alt=sse")
            precondition(body["systemInstruction"] != nil && (body["contents"] as! [[String: Any]])[1]["role"] as? String == "model")
            events = [#"{"candidates":[{"content":{"parts":[{"text":"secret","thought":true},{"text":"你"}]}}]}"#,
                      #"{"candidates":[{"content":{"parts":[{"text":"好"}]},"finishReason":"STOP"}]}"#]
        } else if claude {
            precondition(url.path == "/v1/messages" && body["system"] as? String == "helpful")
            precondition((body["messages"] as! [[String: Any]]).count == 3 && body["max_tokens"] != nil)
            events = [#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"secret"}}"#,
                      #"{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}"#,
                      #"{"type":"message_delta","delta":{"stop_reason":"end_turn"}}"#, #"{"type":"message_stop"}"#]
        } else if responses {
            precondition(url.path == "/v1/responses" && body["store"] as? Bool == false)
            precondition((body["input"] as! [[String: Any]]).count == 4)
            events = [#"{"type":"response.created"}"#, #"{"type":"response.output_text.delta","delta":"你好"}"#,
                      #"{"type":"response.completed","response":{"status":"completed"}}"#]
        } else {
            precondition(url.path == "/v1/chat/completions" && body["messages"] != nil)
            events = [#"{"choices":[{"delta":{"content":"你好"}}]}"#, "[DONE]"]
        }
        reply(events.map { "data: " + $0 + "\n\n" }.joined(), stream: true)
    }
}

@MainActor
func checkModels() async throws {
    func expect(_ value: Bool, line: UInt = #line) { precondition(value, "model check", line: line) }
    func reject(_ fn: () throws -> Void) {
        do { try fn(); preconditionFailure("Expected failure") } catch {}
    }
    let shared = URLSessionConfiguration.ephemeral
    shared.timeoutIntervalForResource = 72
    let local = Translator(Service(settings: Settings(), key: ""), configuration: shared)
    let streaming = local.sessionConfiguration(generating: true)
    expect(streaming.timeoutIntervalForRequest == 90 && streaming.timeoutIntervalForResource == 600)
    expect(local.sessionConfiguration(generating: false).timeoutIntervalForResource == 180)
    expect(shared.timeoutIntervalForResource == 72)
    let cases: [(APIFormat, String)] = [(.chat,"chat"), (.responses,"responses"), (.anthropic,"claude"), (.gemini,"google")]
    for (format, host) in cases {
        let input = Settings(provider: .cloud, baseURL: "https://\(host).invalid", model: "talk", apiFormat: format)
        func translator() -> Translator {
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [ProtocolFixture.self]
            return Translator(Service(settings: input, key: "unit-secret"), configuration: config)
        }
        expect(translator().sessionConfiguration(generating: true).timeoutIntervalForResource == 180)
        try await expect(translator().availableModels() == ["talk", "more"])
        if format == .chat { try await expect(translator().allowance().remaining == 97) }
        let messages: [ChatMessage] = [("system", "helpful"), ("user","one"), ("assistant","hi"), ("user","two")]
        var partial = ""
        let result = try await translator().complete(messages) { partial = $0 }
        expect(!partial.isEmpty && result == "你好")
    }
    func parse(_ format: APIFormat, _ text: String, stream: Bool = false) throws -> String {
        var parser = TranslationStream(streaming: stream, format: format)
        for byte in text.utf8 { _ = try parser.push(byte) }
        return try parser.finish()
    }
    try expect(parse(.anthropic, #"{"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn"}"#) == "ok")
    try expect(parse(.gemini, #"{"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}"#) == "ok")
    try expect(parse(.responses, #"{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}"#) == "ok")
    reject { _ = try parse(.responses, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"x\"}\n\n", stream: true) }
    reject { _ = try parse(.anthropic, #"{"content":[{"type":"text","text":"no"}],"stop_reason":"max_tokens"}"#) }
    reject { _ = try parse(.gemini, #"{"candidates":[{"content":{"parts":[{"text":"no"}]},"finishReason":"SAFETY"}]}"#) }
    print("PASS four isolated provider protocols, headers, pagination, structured and streamed replies, failure boundaries")

    let replyConfig = URLSessionConfiguration.ephemeral
    replyConfig.protocolClasses = [ProtocolFixture.self]
    let echo = Settings(provider: .cloud, baseURL: "https://echo.invalid", model: "talk")
    var callbacks: [String] = []
    do {
        _ = try await Translator(Service(settings: echo, key: "unit-secret"), configuration: replyConfig)
            .complete([("user","test")]) { callbacks.append($0) }
        preconditionFailure("Reflected key reached the caller")
    } catch {
        expect(error.localizedDescription.contains("密钥") && !error.localizedDescription.contains("unit-"))
        expect(callbacks == ["safe "])
    }

    func event(_ format: APIFormat, _ fragment: String) -> String {
        switch format {
        case .chat: return #"{"choices":[{"delta":{"content":"\#(fragment)"}}]}"#
        case .responses: return #"{"type":"response.output_text.delta","delta":"\#(fragment)"}"#
        case .anthropic: return #"{"type":"content_block_delta","delta":{"type":"text_delta","text":"\#(fragment)"}}"#
        case .gemini: return #"{"candidates":[{"content":{"parts":[{"text":"\#(fragment)"}]}}]}"#
        }
    }
    for (format, _) in cases {
        var parser = TranslationStream(streaming: true, format: format, credential: "abababc")
        let begin = "data: " + event(format, "🪶ababab") + "\n\n"
        for byte in begin.utf8 { _ = try parser.push(byte) }
        try expect(parser.preview() == "🪶")
        let overlap = "data: " + event(format, "ab") + "\n\n"
        for byte in overlap.utf8 { _ = try parser.push(byte) }
        try expect(parser.preview() == "🪶ab")
        reject {
            for byte in ("data: " + event(format, #"\u0063"#) + "\n\n").utf8 { _ = try parser.push(byte) }
        }
    }
    for key in ["unit-secret", "test", "x"] {
        var parser = TranslationStream(streaming: false, credential: key)
        for byte in event(.chat, key).utf8 { _ = try parser.push(byte) }
        reject { _ = try parser.finish() }
    }
    var harmless = TranslationStream(streaming: true, credential: "unit-secret")
    for byte in ("data: " + event(.chat, "unit-") + "\n\ndata: [DONE]\n\n").utf8 { _ = try harmless.push(byte) }
    try expect(harmless.preview().isEmpty && harmless.finish() == "unit-")
    var short = TranslationStream(streaming: true, credential: "x")
    for byte in ("data: " + event(.chat, "x") + "\n\n").utf8 { _ = try short.push(byte) }
    try expect(short.preview().isEmpty)
    for byte in ("data: " + event(.chat, "yz") + "\n\ndata: [DONE]\n\n").utf8 { _ = try short.push(byte) }
    try expect(short.finish() == "xyz")
    print("PASS withheld credential prefixes, overlapping SSE deltas, short placeholders and escaped echoes in all four protocols")

    for ending in ["\n", "\r", "\r\n"] {
        let events = ["\u{feff}data: " + event(.chat, "一"), "", "data:", "", ": ping", "",
                      "data: " + event(.chat, "二"), "", "data: [DONE] ", ""].joined(separator: ending)
        try expect(parse(.chat, events, stream: true) == "一二")
    }
    let initial = #"data: {"type":"content_block_start","content_block":{"type":"text","text":"A"}}"#
    try expect(parse(.anthropic, initial + "\n\ndata: " + event(.anthropic,"B") +
                     "\n\ndata: {\"type\":\"message_stop\"}\n\n", stream: true) == "AB")
    try expect(parse(.responses, #"{"output_text":"ok","error":null,"status":"completed"}"#) == "ok")
    reject { _ = try parse(.responses, #"{"output_text":"partial","error":{"message":"sample"}}"#) }
    var invalid = TranslationStream(streaming: true)
    reject { for byte: UInt8 in [0x64, 0x61, 0x74, 0x61, 0x3a, 0xff, 10] { _ = try invalid.push(byte) } }
    print("PASS CR, LF, CRLF, BOM, pings, invalid UTF-8, initial text blocks and output_text")

    let suite = "snug-model-" + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let keys = ChannelSecrets()
    var legacy = Settings.cloud
    legacy.hasKey = true
    legacy.fontPercent = 110
    keys.keys[legacy.credentialAccount] = "old-secret"
    let old: [String: Any] = ["active":"cloud", "local":try JSONSerialization.jsonObject(with: JSONEncoder().encode(Settings())),
                             "cloud":try JSONSerialization.jsonObject(with: JSONEncoder().encode(legacy))]
    defaults.set(try JSONSerialization.data(withJSONObject: old), forKey: "services.v1")
    let prefs = Preferences(defaults: defaults, secrets: keys, platform: "https://snug.invalid")
    try expect(prefs.service().key == "old-secret" && prefs.snapshot.directory.channels.count == 2)
    expect(prefs.snapshot.platformURL == "https://snug.invalid/v1")
    let first = prefs.get()
    let mistaken = Settings(provider: .cloud, baseURL: "https://preview.invalid", model: "fixture")
    reject { _ = try prefs.save(mistaken, apiKey: "fixture") }
    expect(prefs.get() == first && keys.keys == [legacy.credentialAccount:"old-secret"])
    let newKey = "other+key&special=?%#"
    var draft = ChannelDraft(name: "独立账号", provider: .cloud, baseURL: "https://api.openai.com/v1/chat/completions/",
        apiFormat: .chat, apiKey: newKey, manual: ["demo", "second", "second"], discover: false, platform: false)
    try await prefs.connect(draft)
    let second = prefs.get()
    let choice = ModelChoice(id: second.channelID!, model: "second")
    try expect(second.channelID != first.channelID && second.fontPercent == 110 && prefs.service().key == newKey)
    try expect(prefs.service(first).key == "old-secret" && prefs.service(second).key == newKey)
    let updated = prefs.snapshot.directory.channels.last!
    expect(updated.manual == ["demo","second"] && updated.baseURL == first.baseURL)
    try prefs.choose(choice, localOnly: false)
    try prefs.favorite(choice)
    reject { try prefs.choose(choice, localOnly: true) }
    reject { try prefs.choose(ModelChoice(id: choice.id, model: "missing"), localOnly: false) }
    let reopened = Preferences(defaults: defaults, secrets: keys)
    expect(reopened.snapshot.directory.favorites == [choice] && reopened.snapshot.directory.recent.first == choice)
    try expect(reopened.service().key == newKey && reopened.get().model == "second")
    let stored = String(decoding: defaults.data(forKey: "services.v1")!, as: UTF8.self)
    expect(!stored.contains(newKey) && !stored.contains("old-secret"))
    let link = try CodingTool.claude.importURL(service: prefs.service())
    let params = URLComponents(url: link, resolvingAgainstBaseURL: false)!.queryItems!
    expect(link.scheme == "ccswitch" && link.host == "v1" && link.path == "/import" && link.absoluteString.contains("%2B"))
    expect(params.first { $0.name == "apiKey" }?.value == newKey && params.first { $0.name == "apiFormat" }?.value == "openai_chat")
    expect(params.first { $0.name == "sonnetModel" }?.value == "second")
    expect(params.first { $0.name == "fableModel" }?.value == "second")
    reject { _ = try CodingTool.gemini.importURL(service: prefs.service()) }
    for (tool, format, url, expected) in [
        (CodingTool.claude, APIFormat.anthropic, "https://example.com/claude/v1", "https://example.com/claude"),
        (.opencode, .anthropic, "https://example.com/claude/v1", "https://example.com/claude/v1"),
        (.gemini, .gemini, "https://example.com/v1beta", "https://example.com"),
        (.codex, .responses, "https://example.com/v1/responses", "https://example.com/v1")
    ] {
        let config = Settings(provider: .cloud, baseURL: url, model: "test", apiFormat: format)
        let url = try tool.importURL(service: Service(settings: config, key: newKey))
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        expect(query.first { $0.name == "endpoint" }?.value == expected)
        expect(query.first { $0.name == "app" }?.value == tool.rawValue)
        expect(query.first { $0.name == "apiFormat" }?.value == format.rawValue)
    }
    var otherPlatform = draft
    otherPlatform.platform = true
    reject { _ = try otherPlatform.prepared(previous: nil, platformURL: prefs.platformURL) }
    otherPlatform.baseURL = "https://snug.invalid"
    try expect(otherPlatform.prepared(previous: nil, platformURL: prefs.platformURL).platform)
    draft.id = choice.id
    draft.apiKey = nil
    draft.baseURL = "https://other.invalid"
    do { try await prefs.connect(draft); preconditionFailure("key reused across URLs") } catch {}
    draft.baseURL = first.baseURL
    draft.apiFormat = .anthropic
    do { try await prefs.connect(draft); preconditionFailure("key reused across formats") } catch {}
    draft.baseURL = "https://other.invalid/v1?key=bad"
    draft.apiKey = newKey
    do { try await prefs.connect(draft); preconditionFailure("URL key accepted") } catch {}
    keys.locked = true
    reject { try prefs.removeChannel(choice.id) }
    expect(prefs.get().channelID == choice.id)
    keys.locked = false
    try prefs.removeChannel(choice.id)
    expect(prefs.get().provider == .local && prefs.snapshot.directory.favorites.isEmpty && !prefs.snapshot.directory.recent.contains(choice))
    expect(keys.keys == [legacy.credentialAccount:"old-secret"])
    try prefs.choose(ModelChoice(id: first.channelID!, model: first.model), localOnly: false)
    try expect(prefs.service().key == "old-secret")
    print("PASS migration, isolated same-URL credentials, rollback, favorites, model switching, removal and CC Switch encoding")
}
