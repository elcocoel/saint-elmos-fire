import ImageIO
import UIKit
import UniformTypeIdentifiers
import WebKit
import XCTest
@testable import Fire

/// Files both ways: a picture goes without the place it was taken (PicturePlace.swift), and what the page saves is a
/// download, never the page's next page (Downloads.swift).
@MainActor
final class FilesTests: XCTestCase {
    private func picture(_ type: UTType, place: Bool) throws -> URL {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let drawn = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).image { $0.fill(CGRect(x: 0, y: 0, width: 20, height: 30)) }
        let out = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, type.identifier as CFString, 1, nil))
        var beside: [CFString: Any] = [kCGImagePropertyOrientation: 6, kCGImagePropertyExifDictionary: [kCGImagePropertyExifUserComment: "kept"]]
        if place {
            beside[kCGImagePropertyGPSDictionary] = [
                kCGImagePropertyGPSLatitude: 52.3731, kCGImagePropertyGPSLatitudeRef: "N",
                kCGImagePropertyGPSLongitude: 4.8926, kCGImagePropertyGPSLongitudeRef: "E",
            ] as [CFString: Any]
        }
        CGImageDestinationAddImage(out, try XCTUnwrap(drawn.cgImage), beside as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(out))
        return file
    }

    private func beside(_ file: URL) throws -> [CFString: Any] {
        let source = try XCTUnwrap(CGImageSourceCreateWithURL(file as CFURL, nil))
        return try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
    }

    func testAPictureGoesWithoutItsPlaceAndKeepsTheRest() throws {
        for type in [UTType.jpeg, .png, .heic] {
            let file = try picture(type, place: true)
            defer { try? FileManager.default.removeItem(at: file) }
            let before = try beside(file)
            XCTAssertNotNil(before[kCGImagePropertyGPSDictionary], "\(type) has one to take out")
            PicturePlace.remove(from: file)
            let now = try beside(file)
            XCTAssertNil(now[kCGImagePropertyGPSDictionary], "\(type)")
            XCTAssertEqual(now[kCGImagePropertyOrientation] as? Int, 6, "\(type) stays the right way up")
            XCTAssertEqual(now[kCGImagePropertyPixelWidth] as? Int, before[kCGImagePropertyPixelWidth] as? Int)
            XCTAssertEqual(now[kCGImagePropertyProfileName] as? String, before[kCGImagePropertyProfileName] as? String, "\(type) keeps its colours")
            XCTAssertEqual((now[kCGImagePropertyExifDictionary] as? [CFString: Any])?[kCGImagePropertyExifUserComment] as? String, "kept", "\(type)")
        }
    }

    func testAFileWithNoPlaceKeepsEveryByte() throws {
        let plain = try picture(.jpeg, place: false)
        let words = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("not a picture".utf8).write(to: words)
        for file in [plain, words] {
            let before = try Data(contentsOf: file)
            PicturePlace.remove(from: file)
            XCTAssertEqual(try Data(contentsOf: file), before)
            try? FileManager.default.removeItem(at: file)
        }
    }

    func testWhatThePageSavesIsADownload() throws {
        for text in ["https://192.168.1.9:8851/api/file", "blob:https://192.168.1.9:8851/1", "data:text/plain,a"] {
            let url = try XCTUnwrap(URL(string: text))
            XCTAssertTrue(Downloads.takes(url, saves: true, own: true), text)
            XCTAssertFalse(Downloads.takes(url, saves: false, own: true), "a link that opens still opens")
            XCTAssertFalse(Downloads.takes(url, saves: true, own: false), "another's page saves nothing")
        }
    }

    func testASavedFileKeepsItsNameAndNeverLeavesItsFolder() throws {
        let file = try XCTUnwrap(Downloads.place(for: "../../notes.txt"))
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        XCTAssertEqual(file.lastPathComponent, "notes.txt")
        XCTAssertTrue(file.path.hasPrefix(FileManager.default.temporaryDirectory.path))
        XCTAssertEqual(Downloads.place(for: "..")?.lastPathComponent, "File")
    }

    func testThePageAsksForAFileAndTheAppTakesIt() async throws {
        let link = FireLink(pairing: Pairing(host: "192.168.1.98", port: 8851, fingerprint: "fp", token: "tok", deviceID: "dev", name: "Studio"))
        let view = link.webView
        view.loadHTMLString("<p id=here>Fire</p>", baseURL: URL(string: "https://192.168.1.98:8851/"))
        try await until(view, "!!document.getElementById('here')")
        _ = try await view.evaluateJavaScript("""
            const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['a'])); a.download = 'a.txt'; a.click(); true
            """)
        try await Task.sleep(nanoseconds: 1_500_000_000)
        let there = try await view.evaluateJavaScript("!!document.getElementById('here')") as? Bool
        XCTAssertEqual(there, true, "the page is still Fire's")
    }

    private func until(_ view: WKWebView, _ script: String) async throws {
        for _ in 0..<50 {
            if (try? await view.evaluateJavaScript(script)) as? Bool == true { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTFail("never: \(script)")
    }
}
