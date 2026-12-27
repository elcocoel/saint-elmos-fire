#if !FIRE_STORE
import Foundation

/// A newer Fire for iPhone and iPad on the updates page, read from its manifest.
///
/// On iOS 26 an over-the-air install no longer closes the running app: the new build waits ("Waiting…") until Fire
/// is closed, and with Fire left open the old app stays (the iPad). So the app says a new build is ready,
/// starts the install itself, and then asks for Fire to be closed. Not in a store build: the App Store updates that one.
struct AvailableUpdate: Equatable {
    let build: Int
    /// The itms-services link that installs it.
    let install: URL

    /// The manifest's url, from the build setting FIRE_UPDATES_MANIFEST (apps/ios/project.yml); nil turns the check off.
    static let manifest: URL? = {
        guard let text = Bundle.main.object(forInfoDictionaryKey: "FireUpdatesManifest") as? String,
              let url = URL(string: text.trimmingCharacters(in: .whitespaces)), url.scheme == "https"
        else { return nil }
        return url
    }()

    /// The update a manifest offers over this app's own build, or nil: same app, a higher build number.
    static func offered(by manifest: Data, at url: URL, own: String, bundleID: String) -> AvailableUpdate? {
        guard let plist = try? PropertyListSerialization.propertyList(from: manifest, format: nil) as? [String: Any],
              let item = (plist["items"] as? [[String: Any]])?.first,
              let meta = item["metadata"] as? [String: Any],
              meta["bundle-identifier"] as? String == bundleID,
              let text = meta["bundle-version"] as? String, let build = Int(text),
              let mine = Int(own), build > mine
        else { return nil }
        var link = URLComponents()
        link.scheme = "itms-services"
        link.host = ""
        link.queryItems = [URLQueryItem(name: "action", value: "download-manifest"),
                           URLQueryItem(name: "url", value: url.absoluteString)]
        guard let install = link.url else { return nil }
        return AvailableUpdate(build: build, install: install)
    }

    /// Reads the live manifest; nil when there is none, it can't be read, or it offers nothing newer.
    static func check(own: String, bundleID: String, session: URLSession = .shared) async -> AvailableUpdate? {
        guard let url = manifest else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.httpMethod = "GET"
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200
        else { return nil }
        return offered(by: data, at: url, own: own, bundleID: bundleID)
    }
}
#endif
