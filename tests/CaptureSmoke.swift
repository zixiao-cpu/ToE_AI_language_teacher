import AppKit

@main
struct CaptureSmoke {
    @MainActor static func main() async {
        precondition(!CaptureService.isSelectionGesture(start: .zero, end: .init(x: 1, y: 2), clicks: 1))
        precondition(CaptureService.isSelectionGesture(start: .zero, end: .init(x: -7, y: 0), clicks: 1))
        precondition(CaptureService.isSelectionGesture(start: .zero, end: .zero, clicks: 2))
        precondition(SelectionReader.isProtected("com.apple.Passwords"))
        precondition(SelectionReader.isProtected("com.agilebits.onepassword7"))
        precondition(SelectionReader.isProtected("com.bitwarden.desktop"))
        precondition(!SelectionReader.isProtected("com.apple.TextEdit"))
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
