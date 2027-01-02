import CryptoKit
import Network
import SwiftUI
import UIKit
import WebKit

extension Pairing {
    /// The paired Mac's site storage, kept across launches and updates. Pairings made with a relay in the QR (or moved
    /// once) use a store of their own, named by the key; the others keep the default store they have always used.
    var websiteDataStore: WKWebsiteDataStore {
        guard relay != nil || store == "key" else { return .default() }
        let hash = Array(SHA256.hash(data: Data(fingerprint.utf8)))
        let identifier = UUID(uuid: (hash[0], hash[1], hash[2], hash[3], hash[4], hash[5], hash[6], hash[7],
                                     hash[8], hash[9], hash[10], hash[11], hash[12], hash[13], hash[14], hash[15]))
        return WKWebsiteDataStore(forIdentifier: identifier)
    }
}

/// Fire itself: the Mac's own page, over the phone door, trusted by the pinned key alone.
struct FireScreen: View {
    @EnvironmentObject private var phone: Phone
    @Environment(\.scenePhase) private var phase
    @StateObject private var link: FireLink
    private let splash: Splash

    init(pairing: Pairing, splash: Splash, link: FireLink? = nil) {
        _link = StateObject(wrappedValue: link ?? FireLink(pairing: pairing))
        self.splash = splash
    }

    var body: some View {
        ZStack(alignment: .top) {
            Color(uiColor: link.pageBackground).ignoresSafeArea()
            // The page runs under the home indicator and to both sides, and pads itself with env(safe-area-inset-*). In the
            // phone's layout it runs under the status bar too; in the tablet's it stays below its band, if there is one. The keyboard's room is WebPage's own: SwiftUI's
            // keyboard region also takes the iPad's floating keyboard, shrinking the page for a patch it doesn't cover.
            WebPage(box: link.box)
                .ignoresSafeArea(.all, edges: .bottom)
                .ignoresSafeArea(.container, edges: link.whole ? .all : .horizontal)
                .opacity(link.shown ? 1 : 0)
            if !link.whole, link.shown {
                PadTopBand(edges: link.padEdges)
            }
            // Until the page is there, the line stands on the splash.
            if let line, link.shown {
                VStack {
                    pill(line)
                    Spacer()
                }
                .padding(.horizontal, 16)
                .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.16), value: link.line)
        .animation(.easeOut(duration: 0.4), value: link.shown)
        // Something to say about the Mac: the splash says it while there is no page, and never stays over one.
        .onChange(of: line, initial: true) { _, now in
            if !link.shown || now == nil { splash.say(now) } else { splash.giveWay() }
        }
        .onChange(of: phone.pairingAnew) { _, now in
            guard link.serves(phone.pairing) else { return }
            if now { splash.open(pairing: true) } else { splash.back(to: link.painted, line: line) }
        }
        .onChange(of: link.pageScheme, initial: true) { _, now in phone.pageScheme = now }
        .onChange(of: link.painted) { _, now in if now { Task { await splash.finish() } } }
        .onAppear {
            link.onLearned = { [weak phone] answer, address, identity in
                phone?.learned(answer, verifiedAt: address, for: identity)
            }
            link.onRevoked = { [weak phone] pairing in phone?.revoked(pairing) }
            link.start()
        }
        // The camera over the page takes this view away too, and gives it back: the page keeps its line to the Mac then,
        // for the voice and for the photo that goes up as the camera closes. The line ends with the pairing.
        .onDisappear { if !link.serves(phone.pairing) { link.stop() } }
        .onChange(of: phase) { _, now in if now == .active { link.wake(); phone.cameBack() } }
        .onChange(of: phone.pairing) { _, now in if let now { link.update(now) } }
    }

    private var line: FireLink.Line? {
        phone.pairLine.map { FireLink.Line(text: $0, settings: phone.networkOff != nil) } ?? link.line
    }

