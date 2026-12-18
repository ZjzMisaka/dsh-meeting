// Caption overlay for macOS: a borderless, transparent, always-on-top panel that
// mirrors the Windows WPF sidecar's protocol. It joins every Space (including
// full-screen apps), ignores the mouse by default, and becomes draggable when
// --drag 1 is passed. Captions arrive over the engine's /ingest WebSocket and
// are caught up from GET /captions after a reconnect.

import AppKit
import Foundation

// MARK: - Caption state

struct DiffSpan {
    let op: String
    let text: String
}

final class AICorrection {
    var text: String
    var diff: [DiffSpan]

    init(text: String, diff: [DiffSpan]) {
        self.text = text
        self.diff = diff
    }

    convenience init?(json: Any) {
        guard let object = json as? [String: Any], let text = object["text"] as? String else { return nil }
        let diff = (object["diff"] as? [[String: Any]])?.compactMap { item -> DiffSpan? in
            guard let op = item["op"] as? String, let text = item["text"] as? String else { return nil }
            return DiffSpan(op: op, text: text)
        } ?? []
        self.init(text: text, diff: diff)
    }
}

struct VoiceMatch {
    let profileId: String
    let name: String
    let score: Double
    let margin: Double

    init?(json: Any) {
        guard let object = json as? [String: Any], let name = object["name"] as? String else { return nil }
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { return nil }
        self.profileId = object["profileId"] as? String ?? ""
        self.name = clean
        self.score = (object["score"] as? NSNumber)?.doubleValue ?? 0
        self.margin = (object["margin"] as? NSNumber)?.doubleValue ?? 0
    }
}

final class Caption {
    var seq: Int
    var id: String
    var text: String
    var translations: [String: String]?
    var translation: String?
    var ai: AICorrection?
    var voiceMatch: VoiceMatch?

    init(
        seq: Int,
        id: String,
        text: String,
        translations: [String: String]?,
        translation: String?,
        ai: AICorrection?,
        voiceMatch: VoiceMatch?
    ) {
        self.seq = seq
        self.id = id
        self.text = text
        self.translations = translations
        self.translation = translation
        self.ai = ai
        self.voiceMatch = voiceMatch
    }

    convenience init?(json: Any) {
        guard let object = json as? [String: Any] else { return nil }
        let seq = (object["seq"] as? NSNumber)?.intValue ?? 0
        let id = object["id"] as? String ?? ""
        let text = object["text"] as? String ?? ""
        let translations = (object["translations"] as? [String: Any])?.compactMapValues { $0 as? String }
        let translation = object["translation"] as? String
        let ai = (object["ai"] as? [String: Any]).flatMap { AICorrection(json: $0) }
        let voiceMatch = (object["voiceMatch"] as? [String: Any]).flatMap { VoiceMatch(json: $0) }
        self.init(
            seq: seq,
            id: id,
            text: text,
            translations: translations,
            translation: translation,
            ai: ai,
            voiceMatch: voiceMatch
        )
    }
}

/// One line per target language, tagged so readers know which is which. Mirrors
/// Overlay.cs: known languages first in zh/ja/en order, then unknown keys.
func formatTranslations(_ caption: Caption) -> String {
    guard let map = caption.translations, !map.isEmpty else { return caption.translation ?? "" }
    let order = ["zh", "ja", "en"]
    let tags = ["zh": "中", "ja": "日", "en": "EN"]
    var parts: [String] = []
    for lang in order {
        if let value = map[lang], !value.isEmpty {
            parts.append((tags[lang] ?? lang) + "｜" + value)
        }
    }
    for (lang, value) in map where !order.contains(lang) && !value.isEmpty {
        parts.append(lang + "｜" + value)
    }
    return parts.joined(separator: "\n")
}

// MARK: - Drawing

/// Custom-drawn text band. A flipped view keeps the top-down layout simple and
/// avoids Auto Layout fighting the self-sizing window.
final class OverlayView: NSView {
    var scale: CGFloat = 1
    var lines = 3
    var drag = false
    var shown: [Caption?] = []

    private struct Item {
        let text: NSAttributedString
        let marginTop: CGFloat
        let marginBottom: CGFloat
        let height: CGFloat
    }

