import CryptoKit
import Foundation

func testPayloads(in folder: URL) throws {
    let fm = FileManager.default
    let main = Curve25519.Signing.PrivateKey(), backup = Curve25519.Signing.PrivateKey()
    let store = PayloadStore(root: folder.appendingPathComponent("versions"),
                             publicKeys: [main, backup].map { $0.publicKey.rawRepresentation.base64EncodedString() })
    let version = String(repeating: "a", count: 40)
    let source = folder.appendingPathComponent("source")
    let seed = folder.appendingPathComponent("seed")
    for dir in [source.appendingPathComponent("engine"), source.appendingPathComponent("web"), seed] {
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    let start = source.appendingPathComponent("engine/start")
    try Data("#!/bin/sh\nexit 0\n".utf8).write(to: start)
    try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: start.path)
    try Data("Fire".utf8).write(to: source.appendingPathComponent("web/index.html"))
    let archive = seed.appendingPathComponent("payload-\(version).tar.gz")
    let tar = Process()
    tar.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
    tar.arguments = ["-czf", archive.path, "-C", source.path, "."]
    try tar.run()
    tar.waitUntilExit()
    precondition(tar.terminationStatus == 0)
    let bytes = try Data(contentsOf: archive)
    let signed: [String: Any] = [
        "version": version, "sequence": 3, "minimumShell": "0.10", "bytes": bytes.count,
        "archives": ["https://example.com/primary", "https://example.com/mirror"],
        "sha256": SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined(),
        "archiveSignature": try backup.signature(for: bytes).base64EncodedString()
    ]
    let metadata = try JSONSerialization.data(withJSONObject: signed)
    func envelope(_ content: Data, signer: Curve25519.Signing.PrivateKey) throws -> Data {
        try JSONSerialization.data(withJSONObject: ["content":content.base64EncodedString(),
                                                    "signature":signer.signature(for: metadata).base64EncodedString()])
    }
    let good = try envelope(metadata, signer: main)
    let manifest = try PayloadManifest.check(good, keys: store.keys)
    precondition(manifest.compatible(with: "0.10") && manifest.compatible(with: "1.0") && !manifest.compatible(with: "0.9"))
    for invalid in [try envelope(metadata + Data([32]), signer: main), try envelope(metadata, signer: .init()), Data()] {
        precondition((try? PayloadManifest.check(invalid, keys: store.keys)) == nil)
    }
    try good.write(to: seed.appendingPathComponent("manifest.json"))
    do { try store.prepareLaunch(bundle: seed, shell: "0.9"); preconditionFailure("old shell accepted") }
    catch PayloadError.manifest { }
    try store.prepareLaunch(bundle: seed, shell: "0.10")
    let current = store.root.appendingPathComponent("current")
    let installed = try Data(contentsOf: current.appendingPathComponent("web/index.html"))
    precondition(installed == Data("Fire".utf8))
    let target = try fm.destinationOfSymbolicLink(atPath: current.path)
    precondition(target == version)
    try store.prepareLaunch(bundle: nil, shell: "0.10")
    try (bytes + Data([0])).write(to: archive)
    do { _ = try store.install(good, archive: archive, shell: "0.10"); preconditionFailure("damaged archive accepted") }
    catch PayloadError.signature { }
    try bytes.write(to: archive)
    print("Signed first-launch copy, repeat launch, two trusted keys, tamper rejection and minimum shell passed.")
}

@MainActor func testStaleOfferRefresh(in folder: URL) async throws {
    let fixtures = folder.appendingPathComponent("stale-offer")
    let fm = FileManager.default
    try fm.createDirectory(at: fixtures, withIntermediateDirectories: true)
    let server = Process()
    let output = Pipe()
    server.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
    server.arguments = ["-c", """
        from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
        import os, sys
        os.chdir(sys.argv[1])
        server = ThreadingHTTPServer(("127.0.0.1", 0), SimpleHTTPRequestHandler)
        print(server.server_port, flush=True)
        server.serve_forever()
        """, fixtures.path]
    server.standardOutput = output
    server.standardError = FileHandle.nullDevice
    try server.run()
    defer { server.terminate(); server.waitUntilExit() }
    var port = Data()
    while let byte = try output.fileHandleForReading.read(upToCount: 1), !byte.isEmpty, byte != Data([10]) {
        port.append(byte)
    }
    let base = URL(string: "http://127.0.0.1:" + String(decoding: port, as: UTF8.self) + "/")!
    let feed = base.appendingPathComponent("manifest.json")
    let manifestFile = fixtures.appendingPathComponent("manifest.json")
    let seedVersion = String(repeating: "a", count: 40)
    let data = try Data(contentsOf: folder.appendingPathComponent("seed/payload-\(seedVersion).tar.gz"))
    let signer = Curve25519.Signing.PrivateKey()
    let old = String(repeating: "b", count: 40)
    let new = String(repeating: "c", count: 40)
    let archivedName = "payload-\(new).tar.gz"
    try data.write(to: fixtures.appendingPathComponent(archivedName))
    let store = PayloadStore(root: fixtures, publicKeys: [signer.publicKey.rawRepresentation.base64EncodedString()])
    let updater = PayloadUpdates(store: store, feeds: [feed], shell: "0.10", downloadPage: base)
    func publish(version: String, sequence: Int) throws {
        let release: [String: Any] = [
            "version": version, "sequence": sequence, "minimumShell": "0.10", "bytes": data.count,
            "archives": [base.appendingPathComponent("payload-\(version).tar.gz").absoluteString,
                         base.appendingPathComponent("missing.tar.gz").absoluteString],
            "sha256": SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined(),
            "archiveSignature": try signer.signature(for: data).base64EncodedString()
        ]
        let content = try JSONSerialization.data(withJSONObject: release)
        let envelope = try JSONSerialization.data(withJSONObject: [
            "content": content.base64EncodedString(), "signature": signer.signature(for: content).base64EncodedString()
        ])
        try envelope.write(to: manifestFile, options: .atomic)
    }
    try publish(version: old, sequence: 1)
    await updater.check()
    precondition(updater.status["available"] as? Bool == true)
    try publish(version: new, sequence: 2)
    try await updater.stage()
    let staged = try store.manifest(at: fixtures.appendingPathComponent("pending"))
    precondition(staged.version == new)
    precondition(!fm.fileExists(atPath: fixtures.appendingPathComponent("current").path))
    try store.prepareLaunch(bundle: nil, shell: "0.10")
    let current = try store.manifest(at: fixtures.appendingPathComponent("current"))
    precondition(current.version == new)
    print("Update refreshes a stale offer before staging a replacement from the signed feed.")
}
