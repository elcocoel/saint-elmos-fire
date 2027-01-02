import CryptoKit
import Foundation
import Network
import Security

/// A relay URL is accepted in one shape only: `wss://<host>[:port]/v1`, nothing else in it.
enum RelayRoute {
    static func url(_ text: String) -> URL? {
        guard let parts = URLComponents(string: text), parts.scheme == "wss", parts.host?.isEmpty == false,
              parts.percentEncodedPath == "/v1", parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil, parts.port.map({ (1...65535).contains($0) }) != false
        else { return nil }
        return parts.url
    }
}

/// What the Mac's QR says: `firephone://pair?v=1&h=<lan-ip>&p=<port>&fp=<key sha256, base64url>&t=<ticket>&n=<Mac name>`.
struct PairingLink: Equatable {
    let host: String
    let port: Int
    let fingerprint: String
    let relay: URL?
    let ticket: String
    let name: String

    init?(_ url: URL) {
        guard url.scheme?.lowercased() == "firephone", url.host?.lowercased() == "pair",
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { return nil }
        func value(_ key: String) -> String? { items.first { $0.name == key }?.value.flatMap { $0.isEmpty ? nil : $0 } }
        guard value("v") == "1", let host = value("h"), let port = value("p").flatMap(Int.init), (1...65535).contains(port),
            let fingerprint = value("fp"), let ticket = value("t")
        else { return nil }
        if let text = value("relay") {
            guard let url = RelayRoute.url(text) else { return nil }
            relay = url
        } else { relay = nil }
        self.host = host
        self.port = port
        self.fingerprint = fingerprint
        self.ticket = ticket
        // The Mac's name may come form-encoded ("+" for a space); fp and t are base64url and never carry "+".
        self.name = value("n")?.replacingOccurrences(of: "+", with: " ") ?? "your computer"
    }

    init?(text: String) {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        self.init(url)
    }
}

/// One paired Mac, kept in the Keychain.
/// The label (h, p), the key (fp), the token and the device id never change: the label names the page's origin and is
/// never the Mac itself. The routes (the Mac's addresses, a relay learned from it, its name) are updated in place.
struct Pairing: Codable, Hashable {
    var host: String
    var port: Int
    var fingerprint: String
    var token: String
    var deviceID: String
    var name: String

    /// The QR's relay. It also picks the web data store (as before), so it is never rewritten.
    var relay: URL? = nil
    /// The relay the Mac named in its session answer. Kept apart so an older app reading this item keeps its store.
    var learnedRelay: URL? = nil
    /// The Mac's own addresses from its session answer, and the door's port there.
    var lan: [String]? = nil
    var doorPort: Int? = nil
    /// The last direct address that verified.
    var last: String? = nil
    /// "key" once this pairing's page moved to the per-key web data store.
    var store: String? = nil

    enum CodingKeys: String, CodingKey {
        case host = "h"
        case port = "p"
        case fingerprint = "fp"
        case relay, token
        case deviceID = "device_id"
        case name = "n"
        case learnedRelay = "relay_learned"
        case lan
        case doorPort = "door_port"
        case last, store
    }

    /// The screen's identity: the Mac's key and this phone's device id. Learning a route doesn't change it.
    var identity: String { "\(Pin.normalize(fingerprint))|\(deviceID)" }

    /// The relay to use: the Mac's latest word, else the QR's.
    var relayRoute: URL? { learnedRelay ?? relay }

    /// The label's own address, the one the QR named.
    var labelEndpoint: NWEndpoint {
        .hostPort(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: UInt16(port)) ?? 443)
    }

    /// The label as a CONNECT authority, `h:p` or `[v6]:p`.
    var authority: String { "\(host.contains(":") ? "[\(host)]" : host):\(port)" }

    /// This pairing with what the Mac said about itself folded in; nil when nothing changed.
    func learning(_ answer: SessionAnswer, verifiedAt address: String?) -> Pairing? {
        var next = self
        if let relay = answer.relay, relay != relayRoute { next.learnedRelay = relay }
        if let lan = answer.lan, lan != (self.lan ?? []) { next.lan = lan }
        if let port = answer.port, port != doorPort { next.doorPort = port }
        if let name = answer.name, !name.isEmpty, name != self.name { next.name = name }
        if let address, address != last { next.last = address }
        return next == self ? nil : next
    }

    var origin: URL {
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = host.contains(":") ? "[\(host)]" : host
        parts.port = port
        parts.path = "/"
        return parts.url!
    }
    func url(_ path: String) -> URL { origin.appendingPathComponent(String(path.drop { $0 == "/" })) }
}

