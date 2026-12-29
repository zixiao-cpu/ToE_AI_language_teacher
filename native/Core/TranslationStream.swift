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
        case .generation: return "模型生成失败。请检查模型服务的运行状态，或在设置中换一个模型。"
        }
    }
}

/// Feed bytes, not AsyncBytes.lines, which omits empty SSE delimiters.
struct TranslationStream {
    let streaming: Bool
    let format: APIFormat
    private let decoder = JSONDecoder()
    private var parser = SSEParser()
    private var line = Data()
    private var size = 0
    private var text = ""
    private(set) var done = false

    init(streaming: Bool, format: APIFormat = .chat) {
        self.streaming = streaming
        self.format = format
    }

    // Leading and trailing tabs are empty spreadsheet cells.
    private static let padding = CharacterSet.whitespacesAndNewlines.subtracting(CharacterSet(charactersIn: "\t"))
    var visible: String {
        let result = text.trimmingCharacters(in: Self.padding)
        // Some local chat templates prepend a separate reasoning block.
        if "<think>".hasPrefix(result) { return "" }
        if result.hasPrefix("<think>") {
            guard let end = result.range(of: "</think>") else { return "" }
            return result[end.upperBound...].trimmingCharacters(in: Self.padding)
        }
        return result
    }

    private mutating func accept(_ data: Data) throws -> Bool {
        if format != .chat { return try acceptNative(data) }
        if data == Data("[DONE]".utf8) {
            done = true
            return false
        }
        let response: ChatResponse
        do {
            response = try decoder.decode(ChatResponse.self, from: data)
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

    // Keep the framing, size limit, reasoning filter and interruption checks
    // identical for every API. Only a protocol's terminal event ends its stream.
    private mutating func acceptNative(_ data: Data) throws -> Bool {
        typealias Object = [String: Any]
        let incompatible = ToEError("服务回复格式不兼容，请检查渠道的接口协议。")
        let incomplete = ToEError("模型提前停止，请缩短内容或更换模型。")
        guard let event = try? JSONSerialization.jsonObject(with: data) as? Object else { throw incompatible }
        if let failure = ModelFailure.parse(data) { throw failure }
        let type = event["type"] as? String ?? ""
        let delta = event["delta"] as? Object
        var part = ""
        switch format {
        case .chat: throw incompatible
        case .responses:
            if ["response.incomplete", "response.failed", "error"].contains(type) { throw incomplete }
            if type == "response.output_text.delta" || type == "response.refusal.delta" {
                part = event["delta"] as? String ?? ""
            } else if type == "response.completed" || !streaming {
                let response = event["response"] as? Object ?? event
                guard (response["status"] as? String ?? "completed") == "completed" else { throw incomplete }
                if text.isEmpty {
                    for item in response["output"] as? [Object] ?? [] where item["type"] as? String == "message" {
                        for block in item["content"] as? [Object] ?? [] {
                            if block["type"] as? String == "output_text" { part += block["text"] as? String ?? "" }
                            if block["type"] as? String == "refusal" { part += block["refusal"] as? String ?? "" }
                        }
                    }
                }
                done = true
            }
        case .anthropic:
            if type == "error" { throw ModelFailure.generation }
            if let reason = (delta ?? event)["stop_reason"] as? String,
               !["end_turn", "stop_sequence", "refusal"].contains(reason) { throw incomplete }
            if !streaming {
                for block in event["content"] as? [Object] ?? [] where block["type"] as? String == "text" {
                    part += block["text"] as? String ?? ""
                }
            } else if type == "content_block_delta", delta?["type"] as? String == "text_delta" {
                part = delta?["text"] as? String ?? ""
            } else if type == "message_stop" { done = true }
        case .gemini:
            if (event["promptFeedback"] as? Object)?["blockReason"] != nil { throw incomplete }
            guard let candidate = (event["candidates"] as? [Object])?.first else {
                if event["usageMetadata"] != nil { return false }
                throw incompatible
            }
            if let reason = candidate["finishReason"] as? String {
                guard reason == "STOP" else { throw incomplete }
                done = true
            }
            let content = candidate["content"] as? Object
            for block in content?["parts"] as? [Object] ?? [] where block["thought"] as? Bool != true {
                part += block["text"] as? String ?? ""
            }
        }
        text += part
        return !part.isEmpty
    }

    mutating func push(_ byte: UInt8) throws -> Bool {
        size += 1
        guard size <= 2_000_000 else { throw ToEError("服务回复过大，已停止接收。") }
        if streaming && byte == 10 { return try consumeLine() }
        line.append(byte)
        return false
    }

    private mutating func consumeLine() throws -> Bool {
        defer { line.removeAll(keepingCapacity: true) }
        guard let event = parser.consume(String(decoding: line, as: UTF8.self)) else { return false }
        return try accept(Data(event.utf8))
    }

    mutating func finish() throws -> String {
        if !streaming {
            _ = try accept(line)
        } else if !done {
            if !line.isEmpty { _ = try consumeLine() }
            if let event = parser.finish() { _ = try accept(Data(event.utf8)) }
            guard done else { throw ToEError("模型回复尚未完成时连接已断开，请重试。") }
        }
        let result = visible
        guard !result.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw ToEError("模型没有返回内容，请检查模型设置。") }
        return result
    }
}
