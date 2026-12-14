// System-audio helper for macOS 14.2+: captures the machine's output mix with a
// Core Audio process tap (the same audio-only permission Chromium/Electron use),
// converts it to 16 kHz mono PCM16, and serves it as binary WebSocket frames on
// 127.0.0.1:<port>. That is the same contract as the Windows WASAPI sidecar, so
// the meeting page needs no platform branch.
//
// The helper is a standalone .app launched through LaunchServices by the engine:
// macOS attributes the Audio Recording permission to the responsible process, and
// a standalone bundle is what gives it its own identity. It exits by itself when
// the engine stops the meeting or disappears, so a hard-killed engine cannot
// leave a capture running.

import AVFoundation
import CoreAudio
import CryptoKit
import Darwin
import Foundation
import Network

// MARK: - Errors

struct SidecarError: Error, CustomStringConvertible {
    let description: String

    init(_ description: String) {
        self.description = description
    }
}

func check(_ status: OSStatus, _ what: String) throws {
    if status != noErr {
        throw SidecarError("\(what) failed (OSStatus \(status))")
    }
}

func writeError(_ message: String) {
    FileHandle.standardError.write(Data((message + "\n").utf8))
}

/// Tell the engine whether the helper is starting, ready or failed. The token is
/// the same per-launch secret the browser must present to `/audio`. Status is
/// best effort: an unreachable engine does not stop capture, its watchdog handles it.
func postSidecarStatus(enginePort: Int, token: String, status: String, reason: String? = nil) {
    guard enginePort > 0, !token.isEmpty, let url = URL(string: "http://127.0.0.1:\(enginePort)/system-audio/status") else { return }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.timeoutInterval = 2
    var payload: [String: Any] = ["token": token, "status": status]
    if let reason, !reason.isEmpty { payload["reason"] = String(reason.prefix(300)) }
    request.httpBody = try? JSONSerialization.data(withJSONObject: payload)
    let semaphore = DispatchSemaphore(value: 0)
    URLSession.shared.dataTask(with: request) { _, _, _ in semaphore.signal() }.resume()
    _ = semaphore.wait(timeout: .now() + 2.5)
}

// MARK: - WebSocket hub

/// A loopback-only WebSocket server. Clients are the meeting page; it only sends
/// binary audio frames to them and never parses client frames beyond detecting
/// that the connection went away.
final class WebSocketHub {
    private let port: UInt16
    private let token: String
    private let onReady: () -> Void
    private let onFailure: (String) -> Void
    private let queue = DispatchQueue(label: "dsh-meeting.systemaudio.ws")
    private var listener: NWListener?
    private var clients: [ObjectIdentifier: NWConnection] = [:]

    init(port: UInt16, token: String, onReady: @escaping () -> Void, onFailure: @escaping (String) -> Void) {
        self.port = port
        self.token = token
        self.onReady = onReady
        self.onFailure = onFailure
    }

    func start() {
        queue.async {
            self.startAttempt(deadline: Date().addingTimeInterval(10))
        }
    }

