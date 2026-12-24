import CryptoKit
import Network
import SwiftUI
import WebKit
import XCTest

@testable import Fire

/// A made-up Mac on loopback: TLS with a throwaway key, the phone door's session answer, a page, an upload and a socket.
final class LoopbackDoor: @unchecked Sendable {
    let listener: NWListener
    let fingerprint: String
    private let queue = DispatchQueue(label: "door")
    private let lock = NSLock()
    private var held: [ObjectIdentifier: NWConnection] = [:]
    private var _asked: [String] = []
    /// Every request line heard, in order.
    var asked: [String] { lock.withLock { _asked } }

    init() throws {
        var items: CFArray?
        let data = try XCTUnwrap(Data(base64Encoded: Self.key, options: .ignoreUnknownCharacters))
        XCTAssertEqual(SecPKCS12Import(data as CFData, [kSecImportExportPassphrase: "fire"] as CFDictionary, &items), errSecSuccess)
        let first = try XCTUnwrap((items as? [[String: Any]])?.first)
        let identity = first[kSecImportItemIdentity as String] as! SecIdentity
        var certificate: SecCertificate?
        SecIdentityCopyCertificate(identity, &certificate)
        fingerprint = try XCTUnwrap(Pin.fingerprints(of: XCTUnwrap(certificate)).first)
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_local_identity(tls.securityProtocolOptions, try XCTUnwrap(sec_identity_create(identity)))
        let parameters = NWParameters(tls: tls)
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [self] connection in
            held[ObjectIdentifier(connection)] = connection
            connection.start(queue: queue)
            read(connection, Data())
        }
    }

    func start() async -> Int {
        await withCheckedContinuation { done in
            listener.stateUpdateHandler = { [self] state in
                if case .ready = state { listener.stateUpdateHandler = nil; done.resume(returning: Int(listener.port!.rawValue)) }
            }
            listener.start(queue: queue)
        }
    }

    func stop() {
        listener.cancel()
        queue.async { [self] in held.values.forEach { $0.cancel() }; held = [:] }
    }

    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [self] data, _, end, error in
            guard let data, !end, error == nil else { connection.cancel(); return }
            var all = before + data
            while let cut = all.range(of: Data("\r\n\r\n".utf8)) {
                let lines = String(decoding: all[..<cut.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
                func header(_ name: String) -> String? {
                    lines.first { $0.lowercased().hasPrefix(name + ":") }.map { $0.dropFirst(name.count + 1).trimmingCharacters(in: .whitespaces) }
                }
                let length = header("content-length").flatMap(Int.init) ?? 0
                guard all.count - (cut.upperBound - all.startIndex) >= length else { break }
                all = Data(all[cut.upperBound...].dropFirst(length))
                lock.withLock { _asked.append(lines[0]) }
                answer(connection, lines[0], length, socket: header("sec-websocket-key"))
            }
            read(connection, all)
        }
    }

    private func answer(_ connection: NWConnection, _ line: String, _ length: Int, socket: String?) {
        var head = "HTTP/1.1 200 OK\r\n", body = ""
        if let socket {
            let accept = Data(Insecure.SHA1.hash(data: Data((socket + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)))
            head = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept.base64EncodedString())\r\n"
        } else {
            if line.contains(" /phone/session") {
                body = #"{"ok":true,"device_id":"dev"}"#
                head += "Set-Cookie: fire_phone=tok; Path=/; Secure; HttpOnly\r\n"
            } else if line.hasPrefix("POST") {
                body = "\(length)"
            } else {
                body = "<!doctype html><title>Fire</title><body>Fire"
            }
            head += "Content-Type: \(line.hasPrefix("GET / ") ? "text/html" : "text/plain")\r\nContent-Length: \(body.utf8.count)\r\n"
        }
        connection.send(content: Data((head + "\r\n" + body).utf8), completion: .contentProcessed { _ in })
    }

    /// A self-signed key made for this test alone; it opens nothing.
    private static let key = """
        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
        Q5VIBAhI25It+f7SggICCAA=
        """
}

/// Take Photo covers Fire's page with the camera, full screen. The page stays the paired Mac's all the while.
@MainActor
final class CoverTests: XCTestCase {
    private func until(_ seconds: TimeInterval, _ done: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !done(), Date() < end { try? await Task.sleep(nanoseconds: 50_000_000) }
    }

