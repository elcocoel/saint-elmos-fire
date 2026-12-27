import SwiftUI
import UIKit
import WebKit

@main
struct FirePhoneApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var phone = Phone.shared
    @Environment(\.scenePhase) private var phase

    /// Before anything reads the pairing.
    init() { Vault.launched() }

    var body: some Scene {
        WindowGroup {
            Root()
                .environmentObject(phone)
                .onOpenURL { phone.open($0) }
        }
        #if !FIRE_STORE
            .onChange(of: phase) { _, now in
                if now == .active { phone.checkForUpdate() }
            }
        #endif
    }
}

struct Root: View {
    @EnvironmentObject private var phone: Phone
    @Environment(\.accessibilityReduceMotion) private var still
    @StateObject private var splash = Splash()
    @Environment(\.scenePhase) private var phase
    /// The device's own light or dark, for System, while the launch picture is there.
    @State private var device: ColorScheme?

    /// One choice for the whole window, the page's the same as the splash's before it: the clock and battery keep their
    /// ink as one gives way to the other, and the keyboard and the menus go with the page. System is said outright over
    /// the picture: with nothing said, iOS gives the clock the ink that suits what is behind it, and changes it there.
    private var scheme: ColorScheme? {
        (splash.up ? splash.scheme : phone.pageScheme) ?? (splash.gone ? nil : device)
    }

    /// Read from the screen: what is said to the window reaches its scene too.
    private static var deviceLook: ColorScheme? {
        let scene = UIApplication.shared.connectedScenes.lazy.compactMap { $0 as? UIWindowScene }.first
        return scene.flatMap { ColorScheme($0.screen.traitCollection.userInterfaceStyle) }
    }

    var body: some View {
        ZStack {
            if let pairing = phone.pairing {
                // The screen is the Mac's key and this phone's device id (and its token, for a fresh pairing):
                // learning a route or a name updates it in place, never reloads the page.
                FireScreen(pairing: pairing, splash: splash).id([pairing.identity, pairing.token])
            }
            if !splash.gone {
                // Faded by its opacity: a removed web view is gone at once, whatever its transition.
                // No hit-testing or accessibility modifier here: either one takes the page's safe areas as it fades.
                SplashScreen(splash: splash)
                    .opacity(splash.up ? 1 : 0)
                    .animation(still ? nil : .easeOut(duration: 0.7), value: splash.up)
            }
            if phone.pairing == nil {
                // Its own place on top: one that leaves falls behind the others and would be cut, not faded.
                PairScreen(splash: splash).transition(.opacity.animation(.easeOut(duration: 0.25))).zIndex(1)
            }
        }
        .preferredColorScheme(scheme)
        .onChange(of: phase, initial: true) { _, _ in device = Self.deviceLook }
        // From the pairing screen the same page goes on; any other change of Mac begins a new one.
        .onChange(of: phone.pairing.map { [$0.identity, $0.token] }) { old, now in
            if old == nil { splash.paired() } else { splash.open(pairing: now == nil) }
        }
        .confirmationDialog(
            phone.pairing.map { "Forget \($0.name)?" } ?? "", isPresented: $phone.askingToForget,
            titleVisibility: .visible
        ) {
            Button("Forget", role: .destructive) { phone.forget() }
                .accessibilityIdentifier("forget.confirm")
        } message: {
            Text("Pair again with a new code from the Mac.")
        }
        #if !FIRE_STORE
            .alert(
                phone.update.map { "Fire build \($0.build) is ready" } ?? "", isPresented: $phone.offeringUpdate
            ) {
                Button("Install") { phone.installUpdate() }
                    .accessibilityIdentifier("update.install")
                Button("Later", role: .cancel) {}
            } message: {
                Text("It installs once Fire is closed.")
            }
            .overlay(alignment: .bottom) {
                if phone.installing {
                    // iOS 26 waits for the running app to close before it installs the new build.
                    LinePill(text: "Close Fire to finish the update")
                        .padding(.horizontal, 20)
                        .padding(.bottom, 56)
                        .accessibilityIdentifier("update.close")
                }
            }
        #endif
    }
}

/// The phone's one state: which Mac it's paired with, and the pairing in flight.
@MainActor
final class Phone: ObservableObject {
    static let shared = Phone()

    @Published private(set) var pairing: Pairing?
    /// The pairing screen's one line; nil shows the default.
    @Published var pairLine: String?
    @Published private(set) var pairingInFlight = false
    @Published var askingToForget = false
    /// The light or dark Fire's page has on this device; nil for System.
    @Published var pageScheme: ColorScheme?
    #if !FIRE_STORE
        /// A newer build on the updates page, and whether its question is up.
        @Published private(set) var update: AvailableUpdate?
        @Published var offeringUpdate = false
        /// The install was started: iOS waits for Fire to close.
        @Published private(set) var installing = false
        private var updateChecked: Date?
        private var updateDeclined: Int?
    #endif
    private let noteSeconds: Double

    init(pairing: Pairing? = Vault.pairing, noteSeconds: Double = 6) {
        self.pairing = pairing
        self.noteSeconds = noteSeconds
        updateShortcut()
    }

