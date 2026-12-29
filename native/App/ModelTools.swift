import AppKit
import Security

@MainActor
enum ModelTools {
    static let identifier = "com.ccswitch.desktop"

    static var installed: URL? {
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier)
    }

    // Inspect executable presence only. Do not run shells, read CLI configs or scan keys.
    static func availability() -> [String: Bool] {
        let files = FileManager.default
        let home = files.homeDirectoryForCurrentUser.path
        let paths = ["/usr/local/bin", "/opt/homebrew/bin", home + "/.local/bin",
                     home + "/.bun/bin", home + "/.opencode/bin", home + "/.npm-global/bin", home + "/.volta/bin"] +
            (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map(String.init)
        var result = ["ccswitch": installed != nil]
        for tool in CodingTool.allCases {
            result[tool.rawValue] = paths.contains { $0.hasPrefix("/") && files.isExecutableFile(atPath: $0 + "/" + tool.rawValue) }
        }
        return result
    }

    // A custom scheme alone is not an identity. Bind delivery to the signed app.
    static func receiver() throws -> URL {
        guard let app = installed else { throw ToEError("未找到 CC Switch，请先安装并打开一次。") }
        let rule = #"identifier "com.ccswitch.desktop" and anchor apple generic and certificate leaf[subject.OU] = "R8UR22V2F9""#
        var code: SecStaticCode?
        var requirement: SecRequirement?
        let flags = SecCSFlags()
        guard SecStaticCodeCreateWithPath(app as CFURL, flags, &code) == errSecSuccess, let code,
              SecRequirementCreateWithString(rule as CFString, flags, &requirement) == errSecSuccess, let requirement,
              SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess else {
            throw ToEError("无法验证 CC Switch 官方签名，已停止导入。请检查安装来源或更新应用。")
        }
        return app
    }

    static func send(to tool: CodingTool, choice: ModelChoice, preferences: Preferences) async throws {
        #if TOE_SMOKE
        throw ToEError("测试模式不向外部应用传送密钥。")
        #else
        let app = try receiver()
        let directory = preferences.snapshot.directory
        let channel = try directory.channel(choice.id)
        guard channel.contains(choice.model) else { throw ToEError("模型已变更，请重新选择。") }
        let service = try preferences.service(channel.applying(to: preferences.get(), model: choice.model))
        let link = try tool.importURL(service: service)
        // Never send the link to WebKit, a clipboard, command line, or an error message.
        do {
            _ = try await NSWorkspace.shared.open([link], withApplicationAt: app, configuration: .init())
        } catch {
            throw ToEError("无法打开 CC Switch，请检查是否已安装最新版。")
        }
        #endif
    }
}
