import CryptoKit
import Darwin
import Foundation

enum PayloadError: String, LocalizedError {
    case signature = "The update signature could not be verified."
    case manifest = "The release manifest is incomplete or invalid."
    case archive = "The release archive is damaged or incomplete."
    case unavailable = "The update could not be downloaded."
    var errorDescription: String? { rawValue }
}

struct PayloadManifest: Decodable {
    struct Envelope: Decodable { let content, signature: Data }
    let version: String
    let sequence: Int
    let minimumShell: String
    let archives: [URL]
    let archiveSignature: Data
    let sha256: String
    let bytes: Int
    var filename: String { "payload-\(version).tar.gz" }

    func compatible(with shell: String) -> Bool {
        shell.compare(minimumShell, options: .numeric) != .orderedAscending
    }

    static func check(_ data: Data, keys: [Curve25519.Signing.PublicKey]) throws -> Self {
        let envelope = try JSONDecoder().decode(Envelope.self, from: data)
        guard keys.contains(where: { $0.isValidSignature(envelope.signature, for: envelope.content) }) else {
            throw PayloadError.signature
        }
        let manifest = try JSONDecoder().decode(Self.self, from: envelope.content)
        guard PayloadStore.isVersion(manifest.version),
              manifest.minimumShell.range(of: #"^[0-9]+(\.[0-9]+)*$"#, options: .regularExpression) != nil,
              manifest.sha256.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil,
              manifest.archives.count == 2, manifest.sequence > 0, manifest.bytes > 0 else { throw PayloadError.manifest }
        return manifest
    }
}

struct PayloadStore {
    let root: URL
    let keys: [Curve25519.Signing.PublicKey]
    private let fm = FileManager.default

    init(root: URL, publicKeys: [String]) {
        self.root = root
        self.keys = publicKeys.compactMap { encoded in
            guard let bytes = Data(base64Encoded: encoded) else { return nil }
            return try? Curve25519.Signing.PublicKey(rawRepresentation: bytes)
        }
    }