/// The Mac is trusted by its key alone: the leaf certificate's public key must hash to the fingerprint in the QR.
/// No certificate authority is involved, so a self-signed door certificate works and nothing else does.
enum Pin {
    /// base64url without padding, the form the QR carries.
    static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
    static func normalize(_ text: String) -> String {
        text.replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// The hashes this leaf answers to: SHA-256 of its SubjectPublicKeyInfo (the usual pin), and of the bare key bytes.
    static func fingerprints(of certificate: SecCertificate) -> [String] {
        var out: [String] = []
        let der = SecCertificateCopyData(certificate) as Data
        if let spki = DER.subjectPublicKeyInfo(der) { out.append(encode(Data(SHA256.hash(data: spki)))) }
        if let key = SecCertificateCopyKey(certificate), let raw = SecKeyCopyExternalRepresentation(key, nil) as Data? {
            out.append(encode(Data(SHA256.hash(data: raw))))
        }
        return out
    }

    static func matches(_ trust: SecTrust, fingerprint: String) -> Bool {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first else { return false }
        return fingerprints(of: leaf).contains(normalize(fingerprint))
    }
}

/// Just enough DER to find a certificate's SubjectPublicKeyInfo.
enum DER {
    struct Element {
        let tag: UInt8
        /// Where the value starts, and where the whole element ends.
        let value: Int
        let end: Int
    }

    static func element(_ bytes: [UInt8], at start: Int) -> Element? {
        guard start + 2 <= bytes.count else { return nil }
        let tag = bytes[start]
        var length = Int(bytes[start + 1])
        var value = start + 2
        if length & 0x80 != 0 {
            let count = length & 0x7f
            guard count > 0, count <= 4, value + count <= bytes.count else { return nil }
            length = 0
            for byte in bytes[value..<(value + count)] { length = length << 8 | Int(byte) }
            value += count
        }
        guard value + length <= bytes.count else { return nil }
        return Element(tag: tag, value: value, end: value + length)
    }

    static func subjectPublicKeyInfo(_ certificate: Data) -> Data? {
        let bytes = [UInt8](certificate)
        guard let cert = element(bytes, at: 0), cert.tag == 0x30,
            let tbs = element(bytes, at: cert.value), tbs.tag == 0x30
        else { return nil }
        var cursor = tbs.value
        // [0] version (optional), serialNumber, signature, issuer, validity, subject, then subjectPublicKeyInfo.
        if let first = element(bytes, at: cursor), first.tag == 0xA0 { cursor = first.end }
        for _ in 0..<5 {
            guard let skip = element(bytes, at: cursor) else { return nil }
            cursor = skip.end
        }
        guard let spki = element(bytes, at: cursor), spki.tag == 0x30 else { return nil }
        return Data(bytes[cursor..<spki.end])
    }
}

/// URLSession's door to the Mac: only the pinned key is accepted.
final class PinnedDelegate: NSObject, URLSessionDelegate, @unchecked Sendable {
    let fingerprint: String
    private let lock = NSLock()
    private var refused = false
    init(fingerprint: String) { self.fingerprint = fingerprint }

    /// Whether a server presented another key: the only thing that counts as "not the paired Mac".
    var mismatched: Bool {
        lock.lock()
        defer { lock.unlock() }
        return refused
    }

    func urlSession(
        _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
            let trust = challenge.protectionSpace.serverTrust
        else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        if Pin.matches(trust, fingerprint: fingerprint) {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            lock.lock()
            refused = true
            lock.unlock()
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }
}

/// The phone's side of the pairing contract (the Mac's phone door).
struct Door {
    enum Failure: Error, Equatable {
        case ticketUsed, ticketExpired, wrongMac, unreachable
        /// 401 with code "revoked": the Mac doesn't know this token.
        case revoked
        /// A bare 401: an older Mac also answers this for a label it doesn't hold, so it's final only on some routes.
        case unauthorized
        /// 421: this listener won't serve the label.
        case misdirected
        case refused(String)
    }

    struct Session {
        let cookies: [HTTPCookie]
        /// The Mac's word on its routes; nil from a Mac that sent none, or for another device id.
        let answer: SessionAnswer?
    }

    let host: String
    let port: Int
    let fingerprint: String
    private let session: URLSession
    private let pin: PinnedDelegate

    init(host: String, port: Int, fingerprint: String, timeout: TimeInterval = 8, proxy: ProxyConfiguration? = nil) {
        self.host = host
        self.port = port
        self.fingerprint = fingerprint
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        if let proxy { config.proxyConfigurations = [proxy] }
        config.tlsMinimumSupportedProtocolVersion = .TLSv13
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.waitsForConnectivity = false
        pin = PinnedDelegate(fingerprint: fingerprint)
        session = URLSession(configuration: config, delegate: pin, delegateQueue: nil)
    }

    /// Let go of the URLSession (it holds its delegate until then).
    func invalidate() { session.invalidateAndCancel() }
    init(_ pairing: Pairing, timeout: TimeInterval = 8, proxy: ProxyConfiguration? = nil) {
        self.init(host: pairing.host, port: pairing.port, fingerprint: pairing.fingerprint, timeout: timeout, proxy: proxy)
    }

    private func url(_ path: String) -> URL {
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = host.contains(":") ? "[\(host)]" : host
        parts.port = port
        parts.path = path
        return parts.url!
    }

