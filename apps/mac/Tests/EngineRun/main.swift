// A real, headless run of the shell's engine host: real processes on a real account socket, a real signed feed on
// 127.0.0.1, no window. Its data and logs live in a temporary folder; the installed app and its folders are not touched.
import Darwin
import Foundation

let fm = FileManager.default
let folder = fm.temporaryDirectory.appendingPathComponent("engine-run-" + UUID().uuidString)
defer { try? fm.removeItem(at: folder) }
let data = folder.appendingPathComponent("data"), logs = folder.appendingPathComponent("logs")
try fm.createDirectory(at: data, withIntermediateDirectories: true)

// A free port inside the account range, saved the way a first launch saves it.
func free(_ port: Int) -> Bool {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    defer { close(fd) }
    var address = sockaddr_in(sin_len: UInt8(MemoryLayout<sockaddr_in>.size), sin_family: sa_family_t(AF_INET),
                              sin_port: in_port_t(UInt16(port).bigEndian), sin_addr: in_addr(s_addr: inet_addr("127.0.0.1")), sin_zero: (0, 0, 0, 0, 0, 0, 0, 0))
    return withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } } == 0
}
guard let port = (18960...18999).reversed().first(where: free) else { fatalError("no free test port") }
try Data("\(port)\n".utf8).write(to: data.appendingPathComponent("port"))

// The fake engine: a payload's progress lines, the exact port line, then /api/surface on the inherited socket.
let serve = """
#!/bin/bash
printf 'progress: Getting Python ready\\n'
printf 'progress: First-time setup… 40%%\\n'
sleep 0.3
printf 'progress: Starting Fire on port %s...\\nprogress: Starting\\xe2\\x80\\xa6\\n' "$FIRE_PORT"
exec /usr/bin/python3 -c '
import json, os, socket
from http.server import BaseHTTPRequestHandler, HTTPServer
listener = socket.fromfd(0, socket.AF_INET, socket.SOCK_STREAM)
port = listener.getsockname()[1]
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        body = json.dumps({"origins": {"fire": "http://127.0.0.1:%d" % port}}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
httpd = HTTPServer(("127.0.0.1", port), Handler, bind_and_activate=False)
httpd.socket = listener
httpd.serve_forever()
'
"""
let crash = "#!/bin/sh\necho 'progress: Starting…'\nexit 1\n"
let offline = "#!/bin/sh\necho 'progress: First-time setup… 10%'\nexit 78\n"

let fixture = try UpdateFixture(folder: folder.appendingPathComponent("fixture"))
let feedDir = fixture.folder.appendingPathComponent("feed")
try fm.createDirectory(at: feedDir, withIntermediateDirectories: true)
let feed = try LocalFeed(serving: feedDir)
defer { feed.stop() }
let own = UpdateFixture.version("a"), newest = UpdateFixture.version("b"), broken = UpdateFixture.version("c"), needsNet = UpdateFixture.version("d")
let bundle = try fixture.bundle(own, sequence: 3, start: serve)
try fixture.publish(newest, sequence: 5, on: feedDir, base: feed.base, start: serve)

func spin(_ what: String, timeout: TimeInterval, until done: () -> Bool) {
    let end = Date().addingTimeInterval(timeout)
    while !done() {
        guard Date() < end else { fatalError("Timed out waiting for \(what)") }
        _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
    }
}

// A one-second probation stands in for the app's 30 s; the network is set by hand (no NWPathMonitor).
let host = EngineHost(data: data, logs: logs, keys: [fixture.key], bundle: bundle, probation: 1, watchesNetwork: false)
let store = host.payloadStore
let updater = MainActor.assumeIsolated {
    PayloadUpdates(store: store, feeds: [feed.base.appendingPathComponent("manifest.json")], shell: ShellContract.version, downloadPage: feed.base)
}
var lines: [(String, Bool)] = []
var shown: [(String, Double?)] = []
var starts: [String] = []
host.status = { line, failed in lines.append((line, failed)) }
host.progress = { line, share in shown.append((line, share)) }
host.started = { _ in starts.append(host.version) }
host.newest = { bundle, share in _ = await updater.prepareNewest(bundle: bundle, share: share) }
func link(_ name: String) -> String? { try? fm.destinationOfSymbolicLink(atPath: store.root.appendingPathComponent(name).path) }

