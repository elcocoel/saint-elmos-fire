import Network
import WebKit
import XCTest

@testable import Fire

/// Which labels do URLSession and WebKit send through a proxy set on them? Private IPv4 labels (what the Mac's QR
/// carries on a home Wi-Fi) go through; loopback and link-local ones are mostly dialled by the system itself.
@MainActor
final class ProxyReachTests: XCTestCase {
    static let labels = ["127.0.0.1", "::1", "fe80::1", "192.168.1.98", "10.0.0.2", "172.16.0.2", "169.254.10.10", "fd00::9"]

    private func authority(_ host: String) -> String { host.contains(":") ? "[\(host)]:8851" : "\(host):8851" }

    func testWhichLabelsWebKitProxies() async throws {
        var seen: [String: Bool] = [:]
        for host in Self.labels {
            let proxy = try LoopbackPeer(echo: false)
            let port = await proxy.start()
            let store = WKWebsiteDataStore(forIdentifier: UUID())
            var config = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!))
            config.allowFailover = false
            store.proxyConfigurations = [config]
            let web = WKWebViewConfiguration()
            web.websiteDataStore = store
            let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 100, height: 100), configuration: web)
            view.load(URLRequest(url: URL(string: "https://\(authority(host))/")!))
            for _ in 0..<30 where proxy.lines.isEmpty { try await Task.sleep(nanoseconds: 100_000_000) }
            view.stopLoading()
            // WebKit writes an IPv6 label without brackets; the tunnel takes both.
            let plain = host.contains(":") ? "\(host):8851" : authority(host)
            seen[host] = [authority(host), plain].contains { proxy.lines.first == "CONNECT \($0) HTTP/1.1" }
            proxy.stop()
        }
        XCTAssertEqual(seen["fd00::9"], true, "WebKit proxies an IPv6 ULA label")
        print("WEBKIT PROXIED \(seen.sorted { $0.key < $1.key })")
        for host in ["10.0.0.2", "172.16.0.2", "192.168.1.98"] { XCTAssertEqual(seen[host], true, host) }
        for host in ["127.0.0.1", "::1", "169.254.10.10"] { XCTAssertEqual(seen[host], false, host) }
        // A link-local IPv6 label goes either way by iOS version (WebKit on iOS 26.4 proxies it). The app doesn't
        // depend on it: probes go through URLSession, and a reply that skipped the tunnel only counts for the label.
    }

    func testWhichLabelsURLSessionProxies() async throws {
        var seen: [String: Bool] = [:]
        for host in Self.labels {
            let proxy = try LoopbackPeer(echo: false)
            let port = await proxy.start()
            var config = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!))
            config.allowFailover = false
            let door = Door(host: host, port: 8851, fingerprint: "x", timeout: 2, proxy: config)
            _ = try? await door.session(Pairing(host: host, port: 8851, fingerprint: "x", token: "t", deviceID: "d", name: "n"))
            door.invalidate()
            seen[host] = proxy.lines.first == "CONNECT \(authority(host)) HTTP/1.1"
            proxy.stop()
        }
        print("URLSESSION PROXIED \(seen.sorted { $0.key < $1.key })")
        for host in ["10.0.0.2", "172.16.0.2", "192.168.1.98"] { XCTAssertEqual(seen[host], true, host) }
        for host in ["127.0.0.1", "::1", "169.254.10.10", "fe80::1"] { XCTAssertEqual(seen[host], false, host) }
    }
}
