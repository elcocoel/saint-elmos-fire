import UIKit
import UserNotifications
import WebKit

/// Notifications with Fire closed, for the pairing whose person turned them on in Fire's Settings. Until then nothing is
/// asked of iOS or Apple, and nobody gets this phone's Apple address. From then on the address goes to the paired
/// computer alone, with every session (Door.session); off, Forget, Replace and Remove end it there and at Apple.
/// The page's end and the words between them: packages/fire-floor/src/notifications/phone-link.ts. What is worth a
/// notification the computer decides (engine/fire_engine/phone_notify.py).
@MainActor
final class Notify: NSObject {
    static let shared = Notify()
    /// Apple's notifications need the App Store's signing: a build from the updates page has no switch.
    #if FIRE_STORE || targetEnvironment(simulator)
        nonisolated static let offered = true
    #else
        nonisolated static let offered = false
    #endif
    nonisolated static let header = "X-Fire-Notify"

    /// Kept in the Keychain while it is on: for which pairing, and the address once Apple gave one.
    struct On: Codable, Equatable {
        var token: String
        var address: String?
    }

    /// Something changed, or a notification was pressed: the page asks again.
    var tell: () -> Void = {}
    /// The computer hears about a change with the next session: now.
    var look: () -> Void = {}
    /// The number of the notification pressed last, until the page took it.
    private var pressed: String?
    /// Turned on while iOS refuses: the person is in iOS's Settings for it.
    private var wanted = false
    private var center: UNUserNotificationCenter { .current() }

    var on: Bool { Vault.notify.map { $0.token == Vault.pairing?.token } ?? false }

    /// What a session of this pairing says.
    nonisolated static func address(for pairing: Pairing) -> String? {
        guard offered, let on = Vault.notify, on.token == pairing.token else { return nil }
        return on.address
    }

    func launched() {
        guard Self.offered else { return }
        center.delegate = self
        if on { register() }
    }

    /// Fire is in front: what the phone still shows is seen, and iOS may have been told otherwise meanwhile.
    func active() async {
        guard Self.offered, on || wanted else { return }
        let allowed = await center.notificationSettings().authorizationStatus
        if on {
            center.removeAllDeliveredNotifications()
            if allowed == .denied { off() } else if Vault.notify?.address == nil { register() }
        } else if allowed == .authorized { begin() }
        wanted = false
        tell()
    }

    // MARK: the page's words

    func answer(_ word: String) async -> Any? {
        switch word {
        case "on": await turnOn()
        case "off": off()
        case "state": break
        case "pressed":
            defer { pressed = nil }
            return pressed
        default: return nil
        }
        return ["on": on, "refused": await center.notificationSettings().authorizationStatus == .denied]
    }

    private func turnOn() async {
        switch await center.notificationSettings().authorizationStatus {
        case .denied:
            wanted = true
            Phone.openSettings()
        case .notDetermined:
            if (try? await center.requestAuthorization(options: [.alert, .sound])) == true { begin() }
        default: begin()
        }
    }

    private func begin() {
        guard let token = Vault.pairing?.token else { return }
        Vault.notify = On(token: token)
        register()
    }

    private func off() {
        wanted = false
        pressed = nil
        guard Vault.notify != nil else { return }
        Vault.notify = nil
        #if !targetEnvironment(simulator)
            UIApplication.shared.unregisterForRemoteNotifications()
        #endif
        center.removeAllDeliveredNotifications()
        look()
    }

    /// The pairing changed: notifications were the last one's.
    func paired() {
        if Vault.notify != nil, !on { off() }
    }

    // MARK: Apple's address

    private func register() {
        #if targetEnvironment(simulator)
            registered(Data(repeating: 0x5f, count: 32))  // a made-up one: a Simulator never asks Apple
        #else
            UIApplication.shared.registerForRemoteNotifications()
        #endif
    }

    func registered(_ address: Data) {
        guard on, var now = Vault.notify else { return }
        now.address = address.map { String(format: "%02x", $0) }.joined()
        guard now != Vault.notify else { return }
        Vault.notify = now
        look()
    }

    nonisolated static func number(_ said: [AnyHashable: Any]) -> String? {
        guard let number = said["number"] as? String, number.count == 32,
              number.allSatisfy({ $0.isASCII && $0.isHexDigit && !$0.isUppercase }) else { return nil }
        return number
    }
}

extension Notify: UNUserNotificationCenterDelegate {
    /// iOS calls these on the main thread and wants its answer there: the `async` forms give it on another, and the app stops.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler done: @escaping () -> Void) {
        let number = Self.number(response.notification.request.content.userInfo)
        MainActor.assumeIsolated {
            if let number {
                pressed = number
                tell()
            }
        }
        done()
    }

    /// Fire is open: a line on top, without a sound.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done(.banner)
    }
}

/// The paired computer's page, its main frame only, asks here.
final class NotifyDoor: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "fireNotify"
    private let ours: (WKSecurityOrigin) -> Bool

    private init(ours: @escaping (WKSecurityOrigin) -> Bool) { self.ours = ours }

    @MainActor static func open(_ page: WKWebView, look: @escaping () -> Void, ours: @escaping (WKSecurityOrigin) -> Bool) {
        guard Notify.offered else { return }
        page.configuration.userContentController.addScriptMessageHandler(NotifyDoor(ours: ours), contentWorld: .page, name: name)
        Notify.shared.look = look
        Notify.shared.tell = { [weak page] in page?.evaluateJavaScript("dispatchEvent(new Event('fire-notify'))") }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, ours(message.frameInfo.securityOrigin), let word = message.body as? String
        else { return (nil, "no") }
        return (await Notify.shared.answer(word) ?? NSNull(), nil)
    }
}