    private var items: [Item] = []
    private var topInset: CGFloat = 0
    private var bottomInset: CGFloat = 0
    private let horizontalPadding: CGFloat = 28

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }

    /// Rebuild the attributed rows for `width` and return the height the window
    /// should take. The window is resized separately by the controller.
    func layoutContent(width: CGFloat) -> CGFloat {
        let padX = horizontalPadding * scale
        let textWidth = max(1, width - padX * 2)
        topInset = 14 * scale + (drag ? 10 * scale : 0)
        bottomInset = 16 * scale
        var built: [Item] = []

        for index in 0..<lines {
            let ratio: CGFloat = lines <= 1 ? 1 : CGFloat(index) / CGFloat(lines - 1)
            let caption = index < shown.count ? shown[index] : nil
            let shadow = NSShadow()
            shadow.shadowColor = NSColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.9)
            shadow.shadowBlurRadius = 8 * scale
            shadow.shadowOffset = NSSize(width: 1.4 * scale, height: -1.4 * scale)

            let captionText = caption?.text ?? ""
            if !captionText.isEmpty {
                let font = NSFont.systemFont(ofSize: (20 + ratio * 7) * scale)
                let color = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.55 + ratio * 0.45)
                let attr = makeCaptionAttributed(caption, font: font, color: color, shadow: shadow)
                let height = ceil(
                    attr.boundingRect(
                        with: NSSize(width: textWidth, height: CGFloat.greatestFiniteMagnitude),
                        options: [.usesLineFragmentOrigin, .usesFontLeading],
                        context: nil
                    ).height
                )
                built.append(Item(text: attr, marginTop: 3 * scale, marginBottom: 0, height: max(1, height)))
            }

            let translated = caption.map(formatTranslations) ?? ""
            if !translated.isEmpty {
                let font = NSFont.systemFont(ofSize: (15 + ratio * 5) * scale)
                let color = NSColor(
                    srgbRed: 0x9A / 255.0,
                    green: 0xD1 / 255.0,
                    blue: 0xFF / 255.0,
                    alpha: 0xE6 / 255.0
                )
                let attr = makeAttributed(translated, font: font, color: color, shadow: shadow)
                let height = ceil(
                    attr.boundingRect(
                        with: NSSize(width: textWidth, height: CGFloat.greatestFiniteMagnitude),
                        options: [.usesLineFragmentOrigin, .usesFontLeading],
                        context: nil
                    ).height
                )
                built.append(Item(text: attr, marginTop: 0, marginBottom: 4 * scale, height: max(1, height)))
            }
        }

        items = built
        let content = built.reduce(CGFloat(0)) { $0 + $1.marginTop + $1.height + $1.marginBottom }
        return topInset + content + bottomInset
    }

    private func makeAttributed(_ text: String, font: NSFont, color: NSColor, shadow: NSShadow) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byWordWrapping
        paragraph.alignment = .left
        return NSAttributedString(
            string: text,
            attributes: [
                .font: font,
                .foregroundColor: color,
                .shadow: shadow,
                .paragraphStyle: paragraph,
            ]
        )
    }

    /// Add a compact provisional speaker tag before the caption body.
    private func appendSpeakerTag(
        _ result: NSMutableAttributedString,
        caption: Caption,
        font: NSFont,
        shadow: NSShadow
    ) {
        guard let raw = caption.voiceMatch?.name else { return }
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .components(separatedBy: .newlines).joined(separator: " ")
        if name.isEmpty { return }
        let tagFont = NSFont.systemFont(ofSize: font.pointSize * 0.78, weight: .semibold)
        let color = NSColor(srgbRed: 0x9A / 255.0, green: 0xD1 / 255.0, blue: 0xFF / 255.0, alpha: 1)
        result.append(
            NSAttributedString(
                string: "[\(name)] ",
                attributes: [.font: tagFont, .foregroundColor: color, .shadow: shadow]
            )
        )
    }

    /// Raw plus AI revision as coloured runs; deletions are red and struck through,
    /// insertions are green and semibold. A provisional voiceprint name is a small
    /// blue tag before either body.
    private func makeCaptionAttributed(
        _ caption: Caption?,
        font: NSFont,
        color: NSColor,
        shadow: NSShadow
    ) -> NSAttributedString {
        guard let caption else { return makeAttributed("", font: font, color: color, shadow: shadow) }
        let result = NSMutableAttributedString()
        appendSpeakerTag(result, caption: caption, font: font, shadow: shadow)
        if let ai = caption.ai, !ai.diff.isEmpty {
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineBreakMode = .byWordWrapping
            paragraph.alignment = .left
            let deleted = NSColor(srgbRed: 0xF8 / 255.0, green: 0x71 / 255.0, blue: 0x71 / 255.0, alpha: 1)
            let inserted = NSColor(srgbRed: 0x86 / 255.0, green: 0xEF / 255.0, blue: 0xAC / 255.0, alpha: 1)
            var hasDiff = false
            for span in ai.diff where !span.text.isEmpty {
                var attributes: [NSAttributedString.Key: Any] = [
                    .font: font,
                    .foregroundColor: color,
                    .shadow: shadow,
                    .paragraphStyle: paragraph,
                ]
                if span.op == "del" {
                    attributes[.foregroundColor] = deleted
                    attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
                } else if span.op == "ins" {
                    attributes[.foregroundColor] = inserted
                    attributes[.font] = NSFont.boldSystemFont(ofSize: font.pointSize)
                }
                result.append(NSAttributedString(string: span.text, attributes: attributes))
                hasDiff = true
            }
            if hasDiff { return result }
        }
        result.append(makeAttributed(caption.text, font: font, color: color, shadow: shadow))
        return result
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current else { return }
        context.saveGraphicsState()
        defer { context.restoreGraphicsState() }

        let radius = 18 * scale
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: radius, yRadius: radius)
        NSColor(srgbRed: 0x0E / 255.0, green: 0x10 / 255.0, blue: 0x18 / 255.0, alpha: 0xD9 / 255.0).setFill()
        shape.fill()
        NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0x30 / 255.0).setStroke()
        shape.lineWidth = 1
        shape.stroke()

        if drag {
            let gripWidth = 42 * scale
            let gripHeight = 4 * scale
            let grip = NSBezierPath(
                roundedRect: NSRect(
                    x: (bounds.width - gripWidth) / 2,
                    y: 14 * scale,
                    width: gripWidth,
                    height: gripHeight
                ),
                xRadius: gripHeight / 2,
                yRadius: gripHeight / 2
            )
            NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.4).setFill()
            grip.fill()
        }

        let padX = horizontalPadding * scale
        let textWidth = max(1, bounds.width - padX * 2)
        var y = topInset
        for item in items {
            y += item.marginTop
            item.text.draw(
                with: NSRect(x: padX, y: y, width: textWidth, height: item.height),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                context: nil
            )
            y += item.height + item.marginBottom
        }
    }
}

