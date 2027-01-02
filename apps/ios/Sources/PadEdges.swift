import SwiftUI
import UIKit
import WebKit

/// The tablet layout's top band on an iPad: the space the status bar (and, in a window, the window controls) takes above the page. The page
/// stays below it, so nothing of Fire's ever enters it; the band is the theme's bar colour with the theme's hairline
/// along its bottom, where the app starts. Both come from the page's own tokens (--surface-card, the bar colour of
/// the rail, panel and tab bar; --hairline; --stroke) and follow the theme and its mode. The page runs on under the home indicator and lays its usage
/// line there itself (packages/side-pane/src/shell.css, "the iPad's foot"), clear of the screen's rounded corners.
@MainActor
struct PadTopBand: View {
    @ObservedObject var edges: PadEdges
    var body: some View {
        GeometryReader { geo in
            VStack(spacing: 0) {
                // The hairline is translucent: it lies over the band, as it lies over a surface in the page.
                Color(uiColor: edges.band)
                    .overlay(alignment: .bottom) { Color(uiColor: edges.line).frame(height: edges.stroke) }
                    .frame(height: geo.safeAreaInsets.top)
                Spacer(minLength: 0)
            }
            .ignoresSafeArea(.container, edges: .top)
        }
        .ignoresSafeArea(.container, edges: .horizontal)  // over a strip along one side too
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        // A window resized, maximised or brought back to full screen: its corners and its safe areas change with it.
        .onGeometryChange(for: [CGFloat].self) { geo in
            [geo.size.width, geo.size.height, geo.safeAreaInsets.top, geo.safeAreaInsets.bottom]
        } action: { _ in
            DispatchQueue.main.async { edges.measureCorner() }
        }
    }
}

@MainActor
final class PadEdges: NSObject, ObservableObject, WKScriptMessageHandler {
    @Published private(set) var band: UIColor = .systemBackground
    @Published private(set) var line: UIColor = .separator
    @Published private(set) var stroke: CGFloat = 1
    /// The page whose foot follows the window's corners.
    weak var webView: WKWebView?
    private var corner: CGFloat?

    init(_ controller: WKUserContentController) {
        super.init()
        let world = WKContentWorld.world(name: "Fire iPad edges")
        controller.add(self, contentWorld: world, name: "fireEdges")
        controller.addUserScript(WKUserScript(source: Self.observe, injectionTime: .atDocumentEnd,
                                              forMainFrameOnly: true, in: world))
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let said = message.body as? [String: Any] else { return }
        if let text = said["band"] as? String, let color = Self.color(text) { band = color }
        if let text = said["line"] as? String, let color = Self.color(text) { line = color }
        if let width = said["stroke"] as? Double, width > 0 { stroke = CGFloat(width) }
        tellCorner()  // a page loaded again starts from the screen's data (ScreenCorner); the window's reading wins
    }

    /// The window's corner radius, read from the scene (iOS 26): on iPadOS 26 the app is a window even when it fills
    /// the screen, with the window's own rounded corners and its resize grip at the bottom right, inside the bottom
    /// safe area. Full Screen Apps reads the screen's own radius (18 on a 12.9-inch, 30 on a 13-inch, as
    /// screen-corners.json has it); a window reads the window's (32), which also clears the grip. Told to the page as
    /// --fm-screen-corner, the inset the usage line keeps from the bottom corners (shell.css, "the iPad's foot").
    /// A phone whose screen is not in that file is read too, again for each of its screens (a folding phone has two): the
    /// ones in it keep what it says.
    func measureCorner() {
        guard #available(iOS 26.0, *), let window = webView?.window,
              FireLayout.device == .pad || ScreenCorner.radius(size: window.screen.fixedCoordinateSpace.bounds.size) == nil else { return }
        let radius = Self.cornerRadius(of: window)
        guard radius > 0, radius != corner else { return }
        corner = radius
        tellCorner()
    }

    /// A view in the window's bottom-left corner whose corners are concentric with the window's has the window's
    /// radius there.
    @available(iOS 26.0, *)
    static func cornerRadius(of window: UIWindow) -> CGFloat {
        let side: CGFloat = 200
        let probe = UIView(frame: CGRect(x: 0, y: window.bounds.height - side, width: side, height: side))
        probe.isUserInteractionEnabled = false
        probe.alpha = 0
        probe.cornerConfiguration = .uniformCorners(radius: .containerConcentric())
        window.addSubview(probe)
        defer { probe.removeFromSuperview() }
        probe.layoutIfNeeded()
        return probe.effectiveRadius(corner: .bottomLeft)
    }

