import Foundation

// An opt-in end-to-end check. Only sends fixed examples and one follow-up to loopback.
@main struct LocalModel {
    static func main() async throws {
        var settings = Settings()
        let env = ProcessInfo.processInfo.environment
        if let base = env["TOE_TEST_URL"] { settings.baseURL = base }
        settings.model = env["TOE_TEST_MODEL"] ?? ""
        try settings.validate()
        let service = Service(settings: settings, key: "")
        do {
            for (sample, target) in [("The release was delayed by two weeks.", Target.zh), ("我喜欢读书。", Target.en)] {
                let result = try await Translator(service).translate(sample, source: "auto", target: target)
                print("\(sample) → \(result)")
                let script = target == .zh ? #"\p{Han}"# : "[A-Za-z]"
                guard result.range(of: script, options: .regularExpression) != nil else { exit(1) }
            }
            let sample = QuestionRequest(source: "The sea was still half asleep.", history: [],
                                         question: "这里的 still 是什么意思？")
            let answer = try await Translator(service).answer(sample)
            let next = QuestionRequest(source: sample.source, history: [.init(question: sample.question, answer: answer)],
                                       question: "那把它去掉会有什么变化？")
            let followUp = try await Translator(service).answer(next)
            for reply in [answer, followUp] {
                print("问答 → \(reply)")
                guard reply.range(of: #"\p{Han}"#, options: .regularExpression) != nil else { exit(1) }
            }
        } catch {
            print(error.localizedDescription)
            exit(1)
        }
    }
}