    private func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw Failure.unreachable }
            return (data, http)
        } catch let error as URLError {
            // Only a key the pin refused is "not the paired Mac"; a cancelled or broken connection is just unreachable.
            if pin.mismatched { throw Failure.wrongMac }
            switch error.code {
            case .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
                .serverCertificateHasUnknownRoot:
                throw Failure.wrongMac
            default:
                throw Failure.unreachable
            }
        }
    }

    /// POST /phone/pair with the ticket; the Mac answers once with this phone's token.
    func pair(_ link: PairingLink, deviceName: String, deviceID: String) async throws -> Pairing {
        var request = URLRequest(url: url("/phone/pair"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "ticket": link.ticket, "device": ["name": deviceName, "id": deviceID],
        ])
        let (data, http) = try await send(request)
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard http.statusCode == 200, body["ok"] as? Bool == true, let token = body["token"] as? String, !token.isEmpty else {
            switch body["code"] as? String {
            case "ticket_used": throw Failure.ticketUsed
            case "ticket_expired": throw Failure.ticketExpired
            default: throw Failure.refused(body["code"] as? String ?? "HTTP \(http.statusCode)")
            }
        }
        if let served = body["fp"] as? String, Pin.normalize(served) != Pin.normalize(link.fingerprint) { throw Failure.wrongMac }
        return Pairing(
            host: link.host, port: link.port, fingerprint: link.fingerprint, token: token,
            deviceID: body["device_id"] as? String ?? deviceID, name: link.name, relay: link.relay)
    }

    /// GET /phone/session with the bearer token: the cookies the page's own requests will carry, and the Mac's routes.
    /// URLSession sends the bearer only after PinnedDelegate accepted the Mac's key.
    func session(_ pairing: Pairing) async throws -> Session {
        var request = URLRequest(url: url("/phone/session"))
        request.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        request.setValue(Notify.address(for: pairing), forHTTPHeaderField: Notify.header)  // without one they are off
        let (data, http) = try await send(request)
        try Self.check(http, data)
        let headers = http.allHeaderFields.reduce(into: [String: String]()) { out, field in
            if let key = field.key as? String, let value = field.value as? String { out[key] = value }
        }
        var cookies = HTTPCookie.cookies(withResponseHeaderFields: headers, for: pairing.origin)
        if !cookies.contains(where: { $0.name == "fire_phone" }), let own = Self.cookie(pairing) { cookies.append(own) }
        return Session(cookies: cookies, answer: http.url == request.url ? SessionAnswer(data, pairing: pairing) : nil)
    }

    /// POST /phone/forget with the bearer token: this phone has let go of the pairing, and the Mac does too.
    func forget(_ pairing: Pairing) async throws {
        var request = URLRequest(url: url("/phone/forget"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        let (data, http) = try await send(request)
        try Self.check(http, data)
    }

    private static func check(_ http: HTTPURLResponse, _ data: Data) throws {
        let code = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["code"] as? String
        switch http.statusCode {
        case 200..<300: break
        case 401 where code == "revoked": throw Failure.revoked
        case 401: throw Failure.unauthorized
        case 421: throw Failure.misdirected
        default: throw Failure.refused(code ?? "HTTP \(http.statusCode)")
        }
    }

    /// The contract's cookie, for a door that answered without a Set-Cookie we could read.
    static func cookie(_ pairing: Pairing) -> HTTPCookie? {
        HTTPCookie(properties: [
            .name: "fire_phone", .value: pairing.token, .domain: pairing.host, .path: "/",
            .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE",
            HTTPCookiePropertyKey("SameSite"): "strict",
        ])
    }
}

/// The Mac's answer to GET /phone/session: `{"ok", "device_id", "name", "fp", "port", "lan": [...], "relay"?}`.
/// Older Macs send only `{"ok", "device_id", "relay"?}` or `{"ok", "device_id"}`; every field but the id is optional.
struct SessionAnswer: Equatable {
    var name: String?
    var lan: [String]?
    var port: Int?
    var relay: URL?

    init(name: String? = nil, lan: [String]? = nil, port: Int? = nil, relay: URL? = nil) {
        self.name = name
        self.lan = lan
        self.port = port
        self.relay = relay
    }

    /// Read only for this device id and this key; anything else is ignored.
    init?(_ data: Data, pairing: Pairing) {
        guard let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], body["ok"] as? Bool == true,
              body["device_id"] as? String == pairing.deviceID
        else { return nil }
        if let fp = body["fp"] as? String, Pin.normalize(fp) != Pin.normalize(pairing.fingerprint) { return nil }
        name = (body["name"] as? String).map { String($0.prefix(64)) }.flatMap { $0.isEmpty ? nil : $0 }
        lan = (body["lan"] as? [Any]).map { list in
            Array(list.compactMap { ($0 as? String).flatMap(Self.address) }.prefix(8))
        }
        port = (body["port"] as? Int).flatMap { (1...65535).contains($0) ? $0 : nil }
        relay = (body["relay"] as? String).flatMap(RelayRoute.url)
    }

    /// A numeric address the phone can dial on the Wi-Fi: IPv4, or IPv6 that isn't link-local.
    static func address(_ text: String) -> String? {
        if IPv4Address(text) != nil { return text }
        if let v6 = IPv6Address(text), !v6.isLinkLocal { return text }
        return nil
    }
}
