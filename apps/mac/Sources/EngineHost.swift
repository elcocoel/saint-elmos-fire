import Foundation
import Darwin
import Network

/// The splash's words. Plain, one line at a time, and they don't name the app.
enum LaunchLine {
    static let starting = "Starting…"
    static let setup = "Setting up on this machine. This happens once."
    static let updating = "Downloading the newest version"
    static let offline = "Setting up needs the internet. It goes on by itself when the connection is back."
    static let setupRetry = "Setting up didn't finish. It tries again in a moment."
    static let setupFailed = "Setting up stopped, and Fire doesn’t recognise why. Press Try again, or copy the details and ask your AI."
    static let failed = "Fire didn’t start, and it doesn’t recognise why. Press Try again, or copy the details and ask your AI."

    /// Why a launch stopped before the engine ran, then what to do. The raw error is the log's, and behind Copy details.
    /// The sentences are the engine's own (engine/fire_engine/boxes/said.py at_launch), and apps/desktop/said.cjs's;
    /// engine/tests/test_setup_stopped.py compares them.
    static let noRoom = "This computer ran out of room for Fire. Free up some space, then press Try again."
    static let cantWrite = "Fire isn’t allowed to save files in its folder on this computer. Check the folder’s permissions, then press Try again."
    static let damaged = "Fire’s own files are damaged or incomplete. Download Fire again and install it over this one."
    static func why(_ error: Error) -> String {
        if let port = error as? AccountPort.Failure { return port.localizedDescription }
        if error is PayloadError || error is DecodingError { return damaged }
        var next: NSError? = error as NSError
        while let one = next {
            let posix = one.domain == NSPOSIXErrorDomain ? POSIXErrorCode(rawValue: Int32(one.code)) : nil
            let cocoa = one.domain == NSCocoaErrorDomain ? CocoaError.Code(rawValue: one.code) : nil
            if posix == .ENOSPC || posix == .EDQUOT || cocoa == .fileWriteOutOfSpace { return noRoom }
            if [.EACCES, .EPERM, .EROFS].contains(posix) || [.fileWriteNoPermission, .fileReadNoPermission, .fileWriteVolumeReadOnly].contains(cocoa) { return cantWrite }
            next = one.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return failed
    }

    /// While setup still tries by itself there is nothing to press: what happened, and that it goes on.
    static func meanwhile(_ line: String) -> String { line.components(separatedBy: ". ")[0] + ". Trying again in a moment." }

    /// `text` with nothing of the person's in it, as said.py's clean(): the home folder is ~, and no key or signed address.
    static func clean(_ text: String, home: String = NSHomeDirectory()) -> String {
        [("(?i)" + NSRegularExpression.escapedPattern(for: home) + #"(?![\w.-])"#, "~"),
         (#"(?i)(?:/users/|/home/)(?!shared\b)[^/\s'":;,)]+"#, "~"),
         (#"(https?://)[^\s/@]+@"#, "$1"), (#"(https?://[^\s?#'"`<>)]+)[?#][^\s'"`<>)]*"#, "$1"),
         (#"(?i)\b(bearer|basic)\s+[\w.~+/=-]{8,}"#, "$1 (removed)"),
         (#"(?i)\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|authorization))(\s*[=:]\s*)(?!bearer|basic)[^\s'",;]+"#, "$1$2(removed)"),
         (#"\b(?:hf_|sk-|gh[pousr]_|github_pat_|xox[a-z]-)[\w-]{8,}"#, "(key removed)")]
            .reduce(text) { $0.replacingOccurrences(of: $1.0, with: $1.1, options: .regularExpression) }
    }

    /// Older payloads print a few lines in their own words. Their port line only marks the end of setup.
    static func plain(_ line: String) -> String? {
        if line.hasPrefix("Starting Fire on port ") { return nil }
        if line.contains("Python") || line == "Getting the voice engine ready" { return setup }
        return line
    }

    /// "… 42%" at the end of a line drives the bar.
    static func split(_ line: String) -> (String, Double?) {
        guard let match = line.range(of: #"\s(100|[1-9]?[0-9])%$"#, options: .regularExpression),
              let value = Double(line[match].dropFirst().dropLast()) else { return (line, nil) }
        return (String(line[..<match.lowerBound]), value / 100)
    }
}

final class EngineHost {
    let secret = UUID().uuidString + UUID().uuidString
    private let data: URL
    private let logs: URL
    private let bundle: URL?
    private var bootstrapFinished = false
    init(data: URL = ShellContract.support, logs: URL = ShellContract.logs,
         keys: [String] = Bundle.main.object(forInfoDictionaryKey: "FirePayloadKeys") as? [String] ?? [],
         bundle: URL? = Bundle.main.url(forResource: "FirstPayload", withExtension: nil),
         probation: TimeInterval = 30, watchesNetwork: Bool = true) {
        self.data = data
        self.logs = logs
        self.bundle = bundle
        self.probation = probation
        self.watchesNetwork = watchesNetwork
        self.payloadStore = PayloadStore(root: data.appendingPathComponent("payload"), publicKeys: keys)
    }
    private let probation: TimeInterval
    private let watchesNetwork: Bool
    /// Whether this machine has a connection now (NWPathMonitor), nil until known.
    var online: Bool?
    /// One automatic return to an earlier version per bad streak: if that one fails too, the fault is likely the
    /// machine's, and going on would only swap versions forever.
    private var wentBack = false
    /// The version left by a return, rejected only once the version returned to has painted and passed probation.
    /// So when every version fails here, none is rejected.
    private var leftBehind: String?
    /// The last stop was the engine's (a crash, no answer, no paint), not setup's or the launch's own.
    private(set) var lastFailureWasEngine = false
    /// Versions whose setup failure was counted in this launch (one count per launch).
    private var countedSetup = Set<String>()
    private var root: URL { data.appendingPathComponent("payload") }
    let payloadStore: PayloadStore
    private var prepared = false
    private var lastGood: URL { root.appendingPathComponent("last-good") }
    private var previous: URL { root.appendingPathComponent("previous") }
    private var current: URL { root.appendingPathComponent("current") }
    private(set) var version = ""
    private(set) var fallbackReason = ""
    private var process: Process?
    private var restart: DispatchWorkItem?
    private var listener: AccountPort?
    private var monitor: Timer?
    private var progressTimer: Timer?
    private var progressFile: FileHandle?
    private var progressLine = Data()
    /// The splash line, with the share of setup done when the payload says it.
    var progress: (String, Double?) -> Void = { _, _ in }
    private var policy = RestartPolicy()
    /// A line for the splash; `failed` shows its buttons.
    var status: (String, Bool) -> Void = { _, _ in }
    var started: ([String: String]) -> Void = { _ in }
    /// Runs once the payload is chosen, each time it is chosen.
    var onPrepared: () -> Void = { }
    /// Every launch fetches the newest payload under the splash before choosing (PayloadUpdates.prepareNewest); it
    /// reports the download's share for the splash.
    var newest: (@MainActor (URL?, @escaping @MainActor (Double) -> Void) async -> Void)?
    private var fetching = false
    private var triedNewest = false
    /// Setup could not finish (exit 78): it tries again when the connection changes, and on a back-off.
    private var setupFailures = 0
    /// Why the engine's setup stopped, in its own sentence (a full disk, a blocked network); nil when it gave none.
    private var stopReason: String?
    /// The machine's own words for what stopped the launch, for Copy details: the log has only what the engine wrote.
    private var rawError = ""
    private var network: NWPathMonitor?

    private func versionAt(_ link: URL) -> URL? {
        guard let value = try? FileManager.default.destinationOfSymbolicLink(atPath: link.path) else { return nil }
        let dest = URL(fileURLWithPath: value, relativeTo: root.appendingPathComponent("", isDirectory: true))
            .standardizedFileURL.resolvingSymlinksInPath()
        guard dest.deletingLastPathComponent().path == root.resolvingSymlinksInPath().path,
              FileManager.default.fileExists(atPath: dest.path) else { return nil }
        return dest
    }

    private func point(_ link: URL, at dest: URL) throws {
        let tmp = root.appendingPathComponent("." + UUID().uuidString)
        try FileManager.default.createSymbolicLink(atPath: tmp.path, withDestinationPath: dest.lastPathComponent)
        defer { try? FileManager.default.removeItem(at: tmp) }
        if rename(tmp.path, link.path) != 0 { throw POSIXError(.EIO) }
    }

    /// A payload is staged for the next launch.
    var hasStaged: Bool { payloadStore.version(of: "pending") != nil }
    /// There is a version to go back to.
    var canGoBack: Bool { rollback != nil }

    func start() {
        guard !fetching else { return }
        if watchesNetwork { watchNetwork() }
        stop()
        status(LaunchLine.starting, false)
        stopReason = nil
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: logs, withIntermediateDirectories: true)
            try fm.createDirectory(at: root, withIntermediateDirectories: true)
            if listener == nil { listener = try AccountPort.reserve(in: data) }
        } catch {
            stopped(error)
            return
        }
        guard let listener else { return }
        if !prepared {
            if let newest, !triedNewest {
                triedNewest = true
                fetching = true
                Task { @MainActor [weak self] in
                    await newest(self?.bundle) { share in self?.progress(LaunchLine.updating, share) }
                    guard let self else { return }
                    self.fetching = false
                    self.start()
                }
                return
            }
            do {
                try payloadStore.prepareLaunch(bundle: bundle, shell: ShellContract.version)
                prepared = true
                onPrepared()
            } catch { stopped(error); return }
        }
        guard let payload = versionAt(current) else {
            stopped(PayloadError.archive)
            return
        }
        version = payload.lastPathComponent
        do {
            let child = Process()
            child.executableURL = payload.appendingPathComponent("engine/start")
            child.currentDirectoryURL = payload
            var env = ProcessInfo.processInfo.environment
            env.merge(ShellContract.environment(data: data, logs: logs, secret: secret, payload: version, port: listener.number)) { _, new in new }
            // Finder's environment lacks the user's CLI search path.
            env["PATH"] = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin").path + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:" + (env["PATH"] ?? "")
            child.environment = env
            child.standardInput = listener.socket
            let log = logs.appendingPathComponent("engine.log")
            if !fm.fileExists(atPath: log.path) { fm.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600]) }
            let handle = try FileHandle(forWritingTo: log)
            let offset = try handle.seekToEnd()
            let progressFile = try FileHandle(forReadingFrom: log)
            try progressFile.seek(toOffset: offset)
            self.progressFile = progressFile
            child.standardOutput = handle
            child.standardError = handle
            child.terminationHandler = { [weak self] exited in
                DispatchQueue.main.async {
                    guard let self, self.process === exited else { return }
                    if exited.terminationStatus == 78 { while self.readProgress() {}; self.setupStopped(); return }
                    self.failed("Engine exited (\(exited.terminationStatus)).")
                }
            }
            try child.run()
            process = child
            try? handle.close()
            progressTimer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in self?.readProgress() }
            bootstrapFinished = false
            let preparing = fm.fileExists(atPath: payload.appendingPathComponent("engine/fire_engine/__init__.pyc").path)
            probe(child, origin: listener.origin, deadline: Date().addingTimeInterval(preparing ? 3600 : 120), bootstrapping: preparing)
        } catch { failed(error.localizedDescription) }
    }

    /// A staged release that changes only the page becomes current while the engine runs: the engine serves the current
    /// release's page (fire_engine/update_routes.py page_root), so the page's reload applies it. Its probation starts at
    /// the next paint, as for any version.
    func applyPage() -> Bool {
        guard !fetching, let next = payloadStore.version(of: "pending") else { return false }
        do {
            try point(current, at: root.appendingPathComponent(next))
            try FileManager.default.removeItem(at: root.appendingPathComponent("pending"))
        } catch { NSLog("The page update was not applied: %@", error.localizedDescription); return false }
        version = next
        monitor?.invalidate()
        monitor = nil
        return true
    }

    /// The update link's restart: the engine stops, the staged payload becomes current, and the engine starts again
    /// under the splash.
    @discardableResult
    func apply() -> Bool {
        guard hasStaged, !fetching else { return false }
        prepared = false
        policy = RestartPolicy()
        start()
        return true
    }

    private func probe(_ child: Process, origin: URL, deadline: Date, bootstrapping: Bool) {
        var request = URLRequest(url: origin.appendingPathComponent("api/surface"))
        request.setValue("fire_session=" + secret, forHTTPHeaderField: "Cookie")
        request.timeoutInterval = 2
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.connectionProxyDictionary = [:]
        let session = URLSession(configuration: config, delegate: LocalRequests(), delegateQueue: nil)
        session.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                guard let self, self.process === child, child.isRunning else { return }
                if let response = response as? HTTPURLResponse, response.statusCode == 200,
                   let data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let origins = json["origins"] as? [String: String], origins["fire"] == origin.absoluteString {
                    self.readProgress()
                    self.stopProgress()
                    self.setupFailures = 0
                    self.started(origins)
                } else if Date() >= deadline { self.failed("The engine did not become ready.") }
                else { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                    guard self.process === child else { return }
                    let waiting = bootstrapping && !self.bootstrapFinished
                    let nextDeadline = bootstrapping && !waiting ? Date().addingTimeInterval(120) : deadline
                    self.probe(child, origin: origin, deadline: nextDeadline, bootstrapping: waiting)
                } }
            }
        }.resume()
        session.finishTasksAndInvalidate()
    }

    /// What the engine printed since the last look, at most 4 KB of it; false when there was nothing.
    @discardableResult
    private func readProgress() -> Bool {
        guard let data = try? progressFile?.read(upToCount: 4096), !data.isEmpty else { return false }
        progressLine.append(data)
        while let end = progressLine.firstIndex(of: 10) {
            let line = String(decoding: progressLine[..<end], as: UTF8.self)
            progressLine.removeSubrange(...end)
            // Every payload prints this exact line when setup is done; older apps key on it too.
            if line.hasPrefix("progress: Starting Fire on port ") { bootstrapFinished = true }
            if line.hasPrefix("stopped: ") { stopReason = String(line.dropFirst(9).prefix(256)) }
            if line.hasPrefix("progress: "), let plain = LaunchLine.plain(String(line.dropFirst(10).prefix(256))) {
                let (text, share) = LaunchLine.split(plain)
                progress(text, share)
            }
        }
        if progressLine.count > 8192 { progressLine.removeAll() }
        return true
    }
    private func stopProgress() {
        progressTimer?.invalidate()
        progressTimer = nil
        try? progressFile?.close()
        progressFile = nil
        progressLine.removeAll()
    }

    // A listening socket alone does not make a working payload. Remember it only
    // after its Fire door has painted and remained up through the probation period.
    func painted() {
        guard monitor == nil, let child = process else { return }
        self.monitor = Timer.scheduledTimer(withTimeInterval: probation, repeats: false) { [weak self] _ in
            guard let self, self.process === child, let dest = self.versionAt(self.current), dest.lastPathComponent == self.version else { return }
            do {
                if let old = self.versionAt(self.lastGood), old != dest { try self.point(self.previous, at: old) }
                try self.point(self.lastGood, at: dest)
                self.policy = RestartPolicy()
            } catch { NSLog("Could not remember the working payload: %@", error.localizedDescription) }
            // The version returned to works: the one left behind was the fault.
            if let left = self.leftBehind, left != dest.lastPathComponent { try? self.payloadStore.reject(left) }
            self.leftBehind = nil
            self.wentBack = false
            try? self.payloadStore.clearSetupFailures(dest.lastPathComponent)
        }
    }

    private var rollback: URL? {
        let active = versionAt(current)
        return [versionAt(lastGood), versionAt(previous)].compactMap { $0 }.first { $0 != active }
    }

    /// Go back to the last version that worked. `reject`: the version left behind is rejected (automatic updates never
    /// take it again) once the version returned to has worked through probation; if that one fails too, nothing is.
    func usePrevious(reject: Bool = true) {
        stop()
        guard let dest = rollback else { leftBehind = nil; status(LaunchLine.failed, true); return }
        do {
            let left = versionAt(current)?.lastPathComponent ?? version
            try point(current, at: dest)
            leftBehind = reject ? left : nil
            wentBack = true
            NSLog("Returned from %@ to %@.", left, dest.lastPathComponent)
            fallbackReason = ""
            policy = RestartPolicy()
            setupFailures = 0
            start()
        } catch { stopped(error) }
    }

    /// The person's "Use the previous version": it rejects the version left behind only when the engine itself failed
    /// (not a launch error such as a busy port), and only once the previous version has worked.
    func usePreviousByHand() { usePrevious(reject: lastFailureWasEngine) }

    /// The launch met an error before the engine ran: what is wrong and what to do on the splash, its raw words in the log.
    private func stopped(_ error: Error) {
        NSLog("Launch: %@", String(describing: error))
        rawError = String(describing: error)
        lastFailureWasEngine = false
        status(LaunchLine.why(error), true)
    }

    /// What Copy details puts on the clipboard: the sentence on the splash, the machine's own words and the log's last
    /// lines, then this Fire and its system.
    func details(_ line: String) -> String {
        let log = (try? Data(contentsOf: logs.appendingPathComponent("engine.log"), options: .mappedIfSafe)).map { String(decoding: $0.suffix(16000), as: UTF8.self) } ?? ""
        let last = log.split(separator: "\n").suffix(40).joined(separator: "\n")
        let system = ProcessInfo.processInfo.operatingSystemVersion
        #if arch(arm64)
        let chip = "arm64"
        #else
        let chip = "x86_64"
        #endif
        let release = payloadStore.release(of: version).map { "release \($0) (\(version))" } ?? version
        let about = "Fire \(ShellContract.version) with \(version.isEmpty ? "no payload" : release), macOS \(system.majorVersion).\(system.minorVersion).\(system.patchVersion), \(chip)"
        return line + "\n\n" + LaunchLine.clean([rawError, last, about].filter { !$0.isEmpty }.joined(separator: "\n"))
    }

    /// Retries say nothing new on the splash. After three failures with no version to go back to (or after going back
    /// once already), it stops on one plain line with its buttons: no endless swapping, no endless retrying.
    func failed(_ detail: String) {
        stop()
        NSLog("Engine: %@", detail)
        rawError = detail
        lastFailureWasEngine = true
        guard let delay = policy.delay(previousAvailable: rollback != nil && !wentBack) else { usePrevious(); return }
        if policy.failures >= 3 { leftBehind = nil; status(LaunchLine.failed, true); return }
        status(LaunchLine.starting, false)
        let work = DispatchWorkItem { [weak self] in self?.start() }
        restart = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    /// Setup could not finish (exit 78). Offline, the line says so and it tries again by itself, sooner when the
    /// connection returns. Online, it is likely the release's own (a broken lock): each launch where that happens is
    /// counted for the version, and after two it goes back and the version is set aside (rejected once the one returned
    /// to works). Within a launch, after three tries a version that worked before takes over, without blame.
    private func setupStopped() {
        stop()
        lastFailureWasEngine = false
        setupFailures += 1
        rawError = ""  // its own words are in the log
        let failing = version
        // A full disk or a blocked network is this machine's doing, never the release's: not counted against it.
        let reason = stopReason
        stopReason = nil
        if online == true, reason == nil, !countedSetup.contains(failing) {
            countedSetup.insert(failing)
            try? payloadStore.recordSetupFailure(failing)
        }
        let broken = payloadStore.setupFailures(failing) >= 2
        if (setupFailures >= 3 || broken), rollback != nil, !wentBack { usePrevious(reject: broken); return }
        if setupFailures >= 3 && online != false { leftBehind = nil; status(reason ?? LaunchLine.setupFailed, true); return }
        status(online == false ? LaunchLine.offline : reason.map(LaunchLine.meanwhile) ?? LaunchLine.setupRetry, setupFailures >= 3)
        let work = DispatchWorkItem { [weak self] in self?.start() }
        restart = work
        DispatchQueue.main.asyncAfter(deadline: .now() + TimeInterval(min(5 << min(setupFailures - 1, 3), 40)), execute: work)
    }

    /// Knows whether the machine is online, for the setup lines, and starts a waiting setup again when it comes back.
    private func watchNetwork() {
        guard network == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            DispatchQueue.main.async {
                guard let self else { return }
                let was = self.online
                self.online = satisfied
                guard satisfied, was == false, self.process == nil, let work = self.restart else { return }
                work.cancel()
                self.restart = nil
                self.start()
            }
        }
        monitor.start(queue: .global(qos: .utility))
        network = monitor
    }

    func stop() {
        stopProgress()
        restart?.cancel()
        restart = nil
        monitor?.invalidate()
        monitor = nil
        guard let child = process else { return }
        process = nil
        if child.isRunning {
            child.terminate()
            let deadline = Date().addingTimeInterval(4)
            while child.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
            if child.isRunning { kill(child.processIdentifier, SIGKILL) }
            child.waitUntilExit()
        }
    }
}
private final class LocalRequests: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
