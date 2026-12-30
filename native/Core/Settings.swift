import Foundation

struct ToEError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

enum Provider: String, Codable { case local, cloud }
enum APIFormat: String, Codable {
    case chat = "openai_chat"
    case responses = "openai_responses"
    case anthropic
    case gemini = "gemini_native"
}
enum Trigger: String, Codable { case button, auto, shortcut }
enum Target: String, Codable { case zh, en }

struct Settings: Codable, Equatable {
    var provider: Provider = .local
    var baseURL = "http://127.0.0.1:1234/v1"
    var model = ""
    var hasKey = false
    var selectionMode: Trigger = .button
    var target: Target = .zh
    var fontPercent: Int?
    var menuOnly: Bool?
    var shortcuts: [String: String]?
    var channelID: String?
    var channelName: String?
    var apiFormat: APIFormat?

    var format: APIFormat { apiFormat ?? .chat }

    // Keep credentials scoped to a single destination even if preferences
    // are restored from an older backup.
    var credentialAccount: String {
        let oldAccount = provider.rawValue + " " + baseURL
        // The two migrated profiles keep their original keychain accounts.
        guard let channelID, channelID != "legacy-" + provider.rawValue else { return oldAccount }
        return channelID + " " + oldAccount
    }

    static let cloud = Settings(provider: .cloud, baseURL: "https://api.openai.com/v1", model: "gpt-4o-mini")

    mutating func validate(discovery: Bool = false) throws {
        try validateShortcuts()
        baseURL = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        model = model.trimmingCharacters(in: .whitespacesAndNewlines)
        if let fontPercent, !(85...140).contains(fontPercent) || !fontPercent.isMultiple(of: 5) {
            throw ToEError("请在 85% 至 140% 之间选择字号。")
        }
        _ = try endpoint()
        if !model.isEmpty && !acceptsModel(model) { throw ToEError("模型 ID 无效，请检查名称和接口协议。") }
        if provider == .cloud {
            guard discovery || !model.isEmpty else { throw ToEError("请填写云端服务的模型名称。") }
            guard selectionMode != .auto else { throw ToEError("云端模式仅支持动作条和快捷键，不能自动上传划词内容。") }
        } else if format != .chat {
            throw ToEError("本地模型需要使用 OpenAI 兼容的对话接口。")
        }
    }

    func acceptsModel(_ id: String) -> Bool {
        guard !id.isEmpty, id.utf8.count <= 256,
              id.rangeOfCharacter(from: .controlCharacters.union(.illegalCharacters)) == nil,
              !Self.looksLikeSecret(id),
              id == id.trimmingCharacters(in: .whitespacesAndNewlines),
              provider != .local || !Self.isHosted(id) else { return false }
        // Gemini model IDs become a single path component.
        if format == .gemini { return id.range(of: #"^[a-zA-Z0-9][a-zA-Z0-9_.-]*$"#, options: .regularExpression) != nil }
        return true
    }

    static func looksLikeSecret(_ value: String) -> Bool {
        value.range(of: #"(?:^|[\s/=:])(?:sk-[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{24,})"#,
                    options: .regularExpression) != nil
    }

    static func isHosted(_ model: String) -> Bool {
        let name = model.lowercased()
        return name.contains(":cloud") || name.hasSuffix("-cloud") || name.hasPrefix("cloud/")
    }

    /// Resolve discovery and generation from the same validated destination.
    func endpoint(_ resource: String = "chat/completions") throws -> URL {
        let invalid = ToEError("请输入有效的 API 地址，不能包含账号、密码、参数或片段。")
        guard var parts = URLComponents(string: baseURL),
              let host = parts.host?.lowercased(), !host.isEmpty,
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              baseURL.utf8.count <= 2048, !baseURL.contains("\\"), !baseURL.contains(","),
              !Self.looksLikeSecret(baseURL.removingPercentEncoding ?? baseURL),
              baseURL.rangeOfCharacter(from: .whitespacesAndNewlines.union(.controlCharacters)) == nil,
              (1...65535).contains(parts.port ?? 80)
        else { throw invalid }
        if provider == .local {
            guard ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host) else {
                throw ToEError("本地模式只允许 localhost、127.0.0.1 或 [::1]。")
            }
        } else if scheme != "https" {
            throw ToEError("云端服务必须使用 HTTPS 地址。")
        }
        var path = parts.path.split(separator: "/").map(String.init)
        guard !path.contains(where: { $0 == "." || $0 == ".." || $0.contains("\\") || $0.contains(",")
            || $0.rangeOfCharacter(from: .controlCharacters) != nil }) else { throw invalid }
        if path.suffix(2) == ["chat", "completions"] { path.removeLast(2) }
        else if let last = path.last, ["models", "responses", "messages"].contains(last) { path.removeLast() }
        if path.isEmpty { path = [format == .gemini ? "v1beta" : "v1"] }
        if format == .anthropic && path.last != "v1" { path.append("v1") }
        if format == .gemini && !["v1", "v1beta", "v1alpha"].contains(path.last ?? "") { path.append("v1beta") }
        parts.path = "/" + (path + [resource]).joined(separator: "/")
        // Foundation includes brackets in URLComponents.host but not always in URL.host.
        let brackets = CharacterSet(charactersIn: "[]")
        guard let url = parts.url, url.host?.lowercased().trimmingCharacters(in: brackets) == host.trimmingCharacters(in: brackets)
        else { throw invalid }
        return url
    }

    func canonicalURL() throws -> String {
        try endpoint("models").deletingLastPathComponent().absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }
}

struct Service {
    let settings: Settings
    let key: String

