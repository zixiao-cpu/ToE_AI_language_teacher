import Foundation

/// Feed bytes, not AsyncBytes.lines, which omits empty SSE delimiters.
struct TranslationStream {
    let streaming: Bool
    private var parser = SSEParser()
    private var line = Data()
    private var size = 0
    private var text = ""
    private(set) var done = false

    init(streaming: Bool) { self.streaming = streaming }

    var visible: String {
        let result = text.trimmingCharacters(in: .whitespacesAndNewlines)
        // Some local chat templates prepend a separate reasoning block.
        if "<think>".hasPrefix(result) { return "" }
        if result.hasPrefix("<think>") {
            guard let end = result.range(of: "</think>") else { return "" }
            return result[end.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return result
    }

    private mutating func accept(_ data: Data) throws -> Bool {
        if data == Data("[DONE]".utf8) {
            done = true
            return false
        }
        let response = try JSONDecoder().decode(ChatResponse.self, from: data)
        if let reason = response.finishReason, !reason.isEmpty {
            guard reason == "stop" else { throw ToEError("模型提前停止，请缩短原文或检查模型设置。") }
            done = true
        }
        text += response.text
        return !response.text.isEmpty
    }

    mutating func push(_ byte: UInt8) throws -> Bool {
        size += 1
        guard size <= 2_000_000 else { throw ToEError("服务回复过大，已停止接收。") }
        if streaming && byte == 10 {
            defer { line.removeAll(keepingCapacity: true) }
            if let event = parser.consume(String(decoding: line, as: UTF8.self)) {
                return try accept(Data(event.utf8))
            }
        } else {
            line.append(byte)
        }
        return false
    }

    mutating func finish() throws -> String {
        if !streaming {
            _ = try accept(line)
        } else if !done {
            if !line.isEmpty, let event = parser.consume(String(decoding: line, as: UTF8.self)) {
                _ = try accept(Data(event.utf8))
            }
            if let event = parser.finish() { _ = try accept(Data(event.utf8)) }
            guard done else { throw ToEError("译文尚未完成时连接已断开，请重试。") }
        }
        guard !visible.isEmpty else { throw ToEError("模型没有返回译文，请检查模型设置。") }
        return visible
    }
}