    private func page(in view: UIView) -> WKWebView? {
        (view as? WKWebView) ?? view.subviews.lazy.compactMap { self.page(in: $0) }.first
    }

    /// A photo's worth of bytes, sent the moment the camera goes, as the message box does.
    private func upload(_ web: WKWebView) async -> String {
        let script = """
            const late = new Promise(done => setTimeout(() => done('late'), 8000));
            const photo = fetch('/upload', {method: 'POST', body: new Uint8Array(4000000)}).then(r => r.text(), e => 'failed: ' + e);
            return await Promise.race([photo, late]);
            """
        let result = try? await web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
        return result as? String ?? "no answer"
    }

    /// The window as the app draws it, over the made-up Mac: its page, once it has loaded.
    private func open(_ door: LoopbackDoor) async throws -> (Phone, UIWindow, WKWebView) {
        // A home Wi-Fi label, which the page's proxy carries; the made-up Mac is the last address that verified.
        var pairing = Pairing(host: "192.168.213.7", port: await door.start(), fingerprint: door.fingerprint,
                              token: "tok", deviceID: "dev", name: "Studio")
        pairing.last = "127.0.0.1"
        let phone = Phone(pairing: pairing)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: FireScreen(pairing: pairing, splash: Splash()).environmentObject(phone))
        window.rootViewController = host
        window.makeKeyAndVisible()
        await until(15) { page(in: host.view)?.url != nil && page(in: host.view)?.isLoading == false }
        return (phone, window, try XCTUnwrap(page(in: host.view)))
    }

    /// The page's connections stand through the camera (the voice is one of them), and each photo goes up at once.
    func testTheCameraLeavesThePageItsConnection() async throws {
        let door = try LoopbackDoor()
        defer { door.stop() }
        let (_, window, web) = try await open(door)
        defer { window.isHidden = true }
        let opened = try await web.callAsyncJavaScript("""
            window.voice = new WebSocket(`wss://${location.host}/api/ws`);
            return await new Promise(done => { voice.onopen = () => done('open'); voice.onerror = () => done('error'); });
            """, arguments: [:], in: nil, contentWorld: .page) as? String
        XCTAssertEqual(opened, "open")
        for photo in 1...6 {
            let camera = UIViewController()
            camera.modalPresentationStyle = .fullScreen
            let host = try XCTUnwrap(window.rootViewController)
            await withCheckedContinuation { done in host.present(camera, animated: true) { done.resume() } }
            try await Task.sleep(nanoseconds: 1_000_000_000)
            host.dismiss(animated: true)
            let sent = await upload(web)
            XCTAssertEqual(sent, "4000000", "photo \(photo)")
            let voice = try await web.evaluateJavaScript("voice.readyState") as? Int
            XCTAssertEqual(voice, 1, "the voice's connection after photo \(photo)")
            NSLog("COVER %d sent=%@ voice=%d", photo, sent, voice ?? -1)
            try await Task.sleep(nanoseconds: 1_000_000_000)
        }
    }

    /// Forgotten, or paired again: the line ends with the screen, and nothing of it reaches the Mac any more.
    func testTheLineEndsWithThePairing() async throws {
        let door = try LoopbackDoor()
        defer { door.stop() }
        let (phone, window, web) = try await open(door)
        defer { window.isHidden = true }
        let before = await upload(web)
        XCTAssertEqual(before, "4000000")
        phone.forget()
        window.rootViewController = UIViewController()
        try await Task.sleep(nanoseconds: 500_000_000)
        let after = await upload(web)
        XCTAssertNotEqual(after, "4000000", "the page still reaches a Mac that was forgotten")
    }

    func testWhichPairingALinkServes() {
        let pairing = Pairing(host: "192.0.2.1", port: 8851, fingerprint: ReachTests.fp, token: "tok", deviceID: "dev", name: "Studio")
        let link = FireLink(pairing: pairing)
        var learned = pairing
        learned.name = "Another name"
        learned.lan = ["192.0.2.2"]
        XCTAssertTrue(link.serves(learned), "a route or a name learned is the same Mac")
        var again = pairing
        again.token = "new"
        XCTAssertFalse(link.serves(again), "paired again")
        XCTAssertFalse(link.serves(nil), "forgotten")
    }
}
