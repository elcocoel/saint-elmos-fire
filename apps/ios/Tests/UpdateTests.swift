#if !FIRE_STORE
import XCTest

@testable import Fire

final class UpdateTests: XCTestCase {
    private let url = URL(string: "https://example.test/updates/ios/manifest.plist")!
    private let app = "com.dearsaintelmo.fire.phone"

    private func manifest(build: String, id: String = "com.dearsaintelmo.fire.phone") -> Data {
        let plist: [String: Any] = [
            "items": [[
                "assets": [["kind": "software-package", "url": "https://example.test/updates/ios/Fire-\(build).ipa"]],
                "metadata": ["bundle-identifier": id, "bundle-version": build, "kind": "software", "title": "Fire"],
            ]]
        ]
        return try! PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
    }

    func testOffersOnlyAHigherBuildOfTheSameApp() {
        let found = AvailableUpdate.offered(by: manifest(build: "7"), at: url, own: "6", bundleID: app)
        XCTAssertEqual(found?.build, 7)
        XCTAssertEqual(found?.install.absoluteString,
                       "itms-services://?action=download-manifest&url=https://example.test/updates/ios/manifest.plist")
        XCTAssertNil(AvailableUpdate.offered(by: manifest(build: "6"), at: url, own: "6", bundleID: app))
        XCTAssertNil(AvailableUpdate.offered(by: manifest(build: "5"), at: url, own: "6", bundleID: app))
        XCTAssertNil(AvailableUpdate.offered(by: manifest(build: "7", id: "other.app"), at: url, own: "6", bundleID: app))
        XCTAssertNil(AvailableUpdate.offered(by: manifest(build: "seven"), at: url, own: "6", bundleID: app))
        XCTAssertNil(AvailableUpdate.offered(by: Data("not a plist".utf8), at: url, own: "6", bundleID: app))
    }

    func testTheShippedAppNamesTheManifest() {
        XCTAssertEqual(AvailableUpdate.manifest?.scheme, "https")
    }
}
#endif
