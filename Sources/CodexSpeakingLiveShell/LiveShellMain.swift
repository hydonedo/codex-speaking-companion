import AppKit
import Foundation
import QuartzCore
import WebKit

@MainActor
private enum ShellConfiguration {
    static let scheme = "http"
    static let host = "127.0.0.1"
    static let defaultPort = 43_119
    static var allowedPort = defaultPort
    static let defaultURL = URL(
        string: "\(scheme)://\(host):\(defaultPort)/"
    )!
    static let scriptMessageName = "liveShell"

    static let captionsSize = NSSize(width: 620, height: 96)
    static let orbSize = NSSize(width: 72, height: 72)
    static let overlayInset: CGFloat = 12
    static let minimumCaptionWidth: CGFloat = 360
    static let maximumCaptionWidth: CGFloat = 1_000
    static let resizeEdgeBand: CGFloat = 10

    static func startupURL(arguments: [String]) throws -> URL {
        guard arguments.count > 1 else {
            return defaultURL
        }
        if arguments.count == 2, arguments[1] == "--stdin-url" {
            let data = try FileHandle.standardInput.readToEnd() ?? Data()
            guard
                data.count <= 4_096,
                let rawURL = String(data: data, encoding: .utf8)?
                    .trimmingCharacters(in: .whitespacesAndNewlines),
                let url = URL(string: rawURL),
                isAllowed(url)
            else {
                throw ShellStartupError.invalidArguments
            }
            return url
        }
        guard
            arguments.count == 3,
            arguments[1] == "--url",
            let url = URL(string: arguments[2]),
            isAllowed(url)
        else {
            throw ShellStartupError.invalidArguments
        }
        return url
    }

    static func isAllowed(_ url: URL?) -> Bool {
        guard
            let url,
            let components = URLComponents(
                url: url,
                resolvingAgainstBaseURL: false
            )
        else {
            return false
        }

        return components.scheme == scheme
            && components.host == host
            && components.port == allowedPort
            && components.user == nil
            && components.password == nil
    }

    static func selectAllowedOrigin(from url: URL) throws {
        guard
            let components = URLComponents(
                url: url,
                resolvingAgainstBaseURL: false
            ),
            components.scheme == scheme,
            components.host == host,
            components.user == nil,
            components.password == nil,
            let port = components.port,
            (1...65_535).contains(port)
        else {
            throw ShellStartupError.invalidArguments
        }
        allowedPort = port
    }

    static func overlayURL(from url: URL) -> URL {
        guard var components = URLComponents(
            url: url,
            resolvingAgainstBaseURL: false
        ) else {
            return url
        }

        var queryItems = components.queryItems ?? []
        queryItems.removeAll { $0.name == "surface" }
        queryItems.append(URLQueryItem(name: "surface", value: "overlay"))
        components.queryItems = queryItems
        return components.url ?? url
    }

    @MainActor
    static func isAllowed(
        origin: WKSecurityOrigin,
        frame: WKFrameInfo,
        webView: WKWebView
    ) -> Bool {
        origin.protocol == scheme
            && origin.host == host
            && origin.port == allowedPort
            && frame.isMainFrame
            && isAllowed(frame.request.url)
            && isAllowed(webView.url)
    }
}

private enum ShellStartupError: Error {
    case invalidArguments
}

private enum CaptionPlacement: String {
    case left
    case right
}