    private func pill(_ line: FireLink.Line) -> some View {
        LinePill(text: line.text) {
            if line.forget {
                PillButton(title: line.revoked ? "Pair again" : "Forget", id: "fire.forget") {
                    if line.revoked { phone.forget() } else { phone.askingToForget = true }
                }
            } else if line.settings {
                PillButton(title: "Settings", id: "fire.settings", action: Phone.openSettings)
            } else if line.pair {
                PillButton(title: "Pair", id: "fire.pair") { phone.pairingAnew = true }
            }
        }
        .accessibilityElement(children: .contain)
    }
}

/// The page in its box (Typing.swift), which makes the keyboard's room.
struct WebPage: UIViewRepresentable {
    let box: PageBox
    func makeUIView(context: Context) -> PageBox { box }
    func updateUIView(_ uiView: PageBox, context: Context) {}
}

/// Keeps the page connected to the Mac: the page's traffic goes through the app's own tunnel, Reach picks the route,
/// and the one line over the page says what's wrong when something is, for more than 3 s (removed by the Mac: at once).
@MainActor
final class FireLink: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    struct Line: Equatable {
        var text: String
        var forget = false
        var revoked = false
        /// The way out is in iOS's Settings.
        var settings = false
        /// The Mac may be gone for good: another can be paired in its place.
        var pair = false
    }

    let padEdges: PadEdges
    let keys: Keys
    /// The layout the page has now (PageBox): what of the app's stands around it.
    @Published private(set) var layout: FireLayout
    /// It has the top of the screen too, and there is no band over it.
    @Published private(set) var whole: Bool
    let downloads = Downloads()
    /// The app's build number (CFBundleVersion), digits only.
    static let build: String = {
        let digits = String(((Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? "")
            .filter(\.isASCII).filter(\.isNumber).prefix(9))
        return digits.isEmpty ? "0" : digits
    }()
    private(set) var pairing: Pairing
    let webView: WKWebView
    let box: PageBox
    let reach: Reach
    @Published private(set) var line: Line?
    /// The page has rendered once; until then the splash stays.
    @Published private(set) var shown = false
    /// The page's own words are on screen, or it has had its time to put them there.
    @Published private(set) var painted = false
    @Published private(set) var pageBackground: UIColor = .systemBackground
    /// The light or dark the page has; nil for System.
    @Published private(set) var pageScheme: ColorScheme?
    /// The Mac's word on its routes, for the pairing in the Keychain.
    var onLearned: ((SessionAnswer, String?, String) -> Void)?
    /// The Mac says this phone isn't paired.
    var onRevoked: ((Pairing) -> Void)?

    private var theme: LaunchTheme?
    private var tunnel: Tunnel?
    private var bonjour: BonjourWatch?
    private var pageFailed = false
    private var loading = false
    private var cookies: Task<Void, Never>?
    private var lineTimer: Task<Void, Never>?
    private var started = false
    /// One for each start: a cancelled monitor never speaks again.
    private var path: NWPathMonitor?
    private var backgroundWatch: NSKeyValueObservation?
    #if DEBUG
        /// The listening test (PocketTest.swift).
        private var pocket: PocketTest?
    #endif

    init(pairing: Pairing, prober: Prober = DoorProber()) {
        self.pairing = pairing
        reach = Reach(pairing: pairing, prober: prober, relayStatus: RelayStatusCheck())
        let config = WKWebViewConfiguration()
        config.websiteDataStore = pairing.websiteDataStore
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        // FireBuild: which build of the app this is, so the page (Settings, Fire updates) and the Mac can say it.
        config.applicationNameForUserAgent = "FirePhone/1 FireBuild/\(Self.build)"
        #if targetEnvironment(simulator)
            // Headless proof runs: the Simulator plays and records through this Mac's own devices, so they stay silent.
            if ProcessInfo.processInfo.arguments.contains("-silent") {
                // `-made-up-mic`: WebKit's own pretend microphone, which hears nothing of the room. Without it there is none.
                let pretends = ProcessInfo.processInfo.arguments.contains("-made-up-mic")
                if pretends { config.preferences.setValue(true, forKey: "mockCaptureDevicesEnabled") }
                config.userContentController.addUserScript(
                    WKUserScript(
                        source: pretends ? Self.silent.replacingOccurrences(of: "if (navigator.mediaDevices)", with: "if (false)") : Self.silent, injectionTime: .atDocumentStart,
                        forMainFrameOnly: false))
            }
        #endif
        if let corner = ScreenCorner.script() { config.userContentController.addUserScript(corner) }
        padEdges = PadEdges(config.userContentController)
        webView = PageView(frame: .zero, configuration: config)
        let box = PageBox(page: webView)
        self.box = box
        layout = box.layout
        whole = box.whole
        keys = Keys(speaks: { [weak box] in FireLayout.device == .pad || box?.layout == .pad })
        padEdges.webView = webView
        keys.page = webView
        super.init()
        box.onLayout = { [weak self] in
            self?.layout = $0
            self?.keys.tell()
        }
        box.onWhole = { [weak self] in self?.whole = $0 }
        box.onRoom = { [weak self] in self?.padEdges.measureCorner() }
        theme = LaunchTheme(config.userContentController) { [weak self] scheme in
            if self?.pageScheme != scheme { self?.pageScheme = scheme }
        }
        box.bridge?.ours = { [weak self] origin in
            origin.protocol == "https" && self?.ours(host: origin.host, port: origin.port) == true
        }
        box.bridge?.removed = { [weak self] in self?.reach.look() }  // the page's word is only a hint: the Mac itself is asked
        var pocketed = true
        #if targetEnvironment(simulator)
            // Proof runs: `-no-pocket` leaves the page as main has it, to compare.
            pocketed = !ProcessInfo.processInfo.arguments.contains("-no-pocket")
        #endif
        if pocketed {
            #if DEBUG
                pocket = PocketTest(config.userContentController) { [weak self] origin in
                    origin.protocol == "https" && self?.ours(host: origin.host, port: origin.port) == true
                }
            #else
                Listening.start(config.userContentController)
            #endif
        }
        NotifyDoor.open(webView, look: { [weak self] in self?.reach.look() }) { [weak self] origin in
            origin.protocol == "https" && self?.ours(host: origin.host, port: origin.port) == true
        }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        downloads.trust = { [weak self] challenge in
            guard let self else { return (.cancelAuthenticationChallenge, nil) }
            return await self.webView(self.webView, respondTo: challenge)
        }
        #if DEBUG
            webView.isInspectable = true
        #endif
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        if #available(iOS 26, *) { webView.scrollView.topEdgeEffect.isHidden = true }  // iOS's own band behind the clock
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.accessibilityIdentifier = "fire.page"
        backgroundWatch = webView.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] view, _ in
            let color = view.underPageBackgroundColor
            Task { @MainActor in if let color { self?.pageBackground = color } }
        }
        reach.onVerified = { [weak self] answer, route in self?.verified(answer, via: route) }
        reach.onState = { [weak self] state in self?.changed(state) }
        reach.onPathLost = { [weak self] interfaces in self?.tunnel?.close(notOn: interfaces) }
    }

    #if targetEnvironment(simulator)
        private static let silent = """
            (() => {
              const connect = AudioNode.prototype.connect;
              AudioNode.prototype.connect = function (to, ...rest) {
                if (to instanceof AudioDestinationNode) {
                  const ctx = to.context;
                  if (!ctx.__silent) { ctx.__silent = ctx.createGain(); ctx.__silent.gain.value = 0; connect.call(ctx.__silent, to); }
                  return connect.call(this, ctx.__silent, ...rest);
                }
                return connect.call(this, to, ...rest);
              };
              const play = HTMLMediaElement.prototype.play;
              HTMLMediaElement.prototype.play = function () { this.muted = true; return play.call(this); };
              if (navigator.mediaDevices) {
                navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('silent run', 'NotAllowedError'));
              }
            })();
            """
    #endif

    #if targetEnvironment(simulator)
        /// Proof runs: is the page a secure context with a microphone API, and does Fire's voice socket open over the door?
        private func probe() {
            webView.callAsyncJavaScript(
                """
                const ws = await new Promise(done => {
                  const s = new WebSocket(`wss://${location.host}/api/ws`);
                  s.onopen = () => { s.close(); done('open'); };
                  s.onerror = () => done('error');
                  setTimeout(() => done('timeout'), 5000);
                });
                return JSON.stringify({secure: isSecureContext, mic: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
                                       audio: typeof AudioContext, ws});
                """, arguments: [:], in: nil, in: .page
            ) { result in NSLog("FirePhone probe: %@", String(describing: result)) }
        }
    #endif

    private func watchPath() {
        path?.cancel()
        path = NetPath.watch { [weak self] next in
            self?.log("path \(next.satisfied ? "up" : "down") local=\(next.local) \(next.interfaces.sorted())")
            self?.reach.pathChanged(next)
        }
    }

    func start() {
        guard !started else { return }
        started = true
        changed(.searching)
        Task {
            // Every pairing's page goes through the tunnel, with or without a relay.
            do {
                let tunnel = try Tunnel(authority: pairing.authority, book: reach.book) { [weak self] event in
                    switch event {
                    case .noRoute, .failed: Task { @MainActor in self?.reach.tunnelFailed() }
                    case .opened: break
                    }
                }
                let proxy = try await tunnel.start()
                webView.configuration.websiteDataStore.proxyConfigurations = [proxy]
                self.tunnel = tunnel
            } catch {
                log("tunnel failed: \(error)")
            }
            guard started else { return }
            watchPath()
            let bonjour = BonjourWatch(fingerprint: pairing.fingerprint) { [weak self] found in
                self?.log("bonjour \(found)")
                self?.reach.bonjourChanged(found)
            }
            bonjour.start()
            self.bonjour = bonjour
            reach.start()
        }
    }

    func stop() {
        started = false
        reach.stop()
        tunnel?.stop()
        bonjour?.stop()
        path?.cancel()
        lineTimer?.cancel()
    }

    /// Whether this is still the paired Mac's link: the same key, device and token (the screen's own identity, Root).
    func serves(_ current: Pairing?) -> Bool { current?.identity == pairing.identity && current?.token == pairing.token }

    /// The pairing learned a route or a name: same key, same device, same page.
    func update(_ next: Pairing) {
        guard next.identity == pairing.identity, next != pairing else { return }
        pairing = next
        reach.update(next)
        if let shown = line, !shown.revoked, let text = reach.state.line(next.name) { line?.text = text }
    }

    /// Back from the background: look now, not at the next tick.
    func wake() { reach.look() }

    private func verified(_ answer: ProbeAnswer, via route: Route) {
        if cookies == nil {
            let store = webView.configuration.websiteDataStore.httpCookieStore
            let set = answer.cookies
            cookies = Task { for cookie in set { await store.setCookie(cookie) } }
        }
        if let said = answer.answer { onLearned?(said, answer.address, pairing.identity) }
        if !loading, !shown || pageFailed { Task { await cookies?.value; load() } }
    }

    private func changed(_ state: ReachState) {
        log("\(state) routes=\(reach.verified)")
        if state == .revoked { onRevoked?(pairing) }
        lineTimer?.cancel()
        guard let text = state.line(pairing.name) else {
            line = nil
            return
        }
        let next = Line(text: text, forget: state.endsPairing, revoked: state == .revoked, settings: state == .networkOff, pair: state == .cantReach)
        // The Mac's own word is final. Anything else is said only when it is wrong for more than 3 s.
        if next.revoked {
            line = next
            return
        }
        lineTimer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard !Task.isCancelled, let self else { return }
            self.line = next
        }
    }

    private func load() {
        guard !loading else { return }
        loading = true
        pageFailed = false
        webView.load(URLRequest(url: pairing.origin))
    }

    private func log(_ text: String) {
        #if targetEnvironment(simulator)
            NSLog("FirePhone reach: %@", text)
        #endif
    }

    private func ours(host: String, port: Int) -> Bool { host == pairing.host && port == pairing.port }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, respondTo challenge: URLAuthenticationChallenge) async
        -> (URLSession.AuthChallengeDisposition, URLCredential?)
    {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust else {
            return (.performDefaultHandling, nil)
        }
        if ours(host: space.host, port: space.port) {
            if Pin.matches(trust, fingerprint: pairing.fingerprint) { return (.useCredential, URLCredential(trust: trust)) }
            // Not the Mac's key on the route under the page (another Mac behind the relay): look now.
            reach.tunnelFailed()
            return (.cancelAuthenticationChallenge, nil)
        }
        return (.performDefaultHandling, nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        let from = action.sourceFrame.securityOrigin
        if Downloads.takes(url, saves: action.shouldPerformDownload, own: ours(host: from.host, port: from.port)) { return .download }
        if url.scheme == "https", ours(host: url.host ?? "", port: url.port ?? 443) { return .allow }
        if ["about", "blob", "data"].contains(url.scheme ?? "") { return .allow }
        // Anything else leaves Fire's page: open it outside, in its own app.
        if action.targetFrame?.isMainFrame != false, ["http", "https", "mailto", "tel"].contains(url.scheme ?? "") {
            await UIApplication.shared.open(url)
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloads.receive(download)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        box.reset()
        keys.tell()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loading = false
        shown = true
        if !painted { Task { await watchPaint() } }
        #if targetEnvironment(simulator)
            if ProcessInfo.processInfo.arguments.contains("-probe") { probe() }
        #endif
    }

    /// A finished load is still a blank page: the shells' shared probe says when Fire is there. Four seconds at most.
    private func watchPaint() async {
        let probe = Bundle.main.url(forResource: "door-probe", withExtension: "js", subdirectory: "fire-splash")
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
        let end = Date().addingTimeInterval(4)
        while let probe, !painted, Date() < end {
            if (try? await webView.evaluateJavaScript(probe)) as? Bool == true { break }
            try? await Task.sleep(nanoseconds: 60_000_000)
        }
        painted = true
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }

    private func failed(_ error: Error) {
        loading = false
        let reason = error as NSError
        if reason.domain == NSURLErrorDomain && reason.code == NSURLErrorCancelled { return }
        // The route under the page went away: the next verified route loads it again.
        pageFailed = true
        reach.look()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        pageFailed = true
        loading = false
        box.reset()
        reach.look()
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        if response.isForMainFrame, let http = response.response as? HTTPURLResponse, http.statusCode == 401 {
            // The cookie didn't hold: the next verified session sets it again before loading.
            pageFailed = true
            loading = false
            cookies = nil
            return .cancel
        }
        return .allow
    }

    // MARK: WKUIDelegate

    /// Fire's own microphone code asks here: the paired Mac's page, its main frame, the microphone only.
    func webView(
        _ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
        initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType
    ) async -> WKPermissionDecision {
        let own = origin.protocol == "https" && ours(host: origin.host, port: origin.port)
        return own && frame.isMainFrame && type == .microphone ? .grant : .deny
    }

    /// window.open and target=_blank: the Mac's own pages load here; others open outside.
    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = action.request.url {
            if url.scheme == "https", ours(host: url.host ?? "", port: url.port ?? 443) {
                webView.load(action.request)
            } else {
                UIApplication.shared.open(url)
            }
        }
        return nil
    }

    func webView(
        _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo
    ) async {
        _ = await present(message, confirm: false)
    }

    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        await present(message, confirm: true)
    }

    private func present(_ message: String, confirm: Bool) async -> Bool {
        guard let top = webView.window?.rootViewController?.topmost else { return false }
        return await withCheckedContinuation { done in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            if confirm { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: false) }) }
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume(returning: true) })
            top.present(alert, animated: true)
        }
    }
}

extension UIViewController {
    var topmost: UIViewController { presentedViewController?.topmost ?? self }
}
