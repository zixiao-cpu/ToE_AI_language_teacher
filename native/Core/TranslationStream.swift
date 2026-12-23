import Foundation

/// LM Studio can return HTTP 200 followed by an SSE error instead of a choice.
/// Never relay a server message verbatim. It can include the input or credentials.
enum ModelFailure: LocalizedError {
    case template, context, generation

    static func parse(_ data: Data) -> ModelFailure? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let error = object["error"], !(error is NSNull) else { return nil }
        let detail = (error as? [String: Any])?["message"] as? String ?? error as? String ?? ""
        let message = detail.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if message.hasPrefix("error rendering prompt with jinja template") { return .template }
        if message.contains("context length") || message.contains("context window") { return .context }
        return .generation
    }

    var errorDescription: String? {
        switch self {
        case .template: return "模型的对话模板解析失败。请在设置中换一个模型，或在模型服务中修复提示模板。"
        case .context: return "模型的上下文长度不足。请缩短原文或调大模型的上下文长度。"
        case .generation: return "模型生成译文失败。请检查模型服务的运行状态，或在设置中换一个模型。"
        }
    }
}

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
        let response: ChatResponse
        do {
            response = try JSONDecoder().decode(ChatResponse.self, from: data)
        } catch {
            guard let failure = ModelFailure.parse(data) else { throw error }
            // A retry must never append to a translation that has already started.
            guard text.isEmpty else { throw ToEError(failure.localizedDescription) }
            throw failure
        }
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
