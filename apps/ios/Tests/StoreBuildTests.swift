import UIKit
import XCTest

@testable import Fire

/// The two kinds of build: one switch, FIRE_STORE_BUILD (project.yml), for the app's own updates and nothing else. What
/// is only for whoever works on the app is in debug builds of either kind, and in no release build.
final class StoreBuildTests: XCTestCase {
    #if FIRE_STORE
        private let store = true
    #else
        private let store = false
    #endif
    #if DEBUG
        private let debug = true
    #else
        private let debug = false
    #endif

    /// Read from the app as it was built, not from what the code says of itself. The kinds that have a word are asked for
    /// it too: a word looked for in vain is one that would be found.
    func testWhatEachBuildHolds() throws {
        let files = try XCTUnwrap(FileManager.default.enumerator(at: Bundle.main.bundleURL, includingPropertiesForKeys: [.isRegularFileKey]))
        var app: [Data] = []
        for case let file as URL in files where !file.path.contains("/PlugIns/") && !file.path.contains("/Frameworks/") {
            if try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true { app.append(try Data(contentsOf: file, options: .mappedIfSafe)) }
        }
        let held = { (word: String) in app.contains { $0.range(of: Data(word.utf8)) != nil } }
        for word in ["FireUpdatesManifest", "download-manifest", "updates/ios/manifest", "finish the update", "It installs once Fire is closed"] {
            XCTAssertEqual(held(word), !store, word)
        }
        for word in ["listening-log.txt", "KEPT LISTENING", "setInspectable:"] { XCTAssertEqual(held(word), debug, word) }
        XCTAssertFalse(held("_supportsImagePaste"), "UIKit's own, not the app's to answer")
        // Every build listens with the screen off, and none says it plays: iOS would show it as a song (Listening.swift).
        XCTAssertTrue(held("voice.background"))
        XCTAssertFalse(held("play-and-record"))
    }

    func testTheAppsOwnList() {
        let list = Bundle.main.infoDictionary ?? [:]
        XCTAssertEqual(list["FireUpdatesManifest"] != nil, !store)
        XCTAssertNil(list["UIFileSharingEnabled"], "the app has no files of its own to show")
        XCTAssertNil(list["LSSupportsOpeningDocumentsInPlace"])
        XCTAssertEqual(list["UIBackgroundModes"] as? [String], ["audio"])
        XCTAssertEqual(list["ITSAppUsesNonExemptEncryption"] as? Bool, false)
        XCTAssertNil(list["UIRequiresFullScreen"], "the iPad shares its screen")
    }

    /// iOS ends an app that asks for one of these without a line of its own. The last is asked by iOS's own menu on a picture
    /// in a page an agent made: "Save to Photos".
    func testEveryQuestionIOSAsksHasItsLine() {
        for key in ["NSCameraUsageDescription", "NSMicrophoneUsageDescription", "NSLocalNetworkUsageDescription", "NSPhotoLibraryAddUsageDescription"] {
            XCTAssertFalse((Bundle.main.object(forInfoDictionaryKey: key) as? String ?? "").isEmpty, key)
        }
        XCTAssertNil(Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryUsageDescription"), "Fire adds pictures and reads none")
    }

    /// Read from the file: the running device sees only its own.
    func testAnIPadStandsAllFourWaysAndAnIPhoneThree() throws {
        let list = try XCTUnwrap(NSDictionary(contentsOf: Bundle.main.bundleURL.appending(path: "Info.plist")))
        let ways = ["Portrait", "PortraitUpsideDown", "LandscapeLeft", "LandscapeRight"].map { "UIInterfaceOrientation\($0)" }
        XCTAssertEqual(Set(try XCTUnwrap(list["UISupportedInterfaceOrientations~ipad"] as? [String])), Set(ways))
        XCTAssertEqual(Set(try XCTUnwrap(list["UISupportedInterfaceOrientations"] as? [String])), Set(ways).subtracting([ways[1]]))
    }
}
