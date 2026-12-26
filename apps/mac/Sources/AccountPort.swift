import Darwin
import Foundation

struct AccountPort {
    static let range = 18848...18999
    let number: Int
    let socket: FileHandle
    var origin: URL { URL(string: "http://127.0.0.1:\(number)")! }

    enum Failure: LocalizedError {
        case busy, exhausted
        var errorDescription: String? {
            switch self {
            // apps/desktop/broker.py says the same.
            case .busy: return "Another program on this computer is using the connection Fire needs. Restart this computer, then open Fire again."
            case .exhausted: return "Fire found no free connection on this computer. Restart this computer, then open Fire again."
            }
        }
    }

    static func first(for uid: uid_t) -> Int {
        range.lowerBound + ((501...600).contains(uid) ? Int(uid) - 501 : 0)
    }

    static func reserve(in directory: URL, uid: uid_t = getuid(),
                        wait: TimeInterval = 6,
                        listenOn: (Int) throws -> FileHandle = bindLoopback) throws -> AccountPort {
        // Serialize first launches for one account while publishing its origin.
        let directoryFD = open(directory.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard directoryFD >= 0 else { throw systemError() }
        defer { close(directoryFD) }
        guard flock(directoryFD, LOCK_EX) == 0 else { throw systemError() }
        let file = directory.appendingPathComponent("port")
        let saved: String?
        do { saved = String(data: try Data(contentsOf: file), encoding: .utf8) }
        catch CocoaError.fileReadNoSuchFile { saved = nil }
        // A damaged file (a full disk, a power cut) names no port: chosen again, as at the first launch.
        if let saved, let number = Int(saved.trimmingCharacters(in: .newlines)), range.contains(number),
           saved == String(number) || saved == "\(number)\n" {
            // The engine of a Fire that was just forced to quit still holds it, for five seconds at most
            // (fire_engine/__main__.py, watch_parent): waited for.
            let until = Date().addingTimeInterval(wait)
            while true {
                do { return try AccountPort(number: number, socket: listenOn(number)) }
                catch POSIXError.EADDRINUSE {
                    guard Date() < until else { throw Failure.busy }
                    Thread.sleep(forTimeInterval: 0.1)
                }
            }
        }
        for number in first(for: uid)...range.upperBound {
            let socket: FileHandle
            do { socket = try listenOn(number) }
            catch POSIXError.EADDRINUSE { continue }
            try "\(number)\n".write(to: file, atomically: true, encoding: .utf8)
            return AccountPort(number: number, socket: socket)
        }
        throw Failure.exhausted
    }

    private static func systemError() -> POSIXError { POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }

    // Keep this descriptor across engine restarts, including the time before WebKit receives its cookie.
    static func bindLoopback(_ port: Int) throws -> FileHandle {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw systemError() }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout.size(ofValue: reuse)))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = UInt16(port).bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let result = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        guard result == 0, listen(fd, 128) == 0 else { throw systemError() }
        return handle
    }
}
