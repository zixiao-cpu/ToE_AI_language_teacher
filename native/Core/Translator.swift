import Foundation

private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private extension URLSession.AsyncBytes {
    func read(upTo limit: Int) async throws -> Data {
        try await prefix(limit).reduce(into: Data()) { data, byte in
            try Task.checkCancellation()
            data.append(byte)
        }
    }
}

/// The configured model service is the only destination. No browser requests,
/// remote fallbacks, cookie store, redirects, or disk-based response cache.
struct Translator {
    typealias Update = @MainActor (String) -> Void
    static let limit = 8_000
    private let service: Service
    private let configuration: URLSessionConfiguration

    init(_ service: Service, configuration: URLSessionConfiguration = .ephemeral) {
        self.service = service
        let config = configuration.copy() as! URLSessionConfiguration
        config.timeoutIntervalForRequest = 90
        config.timeoutIntervalForResource = 180
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        if service.settings.provider == .local { config.connectionProxyDictionary = [:] }
        self.configuration = config
    }

    // Keep the inactivity limit separate from total time. A local model may
    // continue to stream for minutes, even when no final text is visible yet.
    func sessionConfiguration(generating: Bool) -> URLSessionConfiguration {
        let config = configuration.copy() as! URLSessionConfiguration
        if generating && service.settings.provider == .local {
            config.timeoutIntervalForResource = 600
        }
        return config
    }

    private func makeSession(generating: Bool = false) -> URLSession {
        URLSession(configuration: sessionConfiguration(generating: generating),
                   delegate: RejectRedirects(), delegateQueue: nil)
    }

    private func request(for resource: String) throws -> URLRequest {
        var request = URLRequest(url: try service.settings.endpoint(resource))
        switch service.settings.format {
        case .chat, .responses:
            if !service.key.isEmpty { request.setValue("Bearer " + service.key, forHTTPHeaderField: "Authorization") }
        case .anthropic:
            request.setValue(service.key, forHTTPHeaderField: "x-api-key")
            request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        case .gemini:
            request.setValue(service.key, forHTTPHeaderField: "x-goog-api-key")
            if resource != "models" { request.url?.append(queryItems: [URLQueryItem(name: "alt", value: "sse")]) }
        }
        return request
    }

