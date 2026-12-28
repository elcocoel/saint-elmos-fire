import AVFoundation
import SwiftUI
import UIKit

/// What the pairing screen can do with the camera, and the line that says so.
enum Eye: Equatable {
    /// iOS is asking, or will.
    case ask
    case on
    /// Refused: the iPhone's Settings turns it on again.
    case refused
    /// A parent or a company turned it off, or Screen Time: Fire's page in Settings has no switch for it then.
    case blocked
    /// There is no camera (the Simulator): the link is pasted.
    case none

    /// iOS may hide the camera altogether where it is blocked, so its word comes before whether there is one.
    init(_ status: AVAuthorizationStatus, device: Bool) {
        switch status {
        case .restricted: self = .blocked
        case .denied: self = .refused
        case _ where !device: self = .none
        case .authorized: self = .on
        default: self = .ask
        }
    }

    static var now: Eye { Trial.eye ?? Eye(AVCaptureDevice.authorizationStatus(for: .video), device: AVCaptureDevice.default(for: .video) != nil || Trial.camera) }

    @MainActor var line: String {
        switch self {
        case .ask, .on: return "Scan the code in Fire on your computer."
        case .refused: return "The camera is off."
        case .blocked: return "The camera is blocked on this \(UIDevice.current.model)."
        case .none: return "Paste the link from your computer."
        }
    }
}

/// First run, on the splash's own page: scan the code in Fire's window on the computer, in the square on the print.
/// Where the camera was refused, a button opens Fire's page in Settings; a pasted firephone:// link pairs where there is none.
struct PairScreen: View {
    @EnvironmentObject private var phone: Phone
    @ObservedObject var splash: Splash
    @Environment(\.scenePhase) private var phase
    @State private var eye = Eye.now

    var body: some View {
        OnSplash(splash: splash) { places in
            // In the middle of the print, with a clear margin where the print is small.
            let side = max(0, min(260, min(places.print.width, places.print.height) - 48))
            viewfinder(places)
                .frame(width: side, height: side)
                .clipShape(RoundedRectangle(cornerRadius: 22))
                .position(x: places.print.midX, y: places.print.midY)
            SplashLine(text: phone.pairLine ?? eye.line, places: places) {
                if phone.networkOff != nil || (eye == .refused && phone.pairLine == nil) {
                    SplashButton(title: "Settings", id: "pair.settings", places: places, action: Phone.openSettings)
                } else if eye == .none {
                    Paste(places: places) { text in
                        if let link = PairingLink(text: text) {
                            Task { await phone.pair(link) }
                        } else {
                            phone.notFires()
                        }
                    }
                    .accessibilityIdentifier("pair.paste")
                }
            }
            Newcomer(places: places)
        }
        .onAppear { askForCamera() }
        // Back from Settings: what was allowed there is there at once.
        .onChange(of: phase) { _, now in
            guard now == .active else { return }
            eye = .now
            phone.cameBack()
        }
        // With the camera off, what a code came to gives way to the line that says so, and its button.
        .task(id: phone.pairLine) {
            guard eye == .refused, phone.pairLine != nil, phone.networkOff == nil, !phone.pairingInFlight else { return }
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { phone.pairLine = nil }
        }
    }

    @ViewBuilder private func viewfinder(_ places: Places) -> some View {
        if eye == .on, !phone.demo {
            Scanner { text in
                guard let link = PairingLink(text: text) else { return phone.notFires() }
                Task { await phone.pair(link) }
            }
            .accessibilityIdentifier("pair.camera")
        } else {
            ZStack {
                places.background
                Image(systemName: "qrcode.viewfinder")
                    .font(.system(size: 72, weight: .light))
                    .foregroundStyle(places.status)
            }
            .accessibilityIdentifier("pair.placeholder")
        }
    }

    private func askForCamera() {
        guard eye == .ask, Trial.eye == nil else { return }
        AVCaptureDevice.requestAccess(for: .video) { _ in DispatchQueue.main.async { eye = .now } }
    }
}

/// For someone who has no Fire on a computer yet: the demo, the privacy policy, and who to write to. One row under the line.
/// With one paired, the way back to it stands in the demo's place.
struct Newcomer: View {
    private static let gap: CGFloat = 20, button: CGFloat = 28, reach: CGFloat = 44
    /// What the splash lifts its line by, in the page's own measures: the row takes the empty foot first, and stays clear
    /// of the home indicator, or of the screen's edge where there is none.
    static let room = "calc(\(Int(gap + button))px + max(var(--under), 16px) - var(--under) - clamp(16px, 2.5vh, 20px))"
    @EnvironmentObject private var phone: Phone
    let places: Places

    var body: some View {
        HStack(spacing: 24) {
            if phone.pairing == nil {
                SplashButton(title: "Try the demo", id: "pair.demo", places: places) { phone.demo = true }
            } else {
                // Come for another computer: the one paired is still there.
                SplashButton(title: "Back", id: "pair.back", places: places) { phone.pairingAnew = false }
            }
            link("Privacy", FireSite.privacy)
            link("Contact", FireSite.contact)
        }
        .frame(width: places.foot.width, height: Self.reach)
        .offset(x: places.foot.minX, y: places.foot.maxY + Self.gap - (Self.reach - Self.button) / 2)
        .accessibilityElement(children: .contain)
    }

