import AppKit
import CoreGraphics
import CoreText
import ImageIO
import UniformTypeIdentifiers

@main
struct CaptureSmoke {
    static func makeImage(_ strings: [String]) -> Data {
        let ctx = CGContext(data: nil, width: 1180, height: 240, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(CGColor(gray: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: 1180, height: 240))
        for (index, text) in strings.enumerated() {
            let font = CTFontCreateWithName((index == 0 ? "Helvetica" : "PingFangSC-Regular") as CFString, 56, nil)
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1)
            ]))
            ctx.textPosition = CGPoint(x: 42, y: 150 - index * 90)
            CTLineDraw(line, ctx)
        }
        let data = NSMutableData()
        let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
        precondition(CGImageDestinationFinalize(dest))
        return data as Data
    }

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
        print("PASS gestures, protected apps, reading order")
        do {
            let text = try await Screenshot.recognize(makeImage(["Translation for everyone", "英语阅读练习"]))
            print("OCR:", text)
            guard text.contains("Translation for everyone"), text.contains("英语阅读练习") else { exit(2) }
            print("PASS English and Chinese OCR")
        } catch {
            print("OCR failure:", error)
            exit(3)
        }
        do {
            _ = try await Screenshot.recognize(makeImage([]))
            exit(4)
        } catch CaptureError.noText {
            print("PASS blank image")
        } catch {
            print("Blank image failure:", error)
            exit(5)
        }
    }
}
