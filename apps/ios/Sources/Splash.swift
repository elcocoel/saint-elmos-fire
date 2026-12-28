import CoreText
import SwiftUI
import UIKit
import WebKit

/// Fire's launch screen on the iPhone and iPad: the Mac app's own page, prints and script
/// (apps/mac/Resources/fire-splash, bundled from there), in the theme this device last saw in Fire's page. It covers
/// the page until that has painted. Until the Mac answers it is the connecting screen, and with no Mac paired it is the
/// pairing screen: the same page, with the record print.
@MainActor
final class Splash: NSObject, ObservableObject, WKNavigationDelegate, WKScriptMessageHandler {
    /// The splash is over the page.
    @Published private(set) var up = true
    /// It has faded, and its web view is let go.
    @Published private(set) var gone = false
    /// The print has been drawn; until then the launch ground stands alone.
    @Published private(set) var drawn = false
    /// The light or dark the user saved in Fire, for the status bar; nil for System. Only ever from what was saved: the
    /// system's own answer follows this one, so a choice that read it would change its mind for ever. It holds while the
    /// splash is up; from then on it is the page's own word (Phone.pageScheme).
    @Published private(set) var scheme: ColorScheme?
    private var saved: ColorScheme?
    /// What the system's launch screen showed, whatever mode the theme asks for, until the print stands over it. Then the
    /// theme's own: turning the device bares what is behind the page.
    @Published private(set) var ground = launchGround
    /// Where the page has put things, and its colours; nil until the print is drawn.
    @Published private(set) var places: Places?
    /// What there is to say about the Mac, in the line's place.
    @Published private(set) var line: FireLink.Line?
    /// What the line takes over one line's height; the page gives it from the print's.
    private var more: CGFloat = 0
    private(set) var view: WKWebView?
    /// It is the pairing screen; with a Mac still paired, until another code has paired or the person goes back.
    private(set) var pairing = false
    private var drawnAt = Date()
    private var began = Date()

    /// Never a flash: a print that came up stays this long.
    private static let hold: TimeInterval = 0.9
    /// A page that is there first waits this long for the print, from the launch.
    private static let patience: TimeInterval = 2.5
    private static let folder = Bundle.main.url(forResource: "fire-splash", withExtension: nil)
    private static var launchGround: UIColor {
        UIColor(named: "LaunchGround")?.resolvedColor(with: .current) ?? .systemBackground
    }

    override init() {
        super.init()
        if let type = Self.folder?.appendingPathComponent("brand/Syne-Medium.ttf") {
            CTFontManagerRegisterFontsForURL(type as CFURL, .process, nil)
        }
        open(pairing: Vault.pairing == nil)
    }

