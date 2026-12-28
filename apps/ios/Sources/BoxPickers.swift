import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// What the + opens: the system's own pickers. The files are the page's to send, for the chat they were picked in.
@MainActor
final class BoxPickers: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    private weak var dock: BoxDock?
    private var chat: String?

    init(dock: BoxDock) { self.dock = dock }

    var menu: UIMenu {
        UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in
            var rows = [UIAction(title: "Photo Library", image: UIImage(systemName: "photo.on.rectangle")) { _ in self?.photos() }]
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                rows.append(UIAction(title: "Take Photo", image: UIImage(systemName: "camera")) { _ in self?.camera() })
            }
            rows.append(UIAction(title: "Choose File", image: UIImage(systemName: "folder")) { _ in self?.documents() })
            done(rows)
        }])
    }

    private func present(_ picker: UIViewController) {
        chat = dock?.bridge?.chat
        var top = dock?.window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        top?.present(picker, animated: true)
    }

    private func photos() {
        var wants = PHPickerConfiguration()
        wants.selectionLimit = 10
        wants.preferredAssetRepresentationMode = .compatible
        let picker = PHPickerViewController(configuration: wants)
        picker.delegate = self
        present(picker)
    }

    private func camera() {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = self
        present(picker)
    }

    private func documents() {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
        picker.allowsMultipleSelection = true
        picker.delegate = self
        present(picker)
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        take(results.map(\.itemProvider), chat)
    }

    /// Pasted pictures, for the chat they were pasted in.
    func paste(_ items: [NSItemProvider], _ chat: String?) { take(items, chat) }

    private func take(_ items: [NSItemProvider], _ chat: String?) {
        Task {
            for item in items {
                // A picture that can come as JPEG or PNG does; anything else as it is.
                let types = item.registeredTypeIdentifiers.compactMap { UTType($0) }
                guard let type = types.first(where: { $0 == .jpeg || $0 == .png }) ?? types.first(where: { $0.conforms(to: .data) }),
                      let file = await Self.copy(item, type) else { continue }
                await give(file, name: Self.name(item.suggestedName, type), type: type, chat: chat)
            }
        }
    }

    static func name(_ suggested: String?, _ type: UTType) -> String {
        let base = suggested ?? "Photo"
        guard let ending = type.preferredFilenameExtension else { return base }
        return (base as NSString).pathExtension.lowercased() == ending.lowercased() ? base : "\(base).\(ending)"
    }

    /// The item's file is gone once its answer ends: kept in one of its own until it is sent.
    private static func copy(_ item: NSItemProvider, _ type: UTType) async -> URL? {
        await withCheckedContinuation { done in
            item.loadFileRepresentation(forTypeIdentifier: type.identifier) { file, _ in
                let kept = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                done.resume(returning: file.flatMap { (try? FileManager.default.copyItem(at: $0, to: kept)) == nil ? nil : kept })
            }
        }
    }

    private func give(_ file: URL, name: String, type: UTType?, chat: String?) async {
        await Task.detached { PicturePlace.remove(from: file) }.value
        await dock?.bridge?.attach(file, name: name, type: type?.preferredMIMEType ?? "application/octet-stream", chat: chat)
        try? FileManager.default.removeItem(at: file)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let chat = chat
        Task { for url in urls { await give(url, name: url.lastPathComponent, type: UTType(filenameExtension: url.pathExtension), chat: chat) } }
    }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        guard let data = (info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.9) else { return }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        guard (try? data.write(to: file)) != nil else { return }
        let chat = chat
        Task { await give(file, name: "Photo.jpg", type: .jpeg, chat: chat) }
    }
}
