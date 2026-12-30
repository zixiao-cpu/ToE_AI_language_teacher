import Foundation

enum ShortcutID: String, CaseIterable {
    case run, selection, capture, toggle
    static let global: [Self] = [.selection, .capture, .toggle]
}

/// Store physical KeyboardEvent codes, so Option characters and input methods
/// do not change the key. WebKit and Carbon share the same defaults and map.
struct KeyboardShortcut {
    private struct Catalog: Decodable {
        let defaults: [String: String]
        let keyCodes: [String: UInt32]
        let labels: [String: String]
        let reserved: [String]
    }
    private static let catalog: Catalog = {
        #if TOE_SMOKE || TOE_TEST
        let url = URL(fileURLWithPath: "native/Resources/Shortcuts.json")
        #else
        let url = Bundle.main.url(forResource: "Shortcuts", withExtension: "json")!
        #endif
        return try! JSONDecoder().decode(Catalog.self, from: Data(contentsOf: url))
    }()
    static let modifiers = ["Control", "Alt", "Shift", "Meta"]
    let binding: String
    let code: String
    let keyCode: UInt32
    let flags: [String]
    var keyLabel: String { Self.catalog.labels[code] ?? (code.hasPrefix("F") ? code : String(code.suffix(1))) }
    var label: String {
        let symbols = flags.compactMap { Self.catalog.labels[$0] }.joined()
        return symbols.isEmpty ? keyLabel : symbols + " " + keyLabel
    }

    static func code(for keyCode: UInt16) -> String? {
        catalog.keyCodes.first { $0.value == keyCode }?.key
    }

    // Missing means default. An explicitly empty string disables the shortcut.
    init?(_ id: ShortcutID, overrides: [String: String]?) {
        let binding = overrides?[id.rawValue] ?? Self.catalog.defaults[id.rawValue] ?? ""
        var parts = binding.components(separatedBy: "+")
        guard let code = parts.popLast(), let keyCode = Self.catalog.keyCodes[code],
              Self.modifiers.filter({ parts.contains($0) }) == parts,
              !Self.catalog.reserved.contains(binding),
              code.hasPrefix("F") || (id == .run && code == "Enter") ||
                parts.contains(where: { $0 != "Shift" }) else { return nil }
        self.binding = binding
        self.code = code
        self.keyCode = keyCode
        flags = parts
    }
}

extension Settings {
    func shortcut(_ id: ShortcutID) -> KeyboardShortcut? {
        KeyboardShortcut(id, overrides: shortcuts)
    }

    // Reserving a settings draft and applying it must use the same set. While
    // paused, the OS should never receive a capture or selection registration.
    func globalShortcuts(paused: Bool) -> [(ShortcutID, KeyboardShortcut)] {
        ShortcutID.global.compactMap { id in
            guard !paused || id == .toggle, let key = shortcut(id) else { return nil }
            return (id, key)
        }
    }

    // Saved shortcuts predate some commands and reserved combinations. Preserve
    // explicit choices first. If a binding is unsafe or clashes, disable that
    // command instead of silently registering a different global shortcut.
    mutating func restoreShortcuts() {
        guard let saved = shortcuts else { return }
        var restored = [String: String]()
        var used = Set<String>()
        for explicit in [true, false] {
            for id in ShortcutID.allCases where (saved[id.rawValue] != nil) == explicit {
                guard let key = shortcut(id), used.insert(key.binding).inserted else {
                    restored[id.rawValue] = ""
                    continue
                }
                if explicit { restored[id.rawValue] = key.binding }
            }
        }
        shortcuts = restored
    }

    func validateShortcuts() throws {
        guard let shortcuts else { return }
        let invalid = ToEError("快捷键无效，请重新录入组合键。")
        guard shortcuts.keys.allSatisfy({ ShortcutID(rawValue: $0) != nil }) else { throw invalid }
        var used = Set<String>()
        for id in ShortcutID.allCases where shortcuts[id.rawValue] != "" {
            guard let key = shortcut(id) else { throw invalid }
            guard used.insert(key.binding).inserted else {
                throw ToEError("快捷键 \(key.label) 重复，请换一个组合键。")
            }
        }
    }
}
