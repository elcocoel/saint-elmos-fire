import AppKit
import WebKit

extension MacShell {
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, let url = frame.request.url, owns(url), let window = webView.window else {
            completionHandler(nil); return
        }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { response in completionHandler(response == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { receive(download) }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { receive(download) }
    private func receive(_ download: WKDownload) {
        downloads[ObjectIdentifier(download)] = download
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard let window = download.webView?.window, let url = response.url, owns(url) || url.scheme == "blob" else {
            completionHandler(nil); return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let target = panel.url else { completionHandler(nil); return }
            // WebKit requires a new path. Keep an existing document intact until the
            // replacement chosen in the save panel has finished downloading.
            let partial = target.deletingLastPathComponent().appendingPathComponent("." + UUID().uuidString + ".download")
            self.downloadFiles[ObjectIdentifier(download)] = (partial, target, FileManager.default.fileExists(atPath: target.path))
            completionHandler(partial)
        }
    }
    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(request.url.map(owns) == true ? .allow : .cancel)
    }
    func downloadDidFinish(_ download: WKDownload) {
        let id = ObjectIdentifier(download)
        downloads.removeValue(forKey: id)
        guard let file = downloadFiles.removeValue(forKey: id) else { return }
        do {
            if file.replace {
                _ = try FileManager.default.replaceItemAt(file.target, withItemAt: file.partial)
            } else { try FileManager.default.moveItem(at: file.partial, to: file.target) }
        } catch {
            try? FileManager.default.removeItem(at: file.partial)
            NSApp.presentError(error)
        }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let id = ObjectIdentifier(download)
        downloads.removeValue(forKey: id)
        if let file = downloadFiles.removeValue(forKey: id) { try? FileManager.default.removeItem(at: file.partial) }
    }
}