    func containsSecret(_ text: String) -> Bool {
        !key.isEmpty && (key == text || (key.count >= 6 && text.contains(key)))
    }
}

protocol SecretStore {
    func read(_ account: String) throws -> String?
    func write(_ key: String?, account: String) throws
}

/// Only non-secret preferences enter UserDefaults or go back to the web view.
@MainActor
final class Preferences {
    private let defaults: UserDefaults
    let catalog: ActionStore
    let vault: VaultStore
    let memory: MemoryStore
    private let secrets: SecretStore
    private struct Profiles: Codable {
        var active: Provider = .local
        var local = Settings()
        var cloud = Settings.cloud
        var directory = ModelDirectory()

        init() { migrate() }
        init(from decoder: Decoder) throws {
            let data = try decoder.container(keyedBy: CodingKeys.self)
            func restored(_ key: CodingKeys, fallback: Settings) throws -> Settings {
                var value = try data.decodeIfPresent(Settings.self, forKey: key) ?? fallback
                value.restoreShortcuts()
                if let size = value.fontPercent, !(85...140).contains(size) || !size.isMultiple(of: 5) {
                    value.fontPercent = nil
                }
                if value.provider == .cloud && value.selectionMode == .auto { value.selectionMode = .button }
                return value
            }
            active = try data.decodeIfPresent(Provider.self, forKey: .active) ?? .local
            local = try restored(.local, fallback: Settings())
            cloud = try restored(.cloud, fallback: .cloud)
            if let saved = try data.decodeIfPresent(ModelDirectory.self, forKey: .directory) { directory = saved }
            else { migrate() }
        }

        mutating func migrate() {
            let first = ModelChannel.from(local, id: "legacy-local")
            directory.channels = [first]
            local = first.applying(to: local, model: local.model)
            if cloud.hasKey || active == .cloud {
                let other = ModelChannel.from(cloud, id: "legacy-cloud")
                directory.channels.append(other)
                cloud = other.applying(to: cloud, model: cloud.model)
            }
        }

        mutating func select(_ settings: Settings, activate: Bool = true) {
            if settings.provider == .local { local = settings } else { cloud = settings }
            if activate { active = settings.provider }
        }
    }
    private var profiles: Profiles
    private(set) var usage: [ModelUse] = []
    let platformURL: String?
    let translator: (Service) -> Translator

    var snapshot: ModelSnapshot {
        ModelSnapshot(directory: profiles.directory, settings: get(), platformURL: platformURL)
    }

    // A live menu / hotkey toggle must not be overwritten by an open settings draft.
    var recognitionPaused: Bool {
        get { defaults.bool(forKey: "recognitionPaused") }
        set { defaults.set(newValue, forKey: "recognitionPaused") }
    }

    init(defaults: UserDefaults = .standard, secrets: SecretStore,
         platform: String? = Bundle.main.object(forInfoDictionaryKey: "SnugAPIBaseURL") as? String,
         directory: URL = LocalFiles.home,
         translator: @escaping (Service) -> Translator = { Translator($0) }) {
        self.defaults = defaults
        vault = VaultStore(directory: directory)
        memory = MemoryStore(directory: directory)
        self.translator = translator
        platformURL = platform.flatMap { try? Settings(provider: .cloud, baseURL: $0).canonicalURL() }
        catalog = ActionStore(defaults: defaults)
        self.secrets = secrets
        profiles = defaults.data(forKey: "services.v1")
            .flatMap { try? JSONDecoder().decode(Profiles.self, from: $0) } ?? Profiles()
    }

