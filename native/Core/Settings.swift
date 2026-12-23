import Foundation

struct ToEError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

enum Provider: String, Codable { case local, cloud }
enum Trigger: String, Codable { case button, auto, shortcut }
enum Target: String, Codable { case zh, en }

struct Settings: Codable, Equatable {
    var provider: Provider = .local
    var baseURL = "http://127.0.0.1:1234/v1"
    var model = ""
    var hasKey = false
    var selectionMode: Trigger = .button
    var target: Target = .zh

    // Keep credentials scoped to a single destination even if preferences
    // are restored from an older backup.
    var credentialAccount: String { provider.rawValue + " " + baseURL }

    static let cloud = Settings(provider: .cloud, baseURL: "https://api.openai.com/v1", model: "gpt-4o-mini")

    mutating func validate() throws {
        baseURL = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        model = model.trimmingCharacters(in: .whitespacesAndNewlines)
        _ = try endpoint()
        if provider == .cloud {
            guard !model.isEmpty else { throw ToEError("请填写云端服务的模型名称。") }
            guard selectionMode != .auto else { throw ToEError("云端模式需点击悬浮按钮或使用快捷键，不能自动上传划词内容。") }
        } else if Self.isHosted(model) {
            throw ToEError("本地模式不使用云端模型，请选择已下载的本机模型。")
        }
    }

    static func isHosted(_ model: String) -> Bool {
        let name = model.lowercased()
        return name.contains(":cloud") || name.hasSuffix("-cloud") || name.hasPrefix("cloud/")
    }

    /// Resolve both /models and /chat/completions from the same validated endpoint.
    func endpoint(_ resource: String = "chat/completions") throws -> URL {
        let invalid = ToEError("请输入有效的 API 地址，不能包含账号、密码、参数或片段。")
        guard var parts = URLComponents(string: baseURL),
              let host = parts.host?.lowercased(), !host.isEmpty,
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              !baseURL.contains("\\"), baseURL.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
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
        if path.suffix(2) == ["chat", "completions"] {
            path.removeLast(2)
        } else if path.isEmpty {
            path = ["v1"]
        }
        parts.path = "/" + (path + [resource]).joined(separator: "/")
        // Foundation includes brackets in URLComponents.host but not always in URL.host.
        let brackets = CharacterSet(charactersIn: "[]")
        guard let url = parts.url, url.host?.lowercased().trimmingCharacters(in: brackets) == host.trimmingCharacters(in: brackets)
        else { throw invalid }
        return url
    }
}

struct Service {
    let settings: Settings
    let key: String
}

protocol SecretStore {
    func read(_ account: String) throws -> String?
    func write(_ key: String?, account: String) throws
}

/// Only non-secret preferences enter UserDefaults or go back to the web view.
@MainActor
final class Preferences {
    private let defaults: UserDefaults
    private let secrets: SecretStore
    private struct Profiles: Codable {
        var active: Provider = .local
        var local = Settings()
        var cloud = Settings.cloud
    }
    private var profiles: Profiles

    init(defaults: UserDefaults = .standard, secrets: SecretStore) {
        self.defaults = defaults
        self.secrets = secrets
        profiles = defaults.data(forKey: "services.v1")
            .flatMap { try? JSONDecoder().decode(Profiles.self, from: $0) } ?? Profiles()
    }

    func get(_ provider: Provider? = nil) -> Settings {
        let active = profiles.active == .local ? profiles.local : profiles.cloud
        guard let provider, provider != active.provider else { return active }
        var settings = provider == .local ? profiles.local : profiles.cloud
        settings.target = active.target
        settings.selectionMode = active.selectionMode == .auto && provider == .cloud ? .button : active.selectionMode
        return settings
    }

    func service(_ draft: Settings? = nil, apiKey: String? = nil) throws -> Service {
        var settings = draft ?? get()
        try settings.validate()
        let saved = get(settings.provider)
        let key: String
        if let apiKey {
            key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        } else if saved.hasKey && saved.baseURL == settings.baseURL {
            guard let stored = try secrets.read(saved.credentialAccount) else {
                throw ToEError("钥匙串中没有对应的 API Key，请重新填写。")
            }
            key = stored
        } else {
            key = ""
        }
        if key.rangeOfCharacter(from: .newlines) != nil { throw ToEError("API Key 不能包含换行。") }
        if settings.provider == .cloud && key.isEmpty { throw ToEError("请为这个云端地址填写 API Key。") }
        settings.hasKey = !key.isEmpty
        return Service(settings: settings, key: key)
    }

    func save(_ draft: Settings, apiKey: String?) throws -> Settings {
        let value = try service(draft, apiKey: apiKey)
        let settings = value.settings
        let saved = get(settings.provider)
        var next = profiles
        next.active = settings.provider
        if next.active == .local { next.local = settings } else { next.cloud = settings }
        let data = try JSONEncoder().encode(next)
        if apiKey != nil && settings.hasKey {
            try secrets.write(value.key, account: settings.credentialAccount)
        }
        if saved.hasKey && (!settings.hasKey || saved.credentialAccount != settings.credentialAccount) {
            try secrets.write(nil, account: saved.credentialAccount)
        }
        defaults.set(data, forKey: "services.v1")
        profiles = next
        return settings
    }
}
