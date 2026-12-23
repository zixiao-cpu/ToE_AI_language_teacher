// Adapted from Flow Translate, Sources/FlowCore/Core.swift (MIT).
// https://github.com/xyizhan/flow-translate/blob/6644b924cd1af9c19f2562512ce25993fd825705/Sources/FlowCore/Core.swift
// Copyright (c) 2026 Flow Translate contributors. See FlowTranslate.LICENSE.
import Foundation
import CoreGraphics

/// Event framing is separate from JSON: proxies can split tokens across data lines.
public struct SSEParser {
    private var dataLines: [String] = []
    public init() {}
    public mutating func consume(_ line: String) -> String? {
        let line = line.hasSuffix("\r") ? String(line.dropLast()) : line
        if line.isEmpty { return finish() }
        if line.hasPrefix("data:") {
            var data = String(line.dropFirst(5))
            if data.hasPrefix(" ") { data.removeFirst() }
            dataLines.append(data)
        }
        return nil
    }
    public mutating func finish() -> String? {
        guard !dataLines.isEmpty else { return nil }
        let value = dataLines.joined(separator: "\n")
        dataLines.removeAll(keepingCapacity: true)
        return value
    }
}

public struct ChatResponse: Decodable {
    public struct Choice: Decodable {
        public struct Content: Decodable { public let content: String? }
        public let delta: Content?
        public let message: Content?
        public let text: String? // Plain completions, added for local template compatibility.
        public let finish_reason: String?
    }
    public let choices: [Choice]
    public var text: String { choices.first?.delta?.content ?? choices.first?.message?.content ?? choices.first?.text ?? "" }
    public var finishReason: String? { choices.first?.finish_reason }
}

public enum ScreenGeometry {
    public static func popupOrigin(anchor: CGRect, size: CGSize, visibleFrame: CGRect) -> CGPoint {
        let margin: CGFloat = 12
        var x = anchor.maxX + margin
        if x + size.width > visibleFrame.maxX - margin { x = anchor.minX - size.width - margin }
        x = max(visibleFrame.minX + margin, min(x, visibleFrame.maxX - size.width - margin))
        let y = max(visibleFrame.minY + margin, min(anchor.maxY - size.height, visibleFrame.maxY - size.height - margin))
        return CGPoint(x: x, y: y)
    }
}
