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
        (splash.up && !phone.demo ? splash.scheme : phone.pageScheme) ?? (splash.gone ? nil : device)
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
            if phone.pairing == nil || phone.pairingAnew {
                // Its own place on top: one that leaves falls behind the others and would be cut, not faded.
                PairScreen(splash: splash).transition(.opacity.animation(.easeOut(duration: 0.25))).zIndex(1)
                if phone.demo {
                    DemoScreen().transition(.opacity.animation(.easeOut(duration: 0.25))).zIndex(2)
                }
            }
        }
        .preferredColorScheme(scheme)
        .onChange(of: phase, initial: true) { _, now in
            device = Self.deviceLook
            guard now == .active else { return }
            Goodbyes.shared.look()
            Task { await Notify.shared.active() }
        }
        // From the pairing screen the same page goes on; any other change of Mac begins a new one.
        .onChange(of: phone.pairing.map { [$0.identity, $0.token] }) { old, now in
            if old == nil || (now != nil && splash.pairing) { splash.paired() } else { splash.open(pairing: now == nil) }
        }
        .confirmationDialog(
            phone.pairing.map { "Forget \($0.name)?" } ?? "", isPresented: $phone.askingToForget,
            titleVisibility: .visible
        ) {
            Button("Forget", role: .destructive) { phone.forget() }
                .accessibilityIdentifier("forget.confirm")
        } message: {
            Text("Pair again with a new code from your computer.")
        }
        .confirmationDialog(
            phone.pairing.map { "Replace \($0.name)?" } ?? "", isPresented: $phone.askingToReplace,
            titleVisibility: .visible
        ) {
            Button("Replace", role: .destructive) { phone.replace() }
                .accessibilityIdentifier("replace.confirm")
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
    /// The code that waits for the phone's local network, which is off for Fire: read again on the way back from Settings.
    @Published private(set) var networkOff: PairingLink?
    @Published var askingToForget = false
    /// Another computer's code came: the one paired is given up only after a yes.
    @Published var askingToReplace = false
    private var replacement: PairingLink?
    /// The demo is open, in place of a computer.
    @Published var demo = Trial.demo
    /// The pairing screen is open for another Mac. The one paired stays until the new code has paired.
    @Published var pairingAnew = false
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
        demo = false  // what becomes of the code is said on the pairing screen
        guard let link = PairingLink(url) else {
            if url.scheme == "firephone" { notFires() }
            return
        }
        take(link)
    }

    /// A code from anywhere: a link, the camera, a paste. It pairs, unless it would replace another computer: that is asked.
    func take(_ link: PairingLink) {
        askingToReplace = replaces(link)
        replacement = askingToReplace ? link : nil
        if !askingToReplace { Task { await pair(link) } }
    }

    /// The yes to the question.
    func replace() {
        guard let link = replacement else { return }
        replacement = nil
        Task { await pair(link) }
    }

    /// A computer is its key, whatever address or name the code gives.
    private func replaces(_ link: PairingLink) -> Bool {
        pairing.map { Pin.normalize($0.fingerprint) != Pin.normalize(link.fingerprint) } ?? false
    }

    /// The camera read some other code. The line goes back to what to do by itself.
    func notFires() {
        guard !pairingInFlight else { return }
        networkOff = nil
        say("That is not a Fire code.", passes: true)
    }

    /// Fire's own page in Settings, where the camera's and the local network's switches are.
    static func openSettings() { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }

    /// Back in Fire: the local network may be on now.
    func cameBack() {
        if let link = networkOff { Task { await pair(link) } }
    }

    /// The code being tried, and a newer one that came meanwhile: the newest is the one that counts.
    private var trying: (link: PairingLink, stop: () -> Void)?
    private var newer: PairingLink?
    var codeBeingTried: PairingLink? { trying?.link }

    func pair(_ link: PairingLink) async {
        guard !pairingInFlight else {
            // The same code again changes nothing: it is being tried.
            guard link != (newer ?? trying?.link) else { return }
            newer = link
            trying?.stop()
            return
        }
        pairingInFlight = true
        var next: PairingLink? = link
        while let link = next {
            newer = nil
            let before = pairing?.identity
            await attempt(link)
            next = newer
            // The older code paired after all: the newer one would now replace that computer.
            if let link = next, pairing?.identity != before, replaces(link) {
                next = nil
                take(link)
            }
        }
        (trying, newer) = (nil, nil)
        pairingInFlight = false
    }

    private func attempt(_ link: PairingLink) async {
        trying = (link, {})
        networkOff = nil
        pairLine = "Pairing…"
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
            if newer == nil { say(Self.words(.unreachable, paired: pairing != nil)) }
            return
        }
        trying = (link, door.invalidate)
        defer {
            trying = (link, {})
            tunnel.stop()
            door.invalidate()
        }
        var last: Door.Failure = .unreachable
        var tries = 0, asked = false
        while newer == nil {
            do {
                let paired = try await door.pair(link, deviceName: UIDevice.current.name, deviceID: Vault.deviceID)
                if let old = pairing, old.fingerprint != paired.fingerprint {
                    await old.websiteDataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
                }
                let held = Vault.pairing
                guard Vault.savePairing(paired) else { last = .refused("Keychain"); break }
                replaced(held, by: paired)
                Notify.shared.paired()
                pairLine = nil
                pairing = paired
                (demo, pairingAnew) = (false, false)
                updateShortcut()
                return
            } catch {
                last = error as? Door.Failure ?? .refused(error.localizedDescription)
                guard last == .unreachable, newer == nil else { break }
                // iOS is asking about the local network: the answer is waited for, and then it is tried anew.
                if !asked, await answered() {
                    (asked, tries) = (true, 0)
                    continue
                }
                tries += 1
                guard tries < 4 else { break }
                try? await Task.sleep(nanoseconds: 1_500_000_000)
            }
        }
        guard newer == nil else { return }  // it says how it ended
        if last == .unreachable, tunnel.networkOff || Trial.networkOff {
            networkOff = link
            say("Local network is off.")
        } else {
            say(Self.words(last, paired: pairing != nil))
        }
    }

    /// Another computer took the place of the one the phone had: that one hears goodbye, as after Forget. The same
    /// computer again is no goodbye: it knows the phone by its new pairing.
    func replaced(_ old: Pairing?, by new: Pairing) {
        guard let old, Pin.normalize(old.fingerprint) != Pin.normalize(new.fingerprint) else { return }
        Goodbyes.shared.say(old)
    }

    /// Whether a question of iOS's stood over Fire, once it is gone.
    private func answered() async -> Bool {
        guard UIApplication.shared.applicationState == .inactive else { return false }
        for _ in 0..<240 where UIApplication.shared.applicationState != .active { try? await Task.sleep(nanoseconds: 250_000_000) }
        return true
    }

    /// How a pairing ended. Over Fire's page the line is a passing note: the paired Mac is still there. Nothing waits
    /// for the note to go, a new code least of all.
    private func say(_ words: String, passes: Bool = false) {
        pairLine = words
        guard passes || pairing != nil else { return }
        Task {
            try? await Task.sleep(nanoseconds: UInt64(noteSeconds * 1_000_000_000))
            // Someone gone to Settings from the note finds the code still waiting.
            guard pairLine == words, networkOff == nil || UIApplication.shared.applicationState == .active else { return }
            (pairLine, networkOff) = (nil, nil)
        }
    }

    static func words(_ failure: Door.Failure, paired: Bool) -> String {
        switch failure {
        case .ticketUsed, .ticketExpired, .revoked, .unauthorized: return "That code is old. Scan the new one."
        // Another key at the code's address: this Wi-Fi has another device there.
        case .unreachable, .misdirected, .wrongMac:
            return paired ? "Can't reach the new computer." : "Can't reach your computer. Same Wi-Fi?"
        case .refused: return "Scan the code again."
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
        // One the Mac ended has its goodbye already (revoked, below).
        if let pairing, Vault.pairing?.token == pairing.token { Goodbyes.shared.say(pairing) }
        Vault.pairing = nil
        Notify.shared.paired()
        pairing = nil
        (pairingAnew, askingToReplace) = (false, false)
        pairLine = nil
        LaunchTheme.forget()
        updateShortcut()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
    }

    /// The Mac removed this phone. The line says so over what is on screen; the pairing itself is over for good, so the
    /// next start is the pairing screen, whether the Mac can be reached then or not.
    func revoked(_ old: Pairing) {
        guard let kept = Vault.pairing, kept.identity == old.identity, kept.token == old.token else { return }
        Vault.pairing = nil
        Notify.shared.paired()
        LaunchTheme.forget()
        updateShortcut()
        old.websiteDataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        Goodbyes.shared.say(old)
    }

    /// Home-screen quick action: forget this Mac, from outside Fire's page.
    private func updateShortcut() {
        UIApplication.shared.shortcutItems =
            Vault.pairing.map {
                [
                    UIApplicationShortcutItem(
                        type: "forget", localizedTitle: "Forget \($0.name)", localizedSubtitle: nil,
                        icon: UIApplicationShortcutIcon(systemImageName: "xmark.circle"))
                ]
            } ?? []
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        Notify.shared.launched()  // before iOS says which notification opened Fire
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken address: Data) {
        Notify.shared.registered(address)
    }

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
