import Foundation
import ImageIO

/// Where a picture was taken stays on this device: it goes out of the copy that is sent.
enum PicturePlace {
    /// The picture itself is not drawn again; only what is written beside it changes. Anything but a picture stays as it is.
    static func remove(from file: URL) {
        guard let picture = CGImageSourceCreateWithURL(file as CFURL, nil), let type = CGImageSourceGetType(picture),
              known(picture) else { return }
        let clean = file.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: clean) }
        guard copied(picture, type, clean) || written(picture, type, clean) else { return }
        _ = try? FileManager.default.replaceItemAt(file, withItemAt: clean)
    }

    /// Whether the file says where it was taken.
    static func known(_ picture: CGImageSource) -> Bool {
        (0..<CGImageSourceGetCount(picture)).contains { at in
            let beside = CGImageSourceCopyPropertiesAtIndex(picture, at, nil) as? [CFString: Any]
            return beside?[kCGImagePropertyGPSDictionary] != nil
        }
    }

    private static func copied(_ picture: CGImageSource, _ type: CFString, _ clean: URL) -> Bool {
        guard let out = CGImageDestinationCreateWithURL(clean as CFURL, type, CGImageSourceGetCount(picture), nil),
              let all = CGImageSourceCopyMetadataAtIndex(picture, CGImageSourceGetPrimaryImageIndex(picture), nil),
              let notes = CGImageMetadataCreateMutableCopy(all) else { return false }
        // Not ImageIO's own "exclude GPS": on a JPEG that takes every note, and the photo loses which way is up.
        var place: [CFString] = []
        CGImageMetadataEnumerateTagsUsingBlock(notes, nil, nil) { path, _ in
            if (path as String).contains(":GPS") { place.append(path) }
            return true
        }
        for path in place { CGImageMetadataRemoveTagWithPath(notes, nil, path) }
        return CGImageDestinationCopyImageSource(out, picture, [kCGImageDestinationMetadata: notes] as CFDictionary, nil) && isClean(clean)
    }

    /// The kinds whose notes can't be changed in place are written again, with every note but the place.
    private static func written(_ picture: CGImageSource, _ type: CFString, _ clean: URL) -> Bool {
        let count = CGImageSourceGetCount(picture)
        guard let out = CGImageDestinationCreateWithURL(clean as CFURL, type, count, nil) else { return false }
        let without = [kCGImagePropertyGPSDictionary: kCFNull as Any, kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary
        for at in 0..<count { CGImageDestinationAddImageFromSource(out, picture, at, without) }
        return CGImageDestinationFinalize(out) && isClean(clean)
    }

    private static func isClean(_ file: URL) -> Bool {
        CGImageSourceCreateWithURL(file as CFURL, nil).map { CGImageSourceGetCount($0) > 0 && !known($0) } ?? false
    }
}
