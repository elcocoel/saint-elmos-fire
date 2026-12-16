import Foundation
import Darwin

struct HUDPreferences {
    var directory: URL

    init(directory: URL = ShellContract.support) {
        self.directory = directory
    }

    func read<T: Decodable>(_ name: String, as: T.Type) -> T? {
        guard let data = try? Data(contentsOf: directory.appendingPathComponent(name)) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    func write<T: Encodable>(_ name: String, _ value: T) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(value)
        let temp = directory.appendingPathComponent("." + UUID().uuidString)
        let file = directory.appendingPathComponent(name)
        guard FileManager.default.createFile(atPath: temp.path, contents: data,
                                              attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        defer { try? FileManager.default.removeItem(at: temp) }
        guard rename(temp.path, file.path) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    }

    struct Frame: Codable {
        var x, y, width, height: Double
        init(_ rect: CGRect, primaryTop: CGFloat) {
            x = rect.minX; y = primaryTop - rect.maxY; width = rect.width; height = rect.height
        }
        func appKit(primaryTop: CGFloat) -> [Double] { [x, primaryTop - y - height, width, height] }
    }
    struct Gesture: Codable { let enabled: Bool }
}