    static func isVersion(_ name: String) -> Bool {
        name.range(of: #"^[0-9a-f]{40,64}$"#, options: .regularExpression) != nil
    }

    func manifest(at folder: URL) throws -> PayloadManifest {
        try PayloadManifest.check(Data(contentsOf: folder.appendingPathComponent("manifest.json")), keys: keys)
    }

    /// The version folder a link (current, pending, last-good, previous) names, if it is one of ours and present.
    func version(of link: String) -> String? {
        guard let name = try? fm.destinationOfSymbolicLink(atPath: root.appendingPathComponent(link).path),
              Self.isVersion(name), fm.fileExists(atPath: root.appendingPathComponent(name).path) else { return nil }
        return name
    }

    /// The release the running payload came out in (0.2.109, the number on the download page), or nil when its build was
    /// given none. The release tooling writes it beside the page (apps/mac/scripts/assemble-payload.sh).
    var release: String? { version(of: "current").flatMap(release(of:)) }
    func release(of name: String) -> String? {
        guard let data = try? Data(contentsOf: root.appendingPathComponent(name).appendingPathComponent("web/release.json")),
              let number = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["release"] as? String,
              number.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+$"#, options: .regularExpression) != nil else { return nil }
        return number
    }

    /// The signed sequence of the version a link names, verified again.
    func sequence(of link: String) -> Int? {
        guard let name = version(of: link), let release = try? manifest(at: root.appendingPathComponent(name)),
              release.version == name else { return nil }
        return release.sequence
    }

    private var rejectedFile: URL { root.appendingPathComponent("rejected") }

    /// Versions this machine returned from after they failed to start. Automatic updates never take them again;
    /// a newer release replaces them.
    var rejected: [String] {
        guard let text = try? String(contentsOf: rejectedFile, encoding: .utf8) else { return [] }
        return text.split(separator: "\n").map(String.init).filter(Self.isVersion)
    }

    func reject(_ version: String) throws {
        guard Self.isVersion(version) else { return }
        let list = (rejected.filter { $0 != version } + [version]).suffix(16)
        let temporary = root.appendingPathComponent(".rejected-" + UUID().uuidString)
        try Data((list.joined(separator: "\n") + "\n").utf8).write(to: temporary)
        guard rename(temporary.path, rejectedFile.path) == 0 else {
            try? fm.removeItem(at: temporary)
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    }

    private var setupFile: URL { root.appendingPathComponent("setup-failures") }

    /// Launches in which a version's setup failed while the machine was online.
    func setupFailures(_ version: String) -> Int {
        guard let text = try? String(contentsOf: setupFile, encoding: .utf8) else { return 0 }
        for line in text.split(separator: "\n") {
            let parts = line.split(separator: " ")
            if parts.count == 2, parts[0] == Substring(version), let count = Int(parts[1]) { return count }
        }
        return 0
    }

    func recordSetupFailure(_ version: String) throws {
        guard Self.isVersion(version) else { return }
        var entries: [(String, Int)] = []
        if let text = try? String(contentsOf: setupFile, encoding: .utf8) {
            for line in text.split(separator: "\n") {
                let parts = line.split(separator: " ")
                if parts.count == 2, Self.isVersion(String(parts[0])), let count = Int(parts[1]), String(parts[0]) != version {
                    entries.append((String(parts[0]), count))
                }
            }
        }
        entries.append((version, setupFailures(version) + 1))
        let text = entries.suffix(16).map { "\($0.0) \($0.1)" }.joined(separator: "\n") + "\n"
        let temporary = root.appendingPathComponent(".setup-failures-" + UUID().uuidString)
        try Data(text.utf8).write(to: temporary)
        guard rename(temporary.path, setupFile.path) == 0 else {
            try? fm.removeItem(at: temporary)
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    }

    /// A version that worked through probation starts clean: an old setup blip no longer counts against it.
    func clearSetupFailures(_ version: String) throws {
        guard let text = try? String(contentsOf: setupFile, encoding: .utf8) else { return }
        let kept = text.split(separator: "\n").filter { $0.split(separator: " ").first.map(String.init) != version }
        guard kept.count != text.split(separator: "\n").count else { return }
        let temporary = root.appendingPathComponent(".setup-failures-" + UUID().uuidString)
        try Data((kept.joined(separator: "\n") + (kept.isEmpty ? "" : "\n")).utf8).write(to: temporary)
        guard rename(temporary.path, setupFile.path) == 0 else {
            try? fm.removeItem(at: temporary)
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    }

    /// A release worth taking: newer than what runs and what is staged, and not one that failed here.
    func wants(_ release: PayloadManifest) -> Bool {
        release.sequence > max(sequence(of: "current") ?? 0, sequence(of: "pending") ?? 0) && !rejected.contains(release.version)
    }

    func point(_ name: String, to version: String) throws {
        let temporary = root.appendingPathComponent("." + UUID().uuidString)
        try fm.createSymbolicLink(atPath: temporary.path, withDestinationPath: version)
        defer { try? fm.removeItem(at: temporary) }
        guard rename(temporary.path, root.appendingPathComponent(name).path) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    }

    // Both the signed bundle and downloaded updates pass through this path.
    func install(_ envelope: Data, archive: URL, shell: String) throws -> PayloadManifest {
        let release = try PayloadManifest.check(envelope, keys: keys)
        guard release.compatible(with: shell) else { throw PayloadError.manifest }
        let bytes = try Data(contentsOf: archive, options: .mappedIfSafe)
        guard bytes.count == release.bytes,
              SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == release.sha256,
              keys.contains(where: { $0.isValidSignature(release.archiveSignature, for: bytes) }) else {
            throw PayloadError.signature
        }
        let dest = root.appendingPathComponent(release.version)
        if fm.fileExists(atPath: dest.path) {
            guard try Data(contentsOf: dest.appendingPathComponent("manifest.json")) == envelope else { throw PayloadError.archive }
            return release
        }
        let tmp = root.appendingPathComponent(".install-" + UUID().uuidString)
        try fm.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tmp) }
        let tar = Process()
        tar.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
        tar.arguments = ["-xzf", archive.path, "--no-same-owner", "-C", tmp.path]
        try tar.run()
        tar.waitUntilExit()
        guard tar.terminationStatus == 0, fm.isExecutableFile(atPath: tmp.appendingPathComponent("engine/start").path),
              fm.isReadableFile(atPath: tmp.appendingPathComponent("web/index.html").path) else { throw PayloadError.archive }
        let entries = fm.enumerator(at: tmp, includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey])
        while let entry = entries?.nextObject() as? URL {
            let values = try entry.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey])
            guard values.isSymbolicLink != true, values.isRegularFile == true || values.isDirectory == true else { throw PayloadError.archive }
        }
        try envelope.write(to: tmp.appendingPathComponent("manifest.json"))
        try fm.moveItem(at: tmp, to: dest)
        return release
    }

