import SwiftUI
import UIKit

struct ShareableImage: Identifiable {
    let id = UUID()
    let image: UIImage
    let caption: String
}

/// `UIActivityViewController` rather than `ShareLink`, because what's shared is
/// produced on demand rather than existing up front.
struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    init(image: UIImage, caption: String) { items = [image, caption] }
    init(files: [URL]) { items = files }

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