    func get(_ provider: Provider? = nil) -> Settings {
        let active = profiles.active == .local ? profiles.local : profiles.cloud
        guard let provider, provider != active.provider else { return active }
        var settings = provider == .local ? profiles.local : profiles.cloud
        settings.target = active.target
        settings.fontPercent = active.fontPercent
        settings.menuOnly = active.menuOnly
        settings.shortcuts = active.shortcuts
        settings.selectionMode = active.selectionMode == .auto && provider == .cloud ? .button : active.selectionMode
        return settings
    }

    func service(_ draft: Settings? = nil, apiKey: String? = nil, discovery: Bool = false) throws -> Service {
        var settings = draft ?? get()
        try settings.validate(discovery: discovery)
        let id = settings.channelID ?? get(settings.provider).channelID
        let saved = profiles.directory.channels.first { $0.id == id && $0.provider == settings.provider
            && $0.baseURL == settings.baseURL && $0.apiFormat == settings.format }
        let key: String
        if let apiKey {
            key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        } else if let saved, saved.hasKey {
            guard let stored = try secrets.read(saved.account) else {
                throw ToEError("钥匙串中没有对应的 API Key，请重新填写。")
            }
            key = stored
        } else {
            key = ""
        }
        if key.utf8.count > 4096 || key.utf8.contains(where: { $0 < 33 || $0 > 126 }) {
            throw ToEError("API Key 无效，请检查空格、换行或多余的文字。")
        }
        if settings.provider == .cloud && key.isEmpty { throw ToEError("请为这个云端地址填写 API Key。") }
        settings.hasKey = !key.isEmpty
        let value = Service(settings: settings, key: key)
        guard !value.containsSecret(settings.baseURL.removingPercentEncoding ?? settings.baseURL),
              !value.containsSecret(settings.model) else { throw ToEError("地址和模型名称中不能包含 API Key。") }
        return value
    }

    private func commit(_ next: Profiles, replacing old: ModelChannel? = nil, key: String? = nil,
                        for channel: ModelChannel? = nil) throws {
        let data = try JSONEncoder().encode(next)
        guard data.count <= 4_000_000 else { throw ToEError("保存的模型数量过多，请精简渠道或手动指定模型。") }
        if let key, !key.isEmpty, let channel {
            try secrets.write(key, account: channel.account)
        }
        if let old, old.hasKey, channel?.hasKey != true || channel?.account != old.account {
            do { try secrets.write(nil, account: old.account) }
            catch {
                if let channel, channel.hasKey, channel.account != old.account {
                    try? secrets.write(nil, account: channel.account)
                }
                throw error
            }
        }
        defaults.set(data, forKey: "services.v1")
        profiles = next
    }

    // Keep the original Settings form in sync. Entering a different URL here
    // creates a separate channel instead of overwriting another destination.
    func save(_ draft: Settings, apiKey: String?) throws -> Settings {
        let value = try service(draft, apiKey: apiKey)
        let input = value.settings
        let id = input.channelID ?? get(input.provider).channelID
        let old = profiles.directory.channels.first { $0.id == id && $0.provider == input.provider
            && $0.baseURL == input.baseURL && $0.apiFormat == input.format }
        var channel = old ?? ModelChannel.from(input, id: UUID().uuidString)
        channel.name = profiles.directory.distinctName(channel.name, excluding: channel.id)
        channel.hasKey = input.hasKey
        if !channel.contains(input.model) { channel.manual.insert(input.model, at: 0) }
        let settings = channel.applying(to: input, model: input.model)
        var next = profiles
        try next.directory.put(channel)
        next.select(settings)
        if settings.channelID != get().channelID || settings.model != get().model { next.directory.remember(settings) }
        try commit(next, replacing: old, key: apiKey == nil ? nil : value.key, for: channel)
        return settings
    }
}

extension Preferences {
    func connect(_ draft: ChannelDraft) async throws {
        let old = try draft.id.map { try profiles.directory.channel($0) }
        var channel = try draft.prepared(previous: old, platformURL: platformURL)
        let input = channel.applying(to: get(), model: "")
        let value = try service(input, apiKey: draft.apiKey, discovery: true)
        channel.hasKey = value.settings.hasKey
        if value.containsSecret(channel.name) || Settings.looksLikeSecret(channel.name) || channel.manual.contains(where: value.containsSecret) {
            throw ToEError("渠道名称或模型 ID 中不能包含密钥。")
        }
        if draft.discover {
            channel.models = try await translator(value).availableModels()
            try Task.checkCancellation()
            guard profiles.directory.channels.first(where: { $0.id == channel.id }) == old else {
                throw ToEError("渠道已变更，请重新接入。")
            }
        }
        channel.name = profiles.directory.distinctName(channel.name, excluding: channel.id)
        let options = channel.allModels
        guard !options.isEmpty else { throw ToEError("请先读取模型列表或手动填写模型 ID。") }
        var next = profiles
        let current = get(channel.provider)
        let selected = current.channelID == channel.id
        let keep = selected && channel.contains(current.model) && (!current.model.isEmpty || draft.manual.isEmpty)
        let model = keep ? current.model : options[0]
        var settings = channel.applying(to: current, model: model)
        try settings.validate()
        try next.directory.put(channel)
        if old == nil || selected {
            next.select(settings, activate: old == nil)
            if old == nil || !keep { next.directory.remember(settings) }
        }
        try commit(next, replacing: old, key: draft.apiKey == nil ? nil : value.key, for: channel)
    }