    private func startAttempt(deadline: Date) {
        guard let endpointPort = NWEndpoint.Port(rawValue: port) else {
            let message = "invalid listen port \(port)"
            writeError("system audio: \(message)")
            onFailure(message)
            exit(3)
        }
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        // NWListener(using:on:) listens on every interface. Pin the local endpoint
        // to IPv4 loopback so no LAN peer can reach the audio port at all; the
        // token and Origin/Host checks in `upgrade` are defence in depth.
        parameters.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: NWEndpoint.Host("127.0.0.1"),
            port: endpointPort
        )
        guard let next = try? NWListener(using: parameters) else {
            let message = "cannot create loopback listener on 127.0.0.1:\(port)"
            writeError("system audio: \(message)")
            onFailure(message)
            exit(3)
        }
        listener = next
        next.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        next.stateUpdateHandler = { [weak self, weak next] state in
            guard let self, let next else { return }
            switch state {
            case .ready:
                writeError("system audio: listening on 127.0.0.1:\(self.port)")
                self.onReady()
            case .failed(let error):
                next.cancel()
                if self.listener === next { self.listener = nil }
                if Date() < deadline {
                    // The previous meeting's helper may still be closing its socket.
                    self.queue.asyncAfter(deadline: .now() + 0.5) {
                        self.startAttempt(deadline: deadline)
                    }
                } else {
                    let message = "cannot listen on 127.0.0.1:\(self.port): \(error)"
                    writeError("system audio: \(message)")
                    self.onFailure(message)
                    exit(3)
                }
            default:
                break
            }
        }
        next.start(queue: queue)
    }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        readRequest(connection, buffer: Data())
    }

    private func readRequest(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] data, _, isComplete, error in
            guard let self else {
                connection.cancel()
                return
            }
            var next = buffer
            if let data { next.append(data) }
            if let marker = next.range(of: Data("\r\n\r\n".utf8)) {
                let header = String(decoding: next[..<marker.lowerBound], as: UTF8.self)
                self.upgrade(connection, request: header)
            } else if error != nil || isComplete || next.count > 65_536 {
                connection.cancel()
            } else {
                self.readRequest(connection, buffer: next)
            }
        }
    }

    private func headerValue(_ name: String, in request: String) -> String? {
        let wanted = name.lowercased()
        for line in request.components(separatedBy: "\r\n") {
            let parts = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2 else { continue }
            if parts[0].trimmingCharacters(in: .whitespaces).lowercased() == wanted {
                return parts[1].trimmingCharacters(in: .whitespaces)
            }
        }
        return nil
    }

    /// Length-independent equality over the token bytes.
    private func secureEquals(_ lhs: String, _ rhs: String) -> Bool {
        let a = Array(lhs.utf8)
        let b = Array(rhs.utf8)
        guard !a.isEmpty, a.count == b.count else { return false }
        var difference: UInt8 = 0
        for index in a.indices { difference |= a[index] ^ b[index] }
        return difference == 0
    }

    /// The page origins the engine itself accepts: the desktop app scheme and
    /// loopback dev servers. A LAN web page never has one of these origins.
    private func allowedOrigin(_ origin: String) -> Bool {
        if origin.hasPrefix("dsh-app://") { return true }
        let pattern = #"^https?://(?:127\.0\.0\.1|localhost|\[::1\]):\d+$"#
        return origin.range(of: pattern, options: .regularExpression) != nil
    }

    private func reject(_ connection: NWConnection, _ status: String) {
        let response = "HTTP/1.1 \(status)\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
        connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private func upgrade(_ connection: NWConnection, request: String) {
        // The handshake is a browser WebSocket upgrade to /audio with the
        // per-launch token. A bare Sec-WebSocket-Key from another local process
        // (or a page with a foreign Origin) must not receive system audio.
        let lines = request.components(separatedBy: "\r\n")
        let requestLine = lines.first ?? ""
        let parts = requestLine.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
        guard
            parts.count == 3,
            parts[0] == "GET",
            parts[2].hasPrefix("HTTP/1.1"),
            let components = URLComponents(string: "http://127.0.0.1" + String(parts[1])),
            components.path == "/audio"
        else {
            reject(connection, "404 Not Found")
            return
        }
        let supplied = components.queryItems?.first(where: { $0.name == "token" })?.value ?? ""
        guard secureEquals(supplied, token) else {
            reject(connection, "401 Unauthorized")
            return
        }
        let host = headerValue("Host", in: request)?.lowercased() ?? ""
        guard host == "127.0.0.1:\(port)" || host == "localhost:\(port)" else {
            reject(connection, "403 Forbidden")
            return
        }
        guard let origin = headerValue("Origin", in: request), allowedOrigin(origin) else {
            reject(connection, "403 Forbidden")
            return
        }
        guard
            headerValue("Upgrade", in: request)?.lowercased() == "websocket",
            let key = headerValue("Sec-WebSocket-Key", in: request)
        else {
            reject(connection, "400 Bad Request")
            return
        }
        let magic = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        let digest = Insecure.SHA1.hash(data: Data((key + magic).utf8))
        let accept = Data(digest).base64EncodedString()
        let response =
            "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Accept: \(accept)\r\n\r\n"
        connection.send(content: Data(response.utf8), completion: .contentProcessed { [weak self] error in
            guard let self else {
                connection.cancel()
                return
            }
            guard error == nil else {
                connection.cancel()
                return
            }
            self.queue.async {
                self.clients[ObjectIdentifier(connection)] = connection
                self.drain(connection)
            }
        })
    }

    private func drain(_ connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] _, _, isComplete, error in
            guard let self else { return }
            self.queue.async {
                if isComplete || error != nil {
                    self.clients.removeValue(forKey: ObjectIdentifier(connection))
                    connection.cancel()
                } else {
                    self.drain(connection)
                }
            }
        }
    }

    func broadcast(_ payload: Data) {
        queue.async {
            guard !self.clients.isEmpty else { return }
            var frame = Data()
            frame.append(0x82) // FIN + binary
            let count = payload.count
            if count < 126 {
                frame.append(UInt8(count))
            } else if count <= 65_535 {
                frame.append(126)
                frame.append(UInt8((count >> 8) & 0xFF))
                frame.append(UInt8(count & 0xFF))
            } else {
                frame.append(127)
                var length = UInt64(count).bigEndian
                withUnsafeBytes(of: &length) { frame.append(contentsOf: $0) }
            }
            frame.append(payload)
            for (key, connection) in self.clients {
                connection.send(content: frame, completion: .contentProcessed { [weak self] error in
                    guard let self, error != nil else { return }
                    self.queue.async {
                        self.clients.removeValue(forKey: key)
                        connection.cancel()
                    }
                })
            }
        }
    }
}

