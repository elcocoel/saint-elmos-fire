import WebKit
import XCTest
@testable import Fire

/// Phone or tablet: from the room there is, and never from which device it is (Typing.swift).
@MainActor
final class RoomTests: XCTestCase {
    func testTheRoomDecides() {
        let phone: [(CGFloat, CGFloat, Bool)] = [
            (375, 667, false), (667, 375, true), (440, 956, false), (956, 440, true),  // today's iPhones, both ways
            (466, 678, false), (678, 466, true),  // a folding phone, closed
            (320, 1133, false), (640, 1210, false),  // a narrow window on an iPad
        ]
        let tablet: [(CGFloat, CGFloat, Bool)] = [
            (669, 951, false), (951, 669, false), (951, 669, true),  // the same phone, open
            (744, 1133, false), (834, 1210, false), (1210, 834, false), (1376, 1032, false),  // iPads
            (641, 1210, false), (1210, 500, false),  // windows on an iPad, one of them low
        ]
        for (width, height, low) in phone { XCTAssertEqual(Room(width: width, height: height, low: low).layout, .phone, "\(width) × \(height)") }
        for (width, height, low) in tablet { XCTAssertEqual(Room(width: width, height: height, low: low).layout, .pad, "\(width) × \(height)") }
    }

    func testThePageHearsTheRoomAndWhichSideTheClockIsOn() {
        var room = Room(width: 466, height: 678)
        XCTAssertEqual(room.word as NSDictionary, ["word": "room", "width": 466.0, "height": 678.0, "low": false])
        var strip = SideStrip(right: true, wide: 84, high: 174)
        strip.corners = .init(left: 2, right: 17)
        room.strip = strip
        XCTAssertEqual(room.word["strip"] as? NSDictionary, ["side": "right", "wide": 84.0, "high": 174.0, "left": 2.0, "right": 17.0])
        room.strip = SideStrip(right: false, wide: 84, high: 0)
        XCTAssertEqual((room.word["strip"] as? NSDictionary)?["side"] as? String, "left")
        strip.top = true
        room.strip = strip
        XCTAssertEqual((room.word["strip"] as? NSDictionary)?["top"] as? Bool, true, "in the corner alone")
    }

    /// The numbers are the Simulator's own (iOS 27.3), closed and turned each way: the camera, and the signs' whole corner.
    func testTheCameraIsWhatStandsClearOfTheEdges() {
        let side = CGRect(x: 0, y: 0, width: 678, height: 466)
        let left = [CGRect(x: 29, y: 29, width: 37, height: 37), CGRect(x: 0, y: 0, width: 84, height: 82)]
        let right = [CGRect(x: 612, y: 400, width: 37, height: 37), CGRect(x: 594, y: 384, width: 84, height: 82)]
        XCTAssertEqual(SideStrip.camera(among: left, in: side, right: false), CGSize(width: 66, height: 66))
        XCTAssertEqual(SideStrip.camera(among: right, in: side, right: true), CGSize(width: 66, height: 0), "at the bottom, nothing at the top gives way")
        XCTAssertNil(SideStrip.camera(among: [left[1]], in: side, right: false))
        var room = Room(width: 678, height: 466, low: true), strip = SideStrip(right: false, wide: 84, high: 82)
        strip.camera = CGSize(width: 66, height: 66)
        room.strip = strip
        XCTAssertEqual((room.word["strip"] as? NSDictionary)?["camera"] as? NSDictionary, ["wide": 66.0, "high": 66.0])
    }