    func refreshModels(_ id: String) async throws {
        let old = try profiles.directory.channel(id)
        var updated = old
        let service = try service(old.applying(to: get(), model: ""), discovery: true)
        updated.models = try await translator(service).availableModels()
        try Task.checkCancellation()
        guard try profiles.directory.channel(id) == old else { throw ToEError("渠道已变更，请重试。") }
        let current = get(old.provider)
        // Discovery must never silently switch the destination of the next request.
        if current.channelID == id && !updated.contains(current.model) { updated.manual.insert(current.model, at: 0) }
        var next = profiles
        try next.directory.put(updated)
        try commit(next)
    }

    func choose(_ choice: ModelChoice, localOnly: Bool) throws {
        let channel = try profiles.directory.channel(choice.id)
        guard channel.contains(choice.model), !localOnly || channel.provider == .local else {
            throw ToEError("该模型不可用于此会话，请重新选择。")
        }
        let updated = try service(channel.applying(to: get(), model: choice.model)).settings
        var next = profiles
        next.select(updated, activate: !localOnly)
        next.directory.remember(updated)
        try commit(next)
    }

    func favorite(_ choice: ModelChoice) throws {
        var next = profiles
        guard next.directory.contains(choice) else { throw ToEError("模型已变更，请重试。") }
        if let index = next.directory.favorites.firstIndex(of: choice) { next.directory.favorites.remove(at: index) }
        else { next.directory.favorites.insert(choice, at: 0) }
        try commit(next)
    }

    func removeChannel(_ id: String) throws {
        let old = try profiles.directory.channel(id)
        var next = profiles
        next.directory.channels.removeAll { $0.id == id }
        next.directory.prune()
        if next.cloud.channelID == id { next.cloud = .cloud }
        let current = get()
        if next.local.channelID == id {
            var replacement = next.directory.channels.first { $0.provider == .local }
            if replacement == nil {
                let fresh = ModelChannel.from(Settings(), id: UUID().uuidString)
                try next.directory.put(fresh)
                replacement = fresh
            }
            if let replacement {
                next.local = replacement.applying(to: current, model: replacement.allModels.first ?? "")
            }
        }
        if current.channelID == id {
            next.active = .local
            next.local = try next.directory.channel(next.local.channelID ?? "")
                .applying(to: current, model: next.local.model)
            if next.local.selectionMode == .auto { next.local.selectionMode = .button }
        }
        try commit(next, replacing: old)
    }

    func clearUsage() { usage.removeAll() }

    func complete(_ service: Service, messages: [ChatMessage], image: String? = nil, action: String,
                  update: @escaping Translator.Update = { _ in }) async throws -> String {
        let start = Date()
        var model = service.settings.model
        var status = "failed"
        defer {
            let entry = ModelUse(time: start.timeIntervalSince1970 * 1000,
                name: service.settings.channelName ?? "自定义渠道", model: model, action: action,
                elapsed: max(0, Int(-start.timeIntervalSinceNow * 1000)),
                status: Task.isCancelled ? "cancelled" : status)
            usage.insert(entry, at: 0)
            if usage.count > 200 { usage.removeLast() }
        }
        let answer = try await translator(service).complete(messages, image: image, selected: { model = $0 }, update: update)
        status = "success"
        return answer
    }
}