final class OverlayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// MARK: - Controller

@MainActor
final class OverlayController: NSObject {
    private let port: Int
    private let token: String
    private let scale: CGFloat
    private let drag: Bool
    private let lines: Int

    private var window: OverlayPanel!
    private var view: OverlayView!
    private var socket: URLSessionWebSocketTask?
    private var reconnectWork: DispatchWorkItem?
    private var idleTimer: Timer?
    private var lastMessage = Date()
    private var recording = false
    private var lastSeq = 0
    private var lastRev = 0
    private var shown: [Caption?] = []

    /// Idle time after which a finished or stale band is cleared.
    private let idleClearSeconds: TimeInterval = 8
    /// Safety net for an engine that vanished mid-meeting without closing the socket.
    private let recordingIdleClearSeconds: TimeInterval = 120

    init(port: Int, token: String, scale: Double, drag: Bool, lines: Int) {
        self.port = port
        self.token = token
        self.scale = CGFloat(scale <= 0 ? 1 : scale)
        self.drag = drag
        self.lines = max(2, min(5, lines))
        super.init()
        setupWindow()
        startIdleTimer()
    }

    private func setupWindow() {
        let width = 1180 * scale
        let screen = NSScreen.screens.first ?? NSScreen.main
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let topEdge = visible.minY + 260 * scale
        let initialHeight = 100 * scale

        window = OverlayPanel(
            contentRect: NSRect(x: visible.midX - width / 2, y: topEdge - initialHeight, width: width, height: initialHeight),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.hidesOnDeactivate = false
        window.isFloatingPanel = true
        window.becomesKeyOnlyIfNeeded = true
        window.isReleasedWhenClosed = false
        window.level = .statusBar
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        window.ignoresMouseEvents = !drag
        window.isMovableByWindowBackground = drag

        view = OverlayView(frame: NSRect(x: 0, y: 0, width: width, height: initialHeight))
        view.scale = scale
        view.drag = drag
        view.lines = lines
        view.shown = shown
        window.contentView = view

        relayout()
        window.orderFrontRegardless()
    }

    private func startIdleTimer() {
        let timer = Timer(timeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.idleTick()
            }
        }
        idleTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func relayout() {
        let width = window.frame.width
        let height = view.layoutContent(width: width)
        let top = window.frame.maxY
        var frame = window.frame
        frame.size.height = height
        frame.origin.y = top - height
        window.setFrame(frame, display: true)
        view.frame = NSRect(x: 0, y: 0, width: width, height: height)
        view.needsDisplay = true
    }

    private func publishRows() {
        view.shown = shown
        relayout()
    }

    private func clearRows() {
        shown = Array(repeating: nil, count: lines)
        publishRows()
    }

    func start() {
        shown = Array(repeating: nil, count: lines)
        view.shown = shown
        connect()
    }

    // MARK: WebSocket

    private func connect() {
        guard reconnectWork == nil || reconnectWork?.isCancelled == true else { return }
        var components = URLComponents()
        components.scheme = "ws"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/ingest"
        if !token.isEmpty {
            components.queryItems = [URLQueryItem(name: "token", value: token)]
        }
        guard let url = components.url else { return }
        let task = URLSession.shared.webSocketTask(with: url)
        socket = task
        task.resume()
        syncSnapshot()
        receive(task)
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, let current = self.socket, current === task else { return }
                switch result {
                case .success(let message):
                    switch message {
                    case .string(let text):
                        self.handleMessage(text)
                    case .data(let data):
                        if let text = String(data: data, encoding: .utf8) { self.handleMessage(text) }
                    @unknown default:
                        break
                    }
                    self.receive(task)
                case .failure:
                    self.reconnect(task)
                }
            }
        }
    }

    private func reconnect(_ task: URLSessionWebSocketTask) {
        guard let current = socket, current === task else { return }
        socket = nil
        task.cancel(with: .goingAway, reason: nil)
        reconnectWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.reconnectWork = nil
                self.connect()
            }
        }
        reconnectWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }

    private func syncSnapshot() {
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/captions"
        var query = [
            URLQueryItem(name: "since", value: String(lastSeq)),
            URLQueryItem(name: "rev", value: String(lastRev)),
        ]
        if !token.isEmpty { query.append(URLQueryItem(name: "token", value: token)) }
        components.queryItems = query
        guard let url = components.url else { return }
        URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let data, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            Task { @MainActor in self?.applyResponse(object) }
        }.resume()
    }

    private func handleMessage(_ text: String) {
        guard
            let data = text.data(using: .utf8),
            let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let type = object["type"] as? String
        else { return }
        switch type {
        case "caption":
            if let raw = object["caption"], let caption = Caption(json: raw) {
                applyCaption(caption)
            }
        case "translations":
            if let items = object["items"] as? [[String: Any]] {
                applyTranslations(items)
            }
        case "ai":
            if let items = object["items"] as? [[String: Any]] {
                applyAiUpdates(items)
            }
        case "voiceprints":
            if
                object["kind"] as? String == "match",
                let captionId = object["captionId"] as? String,
                let raw = object["match"],
                let match = VoiceMatch(json: raw)
            {
                applyVoiceMatch(captionId, match)
            }
        case "status":
            if let status = object["status"] as? String {
                applyStatus(status)
            }
        default:
            break
        }
    }

    // MARK: Engine state

    private func applyStatus(_ status: String) {
        lastMessage = Date()
        let wasRecording = recording
        recording = status == "recording"
        if wasRecording && !recording { clearRows() }
    }

    private func applyCaption(_ caption: Caption) {
        lastMessage = Date()
        recording = true
        if caption.seq > lastSeq {
            lastSeq = caption.seq
            for index in 0..<(lines - 1) {
                shown[index] = shown[index + 1]
            }
            shown[lines - 1] = caption
        } else if caption.seq == lastSeq {
            shown[lines - 1] = caption
        }
        publishRows()
    }

    private func applyTranslations(_ items: [[String: Any]]) {
        lastMessage = Date()
        for item in items {
            guard
                let id = item["id"] as? String,
                let lang = item["lang"] as? String,
                let text = item["text"] as? String
            else { continue }
            for index in 0..<lines where shown[index]?.id == id {
                guard let caption = shown[index] else { continue }
                if caption.translations == nil { caption.translations = [:] }
                caption.translations?[lang] = text
            }
        }
        publishRows()
    }

    private func applyAiUpdates(_ items: [[String: Any]]) {
        lastMessage = Date()
        for item in items {
            guard let id = item["id"] as? String else { continue }
            for index in 0..<lines where shown[index]?.id == id {
                guard let caption = shown[index] else { continue }
                if let raw = item["ai"] as? [String: Any], let ai = AICorrection(json: raw) {
                    caption.ai = ai
                }
                if let map = item["translations"] as? [String: Any] {
                    caption.translations = map.compactMapValues { $0 as? String }
                }
            }
        }
        publishRows()
    }

    /// Update a visible row when its asynchronous voiceprint match arrives.
    private func applyVoiceMatch(_ captionId: String, _ match: VoiceMatch) {
        lastMessage = Date()
        var changed = false
        for index in 0..<lines where shown[index]?.id == captionId {
            shown[index]?.voiceMatch = match
            changed = true
        }
        if changed { publishRows() }
    }

    private func applyResponse(_ response: [String: Any]) {
        guard let captions = response["captions"] as? [Any] else { return }
        lastMessage = Date()
        recording = (response["status"] as? String) == "recording"
        if !recording {
            clearRows()
            if let rev = (response["rev"] as? NSNumber)?.intValue, rev > lastRev { lastRev = rev }
            return
        }
        for raw in captions {
            if let caption = Caption(json: raw) {
                applyCaption(caption)
                if let match = caption.voiceMatch { applyVoiceMatch(caption.id, match) }
            }
        }
        if let updated = response["updated"] as? [[String: Any]] {
            for update in updated {
                guard let id = update["id"] as? String else { continue }
                let translations = (update["translations"] as? [String: Any])?.compactMapValues { $0 as? String }
                for index in 0..<lines where shown[index]?.id == id {
                    shown[index]?.translations = translations
                    if let raw = update["ai"] as? [String: Any], let ai = AICorrection(json: raw) {
                        shown[index]?.ai = ai
                    }
                }
            }
            publishRows()
        }
        if let rev = (response["rev"] as? NSNumber)?.intValue, rev > lastRev { lastRev = rev }
    }

    private func idleTick() {
        let idle = Date().timeIntervalSince(lastMessage)
        if idle < (recording ? recordingIdleClearSeconds : idleClearSeconds) { return }
        clearRows()
    }
}

