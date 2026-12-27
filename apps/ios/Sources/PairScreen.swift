import AVFoundation
import SwiftUI
import UIKit

/// First run, on the splash's own page: scan the code in Fire's window on the Mac, in the square on the print.
/// A pasted firephone:// link does the same (Simulator, no camera).
struct PairScreen: View {
    @EnvironmentObject private var phone: Phone
    @ObservedObject var splash: Splash
    @State private var camera = AVCaptureDevice.authorizationStatus(for: .video)
    private let hasCamera = AVCaptureDevice.default(for: .video) != nil

    var body: some View {
        OnSplash(splash: splash) { places in
            // In the middle of the print, with a clear margin where the print is small.
            let side = max(0, min(260, min(places.print.width, places.print.height) - 48))
            viewfinder(places)
                .frame(width: side, height: side)
                .clipShape(RoundedRectangle(cornerRadius: 22))
                .position(x: places.print.midX, y: places.print.midY)
            SplashLine(text: phone.pairLine ?? defaultLine, places: places) {
                if showPaste {
                    Paste(places: places) { text in
                        if let link = PairingLink(text: text) {
                            Task { await phone.pair(link) }
                        } else {
                            phone.pairLine = "Not a Fire pairing link."
                        }
                    }
                    .accessibilityIdentifier("pair.paste")
                }
            }
        }
        .onAppear { askForCamera() }
    }

    private var showPaste: Bool { !hasCamera || camera == .denied || camera == .restricted }

    private var defaultLine: String {
        if !hasCamera { return "Paste the link from the Mac." }
        switch camera {
        case .denied, .restricted: return "Camera off. Paste the link."
        default: return "Scan the code in Fire on the Mac."
        }
    }

    @ViewBuilder private func viewfinder(_ places: Places) -> some View {
        if hasCamera && camera == .authorized {
            Scanner { text in
                guard let link = PairingLink(text: text) else { return }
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
        guard hasCamera, camera == .notDetermined else { return }
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async { camera = granted ? .authorized : .denied }
        }
    }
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
            let output = AVCaptureMetadataOutput()
            if session.canAddOutput(output) {
                session.addOutput(output)
                output.setMetadataObjectsDelegate(context.coordinator, queue: .main)
                output.metadataObjectTypes = [.qr]
            }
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
        init(found: @escaping (String) -> Void) { self.found = found }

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
