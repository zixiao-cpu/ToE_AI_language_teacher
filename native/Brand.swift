import AppKit

enum AppBrand {
    // Standalone test executables run without the application bundle.
    static let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "toe-AI"

    // Leave a gap between the crescent and the sun so both survive monochrome tinting.
    @MainActor static let menuIcon: NSImage = {
        let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
            let arc = NSBezierPath()
            arc.move(to: .init(x: 7.5, y: 1))
            arc.curve(to: .init(x: 1, y: 9.2), controlPoint1: .init(x: 4.2, y: 1.4), controlPoint2: .init(x: 1, y: 5.2))
            arc.curve(to: .init(x: 9, y: 17), controlPoint1: .init(x: 1, y: 13.8), controlPoint2: .init(x: 4.3, y: 17))
            arc.curve(to: .init(x: 17, y: 10), controlPoint1: .init(x: 13.3, y: 17), controlPoint2: .init(x: 16.6, y: 13.9))
            arc.curve(to: .init(x: 15.7, y: 9.4), controlPoint1: .init(x: 17.1, y: 9.1), controlPoint2: .init(x: 16.4, y: 8.8))
            arc.curve(to: .init(x: 7.6, y: 9.9), controlPoint1: .init(x: 13, y: 11.6), controlPoint2: .init(x: 10.2, y: 12.1))
            arc.curve(to: .init(x: 8, y: 2.2), controlPoint1: .init(x: 5.2, y: 7.8), controlPoint2: .init(x: 5.9, y: 4.1))
            arc.curve(to: .init(x: 7.5, y: 1), controlPoint1: .init(x: 8.7, y: 1.6), controlPoint2: .init(x: 8.4, y: 0.9))
            arc.close()
            NSColor.black.setFill()
            arc.fill()
            NSBezierPath(ovalIn: NSRect(x: 7.9, y: 1.6, width: 8, height: 8)).fill()
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = name
        return image
    }()
}