    private func tellCorner() {
        guard let corner, let webView else { return }
        webView.evaluateJavaScript("document.documentElement.style.setProperty('--fm-screen-corner', '\(corner)px');")
    }

    /// A colour as getComputedStyle gives it: "rgb(r, g, b)", "rgba(r, g, b, a)", "rgb(r g b / a)" (0–255), or
    /// "color(srgb r g b / a)" (0–1).
    static func color(_ text: String) -> UIColor? {
        guard let open = text.firstIndex(of: "("), let close = text.lastIndex(of: ")") else { return nil }
        let parts = text[text.index(after: open)..<close]
            .split(whereSeparator: { " ,/".contains($0) }).compactMap { Double($0) }
        guard parts.count >= 3 else { return nil }
        let scale: Double = text.hasPrefix("color(") ? 1 : 255
        return UIColor(red: parts[0] / scale, green: parts[1] / scale, blue: parts[2] / scale,
                       alpha: parts.count > 3 ? parts[3] : 1)
    }

    private static let observe = """
    (() => {
      const root = document.documentElement;
      // One quiet probe beside the page (outside its React root), reading the theme's bar colour, hairline and stroke.
      const probe = document.createElement('span');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText = 'position:fixed;width:0;height:0;visibility:hidden;pointer-events:none;' +
        'background-color:var(--surface-card);color:var(--hairline);border-top-style:solid;border-top-width:var(--stroke)';
      document.body.append(probe);
      let said = '';
      let pending = false;
      function tell() {
        pending = false;
        const style = getComputedStyle(probe);
        const now = {band: style.backgroundColor, line: style.color,
                     stroke: parseFloat(style.borderTopWidth) || 0};
        const text = JSON.stringify(now);
        if (text === said) return;
        said = text;
        window.webkit.messageHandlers.fireEdges.postMessage(now);
      }
      function soon() { if (!pending) { pending = true; requestAnimationFrame(tell); } }
      new MutationObserver(soon).observe(root, {attributes: true});
      new MutationObserver(soon).observe(document.head, {childList: true, subtree: true, characterData: true});
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', soon);
      soon();
    })();
    """
}

/// The screen's corner radius, told to the page as --fm-screen-corner so a foot in the home indicator's band keeps its
/// contents clear of the rounded corners. The radius is data (Resources/screen-corners.json: each device family's
/// reading, keyed by its portrait size in points); a screen not listed tells the page nothing, and the page falls back
/// to the band's own height. The iPhone keeps it; on iOS 26 the iPad replaces it with its window's own reading
/// (PadEdges.measureCorner) as soon as the window is laid out, and so does a phone that is not listed. The list decides
/// nothing about the layout; it stays for iOS 17 to 25, where nothing tells the corner, and so that the iPhones in it look as
/// they did.
@MainActor
enum ScreenCorner {
    static func script() -> WKUserScript? {
        guard let radius = radius() else { return nil }
        return WKUserScript(
            source: "document.documentElement.style.setProperty('--fm-screen-corner', '\(radius)px');",
            injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    /// The screen the app's window is on.
    static var screen: CGSize {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return (scene?.screen ?? UIScreen.main).fixedCoordinateSpace.bounds.size
    }

    static func radius(size: CGSize? = nil, bundle: Bundle = .main) -> Double? {
        guard let url = bundle.url(forResource: "screen-corners", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return nil }
        return radius(size: size ?? screen, table: data)
    }

    static func radius(size: CGSize, table: Data) -> Double? {
        struct Table: Decodable {
            struct Screen: Decodable { let radius: Double }
            let screens: [String: Screen]
        }
        let key = "\(Int(min(size.width, size.height).rounded()))x\(Int(max(size.width, size.height).rounded()))"
        guard let screens = try? JSONDecoder().decode(Table.self, from: table).screens,
              let radius = screens[key]?.radius, radius > 0 else { return nil }
        return radius
    }
}
