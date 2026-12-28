import UIKit
import WebKit

/// What the page saves: the system's own sheet asks where, as the Mac's save panel does. Without it WebKit opens the
/// file in the page's place, and Fire is gone until the app starts again.
@MainActor
final class Downloads: NSObject, WKDownloadDelegate, UIDocumentPickerDelegate {
    /// The paired Mac's key, asked for a file as for a page.
    var trust: ((URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?))?
    private var going: [ObjectIdentifier: (download: WKDownload, file: URL?)] = [:]
    private var offered: [ObjectIdentifier: URL] = [:]

    /// A press on a link that saves, from Fire's own page: never a page's way out.
    static func takes(_ url: URL, saves: Bool, own: Bool) -> Bool {
        saves && own && ["https", "blob", "data"].contains(url.scheme ?? "")
    }

    func receive(_ download: WKDownload) {
        going[ObjectIdentifier(download)] = (download, nil)
        download.delegate = self
    }

    /// Each in a folder of its own, so it keeps its name.
    static func place(for name: String) -> URL? {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil else { return nil }
        let last = (name as NSString).lastPathComponent
        return folder.appendingPathComponent(["", "/", ".", ".."].contains(last) ? "File" : last)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        // A refusal is not the file.
        if let answer = response as? HTTPURLResponse, !(200..<300).contains(answer.statusCode) {
            going[ObjectIdentifier(download)] = nil
            return nil
        }
        let file = Self.place(for: suggestedFilename)
        going[ObjectIdentifier(download)] = (download, file)
        return file
    }

    func download(_ download: WKDownload, respondTo challenge: URLAuthenticationChallenge) async
        -> (URLSession.AuthChallengeDisposition, URLCredential?)
    {
        await trust?(challenge) ?? (.cancelAuthenticationChallenge, nil)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = going.removeValue(forKey: ObjectIdentifier(download))?.file else { return }
        guard let top = download.webView?.window?.rootViewController?.topmost else { return drop(file) }
        let sheet = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        sheet.delegate = self
        offered[ObjectIdentifier(sheet)] = file
        top.present(sheet, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = going.removeValue(forKey: ObjectIdentifier(download))?.file { drop(file) }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { done(controller) }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { done(controller) }

    private func done(_ sheet: UIDocumentPickerViewController) {
        if let file = offered.removeValue(forKey: ObjectIdentifier(sheet)) { drop(file) }
    }

    private func drop(_ file: URL) { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
}
