import Foundation

struct ModelChoice: Codable, Equatable {
    let id: String
    let model: String
}

// Names and model IDs can be sent to the main window. Credentials never enter this type.
struct ModelChannel: Codable, Equatable {
    let id: String
    var name: String
    let provider: Provider
    let baseURL: String
    var apiFormat: APIFormat
    var hasKey: Bool
    var models: [String] = []
    var manual: [String] = []
    var platform = false

    var allModels: [String] { manual + models.filter { !manual.contains($0) } }
    var account: String { applying(to: Settings(), model: "").credentialAccount }

    func applying(to context: Settings, model: String) -> Settings {
        var result = context
        result.channelID = id
        result.channelName = name
        result.provider = provider
        result.baseURL = baseURL
        result.apiFormat = apiFormat
        result.model = model
        result.hasKey = hasKey
        if provider == .cloud && result.selectionMode == .auto { result.selectionMode = .button }
        return result
    }

    func contains(_ model: String) -> Bool {
        model.isEmpty ? provider == .local : manual.contains(model) || models.contains(model)
    }

    static func from(_ settings: Settings, id: String) -> ModelChannel {
        let url = URLComponents(string: settings.baseURL)
        let host = url?.host ?? "自定义渠道"
        let localName = url?.port == 1234 ? "LM Studio" : url?.port == 11434 ? "Ollama" : host
        let cloudName = ["api.openai.com": "OpenAI", "api.deepseek.com": "DeepSeek"][host] ?? host
        return ModelChannel(id: id, name: settings.provider == .local ? localName : cloudName,
            provider: settings.provider, baseURL: settings.baseURL, apiFormat: settings.format,
            hasKey: settings.hasKey, manual: settings.model.isEmpty ? [] : [settings.model])
    }
}

struct ModelDirectory: Codable {
    var channels: [ModelChannel] = []
    var favorites: [ModelChoice] = []
    var recent: [ModelChoice] = []

    func channel(_ id: String) throws -> ModelChannel {
        guard let value = channels.first(where: { $0.id == id }) else { throw ToEError("渠道已变更，请重新选择。") }
        return value
    }

    func contains(_ choice: ModelChoice) -> Bool {
        channels.contains(where: { $0.id == choice.id && $0.contains(choice.model) })
    }

    func distinctName(_ value: String, excluding id: String) -> String {
        let used = Set(channels.filter { $0.id != id }.map { $0.name.lowercased() })
        var result = value, n = 1
        while used.contains(result.lowercased()) {
            n += 1
            let suffix = " (\(n))"
            result = String(value.prefix(48 - suffix.count)) + suffix
        }
        return result
    }

    mutating func prune() {
        favorites = favorites.filter { contains($0) }
        recent = recent.filter { contains($0) }
    }

    mutating func put(_ channel: ModelChannel) throws {
        if let index = channels.firstIndex(where: { $0.id == channel.id }) { channels[index] = channel }
        else {
            guard channels.count < 64 else { throw ToEError("已保存 64 个渠道，请先移除不再使用的渠道。") }
            channels.append(channel)
        }
        prune()
    }

    mutating func remember(_ settings: Settings) {
        guard let id = settings.channelID else { return }
        let choice = ModelChoice(id: id, model: settings.model)
        recent = [choice] + recent.filter { $0 != choice }.prefix(7)
    }
}

struct ModelSnapshot: Encodable {
    let directory: ModelDirectory
    let settings: Settings
    let platformURL: String?
}

// Decoded only for a one-shot save. Never persist, log or echo the form.
struct ChannelDraft: Decodable {
    var id: String?
    var name: String
    var provider: Provider
    var baseURL: String
    var apiFormat: APIFormat
    var apiKey: String?
    var manual: [String]
    var discover: Bool
    var platform: Bool
    var manualOnly: Bool?

    func prepared(previous: ModelChannel?, platformURL: String?) throws -> ModelChannel {
        var source = Settings(provider: provider, baseURL: baseURL, apiFormat: apiFormat)
        try source.validate(discovery: true)
        let url = try source.canonicalURL()
        if platform {
            guard provider == .cloud && apiFormat == .chat && (platformURL == nil || platformURL == url)
            else { throw ToEError("请使用 toe-AI 提供的 HTTPS 接口地址。") }
        }
        if let previous, previous.provider != provider || previous.platform != platform {
            throw ToEError("如需更改渠道类型，请新建渠道。")
        }
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard label.count <= 48, label.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw ToEError("请填写不超过 48 个字的渠道名称。")
        }
        guard manual.count <= 100, manual.allSatisfy(source.acceptsModel) else {
            throw ToEError("请检查模型 ID，手动添加的模型不能超过 100 个。本地渠道仅支持本机模型。")
        }
        // Preserve the exact legacy spelling, and thus the old keychain account,
        // if this edit doesn't change the actual endpoint.
        let same = try previous.map { old in
            try old.applying(to: Settings(), model: "").canonicalURL() == url && old.apiFormat == apiFormat
        } ?? false
        source.baseURL = same ? previous?.baseURL ?? url : url
        var channel = ModelChannel.from(source, id: previous?.id ?? UUID().uuidString)
        if !label.isEmpty { channel.name = label }
        channel.platform = platform
        var seen = Set<String>()
        channel.manual = manual.filter { seen.insert($0).inserted }
        if same, let previous {
            if manualOnly != true { channel.models = previous.models }
            channel.hasKey = previous.hasKey
        }
        return channel
    }
}

struct ModelUse: Encodable {
    let time: Double
    let name: String
    let model: String
    let action: String
    let elapsed: Int
    let status: String
}

enum CodingTool: String, Codable, CaseIterable {
    case claude, codex, gemini, opencode

    func importURL(service: Service) throws -> URL {
        let settings = service.settings
        guard !service.key.isEmpty, !settings.model.isEmpty else {
            throw ToEError("请选择已填写 API Key 和模型 ID 的渠道。")
        }
        if self == .gemini && settings.format != .gemini {
            throw ToEError("Gemini CLI 需要 Gemini 原生协议。")
        }
        var endpoint = try settings.canonicalURL()
        if (self == .claude && settings.format == .anthropic && endpoint.hasSuffix("/v1")) ||
           (self == .gemini && settings.format == .gemini) {
            endpoint = String(endpoint.prefix(upTo: endpoint.lastIndex(of: "/")!))
        }
        let model = settings.model
        var parameters = [
            "resource": "provider", "app": rawValue, "name": settings.channelName ?? "toe-AI",
            "endpoint": endpoint, "apiKey": service.key, "model": model, "apiFormat": settings.format.rawValue
        ]
        if self == .claude && (settings.format != .anthropic || !model.lowercased().hasPrefix("claude-")) {
            for alias in ["haikuModel", "sonnetModel", "opusModel", "fableModel"] { parameters[alias] = model }
        }
        var components = URLComponents()
        components.scheme = "ccswitch"
        components.host = "v1"
        components.path = "/import"
        components.queryItems = parameters.map(URLQueryItem.init(name:value:))
        // URLComponents leaves '+' untouched, but the receiver parses form values.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = components.url else { throw ToEError("无法生成导入配置。") }
        return url
    }
}
