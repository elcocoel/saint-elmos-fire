// Runs the released Mac payload code (apps/mac/Sources/Payloads.swift at the release commit) against a signed
// "active" release and a signed "new" release. Exits non-zero on any failed check.
// usage: verify-mac <activeFolder> <newFolder> <shell> <repo> <keys,comma,separated> <work> <feedURL>
import CryptoKit
import Foundation

func fail(_ message: String) -> Never { FileHandle.standardError.write(Data(("FAIL: " + message + "\n").utf8)); exit(1) }
func check(_ ok: Bool, _ message: String) { if !ok { fail(message) } }

let a = CommandLine.arguments
guard a.count == 8 else { fail("bad arguments") }
let active = URL(fileURLWithPath: a[1]), next = URL(fileURLWithPath: a[2]), shell = a[3], repo = a[4]
let keys = a[5].split(separator: ",").map(String.init), work = URL(fileURLWithPath: a[6]), feed = URL(string: a[7])!
let store = PayloadStore(root: work.appendingPathComponent("versions"), publicKeys: keys)
check(store.keys.count == keys.count, "payload keys did not parse")

// 1. Install the signed active release the way a first launch does, then confirm it is current.
let activeEnvelope = try Data(contentsOf: active.appendingPathComponent("manifest.json"))
let activeRelease = try PayloadManifest.check(activeEnvelope, keys: store.keys)
try store.prepareLaunch(bundle: active, shell: shell)
check(try FileManager.default.destinationOfSymbolicLink(atPath: store.root.appendingPathComponent("current").path) == activeRelease.version,
      "active release is not current")

// 2. Discovery over loopback with the production check().
let envelope = try Data(contentsOf: next.appendingPathComponent("manifest.json"))
let release = try PayloadManifest.check(envelope, keys: store.keys)
let updates = PayloadUpdates(store: store, feeds: [feed], shell: shell, downloadPage: URL(string: "https://github.com/\(repo)/releases/latest")!)
await updates.check()
let status = updates.status
check(status["available"] as? Bool == true, "update was not offered")
check(status["needsShell"] as? Bool == false, "shell reported incompatible")
check(release.sequence > activeRelease.sequence, "sequence did not advance")
check(release.compatible(with: shell), "minimum shell \(release.minimumShell) rejects shell \(shell)")
let name = release.filename
check(release.archives.map(\.absoluteString) == Array(repeating: "https://github.com/\(repo)/releases/latest/download/\(name)", count: 2),
      "archive URLs are not GitHub's latest link twice: \(release.archives)")

// 3. Stage the archive through the production install path (the download itself is a network step).
let archive = next.appendingPathComponent(name)
_ = try store.install(envelope, archive: archive, shell: shell)
try store.point("pending", to: release.version)
check(try FileManager.default.destinationOfSymbolicLink(atPath: store.root.appendingPathComponent("current").path) == activeRelease.version,
      "active changed before restart")
check(updates.status["restart"] as? Bool == true, "restart was not offered")

// 4. Simulated restart, then tamper checks.
try store.prepareLaunch(bundle: nil, shell: shell)
check(try FileManager.default.destinationOfSymbolicLink(atPath: store.root.appendingPathComponent("current").path) == release.version,
      "restart did not activate the new release")
for engine in ["engine/start", "web/index.html", "engine/connections/acp/agents.json"] {
    check(FileManager.default.fileExists(atPath: store.root.appendingPathComponent(release.version + "/" + engine).path), "\(engine) missing after install")
}
let damaged = work.appendingPathComponent("damaged.tar.gz")
try (Data(contentsOf: archive) + Data([0])).write(to: damaged)
do { _ = try store.install(envelope, archive: damaged, shell: shell); fail("damaged archive accepted") } catch PayloadError.signature { }
print("Mac \(shell) discovered \(release.sequence) over loopback from signed \(activeRelease.sequence); accepted minimum shell \(release.minimumShell), GitHub's archive URL twice, signed manifest, archive length, digest and signature. Active stayed \(activeRelease.sequence) until simulated restart and switched to \(release.version). Damaged archive rejected.")
