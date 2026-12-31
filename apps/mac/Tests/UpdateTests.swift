import CryptoKit
import Foundation

/// Signed payloads and a local feed for the update tests: real archives, real signatures, a real HTTP server.
struct UpdateFixture {
    let folder: URL
    let signer = Curve25519.Signing.PrivateKey()
    var key: String { signer.publicKey.rawRepresentation.base64EncodedString() }
    private let fm = FileManager.default

    init(folder: URL) throws {
        self.folder = folder
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    static func version(_ letter: Character) -> String { String(repeating: letter, count: 40) }

    /// A payload tree whose engine/start is `start`, as a gzipped tar.
    func archive(_ name: String, start: String) throws -> Data {
        let tree = folder.appendingPathComponent("trees/" + name)
        try fm.createDirectory(at: tree.appendingPathComponent("engine"), withIntermediateDirectories: true)
        try fm.createDirectory(at: tree.appendingPathComponent("web"), withIntermediateDirectories: true)
        let script = tree.appendingPathComponent("engine/start")
        try Data(start.utf8).write(to: script)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
        try Data("<p>\(name)</p>".utf8).write(to: tree.appendingPathComponent("web/index.html"))
        let file = folder.appendingPathComponent("trees/" + name + ".tar.gz")
        let tar = Process()
        tar.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
        tar.arguments = ["-czf", file.path, "-C", tree.path, "."]
        try tar.run()
        tar.waitUntilExit()
        precondition(tar.terminationStatus == 0)
        return try Data(contentsOf: file)
    }

    func envelope(_ version: String, sequence: Int, archive: Data, minimumShell: String = "0.1",
                  archives: [String] = ["https://example.com/a", "https://example.com/b"]) throws -> Data {
        let release: [String: Any] = [
            "version": version, "sequence": sequence, "minimumShell": minimumShell, "bytes": archive.count,
            "archives": archives, "sha256": SHA256.hash(data: archive).map { String(format: "%02x", $0) }.joined(),
            "archiveSignature": try signer.signature(for: archive).base64EncodedString()
        ]
        let content = try JSONSerialization.data(withJSONObject: release)
        return try JSONSerialization.data(withJSONObject: [
            "content": content.base64EncodedString(), "signature": signer.signature(for: content).base64EncodedString()
        ])
    }

    /// The app's own payload folder (Contents/Resources/FirstPayload).
    func bundle(_ version: String, sequence: Int, start: String = "#!/bin/sh\nexit 0\n", minimumShell: String = "0.1") throws -> URL {
        let dir = folder.appendingPathComponent("bundles/\(sequence)-" + version.prefix(4))
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let bytes = try archive("bundle-\(sequence)", start: start)
        try bytes.write(to: dir.appendingPathComponent("payload-\(version).tar.gz"))
        try envelope(version, sequence: sequence, archive: bytes, minimumShell: minimumShell).write(to: dir.appendingPathComponent("manifest.json"))
        return dir
    }

    /// Publish a release on a feed folder: its archive beside its manifest, the way the release scripts lay it out.
    func publish(_ version: String, sequence: Int, on feed: URL, base: URL, start: String = "#!/bin/sh\nexit 0\n",
                 minimumShell: String = "0.1", manifest: String = "manifest.json") throws {
        try fm.createDirectory(at: feed, withIntermediateDirectories: true)
        let bytes = try archive("feed-\(sequence)", start: start)
        let name = "payload-\(version).tar.gz"
        try bytes.write(to: feed.appendingPathComponent(name))
        try envelope(version, sequence: sequence, archive: bytes, minimumShell: minimumShell,
                     archives: [base.appendingPathComponent(name).absoluteString, base.appendingPathComponent("missing.tar.gz").absoluteString])
            .write(to: feed.appendingPathComponent(manifest), options: .atomic)
    }
}

/// A local static server. Paths containing "slow" answer after `delay` seconds.
final class LocalFeed {
    let process = Process()
    let base: URL
    init(serving folder: URL, delay: Double = 5) throws {
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.arguments = ["-c", """
            import http.server, os, sys, time
            os.chdir(sys.argv[1])
            class Handler(http.server.SimpleHTTPRequestHandler):
                def log_message(self, *args): pass
                def do_GET(self):
                    if 'slow' in self.path: time.sleep(float(sys.argv[2]))
                    return super().do_GET()
            server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
            print(server.server_port, flush=True)
            server.serve_forever()
            """, folder.path, String(delay)]
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        var port = Data()
        while let byte = try output.fileHandleForReading.read(upToCount: 1), !byte.isEmpty, byte != Data([10]) { port.append(byte) }
        base = URL(string: "http://127.0.0.1:" + String(decoding: port, as: UTF8.self) + "/")!
    }
    func stop() { process.terminate(); process.waitUntilExit() }
}

private func link(_ store: PayloadStore, _ name: String) -> String? {
    try? FileManager.default.destinationOfSymbolicLink(atPath: store.root.appendingPathComponent(name).path)
}

/// Which payload a launch runs: a newer app's own payload, a staged update that no longer qualifies, rejected versions.
func testLaunchChoices(in folder: URL) throws {
    let fixture = try UpdateFixture(folder: folder.appendingPathComponent("choices"))
    let store = PayloadStore(root: fixture.folder.appendingPathComponent("payload"), publicKeys: [fixture.key])
    let a = UpdateFixture.version("a"), b = UpdateFixture.version("b"), c = UpdateFixture.version("c")
    let d = UpdateFixture.version("d"), e = UpdateFixture.version("e"), f = UpdateFixture.version("f")
    let bundleA = try fixture.bundle(a, sequence: 3), bundleB = try fixture.bundle(b, sequence: 4), bundleC = try fixture.bundle(c, sequence: 5)
    try store.prepareLaunch(bundle: bundleA, shell: "0.1.1")
    precondition(link(store, "current") == a)
    // A newer app's own payload now replaces an older current one.
    try store.prepareLaunch(bundle: bundleB, shell: "0.1.1")
    precondition(link(store, "current") == b)
    try store.prepareLaunch(bundle: bundleA, shell: "0.1.1")
    precondition(link(store, "current") == b, "an older app payload must not replace a newer current one")
    try store.reject(c)
    try store.prepareLaunch(bundle: bundleC, shell: "0.1.1")
    precondition(link(store, "current") == b, "a rejected app payload must not be taken")

    // A staged payload that needs a newer app is dropped at launch instead of stopping the app.
    let needsNewer = try fixture.archive("needs-newer", start: "#!/bin/sh\nexit 0\n")
    let archiveFile = fixture.folder.appendingPathComponent("needs-newer.tar.gz")
    try needsNewer.write(to: archiveFile)
    _ = try store.install(try fixture.envelope(d, sequence: 6, archive: needsNewer, minimumShell: "9.0"), archive: archiveFile, shell: "9.0")
    try store.point("pending", to: d)
    try store.prepareLaunch(bundle: bundleB, shell: "0.1.1")
    precondition(link(store, "current") == b && link(store, "pending") == nil)

    // A staged payload that failed here before is dropped too.
    let failedOnce = try fixture.archive("failed-once", start: "#!/bin/sh\nexit 1\n")
    try failedOnce.write(to: archiveFile)
    _ = try store.install(try fixture.envelope(e, sequence: 7, archive: failedOnce), archive: archiveFile, shell: "0.1.1")
    try store.point("pending", to: e)
    try store.reject(e)
    try store.prepareLaunch(bundle: nil, shell: "0.1.1")
    precondition(link(store, "current") == b && link(store, "pending") == nil)

    // A good staged payload switches, and an older app payload doesn't undo it.
    let good = try fixture.archive("good", start: "#!/bin/sh\nexit 0\n")
    try good.write(to: archiveFile)
    let goodRelease = try store.install(try fixture.envelope(f, sequence: 8, archive: good), archive: archiveFile, shell: "0.1.1")
    try store.point("pending", to: f)
    precondition(!store.wants(goodRelease), "a staged release is not offered again")
    try store.prepareLaunch(bundle: bundleB, shell: "0.1.1")
    precondition(link(store, "current") == f && link(store, "pending") == nil)
    precondition(store.rejected == [c, e])
    // Offers: only newer than current and pending, never a rejected one.
    let newer = try PayloadManifest.check(try fixture.envelope(UpdateFixture.version("1"), sequence: 9, archive: good), keys: store.keys)
    precondition(store.wants(newer))
    let rejectedNewer = try PayloadManifest.check(try fixture.envelope(e, sequence: 9, archive: good), keys: store.keys)
    precondition(!store.wants(rejectedNewer))
    // Setup failures counted per version across launches, kept apart for each version.
    precondition(store.setupFailures(f) == 0)
    try store.recordSetupFailure(f)
    try store.recordSetupFailure(f)
    try store.recordSetupFailure(b)
    precondition(store.setupFailures(f) == 2 && store.setupFailures(b) == 1 && store.setupFailures(c) == 0)
    try store.clearSetupFailures(f)  // R3: f worked through probation
    precondition(store.setupFailures(f) == 0 && store.setupFailures(b) == 1)
    print("Newer app payload used, older one ignored, rejected versions skipped, bad staged payloads dropped without stopping the app, setup failures counted per version.")
}

/// Every launch starts on the newest signed payload, fetched under the splash with its share shown; a first launch keeps
/// the app's own one to go back to. And which staged release changes only the page.
@MainActor func testNewest(in folder: URL) async throws {
    let fixture = try UpdateFixture(folder: folder.appendingPathComponent("newest"))
    let feedDir = fixture.folder.appendingPathComponent("feed")
    try FileManager.default.createDirectory(at: feedDir, withIntermediateDirectories: true)
    let server = try LocalFeed(serving: feedDir, delay: 3)
    defer { server.stop() }
    let own = UpdateFixture.version("a"), newest = UpdateFixture.version("b"), later = UpdateFixture.version("c")
    let bundle = try fixture.bundle(own, sequence: 3)
    try fixture.publish(newest, sequence: 9, on: feedDir, base: server.base)
    func fresh(_ name: String, feeds: [URL], shell: String = "0.1.1") -> (PayloadStore, PayloadUpdates) {
        let store = PayloadStore(root: fixture.folder.appendingPathComponent(name), publicKeys: [fixture.key])
        return (store, PayloadUpdates(store: store, feeds: feeds, shell: shell, downloadPage: server.base))
    }
    let feed = server.base.appendingPathComponent("manifest.json")
    var shares: [Double] = []
    let count: @MainActor (Double) -> Void = { share in shares.append(share) }
    func settle() async { try? await Task.sleep(nanoseconds: 200_000_000) }

    var (store, updater) = fresh("newest", feeds: [feed])
    let fetched = await updater.prepareNewest(bundle: bundle, share: count)
    precondition(fetched)
    try store.prepareLaunch(bundle: bundle, shell: "0.1.1")
    precondition(link(store, "current") == newest && link(store, "previous") == own && link(store, "pending") == nil)
    await settle()
    precondition(shares.last == 1, "the download's share reached the splash: \(shares)")
    let nothingNewer = await updater.prepareNewest(bundle: bundle, share: count)
    precondition(!nothingNewer, "nothing newer: the launch goes on with what it has")
    try fixture.publish(later, sequence: 10, on: feedDir, base: server.base)
    let again = await updater.prepareNewest(bundle: bundle, share: count)
    precondition(again, "every launch fetches a newer release, not only the first")
    try store.prepareLaunch(bundle: bundle, shell: "0.1.1")
    precondition(link(store, "current") == later)
    try fixture.publish(newest, sequence: 9, on: feedDir, base: server.base)

    (store, updater) = fresh("unreachable", feeds: [URL(string: "http://127.0.0.1:9/manifest.json")!])
    let unreachable = await updater.prepareNewest(bundle: bundle, share: count)
    precondition(!unreachable)
    try store.prepareLaunch(bundle: bundle, shell: "0.1.1")
    precondition(link(store, "current") == own)

    let slowDir = feedDir.appendingPathComponent("slow")
    try fixture.publish(newest, sequence: 9, on: slowDir, base: server.base.appendingPathComponent("slow/"))
    (store, updater) = fresh("slow", feeds: [server.base.appendingPathComponent("slow/manifest.json")])
    let slow = await updater.prepareNewest(bundle: bundle, share: count)
    precondition(slow, "a slow connection is waited out")
    try store.prepareLaunch(bundle: bundle, shell: "0.1.1")
    precondition(link(store, "current") == newest)

    (store, updater) = fresh("needs-newer-app", feeds: [feed], shell: "0.0.9")
    try fixture.publish(newest, sequence: 9, on: feedDir, base: server.base, minimumShell: "0.1")
    let needsApp = await updater.prepareNewest(bundle: bundle, share: count)
    precondition(!needsApp)

    let olderDir = feedDir.appendingPathComponent("older")
    try fixture.publish(UpdateFixture.version("d"), sequence: 2, on: olderDir, base: server.base.appendingPathComponent("older/"))
    (store, updater) = fresh("older", feeds: [server.base.appendingPathComponent("older/manifest.json")])
    let older = await updater.prepareNewest(bundle: bundle, share: count)
    precondition(!older)
    try store.prepareLaunch(bundle: bundle, shell: "0.1.1")
    precondition(link(store, "current") == own)

    // The app looks while the newest release still runs; that one goes back for want of a package (engine/start): the
    // page hears that an update is there.
    (store, updater) = fresh("went-back", feeds: [feed])
    try store.prepareLaunch(bundle: bundle, shell: "0.1.1")
    let took = await updater.prepareNewest(bundle: bundle, share: count)
    try store.prepareLaunch(bundle: bundle, shell: "0.1.1")
    await updater.check()
    precondition(took && link(store, "current") == newest && updater.status["available"] as? Bool == false)
    try store.point("current", to: own)
    precondition(updater.status["available"] as? Bool == true)

    // Two callers of stage() share one download. The staged release has the same engine as the running one and
    // another page: only the page changes, so the update link's click reloads instead of restarting.
    (store, updater) = fresh("twice", feeds: [feed])
    try store.prepareLaunch(bundle: bundle, shell: "0.1.1")
    await updater.check()
    precondition(updater.status["available"] as? Bool == true)
    let shared = updater
    async let first: Void = shared.stage()
    async let second: Void = shared.stage()
    _ = try await (first, second)
    precondition(link(store, "pending") == newest && updater.status["restart"] as? Bool == true)
    precondition(updater.status["available"] as? Bool == false)
    precondition(updater.status["page"] as? Bool == true, "same engine, new page: a reload")
    let engineChange = UpdateFixture.version("e")
    let bytes = try fixture.archive("engine-change", start: "#!/bin/sh\nexit 3\n")
    let file = fixture.folder.appendingPathComponent("engine-change.tar.gz")
    try bytes.write(to: file)
    _ = try store.install(try fixture.envelope(engineChange, sequence: 11, archive: bytes), archive: file, shell: "0.1.1")
    precondition(!store.onlyPage(from: own, to: engineChange), "another engine: a restart")
    // The release number is the page's: it is read from the payload that runs, and never makes an update a restart.
    precondition(store.release == nil, "a build without a number")
    let number = store.root.appendingPathComponent(own + "/web/release.json")
    try Data(#"{"release":"0.2.109"}"#.utf8).write(to: number)
    precondition(store.release == "0.2.109" && store.onlyPage(from: own, to: newest))
    try Data(#"{"release":"soon"}"#.utf8).write(to: number)
    precondition(store.release == nil)
    print("Every launch: the newest payload under the splash with its share shown, the app's own kept on a first launch; unreachable, too-new and older feeds go on with what is here, a slow one is waited out; one shared download; a page-only release is told apart.")
}

func testLaunchLines() {
    precondition(LaunchLine.plain("Starting Fire on port 18848...") == nil)
    precondition(LaunchLine.plain("Getting Python ready") == LaunchLine.setup)
    precondition(LaunchLine.plain("Getting the voice engine ready") == LaunchLine.setup)
    precondition(LaunchLine.plain("Starting…") == "Starting…")
    let (text, share) = LaunchLine.split("First-time setup… 42%")
    precondition(text == LaunchLine.setup && share == 0.42)
    precondition(LaunchLine.split("First-time setup… 100%").1 == 1)
    precondition(LaunchLine.split("Starting…").1 == nil && LaunchLine.split("Up 420%").1 == nil)
    for line in [LaunchLine.starting, LaunchLine.setup, LaunchLine.updating, LaunchLine.offline, LaunchLine.setupRetry] {
        precondition(!line.contains("Fire") && !line.contains("Python") && !line.contains("port"))
    }
    precondition(LaunchLine.meanwhile(LaunchLine.noRoom) == "Disk full. Trying again…")
    let raw = "error at /Us" + "ers/someone/Library/x and /private/me/y, https://u:" + "p@pypi.org/six?sig=abc token=abcdef"
    precondition(LaunchLine.clean(raw, home: "/private/me") == "error at ~/Library/x and ~/y, https://pypi.org/six token=(removed)", LaunchLine.clean(raw, home: "/private/me"))
    // A launch that stops says why, never the system's own words.
    let full = NSError(domain: NSCocoaErrorDomain, code: CocoaError.fileWriteOutOfSpace.rawValue)
    precondition(LaunchLine.why(full) == LaunchLine.noRoom && LaunchLine.why(POSIXError(.ENOSPC)) == LaunchLine.noRoom)
    precondition(LaunchLine.why(NSError(domain: NSCocoaErrorDomain, code: 512, userInfo: [NSUnderlyingErrorKey: full])) == LaunchLine.noRoom)
    precondition(LaunchLine.why(POSIXError(.EROFS)) == LaunchLine.cantWrite && LaunchLine.why(CocoaError(.fileWriteNoPermission)) == LaunchLine.cantWrite)
    precondition(LaunchLine.why(PayloadError.archive) == LaunchLine.damaged && LaunchLine.why(POSIXError(.EIO)) == LaunchLine.failed)
    print("Splash lines: one plain line, the old port line hidden, old jargon mapped, a trailing share drives the bar.")
}

func testAppUpdateRecord() {
    let name = "fire-app-update-test-\(UUID().uuidString)", store = UserDefaults(suiteName: name)!
    defer { store.removePersistentDomain(forName: name) }
    precondition(!AppUpdateRecord.failed(as: "0.2.11", store), "nothing was pressed")
    AppUpdateRecord.pressed(in: "0.2.11", store)
    precondition(!AppUpdateRecord.failed(as: "0.2.12", store), "the new app opened")
    AppUpdateRecord.pressed(in: "0.2.11", store)
    precondition(AppUpdateRecord.failed(as: "0.2.11", store), "the old app opened")
    precondition(!AppUpdateRecord.failed(as: "0.2.11", store), "told once")
    print("An app update that didn't go through is told once, by the old app that opens after it.")
}