// 1. A first launch fetches the newest payload under the splash and starts on it.
host.start()
spin("the first start", timeout: 30) { starts.count == 1 }
precondition(starts == [newest], "started on \(starts)")
precondition(link("previous") == own, "the app's own payload is kept to go back to")
precondition(shown.contains { $0.0 == LaunchLine.updating && $0.1 == 1 }, "the download's share reached the bar: \(shown)")
precondition(shown.contains { $0.0 == LaunchLine.setup && $0.1 == 0.4 }, "the setup share reached the bar: \(shown)")
precondition(!shown.contains { $0.0.contains("port") || $0.0.contains("Python") || $0.0.contains("Fire") }, "jargon on the splash: \(shown)")
precondition(lines.allSatisfy { !$0.1 }, "no buttons on a good first launch")
print("1. First launch: started on the newest signed payload (\(newest.prefix(6))), the app's own kept as previous; splash said \(Set(shown.map(\.0)).sorted()).")

func stage(_ version: String, sequence: Int, start: String, name: String) throws {
    let bytes = try fixture.archive(name, start: start)
    let file = fixture.folder.appendingPathComponent(name + ".tar.gz")
    try bytes.write(to: file)
    _ = try store.install(try fixture.envelope(version, sequence: sequence, archive: bytes), archive: file, shell: ShellContract.version)
    try store.point("pending", to: version)
}
func probation() {
    host.painted()
    let end = Date().addingTimeInterval(1.6)
    while Date() < end { _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05)) }
}

// 2. Restart now with a staged payload that crashes: quiet retries, then back to a version that worked. The crashing
//    one is rejected once the version returned to has worked through probation.
try stage(broken, sequence: 7, start: crash, name: "crash")
lines.removeAll()
precondition(host.apply())
spin("the return to a working version", timeout: 30) { starts.count == 2 }
precondition(starts.last == own, "returned to \(starts)")
precondition(!store.rejected.contains(broken), "not rejected before the version returned to has worked")
precondition(link("pending") == nil && link("current") == own)
precondition(lines.allSatisfy { !$0.1 }, "retries showed buttons: \(lines)")
probation()
precondition(store.rejected.contains(broken), "rejected once the version returned to worked")
precondition(link("last-good") == own)
print("2. Restart now on a crashing payload: \(lines.count) quiet splash lines (\(Set(lines.map(\.0)).sorted())), back to \(own.prefix(6)); \(broken.prefix(6)) rejected after \(own.prefix(6))'s probation.")

// 3. Offline, a payload whose setup can't finish (exit 78): the offline line, quiet retries, then a version that worked
//    takes over; nothing counted, nothing rejected.
host.online = false
try store.recordSetupFailure(own)  // an old blip of the version it will return to
try stage(needsNet, sequence: 9, start: offline, name: "offline")
lines.removeAll()
precondition(host.apply())
spin("setup's fallback", timeout: 40) { starts.count == 3 }
precondition(starts.last == own, "fell back to \(starts)")
precondition(!store.rejected.contains(needsNet) && store.setupFailures(needsNet) == 0, "offline counts nothing")
precondition(lines.contains { $0.0 == LaunchLine.offline }, "the offline line showed: \(lines)")
probation()
precondition(!store.rejected.contains(needsNet))
precondition(store.setupFailures(own) == 0, "R3: a version that worked through probation starts clean")
print("3. Offline, setup can't finish: \(Set(lines.map(\.0)).sorted()), then \(own.prefix(6)) took over; \(needsNet.prefix(6)) neither counted nor rejected.")

