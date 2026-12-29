import Foundation

typealias ChatMessage = (role: String, content: String)

// Keep the preview and the transmitted messages identical.
extension Array where Element == ChatMessage {
    var payload: [[String: String]] { map { ["role": $0.role, "content": $0.content] } }
}

/// The UI supplies completed pairs. Only user and assistant messages go to the model.
struct QuestionRequest: Codable {
    struct Turn: Codable {
        let question: String
        let answer: String
    }

    let source: String
    let history: [Turn]
    let question: String

    func messages() throws -> [ChatMessage] {
        let material = source.trimmingCharacters(in: .whitespacesAndNewlines)
        guard source.utf16.count <= Translator.limit else { throw ToEError("原文超过 8,000 字符，请缩短后提问。") }
        let current = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !current.isEmpty else { throw ToEError("请输入问题。") }
        guard question.utf16.count <= 2_000 else { throw ToEError("问题超过 2,000 字符，请缩短后发送。") }
        guard history.count <= 6, history.reduce(0, { $0 + $1.question.utf16.count + $1.answer.utf16.count }) <= 12_000,
              history.allSatisfy({ !$0.question.isEmpty && !$0.answer.isEmpty && $0.question.utf16.count <= 2_000 })
        else { throw ToEError("对话记录过长或不完整，请重新开始问答。") }

        var messages: [ChatMessage] = []
        for turn in history {
            messages.append(("user", turn.question))
            messages.append(("assistant", turn.answer))
        }
        messages.append(("user", current))
        if !material.isEmpty {
            // Like pasting the passage above the first retained question in a chat.
            messages[0].content = material + "\n\n" + messages[0].content
        }
        return messages
    }
}
