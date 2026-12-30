import AppKit

// The original includes a transparent margin. The web UI uses the 128px export.
let logo = NSImage(contentsOfFile: "native/Resources/toe-AI.png")!
let directory = URL(fileURLWithPath: CommandLine.arguments[1])
let web = CommandLine.arguments.contains("--web")
for points in web ? [192, 512] : [16, 32, 128, 256, 512] {
    for scale in web ? [1] : [1, 2] {
        let pixels = points * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
            samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let rect = NSRect(x: 0, y: 0, width: pixels, height: pixels)
        NSGraphicsContext.current?.imageInterpolation = .high
        // Its tile occupies 86.4% of the canvas. Fit the Dock's 82.4% footprint.
        let pad = CGFloat(pixels) * 0.024
        logo.draw(in: rect.insetBy(dx: pad, dy: pad))
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 1 ? "" : "@2x"
        let url = directory.appendingPathComponent("icon_\(points)x\(points)\(suffix).png")
        try bitmap.representation(using: .png, properties: [:])!.write(to: url)
    }
}