// 3b. An update without the internet it needs: the real engine/start goes on with the last release by itself, and the
//     shell names the release that runs, on the page and behind Copy details.
let lacking = UpdateFixture.version("3")
let engineStart = try String(contentsOf: URL(fileURLWithPath: "../../engine/start"), encoding: .utf8)
try stage(lacking, sequence: 10, start: engineStart, name: "lacking")
func write(_ text: String, _ version: String, _ file: String, executable: Bool = false) throws {
    let url = store.root.appendingPathComponent(version + "/" + file)
    try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: url)
    if executable { try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path) }
}
try write("", lacking, "engine/fire_engine/__init__.pyc")
try write("", lacking, "web/index.html")
try write("#!/bin/bash\nexit 75\n", lacking, "engine/bootstrap", executable: true)  // only the connection was missing
try write("version=3.12.13\n", own, "engine/bootstrap")
try write("", own, "engine/requirements.lock")
let venv = data.appendingPathComponent("rt/.venv")
try fm.createDirectory(at: venv, withIntermediateDirectories: true)
let empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
try Data("3.12.13 \(empty)  requirements.lock\n".utf8).write(to: venv.appendingPathComponent(".fire-bootstrap"))
let runsBefore = starts.count
precondition(host.apply())
precondition(host.version == lacking && host.details("").contains("with \(lacking), macOS"), "the update is tried first")
spin("the last release", timeout: 20) { starts.count == runsBefore + 1 }
precondition(link("current") == own && starts.last == own, "engine/start went back to \(starts)")
precondition(host.details("").contains("with \(own), macOS"), "Copy details names the release that runs")
probation()
precondition(link("last-good") == own && !store.rejected.contains(lacking), "it counts as working, and the update is offered again")
print("3b. engine/start went back by itself: the shell names \(own.prefix(6)), not \(lacking.prefix(6)).")

// 4. Online, setup fails (a broken lock): the line says what's true; one launch counts once and blames nothing...
host.online = true
let lockA = UpdateFixture.version("e"), lockB = UpdateFixture.version("f")
try stage(lockA, sequence: 11, start: offline, name: "lock-a")
lines.removeAll()
precondition(host.apply())
spin("the first launch's fallback", timeout: 40) { starts.count == 5 }
precondition(starts.last == own && store.setupFailures(lockA) == 1 && !store.rejected.contains(lockA))
precondition(lines.contains { $0.0 == LaunchLine.setupRetry } && !lines.contains { $0.0 == LaunchLine.offline }, "true words: \(lines)")
probation()
precondition(!store.rejected.contains(lockA))
// ...and at the second launch where it fails online, it goes back at once and the release is set aside.
try store.recordSetupFailure(lockB)  // an earlier launch already failed online with this release
try stage(lockB, sequence: 13, start: offline, name: "lock-b")
lines.removeAll()
let secondLaunch = Date()
precondition(host.apply())
spin("the second launch's fallback", timeout: 20) { starts.count == 6 }
precondition(starts.last == own && Date().timeIntervalSince(secondLaunch) < 8, "went back at once")
probation()
precondition(store.rejected.contains(lockB), "a release whose setup failed online at two launches is set aside")
print("4. Online, setup fails: \(Set(lines.map(\.0)).sorted()); counted once per launch, set aside at the second (\(lockB.prefix(6))).")

