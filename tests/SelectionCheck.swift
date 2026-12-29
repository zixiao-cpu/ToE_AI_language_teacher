import AppKit

// Isolate the real Accessibility API check to a child process we own.
// Never query the user's frontmost window and never request new permissions.
@main struct SelectionCheck {
    private static let sample = "ToE selection fixture"
    @MainActor static func main() async throws {
        if CommandLine.arguments.contains("--fixture") {
            let app = NSApplication.shared
            app.setActivationPolicy(.accessory)
            let window = NSWindow(contentRect: NSRect(x: 80, y: 140, width: 480, height: 140),
                                  styleMask: [.titled], backing: .buffered, defer: false)
            window.title = "\(AppBrand.name) · 划词测试"
            let text = NSTextView(frame: window.contentView!.bounds)
            text.font = NSFont.systemFont(ofSize: 24)
            text.string = "Start: \(sample). End."
            window.contentView = text
            app.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
            window.makeFirstResponder(text)
            text.setSelectedRange((text.string as NSString).range(of: sample))
            DispatchQueue.main.asyncAfter(deadline: .now() + 12) { app.terminate(nil) }
            withExtendedLifetime(window) { app.run() }
            return
        }
        guard AXIsProcessTrusted() else {
            print("SKIP selection check. Accessibility permission not granted.")
            return
        }
        let fixture = Process()
        fixture.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        fixture.arguments = ["--fixture"]
        try fixture.run()
        defer { if fixture.isRunning { fixture.terminate() } }
        for _ in 0..<30 {
            try await Task.sleep(for: .milliseconds(100))
            guard fixture.isRunning else { break }
            if let text = try? await SelectionReader.read(pid: fixture.processIdentifier, at: nil) {
                guard text == sample else { break }
                print("PASS read exactly the selected text from a separate native text editor")
                return
            }
        }
        print("FAIL native text fixture not readable")
        fixture.terminate()
        exit(1)
    }
}
