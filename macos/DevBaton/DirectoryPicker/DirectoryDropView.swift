import AppKit
import WebKit

/// Only a Finder drop supplies the path. DOM drag events cannot authorize a
/// directory, and hovering never reads filesystem contents or asks permission.
final class DirectoryDropView: WKWebView {
    var onDirectory: ((URL) -> Void)?

    private func folder(from sender: NSDraggingInfo) -> URL? {
        let options: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        guard let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
                                                                options: options) as? [URL],
              urls.count == 1, let url = urls.first, url.isFileURL, url.hasDirectoryPath else { return nil }
        return url
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        folder(from: sender) != nil ? .copy : super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        folder(from: sender) != nil ? .copy : super.draggingUpdated(sender)
    }

    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        folder(from: sender) != nil || super.prepareForDragOperation(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let url = folder(from: sender) else { return super.performDragOperation(sender) }
        guard let onDirectory, (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        else { return false }
        onDirectory(url.resolvingSymlinksInPath())
        return true
    }
}