@main
private enum CodexSpeakingLiveShellMain {
    @MainActor
    static func main() {
        let arguments = Array(CommandLine.arguments.dropFirst())
        let ownsBridge =
            Bundle.main.object(
                forInfoDictionaryKey: "SpeakingCompanionOwnsBridge"
            ) as? Bool == true
            || arguments.contains("--own-bridge")
            || arguments.contains("--owned-bridge-ready-check")
        let validationCheck = arguments.contains(
            "--owned-bridge-ready-check"
        )

        var bridgeOwner: BridgeProcessOwner?
        let startupURL: URL
        do {
            if ownsBridge {
                let owner = BridgeProcessOwner()
                bridgeOwner = owner
                startupURL = try owner.start(
                    validationMode: validationCheck
                )
                try ShellConfiguration.selectAllowedOrigin(from: startupURL)
            } else {
                startupURL = try ShellConfiguration.startupURL(
                    arguments: CommandLine.arguments
                )
            }
        } catch {
            bridgeOwner?.stop()
            if validationCheck {
                let isConflict: Bool
                if case BridgeOwnerError.alreadyRunning = error {
                    isConflict = true
                } else {
                    isConflict = false
                }
                let payload: [String: Any] = [
                    "status": isConflict
                        ? "existing_owner_preserved"
                        : "ownership_check_failed",
                    "existingOwnerPreserved": isConflict,
                    "microphoneRequested": false,
                    "realtimeStarted": false,
                    "taskWriteStarted": false,
                ]
                if
                    let data = try? JSONSerialization.data(
                        withJSONObject: payload,
                        options: [.sortedKeys]
                    )
                {
                    FileHandle.standardOutput.write(data)
                    FileHandle.standardOutput.write(Data("\n".utf8))
                }
                Foundation.exit(isConflict ? 75 : 1)
            }
            if ownsBridge {
                showStartupError(error)
                Foundation.exit(1)
            }
            FileHandle.standardError.write(
                Data(
                    """
                    Usage: CodexSpeakingLiveShell \
                    [--url http://127.0.0.1:43119/#bootstrap-token | --stdin-url]
                    Only the exact http://127.0.0.1:43119 origin is allowed.

                    """.utf8
                )
            )
            Foundation.exit(64)
        }

        if validationCheck {
            bridgeOwner?.stop()
            let payload: [String: Any] = [
                "status": "ready_ownership_pass",
                "childStopped": true,
                "microphoneRequested": false,
                "realtimeStarted": false,
                "taskWriteStarted": false,
            ]
            if
                let data = try? JSONSerialization.data(
                    withJSONObject: payload,
                    options: [.sortedKeys]
                )
            {
                FileHandle.standardOutput.write(data)
                FileHandle.standardOutput.write(Data("\n".utf8))
            }
            return
        }

        let overlayURL = ShellConfiguration.overlayURL(from: startupURL)
        let application = NSApplication.shared
        let delegate = LiveShellAppDelegate(
            startupURL: overlayURL,
            bridgeOwner: bridgeOwner
        )
        application.delegate = delegate
        application.run()
        withExtendedLifetime(delegate) {}
    }

    @MainActor
    private static func showStartupError(_ error: Error) {
        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        application.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Speaking Companion 无法启动"
        alert.informativeText =
            (error as? LocalizedError)?.errorDescription
            ?? "后台启动失败；现有会话没有被停止或替换。"
        alert.addButton(withTitle: "好")
        alert.runModal()
    }
}