    private func check(_ response: URLResponse) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let hint: String
        switch status {
        case 200..<300: return
        case 300..<400: hint = "不跟随重定向，请填写服务的最终地址。"
        case 401, 403: hint = "请检查 API Key 和模型访问权限。"
        case 404: hint = "请检查服务地址和模型名称。"
        case 413: hint = "文字过长，请缩短后重试。"
        case 429: hint = "请求过多或额度不足，请稍后再试。"
        default: hint = "请检查模型名称、服务状态和上下文长度。"
        }
        throw ToEError("服务返回 HTTP \(status)。\(hint)")
    }

    private struct Models: Decodable {
        struct Entry: Decodable {
            let id: String?
            let name: String?
            let supportedGenerationMethods: [String]?
        }
        let data: [Entry]?
        let models: [Entry]?
        let nextPageToken: String?
        let has_more: Bool?
        let last_id: String?
    }

    struct Allowance: Codable {
        let quota, used, remaining, rpm: Int
    }

    func allowance() async throws -> Allowance {
        let session = makeSession()
        defer { session.finishTasksAndInvalidate() }
        var info = try request(for: "usage")
        info.timeoutInterval = 12
        do {
            let (bytes, response) = try await session.bytes(for: info)
            defer { bytes.task.cancel() }
            try check(response)
            let data = try await bytes.read(upTo: 8192)
            guard let result = try? JSONDecoder().decode(Allowance.self, from: data),
                  result.used >= 0, result.quota >= 0, result.rpm > 0,
                  result.remaining == max(0, result.quota - result.used) else {
                throw ToEError("中转服务未返回有效额度。")
            }
            return result
        } catch is URLError {
            throw ToEError("无法读取额度，请检查中转地址和网络。")
        }
    }

    func availableModels() async throws -> [String] {
        do {
            return try await fetchModels()
        } catch let error as URLError {
            if Task.isCancelled || error.code == .cancelled { throw CancellationError() }
            throw ToEError(service.settings.provider == .local ? "无法读取模型列表，请检查本地服务及端口。"
                : "无法读取模型列表，请检查网络、证书和平台地址。")
        } catch is DecodingError {
            throw ToEError("该服务未提供兼容的模型列表，请手动填写模型名称。")
        }
    }

    private func fetchModels() async throws -> [String] {
        let session = makeSession()
        defer { session.finishTasksAndInvalidate() }
        let settings = service.settings
        let unsupported = ["embed", "rerank", "whisper", "moderation", "dall-e", "text-to-speech",
                           "transcribe", "tts-", "realtime", "imagen-", "veo-", "gpt-image", "audio-preview"]
        var seen = Set<String>()
        var cursors = Set<String>()
        var available = [String]()
        var page: URLQueryItem?
        var pages = 0
        repeat {
            var list = try request(for: "models")
            if let page { list.url?.append(queryItems: [page]) }
            list.timeoutInterval = 12
            let (bytes, response) = try await session.bytes(for: list)
            defer { bytes.task.cancel() }
            try check(response)
            let data = try await bytes.read(upTo: 2_000_001)
            guard data.count <= 2_000_000 else { throw ToEError("模型列表过大，请手动填写模型 ID。") }
            let results = try JSONDecoder().decode(Models.self, from: data)
            for entry in results.data ?? results.models ?? [] {
                var id = entry.id ?? entry.name ?? ""
                if settings.format == .gemini {
                    if let methods = entry.supportedGenerationMethods, !methods.contains("generateContent") { continue }
                    if id.hasPrefix("models/") { id.removeFirst(7) }
                }
                guard settings.acceptsModel(id), !unsupported.contains(where: id.lowercased().contains),
                      !service.containsSecret(id), seen.insert(id).inserted else { continue }
                available.append(id)
                if available.count == 2048 { return available }
            }
            page = nil
            let cursor = settings.format == .gemini ? results.nextPageToken :
                (settings.format == .anthropic && results.has_more == true ? results.last_id : nil)
            if let cursor, !cursor.isEmpty, cursor.utf8.count <= 1024,
               !service.containsSecret(cursor), !Settings.looksLikeSecret(cursor), cursors.insert(cursor).inserted {
                page = URLQueryItem(name: settings.format == .gemini ? "pageToken" : "after_id", value: cursor)
            }
            pages += 1
        } while page != nil && pages < 10
        guard !available.isEmpty else { throw ToEError(settings.provider == .local
            ? "没有可用的本地对话模型，请先在本地服务中加载模型。" : "未发现可用对话模型，请检查协议或手动填写模型 ID。") }
        return available
    }

    private func generate(_ resource: String, body: [String: Any], update: Update) async throws -> String {
        try Task.checkCancellation()
        var request = try request(for: resource)
        request.httpMethod = "POST"
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream, application/json", forHTTPHeaderField: "Accept")
        let session = makeSession(generating: true)
        defer { session.finishTasksAndInvalidate() }
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        // Some servers reject the prompt before opening a stream.
        if let status = (response as? HTTPURLResponse)?.statusCode, [400, 422, 500].contains(status),
           response.mimeType == "application/json" {
            let data = try await bytes.read(upTo: 32_768)
            if let failure = ModelFailure.parse(data), failure != .generation { throw failure }
        }
        try check(response)
        var decoder = TranslationStream(streaming: response.mimeType == "text/event-stream",
                                        format: service.settings.format, credential: service.key)
        var last = ContinuousClock.now - .seconds(1)
        for try await byte in bytes {
            try Task.checkCancellation()
            if try decoder.push(byte), ContinuousClock.now - last >= .milliseconds(35) {
                let output = try decoder.preview()
                if !output.isEmpty { await update(output) }
                last = .now
            }
            if decoder.done { break }
        }
        try Task.checkCancellation()
        return try decoder.finish()
    }

    // The raw endpoint skips LM Studio's Jinja renderer. Use this framing only
    // for a known local model and only after an explicit template failure.
    static func completionForTemplateError(provider: Provider, model: String,
                                           messages: [ChatMessage]) -> [String: Any]? {
        guard provider == .local,
              let name = model.lowercased().split(separator: "/").last,
              name.hasPrefix("muse-glimmer-1.5-") else { return nil }
        let prompt = messages.map { message in
            let role = message.role == "assistant" ? "assistant to=user" : message.role
            let content = message.content.replacingOccurrences(of: "<|", with: "< |")
                .replacingOccurrences(of: "<image>", with: "< image>")
                .replacingOccurrences(of: "<video>", with: "< video>")
            return "<|start|>\(role)<|message|>\(content)<|eot|>"
        }.joined() + "<|start|>assistant to=user<|message|>"
        return [
            "model": model, "stream": true, "prompt": prompt, "temperature": 0.1,
            "stop": ["<|eot|>", "<|eom|>", "<|start|>", "<|end_of_text|>"]
        ]
    }

    func translate(_ input: String, source: String, target: Target, update: @escaping Update = { _ in }) async throws -> String {
        let action = ActionStore.builtins.first { $0.id == "translate" }!
        return try await complete(ActionInput(id: action.id, text: input, source: source, target: target).messages(for: action), update: update)
    }

    func answer(_ request: QuestionRequest, update: @escaping Update = { _ in }) async throws -> String {
        try await complete(request.messages(), update: update)
    }

    static func payload(_ messages: [ChatMessage], image: String?, provider: Provider) throws -> [[String: Any]] {
        var payload: [[String: Any]] = messages.payload
        if let image {
            guard provider == .local, let last = messages.last, last.role == "user",
                  image.utf8.count <= 16_800_000,
                  image.hasPrefix("data:image/png;base64,") || image.hasPrefix("data:image/jpeg;base64,")
            else { throw ToEError("仅本机看图模型可使用原图，请使用较小的 PNG 或 JPEG 图片。") }
            payload[payload.count - 1]["content"] = [
                ["type": "text", "text": last.content],
                ["type": "image_url", "image_url": ["url": image]]
            ] as [[String: Any]]
        }
        return payload
    }

    func complete(_ messages: [ChatMessage], image: String? = nil, selected: @MainActor (String) -> Void = { _ in },
                  update: @escaping Update) async throws -> String {
        try Task.checkCancellation()
        var settings = service.settings
        try settings.validate()
        let payload = try Self.payload(messages, image: image, provider: settings.provider)
        do {
            let model = settings.model.isEmpty ? try await fetchModels()[0] : settings.model
            try Task.checkCancellation()
            await selected(model)
            let system = messages.filter { $0.role == "system" }.map(\.content).joined(separator: "\n\n")
            let turns = messages.filter { $0.role != "system" }
            switch settings.format {
            case .responses:
                return try await generate("responses", body: [
                    "model": model, "input": payload, "stream": true, "store": false
                ], update: update)
            case .anthropic:
                var body: [String: Any] = ["model": model, "stream": true, "messages": turns.payload, "max_tokens": 4096]
                if !system.isEmpty { body["system"] = system }
                return try await generate("messages", body: body, update: update)
            case .gemini:
                let contents: [[String: Any]] = turns.map {
                    ["role": $0.role == "assistant" ? "model" : "user", "parts": [["text": $0.content]]]
                }
                var body: [String: Any] = ["contents": contents]
                if !system.isEmpty { body["systemInstruction"] = ["parts": [["text": system]]] }
                return try await generate("models/\(model):streamGenerateContent", body: body, update: update)
            case .chat: break
            }
            do {
                return try await generate("chat/completions", body: [
                    "model": model, "stream": true, "messages": payload
                ], update: update)
            } catch ModelFailure.template {
                guard image == nil, let fallback = Self.completionForTemplateError(provider: settings.provider, model: model,
                                                                     messages: messages) else {
                    throw ModelFailure.template
                }
                return try await generate("completions", body: fallback, update: update)
            }
        } catch is DecodingError {
            throw ToEError("服务回复格式不兼容，请检查渠道的接口协议和模型 ID。")
        } catch let error as URLError {
            if Task.isCancelled || error.code == .cancelled { throw CancellationError() }
            if error.code == .timedOut {
                throw ToEError(settings.provider == .local
                    ? "本机模型响应超时。请检查模型是否仍在运行，或缩短原文后重试。"
                    : "服务响应超时，请检查模型是否已加载，或缩短原文再试。")
            }
            throw ToEError(settings.provider == .local
                ? "无法连接本地模型。请启动 LM Studio 的本地服务器或 Ollama，并检查端口。"
                : "无法连接云端服务，请检查网络、证书和 API 地址。")
        }
    }
}
