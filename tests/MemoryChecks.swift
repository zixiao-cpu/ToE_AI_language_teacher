import Foundation

@MainActor func checkMemory() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = MemoryStore(directory: directory)
    let action = ActionStore.builtins.first { $0.id == "rewrite" }!
    let plain = ActionStore.builtins.first { $0.id == "summary" }!
    let email = Memory(id: UUID(), scope: .email, text: "No salutation", enabled: true)
    let writing = Memory(id: UUID(), scope: .writing, text: "Clear prose", enabled: true)
    let general = Memory(id: UUID(), scope: .general, text: "Preserve identifiers", enabled: true)
    let disabled = Memory(id: UUID(), scope: .general, text: "Never send this", enabled: false)
    let file = directory.appendingPathComponent("memories.json")
    let temporary = Memory(id: UUID(), scope: .email, text: "For the board today", enabled: true, kind: .shortTerm)
    try store.change(after: temporary)
    precondition(!FileManager.default.fileExists(atPath: file.path))
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try Data("""
        [{"id":"\(email.id)","scope":"email","text":"No salutation","enabled":true}]
        """.utf8).write(to: file)
    let legacy = try store.list()
    precondition(legacy == [temporary, email])
    for rule in [writing, general, disabled] { try store.change(after: rule) }
    let reopened = MemoryStore(directory: directory)
    let initial = try reopened.list()
    precondition(initial == [disabled, general, writing, email])
    var durable = temporary
    durable.kind = .longTerm
    try store.change(before: temporary, after: durable)
    let promoted = try reopened.list()
    precondition(promoted == [durable] + initial)
    let temporaryRules = try store.rules(for: action, tone: .email)
    precondition(temporaryRules.contains("【长期记忆】For the board today"))
    try store.change(before: durable, after: temporary)
    let restored = try reopened.list()
    precondition(restored == initial)
    let background = Memory(id: UUID(), scope: .general, text: "Weekly report", enabled: true, kind: .longTerm)
    try store.change(after: background)
    let noRules = try store.rules(for: plain, tone: nil)
    let emailRules = try store.rules(for: action, tone: .email)
    let writingRules = try store.rules(for: action, tone: .academic)
    let shared = "\n- 【长期记忆】Weekly report\n- 【个性记忆】Preserve identifiers"
    precondition(noRules == "" && emailRules == "\n- 【短期记忆】For the board today\n- 【个性记忆】No salutation" + shared)
    precondition(writingRules == "\n- 【个性记忆】Clear prose" + shared)
    let input = ActionInput(id: action.id, text: "Example", tone: .email)
    let pending = try ModelPreview(.cloud, input.messages(for: action, rules: emailRules))
    let selections: [Set<MemoryKind>] = [
        [], [.shortTerm], [.personality], [.longTerm], [.shortTerm, .personality],
        [.shortTerm, .longTerm], [.personality, .longTerm], [.shortTerm, .personality, .longTerm]
    ]
    for selection in selections {
        var selected = action
        selected.memoryKinds = selection
        let rules = try store.rules(for: selected, tone: .email)
        let messages = try input.messages(for: selected, rules: rules)
        let system = messages[0].content
        precondition(system.contains("用户记忆") == !selection.isEmpty)
        for item in [temporary, email, general, background] {
            precondition(system.contains(item.text) == selection.contains(item.kind))
        }
        precondition(!system.contains(writing.text) && !system.contains(disabled.text))
        if selection != action.memoryKinds {
            do { try ModelPreview(.cloud, messages).requireConfirmation(pending); preconditionFailure("Accepted outdated selection") } catch {}
        }
    }
    print("PASS all eight memory selections, including scope fallback and changed cloud confirmation")
    try store.change(before: email, after: nil)
    let changed = try ModelPreview(.cloud, input.messages(for: action, rules: store.rules(for: action, tone: .email)))
    do { try changed.requireConfirmation(pending); preconditionFailure("Accepted stale memory") } catch {}
    do { try store.change(before: email, after: writing); preconditionFailure("Lost concurrent change") } catch {}
    do { try store.change(after: general); preconditionFailure("Duplicate memory") } catch {}
    do { _ = try MemoryStore.extraction("   "); preconditionFailure("Empty feedback") } catch {}
    try store.change(before: temporary, after: nil)
    let remaining = try store.list()
    precondition(!remaining.contains(temporary))
    print("PASS legacy preferences, session-only storage, moving between lifetimes and memory types in prompts")
    for n in 0..<10 {
        try store.change(after: Memory(id: UUID(), scope: .email, text: "\(n)" + String(repeating: "💡", count: 92), enabled: true))
    }
    let rules = try store.rules(for: action, tone: .email)
    precondition(rules.utf16.count <= 800 && rules.utf16.count > 730 && rules.contains("9💡") && !rules.contains("0💡"))
    print("PASS persistence, opt-in scopes, priority, UTF-16 budget, disabled preferences and changed preview rejection")
}
