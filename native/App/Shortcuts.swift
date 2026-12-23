import Carbon

/// Register only the two app commands. No keyboard monitoring is required.
@MainActor
final class Shortcuts {
    private var tokens: [EventHotKeyRef] = []
    private var handler: EventHandlerRef?
    private let action: (UInt32) -> Void
    private(set) var conflicts: [String] = []

    init(action: @escaping (UInt32) -> Void) {
        self.action = action
        var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let status = InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            guard let event, let context else { return OSStatus(eventNotHandledErr) }
            var hotKey = EventHotKeyID()
            let result = GetEventParameter(event, EventParamName(kEventParamDirectObject),
                EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &hotKey)
            guard result == noErr, hotKey.signature == 0x544F4531 else { return OSStatus(eventNotHandledErr) }
            MainActor.assumeIsolated {
                Unmanaged<Shortcuts>.fromOpaque(context).takeUnretainedValue().action(hotKey.id)
            }
            return noErr
        }, 1, &event, Unmanaged.passUnretained(self).toOpaque(), &handler)
        guard status == noErr else { conflicts = ["⌥ D", "⌥ S"]; return }
        for (code, id, label) in [(kVK_ANSI_D, 1, "⌥ D"), (kVK_ANSI_S, 2, "⌥ S")] {
            let key = EventHotKeyID(signature: 0x544F4531, id: UInt32(id))
            var token: EventHotKeyRef?
            let result = RegisterEventHotKey(UInt32(code), UInt32(optionKey), key, GetApplicationEventTarget(), 0, &token)
            if result == noErr, let token { tokens.append(token) } else { conflicts.append(label) }
        }
    }

    deinit {
        for token in tokens { UnregisterEventHotKey(token) }
        if let handler { RemoveEventHandler(handler) }
    }
}