    /// The app's own signed payload, if it carries one.
    func bundled(_ bundle: URL?) -> (Data, PayloadManifest)? {
        guard let bundle, let envelope = try? Data(contentsOf: bundle.appendingPathComponent("manifest.json")),
              let release = try? PayloadManifest.check(envelope, keys: keys) else { return nil }
        return (envelope, release)
    }

    func installBundled(_ bundle: URL, shell: String) throws -> PayloadManifest {
        let envelope = try Data(contentsOf: bundle.appendingPathComponent("manifest.json"))
        let release = try PayloadManifest.check(envelope, keys: keys)
        return try install(envelope, archive: bundle.appendingPathComponent(release.filename), shell: shell)
    }

    /// Whether a release changes only the page: every file outside web/ (the signed envelope aside) is the same in both
    /// version folders. Then the running engine serves it (fire_engine/update_routes.py page_root) and a hard reload
    /// applies it; anything else is a restart. Worked out from what the two releases contain, never labelled by hand.
    func onlyPage(from running: String, to next: String) -> Bool {
        func files(_ name: String) -> [String: URL]? {
            let folder = root.appendingPathComponent(name)
            guard let walk = fm.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey]) else { return nil }
            var found: [String: URL] = [:]
            let prefix = folder.standardizedFileURL.path + "/"
            while let entry = walk.nextObject() as? URL {
                guard (try? entry.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else { continue }
                let path = entry.standardizedFileURL.path
                guard path.hasPrefix(prefix) else { return nil }
                let relative = String(path.dropFirst(prefix.count))
                if relative == "manifest.json" || relative.hasPrefix("web/") { continue }
                found[relative] = entry
            }
            return found
        }
        guard Self.isVersion(running), Self.isVersion(next), running != next,
              let before = files(running), let after = files(next), Set(before.keys) == Set(after.keys) else { return false }
        for (relative, file) in before {
            guard let other = after[relative],
                  let a = try? Data(contentsOf: file, options: .mappedIfSafe),
                  let b = try? Data(contentsOf: other, options: .mappedIfSafe), a == b else { return false }
        }
        return true
    }

    func prepareLaunch(bundle: URL?, shell: String) throws {
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let next = root.appendingPathComponent("pending")
        if let name = try? fm.destinationOfSymbolicLink(atPath: next.path) {
            // A staged update switches at launch. One that no longer verifies, needs a newer app or failed here
            // before is dropped, and the current version runs.
            if Self.isVersion(name), !rejected.contains(name), let staged = try? manifest(at: root.appendingPathComponent(name)),
               staged.version == name, staged.compatible(with: shell) {
                guard rename(next.path, root.appendingPathComponent("current").path) == 0 else { throw PayloadError.archive }
            } else {
                NSLog("Dropped the staged payload %@", name)
                try? fm.removeItem(at: next)
            }
        }
        guard let bundle else { return }
        let current = root.appendingPathComponent("current")
        guard fm.fileExists(atPath: current.path) else {
            // First launch with no newer release fetched under the splash: the app's own payload.
            let release = try installBundled(bundle, shell: shell)
            try point("current", to: release.version)
            return
        }
        // A newer app carries a newer payload: it replaces an older current one.
        guard let (_, release) = bundled(bundle), release.sequence > (sequence(of: "current") ?? 0),
              release.compatible(with: shell), !rejected.contains(release.version) else { return }
        do {
            _ = try installBundled(bundle, shell: shell)
            try point("current", to: release.version)
        } catch { NSLog("The app's own payload was not used: %@", error.localizedDescription) }
    }
}

