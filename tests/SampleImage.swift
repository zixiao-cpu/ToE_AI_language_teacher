import AppKit
import CoreGraphics
import CoreText
import ImageIO
import UniformTypeIdentifiers

func sampleImage(_ strings: [String]) -> Data {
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
