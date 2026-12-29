import AppKit
import Carbon

extension KeyboardShortcut {
    private static let modifiersByName: [String: (NSEvent.ModifierFlags, Int)] = [
        "Control": (.control, controlKey), "Alt": (.option, optionKey),
        "Shift": (.shift, shiftKey), "Meta": (.command, cmdKey),
    ]
    var carbonFlags: UInt32 {
        flags.reduce(0) { $0 | UInt32(Self.modifiersByName[$1]!.1) }
    }

    static func recorded(_ event: NSEvent) -> String {
        if event.keyCode == kVK_Escape { return "Escape" }
        let modifiers = modifiers.filter { event.modifierFlags.contains(modifiersByName[$0]!.0) }
        return (modifiers + [code(for: event.keyCode) ?? "Unknown"]).joined(separator: "+")
    }
}

/// Register only explicit global commands. Bindings, not actions, own Carbon
/// tokens so two actions can swap keys without losing either registration.
@MainActor
final class Shortcuts {
    private var tokens: [String: (id: UInt32, ref: EventHotKeyRef)] = [:]
    private var commands: [String: ShortcutID] = [:]
    private var held = Set<UInt32>()
    private var nextID: UInt32 = 0
    private var handler: EventHandlerRef?
    private let action: (ShortcutID, String) -> Void
    private(set) var conflicts: [String] = []

    init(action: @escaping (ShortcutID, String) -> Void) {
        self.action = action
        var events = [kEventHotKeyPressed, kEventHotKeyReleased].map {
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32($0))
        }
        InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            guard let event, let context else { return OSStatus(eventNotHandledErr) }
            var hotKey = EventHotKeyID()
            let result = GetEventParameter(event, EventParamName(kEventParamDirectObject),
                EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &hotKey)
            guard result == noErr, hotKey.signature == 0x544F4531 else { return OSStatus(eventNotHandledErr) }
            MainActor.assumeIsolated {
                Unmanaged<Shortcuts>.fromOpaque(context).takeUnretainedValue()
                    .handle(hotKey.id, pressed: GetEventKind(event) == kEventHotKeyPressed)
            }
            return noErr
        }, events.count, &events, Unmanaged.passUnretained(self).toOpaque(), &handler)
    }

    private func handle(_ id: UInt32, pressed: Bool) {
        guard pressed else { held.remove(id); return }
        guard let binding = tokens.first(where: { $0.value.id == id })?.key,
              let command = commands[binding], held.insert(id).inserted else { return }
        action(command, binding)
    }

    private func register(_ key: KeyboardShortcut) -> Bool {
        if tokens[key.binding] != nil { return true }
        guard handler != nil else { return false }
        nextID += 1
        let id = EventHotKeyID(signature: 0x544F4531, id: nextID)
        var token: EventHotKeyRef?
        let result = RegisterEventHotKey(key.keyCode, key.carbonFlags, id, GetApplicationEventTarget(),
                                         OptionBits(kEventHotKeyExclusive), &token)
        guard result == noErr, let token else { return false }
        tokens[key.binding] = (nextID, token)
        return true
    }

    // Reserve new keys before writing preferences. Reconcile with the saved
    // settings even on failure, so an occupied key never drops the old keys.
    func reserveChanges(from current: Settings, to draft: Settings) throws {
        try draft.validateShortcuts()
        for id in ShortcutID.global {
            guard let key = draft.shortcut(id), key.binding != current.shortcut(id)?.binding else { continue }
            guard register(key) else { throw ToEError("无法注册 \(key.label)，请检查是否被占用或换一个快捷键。") }
        }
    }

    func apply(_ settings: Settings, paused: Bool) {
        commands.removeAll()
        conflicts.removeAll()
        for id in ShortcutID.global where !paused || id == .toggle {
            guard let key = settings.shortcut(id) else { continue }
            if register(key) { commands[key.binding] = id }
            else { conflicts.append(key.label) }
        }
        for (binding, token) in tokens where commands[binding] == nil {
            UnregisterEventHotKey(token.ref)
            held.remove(token.id)
            tokens[binding] = nil
        }
    }

    #if TOE_SMOKE
    func registration(_ command: ShortcutID) -> EventHotKeyID? {
        guard let binding = commands.first(where: { $0.value == command })?.key,
              let token = tokens[binding] else { return nil }
        return EventHotKeyID(signature: 0x544F4531, id: token.id)
    }
    #endif

    deinit {
        for token in tokens.values { UnregisterEventHotKey(token.ref) }
        if let handler { RemoveEventHandler(handler) }
    }
}