/// One archive download with its share done, for the splash. A stalled connection gives up (no data for 15 s); a slow one
/// is waited out.
private final class ArchiveDownload: NSObject, URLSessionDownloadDelegate {
    private var continuation: CheckedContinuation<URL, Error>?
    private var file: URL?
    private let expected: Int64
    private let share: ((Double) -> Void)?

    private init(expected: Int, share: ((Double) -> Void)?) {
        self.expected = Int64(expected)
        self.share = share
    }

    static func run(_ url: URL, expected: Int, share: ((Double) -> Void)?) async throws -> URL {
        let delegate = ArchiveDownload(expected: expected, share: share)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                delegate.continuation = continuation
                session.downloadTask(with: url).resume()
            }
        } onCancel: { session.invalidateAndCancel() }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData _: Int64,
                    totalBytesWritten written: Int64, totalBytesExpectedToWrite total: Int64) {
        let whole = total > 0 ? total : expected
        if let share, whole > 0 { share(min(1, Double(written) / Double(whole))) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard (downloadTask.response as? HTTPURLResponse)?.statusCode == 200 else { return }
        let kept = FileManager.default.temporaryDirectory.appendingPathComponent("fire-payload-" + UUID().uuidString)
        if (try? FileManager.default.moveItem(at: location, to: kept)) != nil { file = kept }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let waiting = continuation
        continuation = nil
        if let error { waiting?.resume(throwing: error) }
        else if let file { waiting?.resume(returning: file) }
        else { waiting?.resume(throwing: PayloadError.unavailable) }
    }
}

@MainActor final class PayloadUpdates {
    let store: PayloadStore
    let feeds: [URL]
    let shell: String
    let downloadPage: URL
    private var offer: (Data, PayloadManifest)?
    private var staging: Task<Void, Error>?
    var changed: () -> Void = { }
    private let session = URLSession(configuration: .ephemeral)

    init(store: PayloadStore, feeds: [URL], shell: String, downloadPage: URL) {
        self.store = store
        self.feeds = feeds
        self.shell = shell
        self.downloadPage = downloadPage
    }

    var staged: Bool { store.version(of: "pending") != nil }
    private var pageOnly: (String, String, Bool)?
    /// The staged release changes only the page (PayloadStore.onlyPage), worked out once per staged release.
    var stagedPageOnly: Bool {
        guard let next = store.version(of: "pending"), let running = store.version(of: "current") else { return false }
        if let known = pageOnly, known.0 == running, known.1 == next { return known.2 }
        let answer = store.onlyPage(from: running, to: next)
        pageOnly = (running, next, answer)
        return answer
    }
    /// What the page reads. `restart`: a payload is staged; `page`: it changes only the page, so the update link's
    /// click reloads the page instead of restarting. `available`: a newer one is offered, which `needsShell` says only
    /// a newer app can run.
    var status: [String: Any] {
        var state: [String: Any] = ["available": false]
        if staged {
            state["restart"] = true
            if stagedPageOnly { state["page"] = true }
        }
        if let release = offer?.1, store.wants(release) {
            state["available"] = true
            state["needsShell"] = !release.compatible(with: shell)
            state["downloadPage"] = downloadPage.absoluteString
        }
        return state
    }
    var needsShell: Bool { status["needsShell"] as? Bool == true }