    #if !FIRE_STORE
        /// On coming to the front, at most every 30 minutes: the manifest's build against this app's own.
        func checkForUpdate() {
            guard !installing, !offeringUpdate, updateChecked.map({ Date().timeIntervalSince($0) > 1800 }) ?? true else { return }
            updateChecked = Date()
            Task {
                let bundleID = Bundle.main.bundleIdentifier ?? ""
                guard let found = await AvailableUpdate.check(own: FireLink.build, bundleID: bundleID) else { return }
                update = found
                // "Later" holds for this build until Fire is opened again.
                if updateDeclined != found.build { offeringUpdate = true }
                updateDeclined = found.build
            }
        }

        /// Starts the install (iOS asks to confirm), then asks for Fire to be closed.
        func installUpdate() {
            guard let update else { return }
            Task {
                if await UIApplication.shared.open(update.install) { installing = true }
            }
        }
    #endif

    /// A firephone:// link, from the camera, the Camera app, a paste or `simctl openurl`.
    func open(_ url: URL) {
        guard let link = PairingLink(url) else {
            if url.scheme == "firephone" { say("Not a Fire pairing link.") }
            return
        }
        Task { await pair(link) }
    }

    func pair(_ link: PairingLink) async {
        guard !pairingInFlight else { return }
        pairingInFlight = true
        pairLine = "Pairing with \(link.name)…"
        defer { pairingInFlight = false }
        // The first reach on the Wi-Fi may wait on iOS's local network question: try for a little while.
        // The ticket goes the same way the page will: the QR's address, then its relay, through the app's tunnel.
        let tunnel: Tunnel
        let door: Door
        do {
            var routes: [Route] = [.direct(link.host, link.port)]
            if let relay = link.relay { routes.append(.relay(relay)) }
            let authority = "\(link.host.contains(":") ? "[\(link.host)]" : link.host):\(link.port)"
            tunnel = try Tunnel(authority: authority, book: RouteBook(routes))
            door = Door(host: link.host, port: link.port, fingerprint: link.fingerprint, proxy: try await tunnel.start())
        } catch {
            say(Self.words(.unreachable, name: link.name))
            return
        }
        defer {
            tunnel.stop()
            door.invalidate()
        }
        var last: Door.Failure = .unreachable
        for attempt in 0..<4 {
            do {
                let paired = try await door.pair(link, deviceName: UIDevice.current.name, deviceID: Vault.deviceID)
                if let old = pairing, old.fingerprint != paired.fingerprint {
                    await old.websiteDataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
                }
                guard Vault.savePairing(paired) else { last = .refused("Keychain"); break }
                pairLine = nil
                pairing = paired
                updateShortcut()
                return
            } catch let failure as Door.Failure {
                last = failure
                guard failure == .unreachable, attempt < 3 else { break }
                try? await Task.sleep(nanoseconds: 1_500_000_000)
            } catch { last = .refused(error.localizedDescription) }
        }
        say(Self.words(last, name: link.name))
    }

    /// How a pairing ended. Over Fire's page the line is a passing note: the paired Mac is still there. Nothing waits
    /// for the note to go, a new code least of all.
    private func say(_ words: String) {
        pairLine = words
        guard pairing != nil else { return }
        Task {
            try? await Task.sleep(nanoseconds: UInt64(noteSeconds * 1_000_000_000))
            if pairLine == words { pairLine = nil }
        }
    }

    static func words(_ failure: Door.Failure, name: String) -> String {
        switch failure {
        case .ticketUsed: return "Code used. Show a new one."
        case .ticketExpired: return "Code expired. Show a new one."
        case .wrongMac: return "Not the Mac in the code."
        case .unreachable: return "Can't reach \(name). Same Wi-Fi?"
        case .revoked, .unauthorized: return "Unpaired from \(name). Pair again."
        case .misdirected: return "Can't reach \(name). Same Wi-Fi?"
        case .refused(let why): return "\(name) said no (\(why))."
        }
    }

    /// The Mac's word on its routes, folded into the pairing in place. Never re-saves a pairing that was forgotten or
    /// replaced meanwhile: the one in the Keychain must still be the one that asked.
    func learned(_ answer: SessionAnswer, verifiedAt address: String?, for identity: String) {
        guard let current = pairing, current.identity == identity,
              let stored = Vault.pairing, stored.identity == identity, stored.token == current.token,
              let next = current.learning(answer, verifiedAt: address), Vault.savePairing(next)
        else { return }
        pairing = next
        updateShortcut()
        #if targetEnvironment(simulator)
            NSLog("FirePhone reach: learned name=%@ lan=%@ relay=%@ last=%@ label=%@", next.name, "\(next.lan ?? [])",
                  next.relayRoute?.absoluteString ?? "-", next.last ?? "-", next.authority)
        #endif
    }

    func forget() {
        let store = pairing?.websiteDataStore ?? .default()
        Vault.pairing = nil
        pairing = nil
        pairLine = nil
        LaunchTheme.forget()
        updateShortcut()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
    }

    /// Home-screen quick action: forget this Mac, from outside Fire's page.
    private func updateShortcut() {
        UIApplication.shared.shortcutItems =
            pairing.map {
                [
                    UIApplicationShortcutItem(
                        type: "forget", localizedTitle: "Forget \($0.name)", localizedSubtitle: nil,
                        icon: UIApplicationShortcutIcon(systemImageName: "xmark.circle"))
                ]
            } ?? []
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        if options.shortcutItem?.type == "forget" { Task { @MainActor in Phone.shared.askingToForget = true } }
        let config = UISceneConfiguration(name: nil, sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    func windowScene(
        _ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let forget = shortcutItem.type == "forget"
        if forget { Task { @MainActor in Phone.shared.askingToForget = true } }
        completionHandler(forget)
    }
}
