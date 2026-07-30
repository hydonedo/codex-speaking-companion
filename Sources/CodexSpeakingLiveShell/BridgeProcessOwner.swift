import Darwin
import Foundation

enum BridgeOwnerError: LocalizedError {
    case alreadyRunning
    case bridgeResourceMissing
    case nodeRuntimeMissing
    case codexRuntimeMissing
    case codexRuntimeUnsupported
    case startupTimedOut
    case childExited
    case invalidControlMessage
    case controlMessageTooLarge

    var errorDescription: String? {
        switch self {
        case .alreadyRunning:
            return "已有 Speaking Companion 正在运行。请先在旧版完成课程并退出，再打开新版本。"
        case .bridgeResourceMissing:
            return "应用内的 Speaking Companion bridge 不完整。"
        case .nodeRuntimeMissing:
            return "找不到 Node 运行时。请安装 Node.js 22，或设置 CODEX_SPEAKING_NODE_BIN。"
        case .codexRuntimeMissing:
            return "找不到 Codex CLI。请先安装并登录 Codex，或设置 CODEX_SPEAKING_CODEX_BIN。"
        case .codexRuntimeUnsupported:
            return "Codex CLI 版本过旧。请安装 codex-cli 0.146.0 或更高版本，或设置 CODEX_SPEAKING_CODEX_BIN。"
        case .startupTimedOut:
            return "Speaking Companion 后台启动超时；本次没有自动重试。"
        case .childExited:
            return "Speaking Companion 后台未能启动。"
        case .invalidControlMessage:
            return "Speaking Companion 后台返回了无效的启动信息。"
        case .controlMessageTooLarge:
            return "Speaking Companion 后台启动信息超过安全上限。"
        }
    }
}

private struct BridgeControlMessage: Decodable {
    let `protocol`: String
    let version: Int
    let type: String
    let origin: String
    let bootstrapToken: String
    let validationMode: Bool
}

@MainActor
final class BridgeProcessOwner {
    private static let protocolName = "codex-speaking-bridge"
    private static let protocolVersion = 1
    private static let maximumControlBytes = 4_096
    private static let startupTimeout: TimeInterval = 60
    private static let leasePort = 43_119

    private var process: Process?
    private var inputPipe: Pipe?
    private var outputPipe: Pipe?
    private var errorPipe: Pipe?
    private var startupCompleted = false
    private var stopRequested = false
    private var unexpectedExitStatus: Int32?

    var onUnexpectedExit: ((Int32) -> Void)? {
        didSet {
            if let unexpectedExitStatus {
                onUnexpectedExit?(unexpectedExitStatus)
            }
        }
    }

    var processIdentifier: Int32? {
        process?.isRunning == true ? process?.processIdentifier : nil
    }

    func start(validationMode: Bool = false) throws -> URL {
        guard process == nil else {
            throw BridgeOwnerError.invalidControlMessage
        }

        let bridgeURL = try Self.bridgeResourceURL()
        let nodeURL = try Self.nodeExecutableURL()
        let inputPipe = Pipe()
        let outputPipe = Pipe()
        let errorPipe = Pipe()
        let process = Process()
        process.executableURL = nodeURL
        process.arguments = [
            bridgeURL.path,
            "--embedded",
        ] + (validationMode ? ["--validation-mode"] : [])
        process.currentDirectoryURL = bridgeURL.deletingLastPathComponent()
        process.standardInput = inputPipe
        process.standardOutput = outputPipe
        process.standardError = errorPipe
        process.environment = try Self.sanitizedEnvironment()
        process.terminationHandler = { [weak self] terminatedProcess in
            let status = terminatedProcess.terminationStatus
            Task { @MainActor [weak self] in
                self?.handleTermination(status: status)
            }
        }

        self.process = process
        self.inputPipe = inputPipe
        self.outputPipe = outputPipe
        self.errorPipe = errorPipe

        do {
            try process.run()
            let message = try waitForControlMessage(
                from: outputPipe.fileHandleForReading,
                process: process
            )
            let url = try Self.bootstrapURL(
                from: message,
                validationMode: validationMode
            )
            guard process.isRunning else {
                throw BridgeOwnerError.childExited
            }
            startupCompleted = true
            installPostReadyDrains()
            return url
        } catch {
            let mappedError = mapStartupError(error)
            stop()
            throw mappedError
        }
    }

    func stop() {
        stopRequested = true
        guard let process else {
            closePipes()
            return
        }

        try? inputPipe?.fileHandleForWriting.close()
        waitForExit(process, timeout: 12)
        if process.isRunning {
            process.terminate()
            waitForExit(process, timeout: 3)
        }
        if process.isRunning {
            Darwin.kill(process.processIdentifier, SIGKILL)
            waitForExit(process, timeout: 1)
        }

        self.process = nil
        closePipes()
    }

