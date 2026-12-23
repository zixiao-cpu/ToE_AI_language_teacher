import AppKit
import WebKit

/// Runs only in the separate test bundle. No global mouse monitoring, TCC
/// requests or clipboard reads. Only the app's own web view is snapshotted.
@MainActor enum SmokeCheck {
    static func run(_ main: WebWindow, hotkeysOK: Bool, overlay: Overlay,
                    translateSelection: @escaping (String, NSPoint) -> Void) {
        Task {
            do {
                let web = main.web
                try await wait(web, "!!document.querySelector('.toe-input textarea')")
                let native = try await web.evaluateJavaScript("!document.querySelector('.toe-screenshot').disabled")
                guard native as? Bool == true else { throw ToEError("Native bridge unavailable") }
                print("PASS WKWebView and preferences bridge. Global shortcuts registered:", hotkeysOK)
                main.show(["page": "settings"])
                try await wait(web, "!!document.querySelector('.toe-preferences')")
                _ = try await web.evaluateJavaScript("document.querySelector('.toe-model-line button').click()")
                try await wait(web, "document.querySelectorAll('select#toe-model option').length >= 2")
                _ = try await web.evaluateJavaScript("document.querySelector('.toe-actions [type=submit]').click()")
                try await wait(web, "document.querySelector('.toe-actions').textContent.includes('已保存')")
                print("PASS local model list and settings save")
                main.show(["page": "translate", "text": "The release was delayed by two weeks."])
                try await wait(web, "document.querySelector('.toe-input textarea')?.value.includes('two weeks')")
                _ = try await web.evaluateJavaScript("document.querySelector('.toe-input .toe-primary').click()")
                try await wait(web, "document.querySelector('.toe-output[aria-busy=false] .toe-result, .toe-output [role=alert]') != null", attempts: 1300)
                let translation = try await web.evaluateJavaScript("document.querySelector('.toe-result, .toe-output [role=alert]')?.textContent ?? ''")
                if let error = try await web.evaluateJavaScript("document.querySelector('.toe-output [role=alert]')?.textContent ?? ''") as? String, !error.isEmpty {
                    throw ToEError(error)
                }
                print("PASS translation from the UI:", translation as? String ?? "")
                try await Task.sleep(for: .milliseconds(250))
                let image = try await web.takeSnapshot(configuration: nil)
                if let data = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data) {
                    try bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: ".build/translation.png"))
                }
                main.window.close()
                try await Task.sleep(for: .milliseconds(120))
                guard !main.window.isVisible, NSApp.isRunning else { throw ToEError("Window did not close") }
                let point = NSScreen.main!.visibleFrame.origin.applying(CGAffineTransform(translationX: 160, y: 380))
                overlay.display(at: point, button: true)
                let sample = "我喜欢读书。"
                translateSelection(sample, point)
                try await waitForPopup(overlay, target: .zh)
                overlay.onSwitchTarget()
                try await waitForPopup(overlay, target: .en)
                let popupResult = overlay.result
                guard overlay.source == sample,
                      popupResult.range(of: "[A-Za-z]", options: .regularExpression) != nil,
                      let card = NSApp.windows.first(where: { $0 is NSPanel && $0.isVisible })?.contentView
                else { throw ToEError("Overlay missing or no English result") }
                print("PASS native popup retranslated the original into English:", popupResult)
                if let bitmap = card.bitmapImageRepForCachingDisplay(in: card.bounds) {
                    card.cacheDisplay(in: card.bounds, to: bitmap)
                    try bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: ".build/popup.png"))
                }
                overlay.onOpen()
                try await wait(web, "document.querySelector('.toe-output .toe-result')?.lang === 'en'")
                let reopened = try await web.evaluateJavaScript("document.querySelector('.toe-result').textContent")
                guard main.window.isVisible, reopened as? String == popupResult else { throw ToEError("Popup result lost") }
                print("PASS background lifecycle, floating card and reopen")
                exit(0)
            } catch {
                print("FAIL", error.localizedDescription)
                exit(1)
            }
        }
    }

    private static func waitForPopup(_ overlay: Overlay, target: Target) async throws {
        for _ in 0..<1300 {
            try await Task.sleep(for: .milliseconds(100))
            if !overlay.error.isEmpty { throw ToEError(overlay.error) }
            if overlay.target == target && !overlay.busy && !overlay.result.isEmpty { return }
        }
        throw ToEError("Popup translation timed out")
    }

    private static func wait(_ web: WKWebView, _ condition: String, attempts: Int = 80) async throws {
        for _ in 0..<attempts {
            if (try? await web.evaluateJavaScript("Boolean(\(condition))")) as? Bool == true { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        let description = try await web.evaluateJavaScript("JSON.stringify([document.title, typeof window.toeReceive, document.body?.innerText.slice(0, 120), document.readyState])")
        throw ToEError("Timeout waiting for \(condition)  \(String(describing: description))")
    }
}
