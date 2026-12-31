import Foundation

/// A private pipe pair, not a TCP listener. Only the main frame may submit work.
final class Runtime {
    private let task = Process()
    private let requests = Pipe()
    private let replies = Pipe()
    private let reader = DispatchQueue(label: "devbaton.runtime.responses")
    private let writer = DispatchQueue(label: "devbaton.runtime.requests")
    private var pending = Data()
    private var stopping = false
    private static let maxLine = 32 * 1024 * 1024
    var onReply: (([String: Any]) -> Void)?
    var onExit: (() -> Void)?

    static func searchPath(home: URL, helpers: URL, env: [String: String]) -> String {
        let bin = home.appendingPathComponent(".nvm/versions/node")
        let installed = (try? FileManager.default.contentsOfDirectory(atPath: bin.path)) ?? []
        let nodes = installed.filter { $0.first == "v" }.sorted {
            $0.compare($1, options: .numeric) == .orderedDescending
        }.map { bin.appendingPathComponent($0).appendingPathComponent("bin").path }
        let personal = [".local/bin", ".npm-global/bin", ".volta/bin", ".bun/bin", "Library/pnpm",
                        ".antigravity/antigravity/bin"].map { home.appendingPathComponent($0).path }
        let supplied = (env["PATH"] ?? "").split(separator: ":").map(String.init).filter { $0.hasPrefix("/") }
        var seen = Set<String>()
        let paths = [helpers.path] + personal + ["/opt/homebrew/bin", "/usr/local/bin"] + nodes + supplied
        return (paths + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"])
            .filter { !$0.contains(":") && seen.insert($0).inserted }.joined(separator: ":")
    }

    func start(state: URL, runtime: URL) throws {
        let fm = FileManager.default
        let helpers = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers")
        var env = ProcessInfo.processInfo.environment
        for key in ["NODE_OPTIONS","NODE_PATH","NODE_REPL_HISTORY","DEVBATON_SMOKE_FILE","DYLD_INSERT_LIBRARIES"] {
            env.removeValue(forKey: key)
        }
        env["PATH"] = Self.searchPath(home: fm.homeDirectoryForCurrentUser, helpers: helpers, env: env)
        env["DEVBATON_STATE"] = state.path
        env["DEVBATON_VERSION"] = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        env["LANG"] = env["LANG"] ?? "en_US.UTF-8"
        task.executableURL = helpers.appendingPathComponent("node")
        task.currentDirectoryURL = runtime.deletingLastPathComponent()
        task.arguments = [runtime.path]
        task.environment = env
        task.standardInput = requests
        task.standardOutput = replies
        task.standardError = FileHandle.standardError
        task.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self = self, !self.stopping else { return }
                self.onExit?()
            }
        }
        try task.run()
        // Drain using a single blocking reader so split UTF-8 characters, partial
        // lines and multiple messages in the same read are all handled in order.
        reader.async { [weak self] in
            guard let self = self else { return }
            let file = self.replies.fileHandleForReading
            while true {
                let chunk = file.availableData
                if chunk.isEmpty { return }
                self.pending.append(chunk)
                while let newline = self.pending.firstIndex(of: 10) {
                    let raw = self.pending[..<newline]
                    if let packet = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
                       packet["id"] != nil || packet["event"] != nil {
                        DispatchQueue.main.async { [weak self] in self?.onReply?(packet) }
                    }
                    self.pending.removeSubrange(...newline)
                }
                if self.pending.count > Self.maxLine { self.task.terminate(); return }
            }
        }
    }

    func submit(_ message: [String: Any], failed: @escaping () -> Void) {
        guard task.isRunning, !stopping, var data = try? JSONSerialization.data(withJSONObject: message),
              data.count <= Self.maxLine else { failed(); return }
        data.append(10)
        let record = data
        writer.async { [weak self] in
            do { try self?.requests.fileHandleForWriting.write(contentsOf: record) }
            catch { DispatchQueue.main.async(execute: failed) }
        }
    }

    func stop() {
        stopping = true
        try? requests.fileHandleForWriting.close()
        // First allow the agent host to cancel its own children on EOF. Signals
        // are limited to this exact Process instance, never every Node process.
        guard task.isRunning else { return }
        let deadline = Date().addingTimeInterval(0.6)
        while task.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.02) }
        if task.isRunning { task.terminate() }
        let limit = Date().addingTimeInterval(0.5)
        while task.isRunning && Date() < limit { Thread.sleep(forTimeInterval: 0.02) }
        if task.isRunning { kill(task.processIdentifier, SIGKILL) }
    }
}
