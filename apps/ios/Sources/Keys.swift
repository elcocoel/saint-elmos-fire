import GameController
import WebKit

/// Whether the iPad has a real keyboard, said to the page: it shows a shortcut only where there are keys to press
/// (packages/ui/src/client-platform.ts, keysAtHand). An iPhone never says it, and shows none.
@MainActor
final class Keys {
    weak var page: WKWebView?
    private let attached: () -> Bool

    init(attached: @escaping () -> Bool = Keys.there) {
        self.attached = attached
        for name in [Notification.Name.GCKeyboardDidConnect, .GCKeyboardDidDisconnect] {
            NotificationCenter.default.addObserver(self, selector: #selector(tell), name: name, object: nil)
        }
    }

    /// A Simulator always has its Mac's keyboard: -no-keys shows an iPad without one.
    nonisolated static func there() -> Bool {
        #if targetEnvironment(simulator)
            if ProcessInfo.processInfo.arguments.contains("-no-keys") { return false }
        #endif
        return GCKeyboard.coalesced != nil
    }

    /// Also for each page as it begins.
    @objc func tell() { page?.evaluateJavaScript(Self.word(attached())) }

    static func word(_ attached: Bool) -> String {
        """
        document.documentElement.\(attached ? "setAttribute('data-real-keyboard', 'attached')" : "removeAttribute('data-real-keyboard')");
        dispatchEvent(new Event('fire:real-keyboard'));
        """
    }
}
