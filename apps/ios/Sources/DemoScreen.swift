import SwiftUI
import UIKit
import WebKit

/// The demo, for someone who has no Fire on a computer: Fire's own page, from the app itself, with the story in
/// apps/ios/demo/story.json. demo.js answers the page from answers.json. Nothing leaves the phone, no microphone opens, no agent runs.
struct DemoScreen: View {
    @EnvironmentObject private var phone: Phone
    @StateObject private var demo = DemoPage()

    var body: some View {
        ZStack(alignment: .top) {
            // Until the page has drawn, the pairing screen stays in sight behind it.
            if demo.shown { Color(uiColor: demo.ground).ignoresSafeArea() }
            WebPage(box: demo.box)
                .ignoresSafeArea(.all, edges: .bottom)
                .ignoresSafeArea(.container, edges: demo.whole ? .all : .horizontal)
                .opacity(demo.shown ? 1 : 0)
            if demo.shown, !demo.whole { PadTopBand(edges: demo.edges) }
        }
        .animation(.easeOut(duration: 0.4), value: demo.shown)
        .onChange(of: demo.shown ? demo.scheme : LaunchTheme.scheme(in: LaunchTheme.saved), initial: true) { _, now in phone.pageScheme = now }
        .onChange(of: demo.left) { phone.demo = false }
        .onDisappear { phone.pageScheme = nil }
    }
}

@MainActor
final class DemoPage: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    let box: PageBox
    let edges: PadEdges
    @Published private(set) var whole: Bool
    @Published private(set) var shown = false
    @Published private(set) var ground: UIColor = .systemBackground
    @Published private(set) var scheme: ColorScheme?
    /// Pair a phone was pressed in the page: the way out, to the pairing screen.
    @Published private(set) var left = false
    private let page: WKWebView
    private var watch: NSKeyValueObservation?
    private var theme: LaunchTheme?

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(DemoFiles(), forURLScheme: DemoFiles.scheme)
        config.applicationNameForUserAgent = "FirePhone/1 FireBuild/\(FireLink.build)"
        if let corner = ScreenCorner.script() { config.userContentController.addUserScript(corner) }
        let answers = DemoFiles.text("answers.json"), script = DemoFiles.text("demo.js")
        config.userContentController.addUserScript(WKUserScript(
            source: "window.FIRE_DEMO = \(answers);\n\(script)", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        edges = PadEdges(config.userContentController)
        page = PageView(frame: .zero, configuration: config)
        box = PageBox(page: page)
        whole = box.whole
        super.init()
        edges.webView = page
        box.onWhole = { [weak self] in self?.whole = $0 }
        box.onRoom = { [weak self] in self?.edges.measureCorner() }
        box.bridge?.ours = { $0.protocol == DemoFiles.scheme }
        theme = LaunchTheme(config.userContentController, keeps: false) { [weak self] in self?.scheme = $0 }
        config.userContentController.add(DemoPair { [weak self] in self?.left = true }, name: "demoPair")
        page.navigationDelegate = self
        page.uiDelegate = self
        page.allowsBackForwardNavigationGestures = false
        page.scrollView.contentInsetAdjustmentBehavior = .never
        page.scrollView.bounces = false
        page.isOpaque = false
        page.backgroundColor = .clear
        page.accessibilityIdentifier = "demo.page"
        #if targetEnvironment(simulator)
            page.isInspectable = true
        #endif
        watch = page.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] view, _ in
            let color = view.underPageBackgroundColor
            Task { @MainActor in if let color { self?.ground = color } }
        }
        if let dock = box.bridge?.dock { Self.rest(dock) }
        page.load(URLRequest(url: URL(string: "\(DemoFiles.scheme)://demo/")!))
    }

    /// The rest of the app's box is greyed by the page (demo.js). These the app always draws as they are on a paired computer.
    private static func rest(_ view: UIView) {
        let off = 0.4  // --opacity-disabled
        for part in view.subviews {
            if ["box.voice", "box.orb"].contains(part.accessibilityIdentifier) {
                part.alpha = off
                part.isUserInteractionEnabled = false
                part.accessibilityTraits.insert(.notEnabled)
            } else {
                rest(part)
            }
        }
    }

    /// Only the demo's own files load here. A link the person presses opens outside, as over a paired computer.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if [DemoFiles.scheme, "about", "blob", "data"].contains(url.scheme ?? "") { return .allow }
        if action.navigationType == .linkActivated, url.scheme == "https" { await UIApplication.shared.open(url) }
        return .cancel
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { box.reset() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { if !shown { Task { await watchPaint() } } }

    /// A finished load is still a blank page (FireScreen, `watchPaint`): the demo shows once a chat's words stand in it. Six seconds at most.
    private func watchPaint() async {
        let end = Date().addingTimeInterval(6)
        while Date() < end {
            if (try? await page.evaluateJavaScript("document.querySelector('.fm-transcript-viewport')?.innerText.trim().length > 40")) as? Bool == true { break }
            try? await Task.sleep(nanoseconds: 60_000_000)
        }
        shown = true
    }

    func webView(
        _ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo,
        type: WKMediaCaptureType
    ) async -> WKPermissionDecision { .deny }
}

/// The page's one word to the app (demo.js, `/api/phone/pair`).
private final class DemoPair: NSObject, WKScriptMessageHandler {
    private let pressed: () -> Void
    init(_ pressed: @escaping () -> Void) { self.pressed = pressed }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) { pressed() }
}

/// The page's files, out of the app.
final class DemoFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "fire-demo"
    private static let folder = Bundle.main.url(forResource: "fire-demo", withExtension: nil)
    private static let types = [
        "html": "text/html", "js": "text/javascript", "mjs": "text/javascript", "css": "text/css", "svg": "image/svg+xml",
        "json": "application/json", "webp": "image/webp", "png": "image/png", "woff2": "font/woff2", "woff": "font/woff",
        "ttf": "font/ttf", "ogg": "audio/ogg", "wasm": "application/wasm",
    ]

    static func text(_ name: String) -> String {
        folder.flatMap { try? String(contentsOf: $0.appendingPathComponent(name), encoding: .utf8) } ?? "null"
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let folder = Self.folder?.appendingPathComponent("page").standardizedFileURL else { return }
        let file = folder.appendingPathComponent(url.path == "/" || url.path.isEmpty ? "index.html" : url.path).standardizedFileURL
        let data = file.path.hasPrefix(folder.path + "/") ? try? Data(contentsOf: file) : nil
        let head = ["Content-Type": Self.types[file.pathExtension] ?? "application/octet-stream", "Content-Length": "\(data?.count ?? 0)"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: head)!)
        task.didReceive(data ?? Data())
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
