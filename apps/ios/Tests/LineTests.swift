import SwiftUI
import UIKit
import XCTest

@testable import Fire

/// The one line over the page, from the link that owns it. The routes are made up; nothing on the network is dialled
/// but a documentation address (192.0.2.0/24).
@MainActor
final class LineTests: XCTestCase {
    private let pairing = Pairing(host: "192.0.2.1", port: 8851, fingerprint: ReachTests.fp, token: "tok",
                                  deviceID: "dev", name: "Studio")
    private var label: Route { .direct("192.0.2.1", 8851) }

    private func until(_ seconds: TimeInterval = 5, _ done: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !done(), Date() < end { try? await Task.sleep(nanoseconds: 20_000_000) }
    }

    /// Past the 3 s the line waits.
    private func pastTheLinesWait() async { try? await Task.sleep(nanoseconds: 3_600_000_000) }

    /// Stopped and started again, back on the same route: connected says nothing, however long it lasts.
    func testStartedAgainOnTheSameRouteLeavesNoLine() async {
        let link = FireLink(pairing: pairing, prober: FakeProber([label: (.verified(ProbeAnswer()), 0.01)]))
        defer { link.stop() }
        link.start()
        await until { link.reach.state.connected }
        XCTAssertEqual(link.reach.state, .connected(label))
        link.stop()
        link.start()
        await until { link.reach.rounds >= 2 }
        await pastTheLinesWait()
        XCTAssertEqual(link.reach.state, .connected(label))
        XCTAssertNil(link.line, "connected, and the line says \(link.line?.text ?? "")")
    }

    /// The same for the other states: the line is the Mac's state now, not "Reaching…" for ever.
    func testStartedAgainWhileUnpairedStillSaysSo() async {
        let link = FireLink(pairing: pairing, prober: FakeProber([label: (.revoked, 0.01)]))
        defer { link.stop() }
        link.start()
        await until { link.reach.state == .revoked }
        link.stop()
        link.start()
        await until { link.reach.rounds >= 2 }
        await pastTheLinesWait()
        XCTAssertEqual(link.line, FireLink.Line(text: "Unpaired", forget: true, revoked: true))
    }

    /// Removed on the Mac while the page is open: the page hears its line end, and the phone asks the Mac then, not at the
    /// next of its rounds (30 s).
    func testRemovedWhileOpenIsSaidAtOnce() async {
        let prober = FakeProber([label: (.verified(ProbeAnswer()), 0.01)])
        let link = FireLink(pairing: pairing, prober: prober)
        defer { link.stop() }
        link.start()
        await until { link.reach.state.connected }
        prober.set(label, .revoked)
        link.box.bridge?.heard(["word": "removed"])
        await until(2.5) { link.line != nil }
        XCTAssertEqual(link.line, FireLink.Line(text: "Unpaired", forget: true, revoked: true))
    }

    /// Out of reach may be gone for good: another computer can be paired from the line. Nothing offers to forget this one.
    func testOutOfReachOffersToPairAnother() async {
        let link = FireLink(pairing: pairing, prober: FakeProber([:]))
        defer { link.stop() }
        link.start()
        await until(20) { link.reach.state == .cantReach }
        await pastTheLinesWait()
        XCTAssertEqual(link.line, FireLink.Line(text: "Can't reach your computer. Same Wi-Fi?", forget: false, pair: true))
    }

    /// Stopped in the middle of a look: what that look still finds doesn't speak for the next start.
    func testStoppedInTheMiddleOfALookLeavesNoLine() async {
        let link = FireLink(pairing: pairing, prober: FakeProber([label: (.verified(ProbeAnswer()), 0.3)]))
        defer { link.stop() }
        link.start()
        await until { link.reach.rounds >= 1 }
        link.stop()
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(link.reach.state, .searching, "stopped: nothing is known")
        link.start()
        await pastTheLinesWait()
        XCTAssertEqual(link.reach.state, .connected(label))
        XCTAssertNil(link.line, "connected, and the line says \(link.line?.text ?? "")")
    }

    /// The network is watched again too: one that went while stopped is seen to be back.
    func testStartedAgainSeesTheNetwork() async {
        let link = FireLink(pairing: pairing, prober: FakeProber([label: (.verified(ProbeAnswer()), 0.01)]))
        defer { link.stop() }
        link.start()
        await until { link.reach.state.connected }
        link.reach.pathChanged(.none)
        link.stop()
        link.start()
        await until { link.reach.state.connected }
        XCTAssertEqual(link.reach.state, .connected(label))
    }

    /// A real loss after a new start is said as ever: "Reaching…" after 3 s while the first look is out.
    func testStartedAgainWithNoAnswerStillSaysReaching() async {
        let prober = FakeProber([label: (.verified(ProbeAnswer()), 0.01)])
        let link = FireLink(pairing: pairing, prober: prober)
        defer { link.stop() }
        link.start()
        await until { link.reach.state.connected }
        link.stop()
        prober.set(label, .unreachable, after: 6)
        link.start()
        try? await Task.sleep(nanoseconds: 2_500_000_000)
        XCTAssertNil(link.line, "nothing before 3 s")
        try? await Task.sleep(nanoseconds: 1_100_000_000)
        XCTAssertEqual(link.line?.text, "Reaching Studio…")
    }

    /// What does it in the app: something full-screen over Fire takes the page's view away and gives it back.
    func testSomethingFullScreenOverThePageLeavesNoLine() async throws {
        let link = FireLink(pairing: pairing, prober: FakeProber([label: (.verified(ProbeAnswer()), 0.01)]))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: FireScreen(pairing: pairing, splash: Splash(), link: link)
            .environmentObject(Phone.shared))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true; link.stop() }
        await until { link.reach.state.connected }
        XCTAssertEqual(link.reach.state, .connected(label))
        let over = UIViewController()
        over.modalPresentationStyle = .fullScreen
        await withCheckedContinuation { done in host.present(over, animated: false) { done.resume() } }
        try await Task.sleep(nanoseconds: 500_000_000)
        let rounds = link.reach.rounds
        await withCheckedContinuation { done in host.dismiss(animated: false) { done.resume() } }
        await until { link.reach.rounds > rounds }
        await pastTheLinesWait()
        XCTAssertEqual(link.reach.state, .connected(label))
        XCTAssertNil(link.line, "connected, and the line says \(link.line?.text ?? "")")
    }
}