    /// The page from its first frame: a launch, or the pairing screen.
    func open(pairing: Bool) {
        self.pairing = pairing
        (up, gone, drawn, scheme, ground, places, line) = (true, false, false, nil, Self.launchGround, nil, nil)
        (view, began, more) = (nil, Date(), 0)
        guard let folder = Self.folder else { return }
        func text(_ name: String) -> String {
            (try? String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8)) ?? ""
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "places")
        // The same choice as on the other shells (launch.js), before the page's first frame.
        let theme = LaunchTheme.saved
        saved = LaunchTheme.scheme(in: theme)
        let given = [theme, text("themes.json"), text("eight.json")]
        let list = (try? JSONEncoder().encode(given)).map { String(decoding: $0, as: UTF8.self) } ?? "['','','']"
        config.userContentController.addUserScript(WKUserScript(source: text("launch.js") + """
            ;(function () {
              var given = \(list), dark = matchMedia('(prefers-color-scheme: dark)');
              if (\(pairing)) try {
                given[2] = JSON.stringify(JSON.parse(given[2]).filter(function (print) { return print.id === 'love'; }));
              } catch (error) {}
              function look() { return fireLaunch(given[0], given[1], given[2], dark.matches); }
              function tell() { if (window.FireSplash) webkit.messageHandlers.places.postMessage(FireSplash.places()); }
              window.FIRE_LAUNCH = look();
              // Room under the line for the pairing screen's row (PairScreen.swift), as the Mac keeps for its buttons.
              if (\(pairing)) document.documentElement.style.setProperty('--room', '\(Newcomer.room)');
              dark.addEventListener('change', function () {
                if (!window.FireSplash) return;
                var now = look();
                FIRE_LAUNCH.mode = now.mode;
                FIRE_LAUNCH.colours = now.colours;
                FireSplash.colours(now.colours);
                tell();
              });
              // The window's size, the print's, or the home indicator's room changed.
              addEventListener('DOMContentLoaded', function () {
                var indicator = document.body.appendChild(document.createElement('div')), watch = new ResizeObserver(tell);
                indicator.style.cssText = 'position:fixed;visibility:hidden;width:1px;height:env(safe-area-inset-bottom)';
                [document.documentElement, document.getElementById('print'), indicator].forEach(function (box) { watch.observe(box); });
              });
            })();
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = .clear
        web.isUserInteractionEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.accessibilityIdentifier = "fire.splash"
        web.loadFileURL(folder.appendingPathComponent("index.html"), allowingReadAccessTo: folder)
        view = web
    }

    /// The code was read and its Mac said yes: the same page goes on as the connecting screen.
    func paired() {
        pairing = false
        status()
    }

    /// Back from the pairing screen with the Mac still paired: to its page, or to the opening picture while there is none.
    func back(to page: Bool, line: FireLink.Line?) {
        guard pairing else { return }
        if page {
            pairing = false
            giveWay()
        } else {
            open(pairing: false)
            say(line)
        }
    }

    /// The line about the Mac; nil when there is none, and the page says it is starting.
    func say(_ next: FireLink.Line?) {
        guard up, !pairing, next != line else { return }
        line = next
        if next == nil { grow(by: 0) }
        status()
    }

    /// The line stands in more lines than one, or in one again.
    func grow(by height: CGFloat) {
        guard height != more else { return }
        more = height
        tellMore()
    }

    private func tellMore() {
        view?.callAsyncJavaScript("FireSplash.more(height)", arguments: ["height": Double(more)], in: nil, in: .page)
    }

    /// The page's own line, while the app has none in its place.
    private func status() {
        let text = pairing || line != nil ? "" : "Starting…"
        view?.callAsyncJavaScript("FireSplash.progress(text)", arguments: ["text": text], in: nil, in: .page)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        status()
        if more > 0 { tellMore() }
        webView.callAsyncJavaScript("""
            await document.fonts.ready;
            while (!document.querySelector('.print canvas, .unprinted')) await new Promise(done => setTimeout(done, 8));
            await new Promise(done => { requestAnimationFrame(() => requestAnimationFrame(done)); setTimeout(done, 100); });
            return FireSplash.places();
            """, arguments: [:], in: nil, in: .page) { [weak self] answer in
            guard let self, self.up, webView === self.view, case .success(let answer) = answer else { return }
            self.place(answer)
            self.drawnAt = Date()
            self.drawn = true
        }
    }

    /// iOS lets go of a page that waits long in the background: it comes up again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard up, webView === view else { return }
        (drawn, places) = (false, nil)
        webView.reload()
    }

    /// The page's size or colours changed.
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if up, drawn, message.webView === view { place(message.body) }
    }

    private func place(_ said: Any?) {
        guard let now = Places(said) else { return }
        places = now
        if scheme != saved { scheme = saved }
        ground = UIColor(now.background)
    }

    /// Fire's page has painted: the print comes up and keeps its moment first.
    func finish() async {
        let mine = view
        while up, !drawn, mine != nil, mine === view, Date().timeIntervalSince(began) < Self.patience {
            try? await Task.sleep(nanoseconds: 30_000_000)
        }
        let left = drawn ? Self.hold - Date().timeIntervalSince(drawnAt) : 0
        if left > 0 { try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000)) }
        if mine === view { giveWay() }
    }

    func giveWay() {
        guard up, !pairing else { return }
        up = false
        Task {  // once it has faded
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            guard !up else { return }
            (view, places, line) = (nil, nil, nil)
            gone = true
        }
    }
}

/// What index.html's `places` says: where its print and its line stand, in points, and the theme's colours.
struct Places: Equatable {
    let size: CGSize
    let print: CGRect
    /// The line's place, down from the top to its foot, and the size of its type.
    let foot: CGRect
    let type: CGFloat
    let background: Color
    let text: Color
    let status: Color
    let accent: Color

    init?(_ said: Any?) {
        guard let said = said as? [String: Any], let foot = said["foot"] as? [String: Any] else { return nil }
        func number(_ from: [String: Any], _ name: String) -> CGFloat { (from[name] as? NSNumber).map { CGFloat(truncating: $0) } ?? 0 }
        let colours = said["colours"] as? [String: String] ?? [:]
        func colour(_ name: String, _ other: UIColor) -> Color {
            guard let hex = colours[name], hex.count == 7, let value = UInt32(hex.dropFirst(), radix: 16) else { return Color(other) }
            return Color(red: Double(value >> 16) / 255, green: Double(value >> 8 & 255) / 255, blue: Double(value & 255) / 255)
        }
        size = CGSize(width: number(said, "width"), height: number(said, "height"))
        type = number(foot, "size")
        self.foot = CGRect(x: number(foot, "left"), y: 0, width: number(foot, "width"), height: size.height - number(foot, "bottom"))
        let print = said["print"] as? [String: Any] ?? [:]
        self.print = CGRect(x: number(print, "left"), y: number(print, "top"), width: number(print, "width"), height: number(print, "height"))
        background = colour("background", .systemBackground)
        text = colour("text", .label)
        status = colour("status", .secondaryLabel)
        accent = colour("accent", .label)
    }
}

/// The splash over everything, and under it the launch ground: the same plain colour as the system's launch screen, so
/// the print fades in over what is already there.
struct SplashScreen: View {
    @EnvironmentObject private var phone: Phone
    @ObservedObject var splash: Splash
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ZStack {
            // Gone the moment the splash gives way: it would show through as the print fades.
            Color(splash.ground).opacity(splash.drawn && !splash.up ? 0 : 1)
                .animation(nil, value: splash.up)
                .animation(.linear(duration: 0.01).delay(still ? 0 : 0.3), value: splash.drawn)
            if let view = splash.view {
                SplashPage(view: view).id(ObjectIdentifier(view)).opacity(splash.drawn ? 1 : 0)
            }
            if let line = splash.line {
                OnSplash(splash: splash) { places in
                    SplashLine(text: line.text, places: places) {
                        if line.forget {
                            SplashButton(title: line.revoked ? "Pair again" : "Forget", id: "fire.forget", places: places) {
                                if line.revoked { phone.forget() } else { phone.askingToForget = true }
                            }
                        } else if line.settings {
                            SplashButton(title: "Settings", id: "fire.settings", places: places, action: Phone.openSettings)
                        } else if line.pair {
                            SplashButton(title: "Pair", id: "fire.pair", places: places) { phone.pairingAnew = true }
                        }
                    }
                }
                .transition(.opacity)
            }
        }
        .ignoresSafeArea()
        .overlay {
            if splash.drawn, let places = splash.places { ClockGround(colour: places.background).transition(.opacity) }
        }
        .animation(still ? nil : .easeOut(duration: 0.25), value: splash.drawn)
        .animation(.easeOut(duration: 0.16), value: splash.line)
    }
}

private struct SplashPage: UIViewRepresentable {
    let view: WKWebView
    func makeUIView(context: Context) -> WKWebView { view }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

/// Native pieces at the page's own places. They stand back while the page finds its new places as the device turns.
struct OnSplash<Content: View>: View {
    @ObservedObject var splash: Splash
    @ViewBuilder let content: (Places) -> Content

    var body: some View {
        GeometryReader { room in
            if let places = splash.places, splash.drawn {
                let there = abs(places.size.width - room.size.width) < 1 && abs(places.size.height - room.size.height) < 1
                ZStack(alignment: .topLeading) { content(places) }
                    .onPreferenceChange(LineGrowth.self) { height in MainActor.assumeIsolated { splash.grow(by: height) } }
                    .frame(width: places.size.width, height: places.size.height, alignment: .topLeading)
                    .opacity(there ? 1 : 0)
                    .animation(there ? .easeOut(duration: 0.2) : nil, value: there)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.25), value: splash.drawn)
        .ignoresSafeArea()
    }
}

/// The line in its place on the splash, in calm body text: the chats' own letter, at the size of Fire's body
/// token, in the quieter text colour its first run gives such a line. A button stands beside it when there is something to do.
struct SplashLine<Button: View>: View {
    let text: String
    let places: Places
    @ViewBuilder var button: Button
    @State private var more: CGFloat = 0

    private func words(_ text: String) -> some View {
        Text(text)
            .font(Font(UIFont.fire(FireLook.Letter.body)))
            .lineSpacing(FireLook.Letter.bodyLine - UIFont.fire(FireLook.Letter.body).lineHeight)
            .multilineTextAlignment(.center)
            .foregroundStyle(places.status)
            .accessibilityIdentifier("line.text")
    }

    var body: some View {
        HStack(spacing: 12) {
            ViewThatFits(in: .horizontal) {
                words(text).lineLimit(1)
                // Between its sentences, when each has room on a line of its own.
                words(text.replacingOccurrences(of: ". ", with: ".\n")).fixedSize()
                Balanced { words(text) }
            }
            .background(GeometryReader { box in Color.clear.preference(key: LineGrowth.self, value: LineGrowth.over(box.size.height)) })
            .onPreferenceChange(LineGrowth.self) { height in MainActor.assumeIsolated { more = height } }
            button.fixedSize()
        }
        // A button reaches evenly over and under the line's place, and moves nothing. The last of two lines stands where one
        // line does; the first is over it, in the height the page has given (FireSplash.more).
        .frame(height: places.type * 1.5)
        .offset(y: -more / 2)
        .frame(width: places.foot.width, height: places.foot.maxY, alignment: .bottom)
        .offset(x: places.foot.minX)
        .accessibilityElement(children: .contain)
    }
}

/// What the line's words take over one line's height: 0 on one line.
struct LineGrowth: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }

    static func over(_ height: CGFloat) -> CGFloat {
        let one = UIFont.fire(FireLook.Letter.body).lineHeight
        return max(0, ((height - one) / FireLook.Letter.bodyLine).rounded()) * FireLook.Letter.bodyLine
    }
}

/// Wrapped words in lines of about one length: as narrow as they stand in no more lines than they need.
struct Balanced: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let words = subviews.first else { return .zero }
        func size(_ width: CGFloat?) -> CGSize { words.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
        guard let room = proposal.width, room.isFinite, size(nil).width > room else { return size(nil) }
        let high = size(room).height
        var (narrow, wide) = (CGFloat.zero, room)
        while wide - narrow > 1 {
            let width = (narrow + wide) / 2
            if size(width).height > high + 0.5 { narrow = width } else { wide = width }
        }
        return CGSize(width: wide, height: high)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
}

/// Words on the splash, in the type of the page's own (the one under the mark).
struct SplashWords: View {
    let text: String
    let places: Places

    var body: some View {
        Text(text.uppercased())
            .font(.custom("Syne-Medium", fixedSize: places.type))
            .tracking(places.type * 0.055)
            .lineLimit(1)
            .foregroundStyle(places.text)
    }
}

/// A small text button beside the line, in its type.
struct SplashButton: View {
    let title: String
    let id: String
    let places: Places
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title.uppercased())
                .font(.custom("Syne-Medium", fixedSize: places.type))
                .tracking(places.type * 0.18)
                .foregroundStyle(places.text)
                .padding(.vertical, 8)
                .padding(.horizontal, 14)
                .background(Capsule().strokeBorder(places.accent, lineWidth: 1))
                .padding(.vertical, 8)
                .contentShape(Rectangle())
        }
        .accessibilityIdentifier(id)
    }
}

/// The theme Fire's page has on this device, kept for the next launch in the form launch.js reads (the engine's
/// fire_settings.json): the theme, the mode, and the theme's own compiled colours when the user made it.
@MainActor
final class LaunchTheme: NSObject, WKScriptMessageHandler {
    private static let key = "launch.theme"
    static var saved: String { UserDefaults.standard.string(forKey: key) ?? "" }
    static func forget() { UserDefaults.standard.removeObject(forKey: key) }

    /// The light or dark in what was kept, read as launch.js reads it; nil for System, and for anything else.
    nonisolated static func scheme(in saved: String) -> ColorScheme? {
        let kept = (try? JSONSerialization.jsonObject(with: Data(saved.utf8))) as? [String: Any]
        switch (kept?["values"] as? [String: Any])?["constellation.appearance.mode"] as? String {
        case "light": return .light
        case "dark": return .dark
        default: return nil
        }
    }

    /// The light or dark the page has now; nil for System.
    private let onMode: (ColorScheme?) -> Void

    /// The next launch wears it too; the demo's is gone with the demo.
    private let keeps: Bool

    init(_ controller: WKUserContentController, keeps: Bool = true, onMode: @escaping (ColorScheme?) -> Void) {
        self.onMode = onMode
        self.keeps = keeps
        super.init()
        let world = WKContentWorld.world(name: "Fire launch theme")
        controller.add(self, contentWorld: world, name: "fireTheme")
        controller.addUserScript(WKUserScript(source: Self.observe, injectionTime: .atDocumentEnd,
                                              forMainFrameOnly: true, in: world))
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        if let mode = (message.body as? [String: Any])?["mode"] as? String {
            onMode(mode == "dark" ? .dark : mode == "light" ? .light : nil)
        }
        guard keeps, let said = message.body as? String, said.utf8.count < 200_000 else { return }
        UserDefaults.standard.set(said, forKey: Self.key)
    }

    private static let observe = """
    (() => {
      const root = document.documentElement;
      const names = ['constellation.appearance.themeId', 'constellation.appearance.mode'], made = 'fire:made-themes:v1';
      let said = '', pending = 0, shows = null;
      // What it shows now, at once; a page still loading has not said.
      function show() {
        const mode = root.getAttribute('data-constellation-mode');
        if (mode === null || mode === shows) return;
        shows = mode;
        window.webkit.messageHandlers.fireTheme.postMessage({mode});
      }
      function tell() {
        pending = 0;
        const values = {};
        try {
          for (const name of names) { const value = localStorage.getItem(name); if (value) values[name] = value; }
          const own = JSON.parse(localStorage.getItem(made) || '[]').filter(t => t?.entry?.id === values[names[0]]);
          if (own.length) values[made] = JSON.stringify(own);
        } catch {}
        const text = JSON.stringify({values});
        if (text === said) return;
        said = text;
        window.webkit.messageHandlers.fireTheme.postMessage(text);
      }
      // The page marks its theme on the root; a moment later its storage has it too.
      new MutationObserver(() => { show(); clearTimeout(pending); pending = setTimeout(tell, 300); }).observe(root, {attributes: true});
      show();
      tell();
    })();
    """
}