// MARK: - Entry point

struct OverlayOptions {
    var port = 41871
    var token = ""
    var scale = 1.0
    var drag = false
    var lines = 3
}

func parseOptions() -> OverlayOptions {
    var options = OverlayOptions()
    let args = CommandLine.arguments
    var index = 1
    while index < args.count {
        switch args[index] {
        case "--port":
            if index + 1 < args.count { options.port = Int(args[index + 1]) ?? options.port }
            index += 1
        case "--token":
            if index + 1 < args.count { options.token = args[index + 1] }
            index += 1
        case "--scale":
            if index + 1 < args.count { options.scale = Double(args[index + 1]) ?? options.scale }
            index += 1
        case "--drag":
            if index + 1 < args.count { options.drag = args[index + 1] == "1" }
            index += 1
        case "--lines":
            if index + 1 < args.count { options.lines = Int(args[index + 1]) ?? options.lines }
            index += 1
        default:
            break
        }
        index += 1
    }
    return options
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let options: OverlayOptions
    private var controller: OverlayController?

    init(options: OverlayOptions) {
        self.options = options
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let controller = OverlayController(
            port: options.port,
            token: options.token,
            scale: options.scale,
            drag: options.drag,
            lines: options.lines
        )
        self.controller = controller
        controller.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

@main
struct MeetingOverlayMain {
    @MainActor
    static func main() {
        let options = parseOptions()
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = AppDelegate(options: options)
        app.delegate = delegate
        app.run()
    }
}
