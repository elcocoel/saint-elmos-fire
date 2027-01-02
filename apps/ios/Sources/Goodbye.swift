import Foundation
import Network
import UIKit

/// A pairing this phone has let go of, and since when: what its Mac still has to hear.
struct LetGo: Codable, Equatable {
    var pairing: Pairing
    var since: Date
}

/// Tells each Mac this phone no longer is paired with that it let go (POST /phone/forget), by whatever route reaches
/// it: the Mac takes the phone off its list, or stops waiting to tell it that it was removed. Kept until the Mac has
/// answered, 30 days at most, and tried while Fire is open. Nothing of it shows.
@MainActor
final class Goodbyes {
    static let shared = Goodbyes()
    static let days: TimeInterval = 30 * 86_400

    @MainActor private final class Errand {
        let reach: Reach
        var path: NWPathMonitor?
        var bonjour: BonjourWatch?
        init(_ reach: Reach) { self.reach = reach }
        func end() {
            reach.stop()
            path?.cancel()
            bonjour?.stop()
        }
    }

    private var errands: [String: Errand] = [:]
    private var background = UIBackgroundTaskIdentifier.invalid
    private let prober: Prober

    init(prober: Prober = DoorProber(saysGoodbye: true)) { self.prober = prober }

    /// The token names a pairing: the same phone may be paired with the same Mac again by now.
    func say(_ pairing: Pairing) {
        if !Vault.letGo.contains(where: { $0.pairing.token == pairing.token }) {
            Vault.letGo.append(LetGo(pairing: pairing, since: Date()))
        }
        if background == .invalid {  // Fire may be put away right after
            background = UIApplication.shared.beginBackgroundTask { [weak self] in
                MainActor.assumeIsolated { self?.rest() }
            }
        }
        look()
    }

    /// Fire is in front: look for every Mac that hasn't heard it.
    func look() {
        let kept = Vault.letGo, due = kept.filter { Date().timeIntervalSince($0.since) < Self.days }
        if due != kept { Vault.letGo = due }
        for token in errands.keys where !due.contains(where: { $0.pairing.token == token }) {
            errands.removeValue(forKey: token)?.end()
        }
        for one in due {
            if let errand = errands[one.pairing.token] { errand.reach.look() } else { start(one.pairing) }
        }
    }

    private func start(_ pairing: Pairing) {
        var timing = Reach.Timing()
        timing.retryMax = 300
        let reach = Reach(pairing: pairing, prober: prober, relayStatus: RelayStatusCheck(), timing: timing)
        let errand = Errand(reach)
        errands[pairing.token] = errand
        reach.onState = { [weak self] state in
            // Taken off now, or already unknown there.
            if state.connected || state == .revoked { self?.heard(pairing.token) }
        }
        errand.path = NetPath.watch { [weak reach] in reach?.pathChanged($0) }
        errand.bonjour = BonjourWatch(fingerprint: pairing.fingerprint) { [weak reach] found in reach?.bonjourChanged(found) }
        errand.bonjour?.start()
        reach.start()
    }

    private func heard(_ token: String) {
        Vault.letGo.removeAll { $0.pairing.token == token }
        errands.removeValue(forKey: token)?.end()
        if errands.isEmpty { rest() }
    }

    private func rest() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }
}