    private func link(_ title: String, _ url: URL) -> some View {
        Link(destination: url) {
            SplashWords(text: title, places: places).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityIdentifier("pair.\(title.lowercased())")
    }
}

/// The Fire site's own addresses.
enum FireSite {
    static let privacy = URL(string: "https://www.elementarycomplexity.com/fire-next/privacy")!
    static let contact = URL(string: "mailto:fire@dearsaintelmo.com")!
}

/// For pictures, in the Simulator only: a phone with a camera (-camera YES), one whose camera stands as said
/// (-eye ask|on|refused|blocked), one whose local network is off for Fire (-network off), and the demo open.
enum Trial {
    #if targetEnvironment(simulator)
        static let camera = UserDefaults.standard.bool(forKey: "camera")
        static let demo = CommandLine.arguments.contains("-demo")
        static let eye: Eye? = ["ask": .ask, "on": .on, "refused": .refused, "blocked": .blocked][UserDefaults.standard.string(forKey: "eye") ?? ""]
        static let networkOff = UserDefaults.standard.string(forKey: "network") == "off"
    #else
        static let (camera, demo, networkOff) = (false, false, false)
        static let eye: Eye? = nil
    #endif
}

/// The system's Paste, which iOS never asks about, in the splash's colours (SwiftUI's own always writes in white).
private struct Paste: UIViewRepresentable {
    let places: Places
    let pasted: (String) -> Void

    final class Target: UIView {
        var pasted: ((String) -> Void)?
        var colours: [Color] = []
        override func paste(itemProviders: [NSItemProvider]) {
            guard let item = itemProviders.first(where: { $0.canLoadObject(ofClass: String.self) }) else { return }
            _ = item.loadObject(ofClass: String.self) { [weak self] text, _ in
                if let text { DispatchQueue.main.async { self?.pasted?(text) } }
            }
        }
    }

    func makeUIView(context: Context) -> Target {
        let target = Target()
        target.pasteConfiguration = UIPasteConfiguration(forAccepting: String.self)
        dress(target)
        return target
    }

    func updateUIView(_ target: Target, context: Context) { dress(target) }

    private func dress(_ target: Target) {
        target.pasted = pasted
        guard target.colours != [places.text, places.background] else { return }
        target.colours = [places.text, places.background]
        let look = UIPasteControl.Configuration()
        (look.displayMode, look.cornerStyle) = (.labelOnly, .capsule)
        (look.baseBackgroundColor, look.baseForegroundColor) = (UIColor(places.text), UIColor(places.background))
        target.subviews.forEach { $0.removeFromSuperview() }
        let control = UIPasteControl(configuration: look)
        control.target = target
        control.maximumContentSizeCategory = .extraSmall
        control.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        target.addSubview(control)
    }

    /// The control only knows its size once it is on screen.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Target, context: Context) -> CGSize? {
        CGSize(width: 62, height: 32)
    }
}

/// The code the camera is held to is said once; pointed at it again, it is said again (the Wi-Fi may be right now).
struct Seen {
    static let gone: TimeInterval = 2
    private var last: (text: String, at: Date)?

    mutating func anew(_ text: String, at now: Date = Date()) -> Bool {
        defer { last = (text, now) }
        return last.map { $0.text != text || now.timeIntervalSince($0.at) > Self.gone } ?? true
    }
}

/// The camera, reading QR codes only.
struct Scanner: UIViewRepresentable {
    let found: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    func makeUIView(context: Context) -> Preview {
        let view = Preview()
        let session = context.coordinator.session
        view.layer.session = session
        view.layer.videoGravity = .resizeAspectFill
        if let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device),
            session.canAddInput(input)
        {
            session.addInput(input)
            // An iPad's Fire may be one window of several.
            if session.isMultitaskingCameraAccessSupported { session.isMultitaskingCameraAccessEnabled = true }
            let output = AVCaptureMetadataOutput()
            if session.canAddOutput(output) {
                session.addOutput(output)
                output.setMetadataObjectsDelegate(context.coordinator, queue: .main)
                output.metadataObjectTypes = [.qr]
            }
            context.coordinator.upright(view.layer, device)
        }
        DispatchQueue.global(qos: .userInitiated).async { session.startRunning() }
        return view
    }

    func updateUIView(_ uiView: Preview, context: Context) {}

    static func dismantleUIView(_ uiView: Preview, coordinator: Coordinator) {
        let session = coordinator.session
        DispatchQueue.global(qos: .userInitiated).async { session.stopRunning() }
    }

    final class Preview: UIView {
        override static var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        // layerClass makes the view's layer a preview layer.
        // swiftlint:disable:next force_cast
        override var layer: AVCaptureVideoPreviewLayer { super.layer as! AVCaptureVideoPreviewLayer }
    }

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate {
        let session = AVCaptureSession()
        let found: (String) -> Void
        private var seen = Seen()
        private var turns: (AVCaptureDevice.RotationCoordinator, NSKeyValueObservation)?
        init(found: @escaping (String) -> Void) { self.found = found }

        /// The picture stands up whichever way the device is held.
        func upright(_ layer: AVCaptureVideoPreviewLayer, _ device: AVCaptureDevice) {
            let turn = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: layer)
            turns = (turn, turn.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak layer] turn, _ in
                let angle = turn.videoRotationAngleForHorizonLevelPreview
                DispatchQueue.main.async {
                    if let connection = layer?.connection, connection.isVideoRotationAngleSupported(angle) { connection.videoRotationAngle = angle }
                }
            })
        }

        func metadataOutput(
            _ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard let text = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, seen.anew(text) else { return }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            found(text)
        }
    }
}