    private func installPostReadyDrains() {
        for handle in [
            outputPipe?.fileHandleForReading,
            errorPipe?.fileHandleForReading,
        ].compactMap({ $0 }) {
            handle.readabilityHandler = { readableHandle in
                let data = readableHandle.availableData
                if data.isEmpty {
                    readableHandle.readabilityHandler = nil
                }
            }
        }
    }

    private func handleTermination(status: Int32) {
        guard !stopRequested else {
            return
        }
        unexpectedExitStatus = status
        guard startupCompleted else {
            return
        }
        closePipes()
        onUnexpectedExit?(status)
    }

    private func waitForControlMessage(
        from handle: FileHandle,
        process: Process
    ) throws -> BridgeControlMessage {
        let descriptor = handle.fileDescriptor
        let deadline = Date().addingTimeInterval(Self.startupTimeout)
        var buffer = Data()

        while Date() < deadline {
            let remainingMilliseconds = max(
                1,
                min(
                    1_000,
                    Int(deadline.timeIntervalSinceNow * 1_000)
                )
            )
            var polling = pollfd(
                fd: descriptor,
                events: Int16(POLLIN | POLLHUP | POLLERR),
                revents: 0
            )
            let pollResult = Darwin.poll(
                &polling,
                1,
                Int32(remainingMilliseconds)
            )
            if pollResult < 0 {
                if errno == EINTR {
                    continue
                }
                throw BridgeOwnerError.childExited
            }
            if pollResult == 0 {
                if !process.isRunning {
                    throw BridgeOwnerError.childExited
                }
                continue
            }

            var chunk = [UInt8](repeating: 0, count: 1_024)
            let count = chunk.withUnsafeMutableBytes { bytes in
                Darwin.read(
                    descriptor,
                    bytes.baseAddress,
                    bytes.count
                )
            }
            if count < 0 {
                if errno == EINTR || errno == EAGAIN {
                    continue
                }
                throw BridgeOwnerError.childExited
            }
            if count == 0 {
                throw BridgeOwnerError.childExited
            }

            buffer.append(contentsOf: chunk.prefix(count))
            if buffer.count > Self.maximumControlBytes {
                throw BridgeOwnerError.controlMessageTooLarge
            }
            guard let newline = buffer.firstIndex(of: 0x0A) else {
                continue
            }
            let line = buffer[..<newline]
            guard
                !line.isEmpty,
                buffer[buffer.index(after: newline)...]
                    .allSatisfy({ $0 == 0x0A || $0 == 0x0D || $0 == 0x20 }),
                let message = try? JSONDecoder().decode(
                    BridgeControlMessage.self,
                    from: Data(line)
                )
            else {
                throw BridgeOwnerError.invalidControlMessage
            }
            return message
        }

        throw BridgeOwnerError.startupTimedOut
    }

    private func mapStartupError(_ error: Error) -> Error {
        if let ownerError = error as? BridgeOwnerError {
            if case .childExited = ownerError {
                let errorText = capturedErrorText()
                if errorText.contains("COMPANION_ALREADY_RUNNING") {
                    return BridgeOwnerError.alreadyRunning
                }
                if errorText.contains("NODE_VERSION_UNSUPPORTED") {
                    return BridgeOwnerError.nodeRuntimeMissing
                }
                if errorText.contains("CODEX_VERSION_UNSUPPORTED") {
                    return BridgeOwnerError.codexRuntimeUnsupported
                }
            }
            return ownerError
        }
        return error
    }

    private func capturedErrorText() -> String {
        guard process?.isRunning != true, let errorPipe else {
            return ""
        }
        let data = (try? errorPipe.fileHandleForReading.readToEnd()) ?? Data()
        return String(
            decoding: data.prefix(2_048),
            as: UTF8.self
        )
    }

    private func closePipes() {
        outputPipe?.fileHandleForReading.readabilityHandler = nil
        errorPipe?.fileHandleForReading.readabilityHandler = nil
        try? inputPipe?.fileHandleForWriting.close()
        try? inputPipe?.fileHandleForReading.close()
        try? outputPipe?.fileHandleForReading.close()
        try? outputPipe?.fileHandleForWriting.close()
        try? errorPipe?.fileHandleForReading.close()
        try? errorPipe?.fileHandleForWriting.close()
        inputPipe = nil
        outputPipe = nil
        errorPipe = nil
    }

    private func waitForExit(
        _ process: Process,
        timeout: TimeInterval
    ) {
        let deadline = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < deadline {
            usleep(50_000)
        }
    }

    private static func bridgeResourceURL() throws -> URL {
        guard
            let resourceURL = Bundle.main.resourceURL,
            FileManager.default.isReadableFile(
                atPath: resourceURL
                    .appendingPathComponent("live/bridge.mjs")
                    .path
            )
        else {
            throw BridgeOwnerError.bridgeResourceMissing
        }
        return resourceURL.appendingPathComponent("live/bridge.mjs")
    }