// MARK: - Core Audio tap capture

final class SystemTapCapture {
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateID = AudioObjectID(kAudioObjectUnknown)
    private var procID: AudioDeviceIOProcID?

    private let queue = DispatchQueue(label: "dsh-meeting.systemaudio.io", qos: .userInitiated)
    private let targetFormat: AVAudioFormat = {
        guard let format = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: 16_000,
            channels: 1,
            interleaved: false
        ) else {
            fatalError("cannot build the 16 kHz capture format")
        }
        return format
    }()

    private var inputFormat: AVAudioFormat?
    private var converter: AVAudioConverter?
    private var pending: [Int16] = []
    private let onFrame: (Data) -> Void

    private let frameSamples = 320 // 20 ms at 16 kHz, matching the Windows sidecar

    init(onFrame: @escaping (Data) -> Void) {
        self.onFrame = onFrame
    }

    func start() throws {
        let description = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
        description.uuid = UUID()
        description.isPrivate = true
        description.muteBehavior = .unmuted // passthrough: the user still hears their audio
        try check(AudioHardwareCreateProcessTap(description, &tapID), "AudioHardwareCreateProcessTap")

        var format = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioTapPropertyFormat,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        try check(AudioObjectGetPropertyData(tapID, &address, 0, nil, &size, &format), "kAudioTapPropertyFormat")
        guard let input = AVAudioFormat(streamDescription: &format) else {
            throw SidecarError("the tap reported an unsupported audio format")
        }
        guard let converter = AVAudioConverter(from: input, to: targetFormat) else {
            throw SidecarError("cannot convert the tap format to 16 kHz mono")
        }
        inputFormat = input
        self.converter = converter

        // A private aggregate device is only a clocked view of the tap. It is not
        // installed as the system output, so the normal playback path is untouched.
        let composition: [String: Any] = [
            kAudioAggregateDeviceNameKey: "dsh-meeting system audio",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapUIDKey: description.uuid.uuidString,
            ]],
        ]
        try check(
            AudioHardwareCreateAggregateDevice(composition as CFDictionary, &aggregateID),
            "AudioHardwareCreateAggregateDevice"
        )

        var proc: AudioDeviceIOProcID?
        let queue = self.queue
        try check(
            AudioDeviceCreateIOProcIDWithBlock(&proc, aggregateID, queue) { [weak self] _, inputData, _, _, _ in
                self?.handle(inputData)
            },
            "AudioDeviceCreateIOProcIDWithBlock"
        )
        procID = proc
        if let proc { try check(AudioDeviceStart(aggregateID, proc), "AudioDeviceStart") }
        writeError("system audio: capturing \(Int(input.sampleRate)) Hz \(input.channelCount) ch")
    }

    private func handle(_ data: UnsafePointer<AudioBufferList>) {
        guard
            let input = inputFormat,
            let converter,
            let buffer = AVAudioPCMBuffer(pcmFormat: input, bufferListNoCopy: data, deallocator: nil),
            buffer.frameLength > 0
        else { return }

        let ratio = 16_000.0 / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 1024
        guard let output = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }

        // Give the converter this one buffer, then report that no more input is
        // available right now. The stateful converter keeps its filter history
        // between callbacks, so consecutive buffers join without a click.
        var fed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, output.frameLength > 0, let channel = output.floatChannelData?[0] else { return }

        for index in 0..<Int(output.frameLength) {
            let clamped = max(-1.0, min(1.0, channel[index]))
            pending.append(Int16(max(-32_768.0, min(32_767.0, clamped * 32_767.0)).rounded()))
        }
        while pending.count >= frameSamples {
            let chunk = Array(pending.prefix(frameSamples))
            pending.removeFirst(frameSamples)
            emit(chunk)
        }
    }

    private func emit(_ samples: [Int16]) {
        var data = Data(capacity: samples.count * 2)
        for sample in samples {
            var value = sample.littleEndian
            withUnsafeBytes(of: &value) { data.append(contentsOf: $0) }
        }
        onFrame(data)
    }
}

