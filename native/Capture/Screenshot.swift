import Foundation
import CoreGraphics
import Vision

struct Screenshot {
    private let image: Data
    private let blocks: [Block]
    var text: String { Self.readingOrder(blocks) }
    var canUseImage: Bool { image.count <= 12 * 1024 * 1024 }

    // Only the conversion view gets a transient original. Other actions get plain text.
    func conversionSource(local: Bool) throws -> [String: String] {
        var source = ["text": Self.readingOrder(blocks, preserveColumns: true)]
        if local, canUseImage {
            let mime = image.first == 0xff ? "jpeg" : "png"
            source["image"] = "data:image/\(mime);base64," + image.base64EncodedString()
        } else if blocks.isEmpty { throw CaptureError.noText }
        return source
    }

    /// Use the built-in interactive picker, which handles multiple displays,
    /// Retina scaling and Esc. No shell, clipboard read or background recording.
    @MainActor
    static func pickRegion() async throws -> Data {
        let files = FileManager.default
        let folder = files.temporaryDirectory.appendingPathComponent("toe-" + UUID().uuidString, isDirectory: true)
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: false,
                                      attributes: [.posixPermissions: 0o700])
        } catch {
            throw CaptureError.screenshotFailed
        }
        // This scope ends before Vision starts, including on errors and cancellation.
        defer { try? files.removeItem(at: folder) }
        let url = folder.appendingPathComponent("region.png")
        let picker = Process()
        picker.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        picker.arguments = ["-i", "-s", "-x", "-t", "png", url.path]
        picker.standardInput = FileHandle.nullDevice
        picker.standardOutput = FileHandle.nullDevice
        picker.standardError = FileHandle.nullDevice

        let status: Int32 = try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                picker.terminationHandler = { continuation.resume(returning: $0.terminationStatus) }
                do {
                    try picker.run()
                } catch {
                    picker.terminationHandler = nil
                    continuation.resume(throwing: CaptureError.screenshotFailed)
                }
            }
        } onCancel: {
            Task { @MainActor in
                if picker.isRunning { picker.terminate() }
            }
        }
        try Task.checkCancellation()
        guard CGPreflightScreenCaptureAccess() else { throw CaptureError.screenDenied }
        // Esc leaves no file. A partially written image is a failure, not cancellation.
        if (status == 0 || status == 1), !files.fileExists(atPath: url.path) {
            throw CancellationError()
        }
        guard status == 0, let data = try? Data(contentsOf: url), !data.isEmpty else {
            throw CaptureError.screenshotFailed
        }
        return data
    }

    init(_ image: Data) async throws {
        self.image = image
        try Task.checkCancellation()
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        do {
            let languages = try request.supportedRecognitionLanguages()
            request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"].filter(languages.contains)
            try VNImageRequestHandler(data: image, options: [:]).perform([request])
        } catch {
            try Task.checkCancellation()
            throw CaptureError.recognitionFailed
        }
        try Task.checkCancellation()
        blocks = (request.results ?? []).compactMap { observation -> Block? in
            guard let text = observation.topCandidates(1).first?.string
                .trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
            return Block(rect: observation.boundingBox, text: text)
        }
    }

    struct Block {
        let rect: CGRect
        let text: String
    }

    // Vision uses a bottom-left origin and may split one line into several observations.
    static func readingOrder(_ blocks: [Block], preserveColumns: Bool = false) -> String {
        var lines: [[Block]] = []
        for block in blocks.sorted(by: { $0.rect.midY > $1.rect.midY }) {
            if let first = lines.last?.first?.rect,
               first.midY - block.rect.midY <= min(first.height, block.rect.height) / 2 {
                lines[lines.count - 1].append(block)
            } else {
                lines.append([block])
            }
        }
        return lines.map { line in
            let row = line.sorted { $0.rect.minX < $1.rect.minX }
            var value = row[0].text
            for (left, right) in zip(row, row.dropFirst()) {
                let width = min(left.rect.width / CGFloat(left.text.count), right.rect.width / CGFloat(right.text.count))
                let gap = right.rect.minX - left.rect.maxX
                value += (preserveColumns && gap > width * 2 ? "\t" : " ") + right.text
            }
            return value
        }.joined(separator: "\n")
    }
}
