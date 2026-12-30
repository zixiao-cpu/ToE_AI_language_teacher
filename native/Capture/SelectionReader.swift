import AppKit
import ApplicationServices
import Carbon

enum SelectionReader {
    private static let blockedIdentifiers = [
        "com.apple.passwords", "com.apple.keychainaccess", "com.apple.loginwindow",
        "com.apple.securityagent", "com.agilebits.", "com.1password.", "com.bitwarden.",
        "org.keepassxc.", "com.lastpass.", "com.dashlane.", "com.nordpass.",
        "me.proton.pass", "com.enpass.", "com.markmcguill.strongbox"
    ]

    static func isProtected(_ bundleID: String?) -> Bool {
        guard let bundleID else { return false }
        let id = bundleID.lowercased()
        return blockedIdentifiers.contains { prefix in
            id.hasPrefix(prefix) || (prefix.hasSuffix(".") && id == prefix.dropLast())
        }
    }

    // AX is synchronous IPC. Keep it off the UI actor and bound waits on unresponsive apps.
    static func read(pid: pid_t, at point: CGPoint?) async throws -> String {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.2)
        var target: AXUIElement?
        if let point {
            // A drag belongs to the control under the pointer. Falling back to a
            // different focused editor could accidentally send its old selection.
            AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &target)
        } else {
            target = try child(app, kAXFocusedUIElementAttribute)
        }

        // Web content may expose a selected range on the enclosing web area.
        // Check the whole accessible path for protected elements before reading.
        var path: [AXUIElement] = []
        while let element = target, path.count < 7 {
            try Task.checkCancellation()
            AXUIElementSetMessagingTimeout(element, 0.2)
            let role = try attribute(element, kAXRoleAttribute) as? String
            let subrole = try attribute(element, kAXSubroleAttribute) as? String
            let secure = try attribute(element, NSAccessibility.Attribute.containsProtectedContent.rawValue) as? Bool
            if secure == true || role == kAXSecureTextFieldSubrole || subrole == kAXSecureTextFieldSubrole {
                throw CaptureError.protectedContent
            }
            guard let role, role != kAXApplicationRole, role != kAXWindowRole else { break }
            path.append(element)
            target = try child(element, kAXParentAttribute)
        }

        for element in path {
            try Task.checkCancellation()
            guard !IsSecureEventInputEnabled() else { throw CaptureError.protectedContent }
            if let selection = try selectedText(in: element) { return selection }
        }
        throw CaptureError.noSelection
    }

    private static func selectedText(in element: AXUIElement) throws -> String? {
        if let direct = clean(try attribute(element, kAXSelectedTextAttribute)) { return direct }
        // Request only the selected range, never the entire text field.
        for (rangeName, stringName) in [
            (kAXSelectedTextRangeAttribute, kAXStringForRangeParameterizedAttribute),
            // Older macOS SDKs omit the AXWebConstants declarations.
            ("AXSelectedTextMarkerRange", "AXStringForTextMarkerRange")
        ] {
            guard let range = try attribute(element, rangeName) else { continue }
            var value: CFTypeRef?
            if AXUIElementCopyParameterizedAttributeValue(element, stringName as CFString, range, &value) == .success,
               let text = clean(value) { return text }
        }
        return nil
    }

    private static func clean(_ raw: CFTypeRef?) -> String? {
        guard let text = (raw as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else { return nil }
        return text
    }

    private static func child(_ element: AXUIElement, _ name: String) throws -> AXUIElement? {
        guard let value = try attribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else {
            return nil
        }
        return (value as! AXUIElement)
    }

    private static func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef? {
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, name as CFString, &value) {
        case .success: return value
        case .noValue, .attributeUnsupported, .notImplemented: return nil
        case .apiDisabled: throw CaptureError.accessibilityDenied
        default: throw CaptureError.noSelection
        }
    }
}
