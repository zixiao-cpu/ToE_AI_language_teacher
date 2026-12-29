import AppKit
import SwiftUI

// Both panels follow the pointer across displays. Only a titled result panel
// can take keyboard focus, so a transient chooser leaves the source app active.
final class ToolPanel: NSPanel {
    override var canBecomeKey: Bool { styleMask.contains(.titled) }

    init(title: String? = nil) {
        let style: StyleMask = title == nil ? .borderless : [.titled, .closable, .resizable]
        let size = title == nil ? NSSize(width: 438, height: 116) : NSSize(width: 456, height: 460)
        super.init(contentRect: NSRect(origin: .zero, size: size), styleMask: style.union(.nonactivatingPanel),
                   backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        if let title {
            self.title = "\(AppBrand.name) · \(title)"
            contentMinSize = NSSize(width: 360, height: 360)
            isFloatingPanel = true
        } else {
            isOpaque = false
            backgroundColor = .clear
            hasShadow = true
            isMovableByWindowBackground = true
        }
    }

    func place(at point: NSPoint) {
        let screen = NSScreen.screens.first(where: { $0.frame.contains(point) }) ?? NSScreen.main
        guard let area = screen?.visibleFrame else { return }
        let size = NSSize(width: min(frame.width, area.width - 24), height: min(frame.height, area.height - 24))
        let origin = ScreenGeometry.popupOrigin(anchor: NSRect(origin: point, size: .zero), size: size, visibleFrame: area)
        setFrame(NSRect(origin: origin, size: size), display: false)
    }
}

// Only the chooser is transient. Opening a result transfers the source to an
// independent panel so editing, model requests and confirmation share one UI.
@MainActor final class Overlay {
    var onCancel: () -> Void = {}
    private(set) var actions: [MicroAction] = []
    private(set) var choose: (MicroAction) -> Void = { _ in }
    private var monitors: [Any] = []
    private lazy var panel = ToolPanel()

    func dismiss() {
        monitors.forEach(NSEvent.removeMonitor)
        monitors.removeAll()
        panel.orderOut(nil)
        panel.contentView = nil
        actions = []
        choose = { _ in }
        onCancel()
    }

    func display(at point: NSPoint, text: String, actions: [MicroAction], title: String,
                 onChoose: @escaping (MicroAction) -> Void, manage: @escaping () -> Void) {
        self.actions = actions
        choose = onChoose
        panel.place(at: point)
        let size = panel.frame.size
        let bar = Chooser(title: title, text: text, actions: actions, choose: onChoose, manage: { [weak self] in
            self?.dismiss()
            manage()
        }, close: { [weak self] in self?.dismiss() })
        panel.contentView = CardHost(rootView: bar.frame(width: size.width, height: size.height))
        panel.orderFrontRegardless()
        #if TOE_SMOKE
        // The fixture drives the chooser directly. Keep other apps' input out of the test.
        panel.ignoresMouseEvents = true
        #else
        let outside = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]) { [weak self] event in
            if event.type != .keyDown || event.keyCode == 53 { self?.dismiss() }
        }
        let inside = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown]) { [weak self] event in
            if event.type == .keyDown {
                if event.keyCode == 53 { self?.dismiss(); return nil }
            } else if event.window !== self?.panel, event.window?.level == .normal {
                self?.dismiss()
            }
            return event
        }
        monitors = [outside, inside].compactMap { $0 }
        #endif
    }
}

private final class CardHost<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

private struct Chooser: View {
    let title: String
    let text: String
    let actions: [MicroAction]
    let choose: (MicroAction) -> Void
    let manage: () -> Void
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Image(nsImage: AppBrand.menuIcon).renderingMode(.template).foregroundStyle(.indigo).accessibilityHidden(true)
                Text(title).font(.headline)
                Spacer()
                Button(action: close) { Image(systemName: "xmark").frame(width: 22, height: 22) }.help("关闭")
            }
            Text(verbatim: text).lineLimit(1).foregroundStyle(.secondary)
            HStack(spacing: 6) {
                ForEach(actions.prefix(4), id: \.id) { action in
                    Button { choose(action) } label: {
                        Text(verbatim: action.name).lineLimit(1).frame(maxWidth: .infinity, minHeight: 31)
                            .foregroundStyle(action == actions.first ? Color.white : Color.primary)
                            .background(action == actions.first ? Color.indigo : Color.primary.opacity(0.07),
                                        in: RoundedRectangle(cornerRadius: 8))
                    }.help(action.name)
                }
                if actions.isEmpty {
                    Button(title == "取文失败" ? "打开设置" : "管理可用动作", action: manage)
                } else {
                    Menu {
                        ForEach(actions.dropFirst(4), id: \.id) { action in Button(action.name) { choose(action) } }
                        Divider()
                        Button("管理动作…", action: manage)
                    } label: { Image(systemName: "ellipsis.circle").frame(width: 30, height: 30) }
                    .menuStyle(.borderlessButton).fixedSize().help("更多")
                }
            }
        }
        .buttonStyle(.plain).padding(.horizontal, 14).frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 15))
        .overlay(RoundedRectangle(cornerRadius: 15).strokeBorder(.primary.opacity(0.09)))
    }
}
