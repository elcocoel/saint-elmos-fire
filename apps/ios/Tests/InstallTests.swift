import XCTest

@testable import Fire

/// Deleting the app forgets its computer; an update doesn't.
final class InstallTests: XCTestCase {
    private let left = Pairing(host: "192.168.1.98", port: 8851, fingerprint: "fp", token: "tok", deviceID: "dev", name: "Studio")
    private var saved: Pairing?
    private var home = URL(fileURLWithPath: "/")

    override func setUpWithError() throws {
        saved = Vault.pairing
        home = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        for folder in ["Library/Preferences", "Library/Caches", "Documents", "tmp"] {
            try FileManager.default.createDirectory(at: home.appending(path: folder), withIntermediateDirectories: true)
        }
        XCTAssertTrue(Vault.savePairing(left))
    }

    override func tearDownWithError() throws {
        Vault.pairing = saved
        try FileManager.default.removeItem(at: home)
    }

    func testAPairingLeftFromADeletedAppIsForgotten() {
        let id = Vault.deviceID
        Vault.launched(home: home)
        XCTAssertNil(Vault.pairing)
        XCTAssertEqual(Vault.deviceID, id, "the computer lists the phone once when it is paired again")
    }

    func testTheNextLaunchesAndAnUpdateKeepIt() {
        Vault.launched(home: home)
        XCTAssertTrue(Vault.savePairing(left))
        Vault.launched(home: home)
        XCTAssertEqual(Vault.pairing, left)
    }

    /// Each thing an app from before the mark leaves in its folder, alone.
    func testAnUpdateFromABuildBeforeTheMarkKeepsIt() throws {
        let app = try XCTUnwrap(Bundle.main.bundleIdentifier)
        for trace in ["Library/WebKit/\(app)/WebsiteData/Default", "Library/Preferences/\(app).plist"] {
            let file = home.appending(path: trace), mark = home.appending(path: "Library/Application Support")
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            FileManager.default.createFile(atPath: file.path, contents: nil)
            Vault.launched(home: home)
            XCTAssertEqual(Vault.pairing, left, trace)
            try FileManager.default.removeItem(at: mark)
            try FileManager.default.removeItem(at: trace.hasPrefix("Library/WebKit") ? home.appending(path: "Library/WebKit") : file)
        }
        Vault.launched(home: home)
        XCTAssertNil(Vault.pairing, "with none of them it is a new install")
    }
}
