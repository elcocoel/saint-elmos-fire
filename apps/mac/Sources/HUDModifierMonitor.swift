import Foundation

/// Only a ready/error status or a clean summon leaves the passive helper.
final class HUDModifierMonitor {
    private var process: Process?
    private var input: Pipe?
    private var output: Pipe?
    private var startup: Timer?
    private var pending = Data()
    private(set) var state = "disabled" { didSet { changed() } }
    let executable: URL?
    var changed: () -> Void = {}
    var summon: () -> Void = {}

    init(executable: URL? = Bundle.main.url(forAuxiliaryExecutable: "hud-modifier-monitor")) {
        self.executable = executable
    }

    func stop(_ next: String = "disabled") {
        startup?.invalidate()
        startup = nil
        output?.fileHandleForReading.readabilityHandler = nil
        try? input?.fileHandleForWriting.close()
        if let child = process, child.isRunning {
            child.terminate()
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                if child.isRunning { kill(child.processIdentifier, SIGKILL) }
            }
        }
        process = nil
        input = nil
        output = nil
        pending.removeAll()
        state = next
    }

    func start(requestPermission: Bool = false) {
        stop()
        guard let executable, FileManager.default.isExecutableFile(atPath: executable.path) else {
            state = "missing-helper"
            return
        }
        let child = Process(), stdin = Pipe(), stdout = Pipe()
        child.executableURL = executable
        child.arguments = requestPermission ? ["--request-permission"] : []
        child.standardInput = stdin
        child.standardOutput = stdout
        child.standardError = FileHandle.nullDevice
        input = stdin
        output = stdout
        process = child
        state = "starting"
        stdout.fileHandleForReading.readabilityHandler = { [weak self, weak child] handle in
            let bytes = handle.availableData
            if bytes.isEmpty { handle.readabilityHandler = nil }
            DispatchQueue.main.async {
                guard let self, let child, self.process === child else { return }
                if bytes.isEmpty { self.stop("unavailable") } else { self.receive(bytes) }
            }
        }
        do { try child.run() } catch { stop("unavailable"); return }
        startup = Timer.scheduledTimer(withTimeInterval: requestPermission ? 60 : 5, repeats: false) { [weak self] _ in
            self?.stop("unavailable")
        }
    }

    private func receive(_ bytes: Data) {
        guard bytes.count <= 65_536 else { stop("unavailable"); return }
        pending.append(bytes)
        while let end = pending.firstIndex(of: 10) {
            let line = Data(pending[..<end])
            pending.removeSubrange(...end)
            guard line.count <= 4096 else { stop("unavailable"); return }
            guard let message = (try? JSONSerialization.jsonObject(with: line)) as? [String: String] else { continue }
            switch message["type"] {
            case "ready": startup?.invalidate(); state = "ready"
            case "summon": if state == "ready" { summon() }
            case "error":
                if message["code"] == "permission-required" { stop("input-permission"); return }
                if message["code"] == "unavailable" { stop("unavailable"); return }
            default: continue
            }
        }
        if pending.count > 4096 { stop("unavailable") }
    }
}