    private func frame(_ id: String, in dock: BoxDock) throws -> CGRect {
        func all(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + all($0) } }
        dock.layoutIfNeeded()
        let piece = try XCTUnwrap(all(dock).first { $0.accessibilityIdentifier == id })
        return piece.convert(piece.bounds, to: dock)
    }

    private func open(_ size: CGSize) throws -> (UIWindow, PageBox, BoxBridge) {
        let box = PageBox(page: PageView(frame: .zero, configuration: .init()), room: .init(width: size.width, height: size.height))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        box.frame = window.bounds
        window.addSubview(box)
        let bridge = try XCTUnwrap(box.bridge)
        bridge.heard(["word": "show"])
        bridge.heard(["word": "open", "doc": 1, "chat": "a", "text": "Half a mess", "caret": [4, 4]])
        return (window, box, bridge)
    }

    func testAHalfWrittenMessageStaysThroughTheFold() throws {
        let (window, box, bridge) = try open(CGSize(width: 466, height: 678))
        defer { withExtendedLifetime(window) {} }
        let dock = bridge.dock
        XCTAssertEqual(box.layout, .phone)
        var said: [FireLayout] = []
        box.onLayout = { said.append($0) }
        bridge.heard(["word": "place", "foot": 30.0])
        for _ in 0 ..< 3 {
            box.frame.size = CGSize(width: 951, height: 669)
            box.layoutIfNeeded()  // the page has its new width, which the place is told in
            box.take(.pad)
            bridge.heard(["word": "place", "foot": 24.0, "typing": 0.0, "left": 330.0, "width": 621.0, "words": 696.0])
            box.layoutIfNeeded()
            XCTAssertTrue(bridge.dock === dock)
            XCTAssertEqual(dock.text, "Half a mess")
            XCTAssertFalse(dock.isHidden)
            XCTAssertEqual(dock.frame.minX, 330)
            XCTAssertEqual(dock.frame.width, 621)
            XCTAssertEqual(dock.frame.maxY, 645)
            box.frame.size = CGSize(width: 466, height: 678)
            box.layoutIfNeeded()
            box.take(.phone)
            bridge.heard(["word": "place", "foot": 30.0])
            box.layoutIfNeeded()
            XCTAssertEqual(dock.text, "Half a mess")
            XCTAssertEqual(dock.frame.minX, 0)
            XCTAssertEqual(dock.frame.width, 466)
            XCTAssertEqual(dock.frame.maxY, 648)
        }
        XCTAssertEqual(said, [.pad, .phone, .pad, .phone, .pad, .phone])
    }

    /// Under the clock the box is as wide as the screen; beside a camera its voice button ends before it, in its own row.
    func testOnlyACameraBesideTheBoxMovesTheVoiceButton() throws {
        let (window, box, bridge) = try open(CGSize(width: 466, height: 678))
        defer { withExtendedLifetime(window) {} }
        bridge.heard(["word": "place", "foot": 30.0])
        box.layoutIfNeeded()
        let dock = bridge.dock, plain = try frame("box.orb", in: dock)
        dock.beside = .init(strip: .init(right: true, wide: 84, high: 174), room: 470)
        XCTAssertEqual(try frame("box.orb", in: dock), plain)
        dock.beside = .init(strip: .init(right: true, wide: 84, high: 0, low: 82), room: 400, over: false)
        let beside = try frame("box.orb", in: dock)
        XCTAssertEqual(beside.maxX, plain.maxX - 84, accuracy: 1)
        XCTAssertEqual(beside.midY, plain.midY, accuracy: 1)
        XCTAssertGreaterThan(beside.midX, try frame("box.field", in: dock).maxX, "still at the right of its row")
        dock.beside = .init(strip: .init(right: false, wide: 84, high: 0, low: 82), room: 400, over: false)
        XCTAssertEqual(try frame("box.orb", in: dock).maxX, plain.maxX, accuracy: 1)
        XCTAssertGreaterThanOrEqual(try frame("box.plus", in: dock).minX, 84)
    }

    /// A long message grows no higher than the clock and battery leave it.
    func testALongMessageStopsUnderTheClock() throws {
        let (window, box, bridge) = try open(CGSize(width: 466, height: 678))
        defer { withExtendedLifetime(window) {} }
        bridge.heard(["word": "place", "foot": 30.0])
        box.layoutIfNeeded()
        let dock = bridge.dock
        dock.write(String(repeating: "many words over many lines ", count: 60), caret: nil, takes: true)
        let free = dock.wantedHeight(width: 466)
        dock.beside = .init(strip: .init(right: true, wide: 84, high: 174), room: 200)
        XCTAssertGreaterThan(free, 200)
        XCTAssertLessThanOrEqual(dock.wantedHeight(width: 466), 200)
    }
}
