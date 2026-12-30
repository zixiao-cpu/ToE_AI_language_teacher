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
        func report(_ name: String, _ value: String, _ start: ContinuousClock.Instant) {
            let seconds = start.duration(to: .now).components.seconds
            let line = "\(name) → \(value.prefix(200)) (\(seconds) s)\n"
            FileHandle.standardOutput.write(Data(line.utf8))
        }
        do {
            for (sample, target) in [("The release was delayed by two weeks.", Target.zh), ("我喜欢读书。", Target.en)] {
                let started = ContinuousClock.now
                let result = try await Translator(service).translate(sample, source: "auto", target: target)
                report(sample, result, started)
                let script = target == .zh ? #"\p{Han}"# : "[A-Za-z]"
                guard result.range(of: script, options: .regularExpression) != nil else { exit(1) }
            }
            let sample = QuestionRequest(source: "The sea was still half asleep.", history: [],
                                         question: "这里的 still 是什么意思？")
            let started = ContinuousClock.now
            let answer = try await Translator(service).answer(sample)
            report("问答", answer, started)
            let next = QuestionRequest(source: sample.source, history: [.init(question: sample.question, answer: answer)],
                                       question: "那把它去掉会有什么变化？")
            let followStart = ContinuousClock.now
            let followUp = try await Translator(service).answer(next)
            report("追问", followUp, followStart)
            for reply in [answer, followUp] {
                guard reply.range(of: #"\p{Han}"#, options: .regularExpression) != nil else { exit(1) }
            }
        } catch {
            print(error.localizedDescription)
            exit(1)
        }
    }
}
