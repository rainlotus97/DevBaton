import AppKit
import WebKit

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private let files = FileManager.default
    private let runtime = Runtime()
    private let ui = Bundle.main.resourceURL!.appendingPathComponent("app/macos/DevBaton/ui")
    private var index: URL { ui.appendingPathComponent("index.html") }
    private var window: NSWindow!
    private var view: WKWebView!
    private var pickedDirectory: String?
    private var pickedFiles = Set<String>()
    private var selectedFolders = Set<String>()
    private var pending: [AnyHashable: Any] = [:]
    private var failed = false
    private let smoke = ProcessInfo.processInfo.environment["DEVBATON_SMOKE_FILE"]
    private var smokeState: URL?
    private var smokeDirectory: String?
    private var lockFile: FileHandle?
    private var results: URL!
    private var finished = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let state: URL
            if smoke != nil {
                state = files.temporaryDirectory.appendingPathComponent("devbaton-smoke-\(UUID().uuidString)")
                smokeState = state
                DispatchQueue.main.asyncAfter(deadline: .now() + 45) {
                    self.finishSmoke(["error": "启动检查超时"])
                }
            } else {
                state = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                      appropriateFor: nil, create: true).appendingPathComponent("DevBaton/Desktop")
                selectedFolders = Set(UserDefaults.standard.stringArray(forKey: "ChosenProjects") ?? [])
            }
            try files.createDirectory(at: state, withIntermediateDirectories: true,
                                      attributes: [.posixPermissions: 0o700])
            if smoke != nil {
                let folder = state.appendingPathComponent("Sample Project")
                try files.createDirectory(at: folder, withIntermediateDirectories: false)
                let path = folder.resolvingSymlinksInPath().path
                smokeDirectory = path
                pickedDirectory = path
                selectedFolders.insert(path)
            } else if try !claimWorkspace(state) {
                NSApp.terminate(nil)
                return
            }
            results = state.appendingPathComponent("runs")
            runtime.onReply = { [weak self] packet in
                guard let self = self else { return }
                if let id = packet["id"] as? AnyHashable, self.pending.removeValue(forKey: id) == nil { return }
                self.send(packet)
            }
            runtime.onExit = { [weak self] in
                guard let self = self else { return }
                self.failed = true
                for id in self.pending.values { self.error(id, "服务已停止，请重新启动 DevBaton。") }
                self.pending.removeAll()
                self.send(["event": "runtimeExit", "payload": ["message": "本地服务已停止"]])
            }
            try runtime.start(state: state, runtime: ui.deletingLastPathComponent().appendingPathComponent("runtime/main.cjs"))
            makeWindow()
            view.loadFileURL(index, allowingReadAccessTo: ui)
        } catch { report(error.localizedDescription) }
    }

    // LaunchServices normally reopens an existing app. A kernel-held lock
    // also covers direct launches, multiple copies and simultaneous startup.
    private func claimWorkspace(_ state: URL) throws -> Bool {
        let path = state.appendingPathComponent("desktop.lock").path
        let fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteNoPermission) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        if flock(fd, LOCK_EX | LOCK_NB) == 0 {
            lockFile = handle
            return true
        }
        guard errno == EWOULDBLOCK else { throw CocoaError(.fileLocking) }
        if let bundleID = Bundle.main.bundleIdentifier {
            let currentID = ProcessInfo.processInfo.processIdentifier
            let existing = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
                .first(where: { $0.processIdentifier != currentID && $0.activationPolicy == .regular })
            existing?.unhide()
            existing?.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
        }
        return false
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window?.deminiaturize(nil)
        window?.makeKeyAndOrderFront(nil)
        return true
    }

    private func makeWindow() {
        let configuration = WKWebViewConfiguration()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        if smoke != nil { configuration.websiteDataStore = .nonPersistent() }
        configuration.userContentController.add(self, name: "devbaton")
        let surface = DirectoryDropView(frame: .zero, configuration: configuration)
        surface.registerForDraggedTypes([.fileURL])
        surface.onDirectory = { [weak self] url in
            guard let self = self, self.smoke == nil, self.trusted(self.view.url) else { return }
            self.recordFolder(url.path)
            self.send(["event": "dropDirectory", "payload": ["dir": url.path]])
        }
        view = surface
        view.navigationDelegate = self
        view.allowsBackForwardNavigationGestures = false
        let size = NSSize(width: 1200, height: 780)
        // A real title bar keeps traffic lights and drag hit areas outside the web content.
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "DevBaton"
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.fullScreenPrimary]
        window.contentMinSize = NSSize(width: 860, height: 520)
        window.contentView = view
        window.center()
        if smoke == nil {
            installMenus()
            window.setFrameAutosaveName("DevBatonDesktop")
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    @objc private func showPreferences() {
        send(["event": "settings"])
    }

    private func installMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            bar.addItem(item)
            let menu = NSMenu(title: title)
            item.submenu = menu
            return menu
        }
        let app = menu("DevBaton")
        app.addItem(withTitle: "关于 DevBaton", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(withTitle: "设置…", action: #selector(showPreferences), keyEquivalent: ",").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 DevBaton", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 DevBaton", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = menu("编辑")
        for (title, selector, key) in [("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"),
                                       ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key)
        }
        let windows = menu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "切换全屏", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
            .keyEquivalentModifierMask = [.command, .control]
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
    }

    private func trusted(_ url: URL?) -> Bool {
        guard let url = url, url.isFileURL, (url.host ?? "").isEmpty else { return false }
        return url.standardizedFileURL.path == index.standardizedFileURL.path
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed = action.targetFrame?.isMainFrame == true && trusted(action.request.url)
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        report(error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        report("窗口进程已停止，请重新启动 DevBaton。")
    }

    private func send(_ packet: [String: Any]) {
        guard let view = view, trusted(view.url) else { return }
        view.callAsyncJavaScript("window.devbatonReceive(packet)", arguments: ["packet": packet],
                                 in: nil, in: .page, completionHandler: nil)
    }

    private func error(_ id: Any, _ reason: String) { send(["id": id, "error": reason]) }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === view, message.frameInfo.isMainFrame,
              trusted(message.frameInfo.request.url), trusted(view.url),
              let request = message.body as? [String: Any],
              let id = request["id"] as? AnyHashable, id.base is String || id.base is NSNumber,
              let method = request["method"] as? String else { return }
        let params = request["params"] as? [String: Any] ?? [:]
        func reply(_ value: Any) { send(["id": id.base, "result": value]) }
        switch method {
        case "pickFolder":
            pickedDirectory = nil
            let picker = NSOpenPanel()
            picker.title = "选择项目目录"
            picker.prompt = "添加项目"
            picker.canChooseDirectories = true
            picker.canChooseFiles = false
            picker.canCreateDirectories = true
            picker.allowsMultipleSelection = false
            picker.beginSheetModal(for: window) { [weak self] response in
                guard let self = self else { return }
                guard response == .OK, let url = picker.url else { reply(NSNull()); return }
                let path = url.resolvingSymlinksInPath().path
                self.recordFolder(path)
                reply(path)
            }
        case "pickFiles":
            let picker = NSOpenPanel()
            picker.title = "选择附件"
            picker.prompt = "添加"
            picker.canChooseDirectories = false
            picker.canChooseFiles = true
            picker.allowsMultipleSelection = true
            picker.beginSheetModal(for: window) { response in
                let paths = response == .OK ? picker.urls.map { $0.resolvingSymlinksInPath().path } : []
                self.pickedFiles.formUnion(paths)
                reply(paths)
            }
        case "revealResult":
            var isDirectory: ObjCBool = false
            guard let path = params["path"] as? String, path.hasPrefix("/"),
                  files.fileExists(atPath: path, isDirectory: &isDirectory), isDirectory.boolValue else {
                error(id.base, "未找到产物目录。"); return
            }
            let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
            let allowed = results.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent("runs")
            guard url.path.hasPrefix(allowed.path + "/") else {
                error(id.base, "只能查看本次应用的交付产物。"); return
            }
            NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: url.path)
            reply(true)
        case "reveal":
            guard let path = params["path"] as? String, path.hasPrefix("/"),
                  selectedFolders.contains(URL(fileURLWithPath: path).resolvingSymlinksInPath().path),
                  files.fileExists(atPath: path) else { error(id.base, "请先选择项目目录。"); return }
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
            reply(true)
        case "openExternal":
            guard let value = params["url"] as? String,
                  let url = URL(string: value), url.scheme?.lowercased() == "https",
                  let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
                  NSWorkspace.shared.open(url) else { error(id.base, "仅支持有效的 HTTPS 链接。"); return }
            reply(true)
        case "copy":
            guard let text = params["text"] as? String else { error(id.base, "缺少复制内容。"); return }
            let board = NSPasteboard.general
            board.clearContents()
            reply(board.setString(text, forType: .string))
        case "toggleFullScreen":
            window.toggleFullScreen(nil)
            reply(true)
        case "dragWindow":
            guard let event = NSApp.currentEvent, event.type == .leftMouseDown,
                  event.window === window else { reply(false); return }
            window.performDrag(with: event)
            reply(true)
        case "appInfo":
            var info: [String: Any] = [
                "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") ?? "",
                "platform": "darwin", "fullscreen": window.styleMask.contains(.fullScreen)
            ]
            if let temporary = smokeDirectory { info["smokeDirectory"] = temporary }
            reply(info)
        default:
            // Never trust paths returned by the document, even on the main frame.
            // Existing projects are selected by ID. An open must originate in the picker.
            if method == "open" {
                guard let dir = params["dir"] as? String, dir == pickedDirectory,
                      validSelection(dir, directory: true) else {
                    error(id.base, "请使用系统选择器重新选择项目目录。"); return
                }
                pickedDirectory = nil
            }
            if method == "chat" {
                guard let paths = (params["files"] ?? [String]()) as? [String],
                      paths.allSatisfy({ pickedFiles.contains($0) && validSelection($0, directory: false) }) else {
                    error(id.base, "请使用系统选择器重新选择附件。"); return
                }
            }
            guard !failed else { error(id.base, "本地服务已停止，请重新启动。"); return }
            guard pending[id] == nil else { return }
            pending[id] = id.base
            runtime.submit(request) { [weak self] in
                guard let self = self, self.pending.removeValue(forKey: id) != nil else { return }
                self.error(id.base, "无法向本地服务发送请求。")
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard smoke != nil, trusted(webView.url) else { return }
        webView.callAsyncJavaScript("""
            for (let i = 0; i < 200 && typeof window.batonSmoke !== 'function'; i++)
                await new Promise(resolve => setTimeout(resolve, 50));
            return await window.batonSmoke();
            """, arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let data): self.finishSmoke(data as? [String: Any] ?? ["error": "无效的启动检查结果"])
                case .failure(let error): self.finishSmoke(["error": error.localizedDescription])
                }
            }
    }

    private func recordFolder(_ path: String) {
        pickedDirectory = path
        selectedFolders.insert(path)
        if smoke == nil { UserDefaults.standard.set(Array(selectedFolders), forKey: "ChosenProjects") }
    }

    private func validSelection(_ path: String, directory: Bool) -> Bool {
        let url = URL(fileURLWithPath: path)
        guard url.resolvingSymlinksInPath().path == path,
              let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isRegularFileKey]) else { return false }
        return directory ? values.isDirectory == true : values.isRegularFile == true
    }

    private func report(_ reason: String) {
        if smoke != nil { finishSmoke(["error": reason]); return }
        let alert = NSAlert()
        alert.messageText = "无法打开 DevBaton"
        alert.informativeText = reason
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func finishSmoke(_ result: [String: Any]) {
        guard !finished, let file = smoke else { return }
        finished = true
        do {
            guard file.hasPrefix("/"), file.hasSuffix(".json") else { throw CocoaError(.fileWriteInvalidFileName) }
            let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys, .prettyPrinted])
            try data.write(to: URL(fileURLWithPath: file), options: .withoutOverwriting)
        } catch { fputs("Smoke output: \(error.localizedDescription)\n", stderr) }
        NSApp.terminate(nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "devbaton")
        runtime.stop()
        try? lockFile?.close()
        if let state = smokeState { try? files.removeItem(at: state) }
    }
}

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let controller = MainActor.assumeIsolated { Desktop() }
app.setActivationPolicy(ProcessInfo.processInfo.environment["DEVBATON_SMOKE_FILE"] == nil ? .regular : .accessory)
app.delegate = controller
app.run()