// MARK: - Watchdog

/// The engine may be killed without a chance to stop its helpers. Poll /health:
/// when the engine stops answering, exit so the fixed WebSocket port is free
/// for the next engine. The helper is kept warm while the setting is enabled so
/// a meeting can start on two tracks without waiting for a cold start.
func startWatchdog(enginePort: Int) {
    guard enginePort > 0 else { return }
    DispatchQueue.global(qos: .utility).async {
        var misses = 0
        while true {
            // The engine blocks its event loop while it loads speech models, so
            // tolerate a long gap before assuming it is gone. /health is a tiny
            // response; /state builds the whole page snapshot.
            usleep(2_000_000)
            let semaphore = DispatchSemaphore(value: 0)
            var healthy = false
            if let url = URL(string: "http://127.0.0.1:\(enginePort)/health") {
                var request = URLRequest(url: url)
                request.timeoutInterval = 2.0
                URLSession.shared.dataTask(with: request) { data, _, _ in
                    if
                        let data,
                        let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                        (object["ok"] as? Bool) == true
                    {
                        healthy = true
                    }
                    semaphore.signal()
                }.resume()
            } else {
                semaphore.signal()
            }
            _ = semaphore.wait(timeout: .now() + 2.5)
            if !healthy {
                misses += 1
                if misses >= 5 { exit(0) }
            } else {
                misses = 0
            }
        }
    }
}

// MARK: - Entry point

struct Options {
    var port = 41_872
    var enginePort = 0
    var pidFile: String?
    var token = ""
}

func parseOptions() -> Options {
    var options = Options()
    let args = CommandLine.arguments
    var index = 1
    while index < args.count {
        switch args[index] {
        case "--port":
            if index + 1 < args.count { options.port = Int(args[index + 1]) ?? options.port }
            index += 1
        case "--engine-port":
            if index + 1 < args.count { options.enginePort = Int(args[index + 1]) ?? options.enginePort }
            index += 1
        case "--pid-file":
            if index + 1 < args.count { options.pidFile = args[index + 1] }
            index += 1
        case "--token":
            if index + 1 < args.count { options.token = args[index + 1] }
            index += 1
        default:
            break
        }
        index += 1
    }
    return options
}

@main
enum SystemAudioMain {
    static func main() {
        let options = parseOptions()
        guard let listenPort = UInt16(exactly: options.port) else {
            writeError("system audio: invalid --port \(options.port)")
            exit(2)
        }
        guard !options.token.isEmpty else {
            writeError("system audio: --token is required")
            exit(2)
        }
        if let pidFile = options.pidFile {
            try? "\(getpid())\n".write(toFile: pidFile, atomically: true, encoding: .utf8)
        }
        let token = options.token
        let enginePort = options.enginePort
        postSidecarStatus(enginePort: enginePort, token: token, status: "starting")

        let hub = WebSocketHub(
            port: listenPort,
            token: token,
            onReady: { postSidecarStatus(enginePort: enginePort, token: token, status: "ready") },
            onFailure: { message in
                postSidecarStatus(enginePort: enginePort, token: token, status: "failed", reason: message)
            }
        )
        let capture = SystemTapCapture { data in
            hub.broadcast(data)
        }
        do {
            try capture.start()
        } catch {
            writeError("system audio: \(error)")
            postSidecarStatus(enginePort: enginePort, token: token, status: "failed", reason: "\(error)")
            exit(1)
        }
        hub.start()
        startWatchdog(enginePort: options.enginePort)
        RunLoop.main.run()
    }
}