@MainActor
private final class LiveShellAppDelegate: NSObject,
    NSApplicationDelegate,
    NSWindowDelegate,
    WKNavigationDelegate,
    WKUIDelegate,
    WKScriptMessageHandler,
    NSGestureRecognizerDelegate,
    NSMenuDelegate
{
    private let startupURL: URL
    private let bridgeOwner: BridgeProcessOwner?
    private var panel: LiveShellPanel?
    private var webView: LiveShellWebView?
    private var captionsVisible = true
    private var currentPhase = "BOOTSTRAPPING"
    private var availableVoices: [String] = []
    private var selectedVoice = ""
    private var overlayOpacity = 0.8
    private var captionPlacement = CaptionPlacement.right
    private var collapsedOrbOrigin: NSPoint?
    private var captionWidth = ShellConfiguration.captionsSize.width
    private var dragStartOrigin: NSPoint?
    private var dragStartMouseLocation: NSPoint?
    private var terminationPending = false
    private var terminationTimeoutTask: Task<Void, Never>?
    private var currentSummaryWritten: Bool?
    private var statusItem: NSStatusItem?
    private var dockIconVisible = true

    init(
        startupURL: URL,
        bridgeOwner: BridgeProcessOwner?
    ) {
        self.startupURL = startupURL
        self.bridgeOwner = bridgeOwner
        super.init()
        self.bridgeOwner?.onUnexpectedExit = { [weak self] status in
            self?.handleUnexpectedBridgeExit(status: status)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.regular)

        let webConfiguration = WKWebViewConfiguration()
        webConfiguration.websiteDataStore = .nonPersistent()
        webConfiguration.mediaTypesRequiringUserActionForPlayback = []
        webConfiguration.userContentController.add(
            self,
            name: ShellConfiguration.scriptMessageName
        )

        let initialSize = ShellConfiguration.captionsSize
        let webView = LiveShellWebView(
            frame: NSRect(origin: .zero, size: initialSize),
            configuration: webConfiguration
        )
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsMagnification = false
        webView.underPageBackgroundColor = .clear
        webView.menuProvider = { [weak self] in
            self?.makeContextMenu()
        }

        let dragGesture = NSPanGestureRecognizer(
            target: self,
            action: #selector(handleWindowDrag(_:))
        )
        dragGesture.buttonMask = 0x1
        dragGesture.delaysPrimaryMouseButtonEvents = true
        dragGesture.delegate = self
        webView.addGestureRecognizer(dragGesture)

        let panel = LiveShellPanel(
            contentRect: webView.frame,
            styleMask: [
                .titled,
                .closable,
                .fullSizeContentView,
                .nonactivatingPanel,
                .resizable,
            ],
            backing: .buffered,
            defer: false
        )
        panel.delegate = self
        panel.contentView = webView
        panel.title = "Codex Speaking Live"
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.titlebarSeparatorStyle = .none
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = true
        panel.becomesKeyOnlyIfNeeded = true
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.isMovableByWindowBackground = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.alphaValue = overlayOpacity
        panel.collectionBehavior = [
            .canJoinAllSpaces,
            .fullScreenAuxiliary,
        ]
        for buttonType in [
            NSWindow.ButtonType.closeButton,
            .miniaturizeButton,
            .zoomButton,
        ] {
            panel.standardWindowButton(buttonType)?.isHidden = true
        }
        panel.center()

        self.webView = webView
        self.panel = panel
        updateResizeLimits(captionsVisible: true)
        configureStatusItem()

        panel.orderFrontRegardless()
        webView.load(
            URLRequest(
                url: startupURL,
                cachePolicy: .reloadIgnoringLocalCacheData,
                timeoutInterval: 15
            )
        )
    }

    func applicationWillTerminate(_ notification: Notification) {
        terminationTimeoutTask?.cancel()
        terminationTimeoutTask = nil
        bridgeOwner?.onUnexpectedExit = nil
        if let statusItem {
            NSStatusBar.system.removeStatusItem(statusItem)
            self.statusItem = nil
        }
        webView?.configuration.userContentController
            .removeScriptMessageHandler(
                forName: ShellConfiguration.scriptMessageName
            )
        bridgeOwner?.stop()
    }

    func applicationShouldTerminate(
        _ sender: NSApplication
    ) -> NSApplication.TerminateReply {
        guard bridgeOwner != nil else {
            return .terminateNow
        }

        switch currentPhase {
        case "LIVE":
            guard !terminationPending else {
                return .terminateLater
            }
            let alert = NSAlert()
            alert.alertStyle = .informational
            alert.messageText = "结束课程后退出？"
            alert.informativeText =
                "Speaking Companion 会先完成 End 和总结，确认保存后再退出。"
            alert.addButton(withTitle: "End & Summarize")
            alert.addButton(withTitle: "取消")
            guard alert.runModal() == .alertFirstButtonReturn else {
                return .terminateCancel
            }
            terminationPending = true
            armTerminationTimeout()
            requestEndForTermination()
            return .terminateLater
        case "ENDING", "SUMMARIZING":
            terminationPending = true
            armTerminationTimeout()
            return .terminateLater
        case "SUMMARY_RETRYABLE":
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = "课程总结可以重试"
            alert.informativeText =
                "Live 已安全结束。可以先重试总结，也可以保持应用打开或明确放弃本次总结后退出。"
            alert.addButton(withTitle: "重试总结")
            alert.addButton(withTitle: "保持打开")
            alert.addButton(withTitle: "仍然退出")
            let response = alert.runModal()
            if response == .alertFirstButtonReturn {
                terminationPending = true
                armTerminationTimeout()
                requestEndForTermination()
                return .terminateLater
            }
            return response == .alertThirdButtonReturn
                ? .terminateNow
                : .terminateCancel
        case "STARTING":
            let alert = NSAlert()
            alert.alertStyle = .informational
            alert.messageText = "课程正在连接"
            alert.informativeText =
                "请等待进入 Live 或出现错误后再退出，以免留下无法确认的课程。"
            alert.addButton(withTitle: "好")
            alert.runModal()
            return .terminateCancel
        case "COMPLETE":
            guard currentSummaryWritten == true else {
                let alert = NSAlert()
                alert.alertStyle = .warning
                alert.messageText = "Codex 总结保存尚未确认"
                alert.informativeText =
                    "本地总结可能已经生成，但没有固定 task 的保存凭证。"
                alert.addButton(withTitle: "保持打开")
                alert.addButton(withTitle: "仍然退出")
                return alert.runModal() == .alertSecondButtonReturn
                    ? .terminateNow
                    : .terminateCancel
            }
            return .terminateNow
        default:
            return .terminateNow
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        sender.orderOut(nil)
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(
        _ sender: NSApplication
    ) -> Bool {
        false
    }

    func applicationShouldHandleReopen(
        _ sender: NSApplication,
        hasVisibleWindows flag: Bool
    ) -> Bool {
        showPanel()
        return true
    }

    func windowWillResize(
        _ sender: NSWindow,
        to frameSize: NSSize
    ) -> NSSize {
        guard captionsVisible else {
            return ShellConfiguration.orbSize
        }

        return NSSize(
            width: min(
                max(
                    frameSize.width,
                    ShellConfiguration.minimumCaptionWidth
                ),
                maximumCaptionWidth(for: sender)
            ),
            height: ShellConfiguration.captionsSize.height
        )
    }

    func windowDidEndLiveResize(_ notification: Notification) {
        guard
            captionsVisible,
            let resizedWindow = notification.object as? NSWindow
        else {
            return
        }

        captionWidth = min(
            max(
                resizedWindow.frame.width,
                ShellConfiguration.minimumCaptionWidth
            ),
            maximumCaptionWidth(for: resizedWindow)
        )
        if var savedOrbOrigin = collapsedOrbOrigin {
            let resizedOrbOrigin = Self.orbScreenOrigin(
                windowFrame: resizedWindow.frame,
                captionsVisible: true,
                placement: captionPlacement
            )
            savedOrbOrigin.x = resizedOrbOrigin.x
            collapsedOrbOrigin = savedOrbOrigin
        }
        updateResizeLimits(captionsVisible: true)
    }

    func gestureRecognizer(
        _ gestureRecognizer: NSGestureRecognizer,
        shouldAttemptToRecognizeWith event: NSEvent
    ) -> Bool {
        guard
            captionsVisible,
            gestureRecognizer is NSPanGestureRecognizer,
            let webView,
            gestureRecognizer.view === webView
        else {
            return true
        }

        let x = webView.convert(event.locationInWindow, from: nil).x
        let edge = ShellConfiguration.resizeEdgeBand
        return x > edge && x < webView.bounds.width - edge
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard
            message.name == ShellConfiguration.scriptMessageName,
            message.frameInfo.isMainFrame,
            ShellConfiguration.isAllowed(message.frameInfo.request.url),
            message.webView === webView,
            let payload = message.body as? [String: Any],
            let type = payload["type"] as? String
        else {
            return
        }

        switch type {
        case "phase":
            guard
                let phase = payload["phase"] as? String,
                Self.allowedPhases.contains(phase)
            else {
                return
            }
            currentPhase = phase
            if let summaryWritten = payload["summaryWritten"] as? Bool {
                currentSummaryWritten = summaryWritten
            } else if ["READY", "STARTING", "COMPLETE"].contains(phase) {
                currentSummaryWritten = nil
            }
            updateStatusItemPresentation()
            resolvePendingTermination(for: phase)
        case "layout":
            guard let isVisible = payload["captionsVisible"] as? Bool else {
                return
            }
            let wasVisible = captionsVisible
            captionsVisible = isVisible
            resizeOverlay(
                fromCaptionsVisible: wasVisible,
                toCaptionsVisible: isVisible
            )
        case "voices":
            guard let options = payload["options"] as? [String] else {
                return
            }
            availableVoices = Array(
                Set(
                    options.filter {
                        !$0.isEmpty && $0.utf8.count < 64
                    }
                )
            ).sorted()
            if
                let selected = payload["selected"] as? String,
                availableVoices.contains(selected)
            {
                selectedVoice = selected
            }
        default:
            return
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (
            WKNavigationActionPolicy
        ) -> Void
    ) {
        let isTopLevelNavigation =
            navigationAction.targetFrame?.isMainFrame ?? true

        guard isTopLevelNavigation else {
            decisionHandler(.allow)
            return
        }

        decisionHandler(
            ShellConfiguration.isAllowed(navigationAction.request.url)
                ? .allow
                : .cancel
        )
    }

    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping @MainActor @Sendable (
            WKPermissionDecision
        ) -> Void
    ) {
        let isAllowedMicrophoneRequest = type == .microphone
            && ShellConfiguration.isAllowed(
                origin: origin,
                frame: frame,
                webView: webView
            )
        decisionHandler(isAllowedMicrophoneRequest ? .grant : .deny)
    }

    private static let allowedPhases: Set<String> = [
        "BOOTSTRAPPING",
        "READY",
        "STARTING",
        "LIVE",
        "ENDING",
        "SUMMARIZING",
        "SUMMARY_RETRYABLE",
        "COMPLETE",
        "FAILED",
    ]

    private var isVoiceSelectionLocked: Bool {
        [
            "STARTING",
            "LIVE",
            "ENDING",
            "SUMMARIZING",
            "SUMMARY_RETRYABLE",
        ].contains(currentPhase)
    }

    private func configureStatusItem() {
        let item = NSStatusBar.system.statusItem(
            withLength: NSStatusItem.squareLength
        )
        if let button = item.button {
            let symbol = NSImage(
                systemSymbolName: "waveform.circle.fill",
                accessibilityDescription: "Speaking Companion"
            )
            symbol?.isTemplate = true
            button.image = symbol
            button.target = self
            button.action = #selector(handleStatusItemClick(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        statusItem = item
        updateStatusItemPresentation()
    }

    private func updateStatusItemPresentation() {
        statusItem?.button?.toolTip =
            "Speaking Companion · \(localizedPhase)"
    }

    private var localizedPhase: String {
        switch currentPhase {
        case "READY":
            return "Ready"
        case "STARTING":
            return "正在连接"
        case "LIVE":
            return "Live"
        case "ENDING":
            return "正在结束"
        case "SUMMARIZING":
            return "正在总结"
        case "SUMMARY_RETRYABLE":
            return "总结可重试"
        case "COMPLETE":
            return currentSummaryWritten == true
                ? "总结已保存"
                : "总结保存未确认"
        case "FAILED":
            return "不可用"
        default:
            return "正在启动"
        }
    }

    private func makeStatusMenu() -> NSMenu {
        let menu = NSMenu(title: "Speaking Companion")
        menu.autoenablesItems = false
        menu.delegate = self

        let phaseItem = NSMenuItem(
            title: "状态：\(localizedPhase)",
            action: nil,
            keyEquivalent: ""
        )
        phaseItem.isEnabled = false
        menu.addItem(phaseItem)
        menu.addItem(.separator())

        let visibilityItem = NSMenuItem(
            title: panel?.isVisible == true ? "隐藏浮窗" : "显示浮窗",
            action: #selector(togglePanelVisibility(_:)),
            keyEquivalent: ""
        )
        visibilityItem.target = self
        visibilityItem.isEnabled = true
        menu.addItem(visibilityItem)

        let dockItem = NSMenuItem(
            title: "显示 Dock 图标",
            action: #selector(toggleDockIcon(_:)),
            keyEquivalent: ""
        )
        dockItem.target = self
        dockItem.state = dockIconVisible ? .on : .off
        dockItem.isEnabled = true
        menu.addItem(dockItem)
        menu.addItem(.separator())

        let quitItem = NSMenuItem(
            title: "退出 Speaking Companion",
            action: #selector(quitFromStatusItem(_:)),
            keyEquivalent: "q"
        )
        quitItem.target = self
        quitItem.isEnabled = true
        menu.addItem(quitItem)
        return menu
    }

    @objc
    private func handleStatusItemClick(_ sender: Any?) {
        guard let event = NSApplication.shared.currentEvent else {
            showPanel()
            return
        }
        if event.type == .rightMouseUp || event.type == .rightMouseDown {
            guard let statusItem else {
                return
            }
            statusItem.menu = makeStatusMenu()
            statusItem.button?.performClick(nil)
            statusItem.menu = nil
            return
        }
        togglePanelVisibility(nil)
    }

    @objc
    private func togglePanelVisibility(_ sender: Any?) {
        if panel?.isVisible == true {
            panel?.orderOut(nil)
        } else {
            showPanel()
        }
    }

    private func showPanel() {
        panel?.orderFrontRegardless()
    }

    @objc
    private func toggleDockIcon(_ sender: Any?) {
        let nextValue = !dockIconVisible
        let nextPolicy: NSApplication.ActivationPolicy =
            nextValue ? .regular : .accessory
        guard NSApplication.shared.setActivationPolicy(nextPolicy) else {
            return
        }
        dockIconVisible = nextValue
    }

    @objc
    private func quitFromStatusItem(_ sender: Any?) {
        NSApplication.shared.terminate(nil)
    }

    private func makeContextMenu() -> NSMenu {
        let menu = NSMenu(title: "Codex Speaking Live")
        menu.autoenablesItems = false

        let captionsItem = NSMenuItem(
            title: "显示字幕",
            action: #selector(toggleCaptions(_:)),
            keyEquivalent: ""
        )
        captionsItem.target = self
        captionsItem.state = captionsVisible ? .on : .off
        captionsItem.isEnabled = true
        menu.addItem(captionsItem)

        let opacityItem = NSMenuItem(
            title: "透明度",
            action: nil,
            keyEquivalent: ""
        )
        let opacityMenu = NSMenu(title: "透明度")
        for percentage in [40, 60, 80, 100] {
            let item = NSMenuItem(
                title: "\(percentage)%",
                action: #selector(selectOpacity(_:)),
                keyEquivalent: ""
            )
            item.target = self
            item.representedObject = percentage
            item.state = Int((overlayOpacity * 100).rounded()) == percentage
                ? .on
                : .off
            opacityMenu.addItem(item)
        }
        opacityItem.submenu = opacityMenu
        menu.addItem(opacityItem)

        let voicesItem = NSMenuItem(
            title: "下一课 Voice",
            action: nil,
            keyEquivalent: ""
        )
        let voicesMenu = NSMenu(title: "下一课 Voice")
        if availableVoices.isEmpty {
            let loadingItem = NSMenuItem(
                title: "载入中…",
                action: nil,
                keyEquivalent: ""
            )
            loadingItem.isEnabled = false
            voicesMenu.addItem(loadingItem)
        } else {
            for voice in availableVoices {
                let item = NSMenuItem(
                    title: voice.capitalized,
                    action: #selector(selectVoice(_:)),
                    keyEquivalent: ""
                )
                item.target = self
                item.representedObject = voice
                item.state = voice == selectedVoice ? .on : .off
                voicesMenu.addItem(item)
            }
        }
        voicesItem.submenu = voicesMenu
        voicesItem.isEnabled =
            !availableVoices.isEmpty && !isVoiceSelectionLocked
        menu.addItem(voicesItem)

        return menu
    }

    @objc
    private func toggleCaptions(_ sender: NSMenuItem) {
        let nextValue = !captionsVisible
        evaluateOverlayJavaScript(
            "window.companionOverlay?.setCaptionsEnabled(\(nextValue))"
        )
    }

    @objc
    private func selectOpacity(_ sender: NSMenuItem) {
        guard let percentage = sender.representedObject as? Int else {
            return
        }
        overlayOpacity = Double(percentage) / 100
        panel?.alphaValue = overlayOpacity
    }

    @objc
    private func selectVoice(_ sender: NSMenuItem) {
        guard
            !isVoiceSelectionLocked,
            let voice = sender.representedObject as? String,
            availableVoices.contains(voice),
            let encodedVoice = Self.javaScriptStringLiteral(voice)
        else {
            return
        }
        evaluateOverlayJavaScript(
            "window.companionOverlay?.setVoice(\(encodedVoice))"
        )
    }

    private func evaluateOverlayJavaScript(_ script: String) {
        guard
            let webView,
            ShellConfiguration.isAllowed(webView.url)
        else {
            return
        }
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    private func requestEndForTermination() {
        guard let webView else {
            cancelPendingTermination(
                message: "无法连接课程界面；应用保持打开。"
            )
            return
        }
        Task { @MainActor [weak self, weak webView] in
            guard let self, let webView else {
                return
            }
            do {
                let value = try await webView.callAsyncJavaScript(
                    """
                    return await window.companionOverlay
                        .requestEndAndSummarize();
                    """,
                    arguments: [:],
                    in: nil,
                    contentWorld: .page
                )
                if self.terminationPending {
                    if value as? Bool == true {
                        self.completePendingTermination()
                    } else {
                        self.cancelPendingTermination(
                            message: "课程总结尚未确认；应用保持打开。"
                        )
                    }
                }
            } catch {
                if self.terminationPending {
                    self.cancelPendingTermination(
                        message: "课程总结未能完成；应用保持打开。"
                    )
                }
            }
        }
    }

    private func resolvePendingTermination(for phase: String) {
        guard terminationPending else {
            return
        }
        if phase == "COMPLETE" {
            if currentSummaryWritten == true {
                completePendingTermination()
            } else if currentSummaryWritten == false {
                cancelPendingTermination(
                    message: "Codex task 的总结保存尚未确认；应用保持打开。"
                )
            }
        } else if phase == "SUMMARY_RETRYABLE" {
            cancelPendingTermination(
                message: "Live 已结束，但总结等待超时；应用保持打开，可点击 Orb 重试。"
            )
        } else if phase == "FAILED" {
            cancelPendingTermination(
                message: "课程总结未确认；请检查状态后再次退出。"
            )
        }
    }

    private func cancelPendingTermination(message: String) {
        guard terminationPending else {
            return
        }
        terminationTimeoutTask?.cancel()
        terminationTimeoutTask = nil
        terminationPending = false
        NSApplication.shared.reply(toApplicationShouldTerminate: false)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "暂未退出"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.runModal()
    }

    private func completePendingTermination() {
        guard terminationPending else {
            return
        }
        terminationTimeoutTask?.cancel()
        terminationTimeoutTask = nil
        terminationPending = false
        NSApplication.shared.reply(toApplicationShouldTerminate: true)
    }

    private func armTerminationTimeout() {
        terminationTimeoutTask?.cancel()
        terminationTimeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 600_000_000_000)
            guard
                !Task.isCancelled,
                let self,
                self.terminationPending
            else {
                return
            }
            self.cancelPendingTermination(
                message:
                    "End 与总结在安全时限内没有完成；应用保持打开，未强制结束。"
            )
        }
    }

    private func handleUnexpectedBridgeExit(status: Int32) {
        currentPhase = "FAILED"
        currentSummaryWritten = false
        updateStatusItemPresentation()
        if terminationPending {
            cancelPendingTermination(
                message:
                    "后台意外退出；本次总结没有确认保存，应用保持打开。"
            )
            return
        }

        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Speaking Companion 后台已停止"
        alert.informativeText =
            "退出状态 \(status)。不会自动重启；若课程正在进行，总结未确认保存。"
        alert.addButton(withTitle: "好")
        alert.runModal()
    }

    private static func javaScriptStringLiteral(
        _ value: String
    ) -> String? {
        guard
            let data = try? JSONSerialization.data(
                withJSONObject: [value],
                options: []
            ),
            let encodedArray = String(data: data, encoding: .utf8),
            encodedArray.count >= 2
        else {
            return nil
        }
        return String(encodedArray.dropFirst().dropLast())
    }

    private func resizeOverlay(
        fromCaptionsVisible wasVisible: Bool,
        toCaptionsVisible isVisible: Bool
    ) {
        guard let panel else {
            return
        }
        guard wasVisible != isVisible else {
            return
        }

        let currentFrame = panel.frame
        let orbOrigin = Self.orbScreenOrigin(
            windowFrame: currentFrame,
            captionsVisible: wasVisible,
            placement: captionPlacement
        )

        if !isVisible {
            updateResizeLimits(captionsVisible: false)
            let targetOrigin = collapsedOrbOrigin ?? orbOrigin
            collapsedOrbOrigin = nil
            panel.setFrame(
                NSRect(
                    origin: targetOrigin,
                    size: ShellConfiguration.orbSize
                ),
                display: true
            )
            return
        }

        captionWidth = min(
            max(
                captionWidth,
                ShellConfiguration.minimumCaptionWidth
            ),
            maximumCaptionWidth(for: panel)
        )
        updateResizeLimits(captionsVisible: true)
        let visibleFrame = panel.screen?.visibleFrame
            ?? NSScreen.main?.visibleFrame
            ?? currentFrame
        collapsedOrbOrigin = orbOrigin
        let rightFrame = Self.captionFrame(
            orbOrigin: orbOrigin,
            placement: .right,
            width: captionWidth
        )
        let leftFrame = Self.captionFrame(
            orbOrigin: orbOrigin,
            placement: .left,
            width: captionWidth
        )
        let placement = Self.preferredCaptionPlacement(
            rightFrame: rightFrame,
            leftFrame: leftFrame,
            visibleFrame: visibleFrame
        )
        captionPlacement = placement
        evaluateOverlayJavaScript(
            "window.companionOverlay?.setCaptionPlacement("
                + "\"\(placement.rawValue)\")"
        )
        let preferredFrame = placement == .right ? rightFrame : leftFrame
        let targetFrame = Self.constrainedCaptionFrame(
            preferredFrame,
            visibleFrame: visibleFrame
        )

        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.18
            context.timingFunction = CAMediaTimingFunction(
                name: .easeInEaseOut
            )
            context.allowsImplicitAnimation = true
            panel.animator().setFrame(targetFrame, display: true)
        }
    }

    private func maximumCaptionWidth(for window: NSWindow) -> CGFloat {
        let screenWidth = window.screen?.visibleFrame.width
            ?? NSScreen.main?.visibleFrame.width
            ?? ShellConfiguration.maximumCaptionWidth
        return max(
            ShellConfiguration.minimumCaptionWidth,
            min(ShellConfiguration.maximumCaptionWidth, screenWidth)
        )
    }

    private func updateResizeLimits(captionsVisible: Bool) {
        guard let panel else {
            return
        }

        if captionsVisible {
            panel.styleMask.insert(.resizable)
            panel.minSize = NSSize(
                width: ShellConfiguration.minimumCaptionWidth,
                height: ShellConfiguration.captionsSize.height
            )
            panel.maxSize = NSSize(
                width: maximumCaptionWidth(for: panel),
                height: ShellConfiguration.captionsSize.height
            )
        } else {
            panel.styleMask.remove(.resizable)
            panel.minSize = ShellConfiguration.orbSize
            panel.maxSize = ShellConfiguration.orbSize
        }
    }

    private static func orbScreenOrigin(
        windowFrame: NSRect,
        captionsVisible: Bool,
        placement: CaptionPlacement
    ) -> NSPoint {
        guard captionsVisible else {
            return windowFrame.origin
        }

        let x = placement == .right
            ? windowFrame.minX + ShellConfiguration.overlayInset
            : windowFrame.maxX
                - ShellConfiguration.overlayInset
                - ShellConfiguration.orbSize.width
        return NSPoint(
            x: x,
            y: windowFrame.minY + ShellConfiguration.overlayInset
        )
    }

    private static func captionFrame(
        orbOrigin: NSPoint,
        placement: CaptionPlacement,
        width: CGFloat
    ) -> NSRect {
        let x = placement == .right
            ? orbOrigin.x - ShellConfiguration.overlayInset
            : orbOrigin.x
                + ShellConfiguration.orbSize.width
                + ShellConfiguration.overlayInset
                - width
        return NSRect(
            x: x,
            y: orbOrigin.y - ShellConfiguration.overlayInset,
            width: width,
            height: ShellConfiguration.captionsSize.height
        )
    }

    private static func preferredCaptionPlacement(
        rightFrame: NSRect,
        leftFrame: NSRect,
        visibleFrame: NSRect
    ) -> CaptionPlacement {
        if visibleFrame.contains(rightFrame) {
            return .right
        }
        if visibleFrame.contains(leftFrame) {
            return .left
        }

        let rightOverflow =
            max(0, visibleFrame.minX - rightFrame.minX)
            + max(0, rightFrame.maxX - visibleFrame.maxX)
        let leftOverflow =
            max(0, visibleFrame.minX - leftFrame.minX)
            + max(0, leftFrame.maxX - visibleFrame.maxX)
        return rightOverflow <= leftOverflow ? .right : .left
    }

    private static func constrainedCaptionFrame(
        _ frame: NSRect,
        visibleFrame: NSRect
    ) -> NSRect {
        let x: CGFloat
        if frame.width <= visibleFrame.width {
            x = min(
                max(frame.minX, visibleFrame.minX),
                visibleFrame.maxX - frame.width
            )
        } else {
            x = visibleFrame.minX
        }

        let y: CGFloat
        if frame.height <= visibleFrame.height {
            y = min(
                max(frame.minY, visibleFrame.minY),
                visibleFrame.maxY - frame.height
            )
        } else {
            y = visibleFrame.minY
        }

        return NSRect(origin: NSPoint(x: x, y: y), size: frame.size)
    }

    private static func screen(containing point: NSPoint) -> NSScreen? {
        NSScreen.screens.first { $0.frame.contains(point) }
    }

    @objc
    private func handleWindowDrag(_ recognizer: NSPanGestureRecognizer) {
        guard let panel else {
            return
        }

        switch recognizer.state {
        case .began:
            dragStartOrigin = panel.frame.origin
            dragStartMouseLocation = NSEvent.mouseLocation
            if captionsVisible {
                collapsedOrbOrigin = nil
            }
        case .changed:
            guard
                let dragStartOrigin,
                let dragStartMouseLocation
            else {
                return
            }
            let mouseLocation = NSEvent.mouseLocation
            let proposedFrame = NSRect(
                origin: NSPoint(
                    x: dragStartOrigin.x
                        + mouseLocation.x
                        - dragStartMouseLocation.x,
                    y: dragStartOrigin.y
                        + mouseLocation.y
                        - dragStartMouseLocation.y
                ),
                size: panel.frame.size
            )
            let visibleFrame = Self.screen(containing: mouseLocation)?
                .visibleFrame
                ?? panel.screen?.visibleFrame
                ?? NSScreen.main?.visibleFrame
                ?? proposedFrame
            let constrainedFrame = Self.constrainedCaptionFrame(
                proposedFrame,
                visibleFrame: visibleFrame
            )
            panel.setFrameOrigin(constrainedFrame.origin)
        case .ended, .cancelled, .failed:
            dragStartOrigin = nil
            dragStartMouseLocation = nil
            updateResizeLimits(captionsVisible: captionsVisible)
        default:
            break
        }
    }
}

private final class LiveShellPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

@MainActor
private final class LiveShellWebView: WKWebView {
    var menuProvider: (() -> NSMenu?)?

    override func menu(for event: NSEvent) -> NSMenu? {
        menuProvider?()
    }
}