    /// The newest signed release on the first feed that answers.
    private func latest(using session: URLSession, timeout: TimeInterval = 8) async -> (Data, PayloadManifest)? {
        for feed in feeds {
            do {
                var request = URLRequest(url: feed, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
                request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
                let (data, response) = try await session.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw PayloadError.unavailable }
                return (data, try PayloadManifest.check(data, keys: store.keys))
            } catch { NSLog("Payload check: %@", error.localizedDescription) }
        }
        return nil
    }

    @discardableResult
    func check() async -> Bool {
        guard let (data, release) = await latest(using: session) else { return false }
        offer = (data, release)  // whether it is one to take is asked where it is read: going back can make it one again
        changed()
        return true
    }

    /// Download, verify and stage the offered release for the next launch. A second caller waits for the first.
    func stage() async throws {
        if let staging { return try await staging.value }
        let task = Task { [weak self] in
            guard let self else { return }
            // The latest release alias can move while an offer waits.
            await self.check()
            guard let (envelope, release) = self.offer, self.store.wants(release) else { return }
            guard release.compatible(with: self.shell) else { throw PayloadError.unavailable }
            try await self.download(envelope, release, link: "pending")
            self.offer = nil
            self.changed()
        }
        staging = task
        defer { staging = nil }
        try await task.value
    }

    private func download(_ envelope: Data, _ release: PayloadManifest, link: String,
                          share: ((Double) -> Void)? = nil) async throws {
        var lastError: Error = PayloadError.unavailable
        for url in release.archives {
            guard url.scheme == "https" || (url.scheme == "http" && url.host == "127.0.0.1") else { continue }
            do {
                let file = try await ArchiveDownload.run(url, expected: release.bytes, share: share)
                defer { try? FileManager.default.removeItem(at: file) }
                let store = store, shell = shell
                try await Task.detached {
                    _ = try store.install(envelope, archive: file, shell: shell)
                    try store.point(link, to: release.version)
                }.value
                return
            } catch { lastError = error }
        }
        throw lastError
    }

    /// Every launch, under the splash (one behaviour): when the feed offers a release newer than
    /// what this machine has (the running one, a staged one, the app's own), it is downloaded, verified and staged, and
    /// the launch starts on it (PayloadStore.prepareLaunch). A slow connection is waited out, its share shown on the
    /// splash; no network, or nothing newer, and the launch goes on with what it has. On a first launch the app's own
    /// payload is kept beside the newest as the version to go back to.
    @discardableResult
    func prepareNewest(bundle: URL?, share: @escaping @MainActor (Double) -> Void) async -> Bool {
        guard let (envelope, release) = await latest(using: session) else { return false }
        let own = store.bundled(bundle)
        guard release.compatible(with: shell), store.wants(release), release.sequence > (own?.1.sequence ?? 0) else { return false }
        let first = !FileManager.default.fileExists(atPath: store.root.appendingPathComponent("current").path)
        do {
            try FileManager.default.createDirectory(at: store.root, withIntermediateDirectories: true)
            try await download(envelope, release, link: "pending", share: { value in Task { @MainActor in share(value) } })
        } catch {
            NSLog("The launch goes on without the newest payload: %@", error.localizedDescription)
            return false
        }
        if first, let bundle, own != nil {
            let store = store, shell = shell
            do {
                try await Task.detached {
                    let fallback = try store.installBundled(bundle, shell: shell)
                    try store.point("previous", to: fallback.version)
                }.value
            } catch { NSLog("The app's own payload is not kept as a fallback: %@", error.localizedDescription) }
        }
        return true
    }
}
