import AppKit
import SwiftUI

@MainActor
final class Overlay: ObservableObject {
    @Published var title = ""
    @Published var source = ""
    @Published var result = ""
    @Published var error = ""
    @Published var busy = false
    @Published var target = Target.zh
    @Published var copied = false
    var onOpen: () -> Void = {}
    var onCancel: () -> Void = {}
    var onTranslate: () -> Void = {}
    var onSwitchTarget: () -> Void = {}

    private var outside: Any?
    private var inside: Any?
    private var expire: Task<Void, Never>?
    private lazy var panel: NSPanel = {
        let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .floating
        panel.isMovableByWindowBackground = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        return panel
    }()

    func dismiss() {
        if let outside { NSEvent.removeMonitor(outside) }
        if let inside { NSEvent.removeMonitor(inside) }
        outside = nil
        inside = nil
        expire?.cancel()
        panel.orderOut(nil)
        panel.contentView = nil
        onCancel()
        onTranslate = {}
        onSwitchTarget = {}
        source = ""
        result = ""
        copied = false
        busy = false
        error = ""
    }

    func display(at point: NSPoint, button: Bool = false) {
        let screen = NSScreen.screens.first(where: { $0.frame.contains(point) }) ?? NSScreen.main
        guard let frame = screen?.visibleFrame else { return }
        let size = button ? NSSize(width: 38, height: 36) :
            NSSize(width: min(frame.width - 24, 396), height: min(frame.height - 24, 262))
        let position = ScreenGeometry.popupOrigin(anchor: NSRect(origin: point, size: .zero), size: size, visibleFrame: frame)
        panel.setFrame(NSRect(origin: position, size: size), display: false)
        panel.contentView = NSHostingView(rootView: Card(overlay: self, button: button).frame(width: size.width, height: size.height))
        panel.orderFrontRegardless()
        outside = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]) { [weak self] event in
            if event.type == .keyDown && event.keyCode != 53 { return }
            self?.dismiss()
        }
        inside = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown]) { [weak self] event in
            if event.type == .keyDown {
                if event.keyCode == 53 { self?.dismiss(); return nil }
            } else if event.window !== self?.panel {
                self?.dismiss()
            }
            return event
        }
        if button {
            expire = Task { [weak self] in
                try? await Task.sleep(for: .seconds(7))
                if !Task.isCancelled { self?.dismiss() }
            }
        }
    }

    func copy() {
        NSPasteboard.general.clearContents()
        copied = NSPasteboard.general.setString(result, forType: .string)
    }
}

private struct Card: View {
    @ObservedObject var overlay: Overlay
    let button: Bool
    private let accent = Color(red: 0.31, green: 0.35, blue: 0.88)

    var body: some View {
        if button {
            Button(action: overlay.onTranslate) {
                Image(systemName: "character.bubble.fill").font(.system(size: 19))
                    .foregroundStyle(.white).frame(width: 36, height: 34)
                    .background(accent.gradient, in: RoundedRectangle(cornerRadius: 10))
            }.buttonStyle(.plain).help("翻译所选文字")
        } else {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Image(systemName: "character.bubble.fill").foregroundStyle(accent)
                    Text(overlay.title).font(.headline)
                    Spacer()
                    if overlay.busy { ProgressView().controlSize(.small) }
                    Button(action: overlay.dismiss) { Image(systemName: "xmark").frame(width: 22, height: 22) }
                        .help("关闭")
                }
                if !overlay.source.isEmpty {
                    Text(verbatim: overlay.source).font(.system(size: 13)).foregroundStyle(.secondary)
                        .lineLimit(2).textSelection(.enabled)
                }
                Divider()
                ScrollView {
                    if !overlay.error.isEmpty {
                        Text(verbatim: overlay.error).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        Text(verbatim: overlay.busy && overlay.result.isEmpty ? "正在翻译…" : overlay.result)
                            .font(.system(size: 16)).lineSpacing(4).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                HStack {
                    Button(action: overlay.onOpen) {
                        Label(overlay.error.isEmpty ? "在主窗口打开" : "打开设置", systemImage: "arrow.up.right.square")
                    }.disabled(overlay.busy)
                    Spacer()
                    if !overlay.result.isEmpty && !overlay.busy {
                        Button(action: overlay.onSwitchTarget) {
                            Label(overlay.target == .zh ? "译成英文" : "译成中文", systemImage: "arrow.left.arrow.right")
                        }
                        Button(action: overlay.copy) {
                            Label(overlay.copied ? "已复制" : "复制译文", systemImage: overlay.copied ? "checkmark" : "doc.on.doc")
                        }.foregroundStyle(accent)
                    }
                }.font(.system(size: 13, weight: .medium))
            }
            .buttonStyle(.plain).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.primary.opacity(0.09)))
        }
    }
}