// 4b. Online, setup stops for a reason of this machine's (a full disk): the line says it, and the release isn't blamed.
let noRoom = UpdateFixture.version("2")
let full = "#!/bin/sh\ni=0; while [ $i -lt 400 ]; do echo 'a long line of the helper, well past one read of the log'; i=$((i+1)); done\necho 'stopped: \(LaunchLine.noRoom)'\nexit 78\n"
try stage(noRoom, sequence: 14, start: full, name: "no-room")
lines.removeAll()
let beforeFull = starts.count
precondition(host.apply())
spin("the full disk's fallback", timeout: 40) { starts.count == beforeFull + 1 }
precondition(lines.contains { $0.0 == LaunchLine.meanwhile(LaunchLine.noRoom) } && !lines.contains { $0.0 == LaunchLine.setupRetry }, "the reason showed: \(lines)")
precondition(host.details(LaunchLine.noRoom).hasPrefix(LaunchLine.noRoom + "\n\na long line of the helper") && !host.details("").contains(NSHomeDirectory()), "Copy details carries the log's end")
// The release's number stands beside the commit; a build without one names the commit alone.
let runs = host.version, web = store.root.appendingPathComponent(runs + "/web")
precondition(host.details("").contains("Fire \(ShellContract.version) with \(runs), macOS"), "Copy details without a release number")
try FileManager.default.createDirectory(at: web, withIntermediateDirectories: true)
try Data(#"{"release":"0.2.109"}"#.utf8).write(to: web.appendingPathComponent("release.json"))
precondition(host.details("").contains("Fire \(ShellContract.version) with release 0.2.109 (\(runs)), macOS"), "Copy details names the release")
try FileManager.default.removeItem(at: web.appendingPathComponent("release.json"))
precondition(store.setupFailures(noRoom) == 0 && !store.rejected.contains(noRoom), "a full disk counts nothing against the release")
probation()
print("4b. Setup on a full disk: \(Set(lines.map(\.0)).sorted()); the release neither counted nor set aside.")

// 5. Every version fails on this machine (a fault that isn't the payload's): one return to an earlier version, then it
//    stops on one plain line with its buttons. No endless swapping, no retries behind the buttons, nothing rejected.
let crashing = UpdateFixture.version("1")
for version in [own, newest] {  // every version on this machine fails now
    try Data(crash.utf8).write(to: store.root.appendingPathComponent(version + "/engine/start"))
}
try store.point("previous", to: newest)  // two versions to go back to: without the guard it would swap between them
try stage(crashing, sequence: 15, start: crash, name: "crash-2")
lines.removeAll()
let before = starts.count
precondition(host.apply())
spin("the stable failure", timeout: 30) { lines.last?.1 == true }
let settled = lines.count
let end = Date().addingTimeInterval(4)
while Date() < end { _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05)) }
precondition(lines.count == settled, "it kept retrying behind the buttons: \(lines.suffix(3))")
precondition(lines.last?.0 == LaunchLine.failed && starts.count == before)
precondition(link("current") == own, "it went back once and stayed")
precondition(![crashing, own, newest].contains(where: store.rejected.contains), "everything failing rejects nothing")
precondition(host.canGoBack, "the way out is offered")
print("5. Every version fails: back once, then '\(LaunchLine.failed)' with its buttons; nothing rejected.")

// 5b. R4: a launch error (here no current payload) is not the engine's, so the button wouldn't blame anything.
precondition(host.lastFailureWasEngine)
try fm.removeItem(at: store.root.appendingPathComponent("current"))
host.start()
precondition(!host.lastFailureWasEngine && lines.last?.1 == true, "the launch error shows its buttons and blames nothing")
precondition(lines.last?.0 == LaunchLine.damaged, "in plain words: \(lines.suffix(1))")
try store.point("current", to: own)
// 5c. The machine's fault clears and Try again works: the version left behind in the streak is not rejected.
try Data(serve.utf8).write(to: store.root.appendingPathComponent(own + "/engine/start"))
let tried = starts.count
host.start()
spin("Try again", timeout: 20) { starts.count == tried + 1 }
probation()
precondition(!store.rejected.contains(crashing), "R2: no blame left pending from a streak the machine caused")
print("5b-c. A launch error blames nothing; after the machine's fault clears, Try again works and nothing is rejected.")

// 6. Nothing staged: Restart now does nothing.
precondition(!host.apply())
host.stop()
print("Engine host run passed: first launch, Restart now, quiet retries, one return per streak, provisional rejection, setup failures bounded.")
