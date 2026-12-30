import AppKit

@main
struct CaptureSmoke {
    @MainActor static func main() async throws {
        typealias Gesture = CaptureService.SelectionGesture
        let gesture = Gesture(start: .zero, pid: 42, flags: [])!
        precondition(!gesture.accepts(end: .init(x: 1, y: 2), clicks: 1, pid: 42, flags: []))
        precondition(gesture.accepts(end: .init(x: -7, y: 0), clicks: 1, pid: 42, flags: []))
        precondition(gesture.accepts(end: .zero, clicks: 2, pid: 42, flags: []))
        precondition(!gesture.accepts(end: .zero, clicks: 2, pid: 9, flags: []))
        precondition(!gesture.accepts(end: .zero, clicks: 2, pid: nil, flags: []))
        precondition(Gesture(start: .zero, pid: nil, flags: []) == nil)
        for modifier: NSEvent.ModifierFlags in [.command, .option, .control] {
            precondition(Gesture(start: .zero, pid: 42, flags: modifier) == nil)
            precondition(!gesture.accepts(end: .zero, clicks: 2, pid: 42, flags: modifier))
        }
        let point = NSPoint(x: -1200, y: 1100)
        let flipped = CaptureService.flipped(point, top: 960)
        precondition(flipped == NSPoint(x: -1200, y: -140) && CaptureService.flipped(flipped, top: 960) == point)
        precondition(SelectionReader.isProtected("com.apple.Passwords"))
        precondition(SelectionReader.isProtected("com.agilebits.onepassword7"))
        precondition(SelectionReader.isProtected("com.1Password"))
        precondition(SelectionReader.isProtected("com.bitwarden.desktop"))
        precondition(!SelectionReader.isProtected("com.1PasswordUnrelated"))
        precondition(!SelectionReader.isProtected("com.apple.TextEdit"))
        let service = CaptureService()
        try await service.withRegionCapture {
            do {
                try await service.withRegionCapture { preconditionFailure("Overlapping capture") }
            } catch CaptureError.captureInProgress {}
            precondition(service.capturing)
        }
        precondition(!service.capturing)
        let task = Task {
            try await service.withRegionCapture {
                withUnsafeCurrentTask { $0?.cancel() }
            }
        }
        do { try await task.value; preconditionFailure("Cancelled capture succeeded") }
        catch is CancellationError {}
        precondition(!service.capturing)
        print("PASS overlapping capture, cancellation, cross-app gestures and secondary-display coordinates")
        let lines = Screenshot.readingOrder([
            .init(rect: .init(x: 0, y: 0, width: 2, height: 1), text: "world."),
            .init(rect: .init(x: 4, y: 2.1, width: 2, height: 1), text: "the"),
            .init(rect: .init(x: 0, y: 2, width: 2, height: 1), text: "Hello")
        ])
        precondition(lines == "Hello the\nworld.")
        let cells: [Screenshot.Block] = [
            .init(rect: .init(x: 7, y: 0, width: 1, height: 1), text: "45"),
            .init(rect: .init(x: 0, y: 0, width: 2, height: 1), text: "Jan")
        ]
        precondition(Screenshot.readingOrder(cells, preserveColumns: true) == "Jan\t45")
        precondition(Screenshot.readingOrder(cells) == "Jan 45")
        print("PASS gestures, protected apps, reading order")
        do {
            let region = try await Screenshot(sampleImage(["Translation for everyone", "本机文字识别"]))
            let text = region.text
            let local = try region.conversionSource(local: true)
            let cloud = try region.conversionSource(local: false)
            precondition(local["image"]?.hasPrefix("data:image/png;base64,") == true && cloud["image"] == nil)
            print("OCR:", text)
            guard text.contains("Translation for everyone"), text.contains("本机文字识别") else { exit(2) }
            print("PASS English and Chinese OCR")
            let jpeg = try await Screenshot(sampleImage(["Orientation test", "本机文字识别"], mirroredJPEG: true))
            let original = try jpeg.conversionSource(local: true)
            let textOnly = try jpeg.conversionSource(local: false)
            precondition(original["image"]?.hasPrefix("data:image/jpeg;base64,") == true)
            precondition(textOnly["image"] == nil && jpeg.text.contains("Orientation test") && jpeg.text.contains("本机文字识别"))
            print("PASS mirrored JPEG orientation and text-only cloud conversion")
        } catch {
            print("OCR failure:", error)
            exit(3)
        }
        do {
            let blank = try await Screenshot(sampleImage([]))
            let source = try blank.conversionSource(local: true)
            precondition(source["image"] != nil && blank.text.isEmpty)
            _ = try blank.conversionSource(local: false)
            exit(4)
        } catch CaptureError.noText {
            print("PASS blank image")
        } catch {
            print("Blank image failure:", error)
            exit(5)
        }
    }
}