    private static func nodeExecutableURL() throws -> URL {
        let bundleHelper = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Helpers/node")
        let selected = executableURL(
            named: "node",
            environmentKey: "CODEX_SPEAKING_NODE_BIN",
            additionalCandidates: [
                bundleHelper,
                URL(fileURLWithPath: "/opt/homebrew/bin/node"),
                URL(fileURLWithPath: "/usr/local/bin/node"),
            ]
        )
        guard let selected else {
            throw BridgeOwnerError.nodeRuntimeMissing
        }
        return selected
    }

    private static func codexExecutableURL() throws -> URL {
        let bundleHelper = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Helpers/codex")
        let home = FileManager.default.homeDirectoryForCurrentUser
        let selected = executableURL(
            named: "codex",
            environmentKey: "CODEX_SPEAKING_CODEX_BIN",
            additionalCandidates: [
                bundleHelper,
                home.appendingPathComponent(".local/bin/codex"),
                home.appendingPathComponent(".npm-global/bin/codex"),
                URL(fileURLWithPath: "/opt/homebrew/bin/codex"),
                URL(fileURLWithPath: "/usr/local/bin/codex"),
            ]
        )
        guard let selected else {
            throw BridgeOwnerError.codexRuntimeMissing
        }
        return selected
    }

    private static func executableURL(
        named executableName: String,
        environmentKey: String,
        additionalCandidates: [URL]
    ) -> URL? {
        let parent = ProcessInfo.processInfo.environment
        var candidates: [URL] = []
        if
            let explicitPath = parent[environmentKey],
            !explicitPath.isEmpty
        {
            candidates.append(URL(fileURLWithPath: explicitPath))
        }
        candidates.append(contentsOf: additionalCandidates)
        candidates.append(
            contentsOf: (parent["PATH"] ?? "")
                .split(separator: ":")
                .filter { $0.hasPrefix("/") }
                .map {
                    URL(fileURLWithPath: String($0))
                        .appendingPathComponent(executableName)
                }
        )

        var seen = Set<String>()
        return candidates.first {
            seen.insert($0.standardizedFileURL.path).inserted
                && FileManager.default.isExecutableFile(atPath: $0.path)
        }
    }

    private static func sanitizedEnvironment() throws -> [String: String] {
        let parent = ProcessInfo.processInfo.environment
        let allowedNames = [
            "HOME",
            "USER",
            "LOGNAME",
            "TMPDIR",
            "LANG",
            "LC_ALL",
            "LC_CTYPE",
            "SHELL",
            "CODEX_HOME",
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "http_proxy",
            "https_proxy",
            "all_proxy",
            "no_proxy",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
            "CODEX_SPEAKING_THREAD_ID",
            "CODEX_SPEAKING_CONFIG",
            "CODEX_SPEAKING_WORKSPACE",
            "CODEX_SPEAKING_DATA_DIR",
        ]
        var environment: [String: String] = [:]
        for name in allowedNames {
            if let value = parent[name], !value.isEmpty {
                environment[name] = value
            }
        }

        let home = FileManager.default.homeDirectoryForCurrentUser
        environment["HOME"] = environment["HOME"] ?? home.path
        let publicSearchPath = [
            home.appendingPathComponent(".local/bin").path,
            home.appendingPathComponent(".npm-global/bin").path,
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ]
        environment["PATH"] = publicSearchPath.joined(separator: ":")
        environment["CODEX_SPEAKING_CODEX_BIN"] =
            try codexExecutableURL().path
        if environment["CODEX_SPEAKING_DATA_DIR"] == nil {
            environment["CODEX_SPEAKING_DATA_DIR"] = home
                .appendingPathComponent("Library/Application Support")
                .appendingPathComponent("Codex Speaking Companion")
                .path
        }
        return environment
    }

    private static func bootstrapURL(
        from message: BridgeControlMessage,
        validationMode: Bool
    ) throws -> URL {
        guard
            message.protocol == protocolName,
            message.version == protocolVersion,
            message.type == "ready",
            message.validationMode == validationMode,
            message.bootstrapToken.utf8.count == 43,
            message.bootstrapToken.unicodeScalars.allSatisfy({
                CharacterSet.alphanumerics
                    .union(CharacterSet(charactersIn: "_-"))
                    .contains($0)
            }),
            var components = URLComponents(string: message.origin),
            components.scheme == "http",
            components.host == "127.0.0.1",
            components.user == nil,
            components.password == nil,
            components.query == nil,
            components.fragment == nil,
            components.path.isEmpty || components.path == "/",
            let selectedPort = components.port,
            (1...65_535).contains(selectedPort),
            selectedPort != leasePort
        else {
            throw BridgeOwnerError.invalidControlMessage
        }

        components.path = "/"
        components.queryItems = [
            URLQueryItem(name: "surface", value: "overlay"),
        ]
        components.fragment = message.bootstrapToken
        guard let url = components.url else {
            throw BridgeOwnerError.invalidControlMessage
        }
        return url
    }
}
