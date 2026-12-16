import SwiftUI
import EventKit
import EventKitUI
import MapKit
import UniformTypeIdentifiers
import ImageIO
import PDFKit

func safeURL(_ address: String?) -> URL? {
    guard let address, let url = URL(string: address), ["http","https"].contains(url.scheme?.lowercased() ?? ""),
          url.host != nil, url.user == nil, url.password == nil else { return nil }
    #if TWO_STAGING
    guard StagePermit.allows(url) else { return nil }
    #endif
    return url
}

struct MapButton: View {
    let place: String
    @State private var searching = false
    @State private var missing = false
    var body: some View {
        Button("Открыть в Картах", systemImage:"map") {
            searching = true
            Task {
                defer { searching = false }
                let request = MKLocalSearch.Request()
                request.naturalLanguageQuery = place
                do {
                    let result = try await MKLocalSearch(request:request).start()
                    guard let map = result.mapItems.first else { missing = true; return }
                    missing = !map.openInMaps(launchOptions: nil)
                } catch { missing = true }
            }
        }.disabled(searching)
        if missing { Text("Не удалось открыть адрес. Проверьте подключение и название места.").font(.caption) }
    }
}

struct EventSheet: UIViewControllerRepresentable {
    let event: Event
    @Environment(\.dismiss) private var dismiss
    final class Coordinator: NSObject, EKEventEditViewDelegate {
        let calendar = EKEventStore()
        let close: DismissAction
        init(close: DismissAction) { self.close = close }
        func eventEditViewController(_ controller: EKEventEditViewController, didCompleteWith action: EKEventEditViewAction) {
            close()
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(close:dismiss) }
    func makeUIViewController(context: Context) -> EKEventEditViewController {
        // The system editor chooses a calendar and confirms a single occurrence.
        let source = context.coordinator.calendar
        let draft = EKEvent(eventStore: source)
        draft.title = event.title
        draft.notes = event.description
        draft.location = event.location
        draft.url = safeURL(event.url)
        draft.isAllDay = event.allDay == true
        let start = event.start ?? Date()
        let end = event.end ?? start
        draft.startDate = start
        if draft.isAllDay {
            draft.endDate = Dates.calendar().date(byAdding: .day, value: 1, to: end)
        } else {
            draft.timeZone = event.zone
            draft.endDate = end > start ? end : start.addingTimeInterval(3600)
        }
        let controller = EKEventEditViewController()
        controller.overrideUserInterfaceStyle = .light
        controller.eventStore = source
        controller.event = draft
        controller.editViewDelegate = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: EKEventEditViewController, context: Context) {}
}

extension MediaFile {
    static func photo(_ bytes: Data) throws -> Self {
        guard bytes.count <= 40 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let type = CGImageSourceGetType(source),
              let mime = UTType(type as String)?.preferredMIMEType,
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString:Any],
              let w = properties[kCGImagePropertyPixelWidth] as? Int,
              let h = properties[kCGImagePropertyPixelHeight] as? Int,
              w > 0, h > 0, w <= 100_000_000 / h else { throw Failure.http(415) }
        let file = Self(bytes: bytes, type: mime)
        try file.validate(attachment: false)
        return file
    }
}

struct Camera: UIViewControllerRepresentable {
    @Environment(\.dismiss) private var dismiss
    @Environment(Store.self) private var store
    let take: (MediaFile) -> Void

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: Camera
        init(_ parent: Camera) { self.parent = parent }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            defer { parent.dismiss() }
            guard let image = info[.originalImage] as? UIImage,
                  let bytes = image.jpegData(compressionQuality: 0.94),
                  let file = try? MediaFile.photo(bytes) else {
                parent.store.notice = "Не получилось обработать снимок."
                return
            }
            parent.take(file)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        if UIImagePickerController.isSourceTypeAvailable(.camera) { picker.sourceType = .camera }
        picker.overrideUserInterfaceStyle = .light
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
}

struct FullImage: View {
    let path: String
    let label: String
    @Environment(Store.self) private var store
    @State private var image: UIImage?
    @State private var problem: String?
    var body: some View {
        Group {
            if let image { ZoomImage(image: image, caption: label) }
            else if let problem { RetryView(message: problem) { await load() } }
            else { ProgressView().tint(Ink.forest) }
        }.task(id: path) { await load() }
        .onDisappear { image = nil }
    }
    private func load() async {
        image = nil
        problem = nil
        do {
            let file = try await store.repository.picture(path)
            // Decode off the main actor. Only the visible page retains a raster.
            let raster = try await ImageDecode.raster(file.bytes, limit: 4096)
            try Task.checkCancellation()
            image = UIImage(cgImage: raster)
            NativeTrace.record(.raster, count: raster.width * raster.height)
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            problem = Failure.message(error)
            await store.handle(error)
        }
    }
}

struct ZoomImage: UIViewRepresentable {
    let image: UIImage
    let caption: String
    final class Coordinator: NSObject, UIScrollViewDelegate {
        let picture = UIImageView()
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
        func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
            // Only a magnified image needs its own pan gesture. At 1x leave the
            // horizontal drag to the enclosing page view, including after zooming out.
            scrollView.panGestureRecognizer.isEnabled = scale > scrollView.minimumZoomScale
            picture.accessibilityValue = "\(Int(scale * 100))%"
            NativeTrace.record(.zoom, count: Int(scale * 100))
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> UIScrollView {
        let view = UIScrollView()
        view.maximumZoomScale = 6
        view.minimumZoomScale = 1
        view.panGestureRecognizer.isEnabled = false
        view.delegate = context.coordinator
        view.contentInsetAdjustmentBehavior = .never
        let picture = context.coordinator.picture
        picture.contentMode = .scaleAspectFit
        picture.frame = view.bounds
        picture.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        picture.isAccessibilityElement = true
        picture.accessibilityIdentifier = "viewer.raster"
        picture.accessibilityValue = "100%"
        view.addSubview(picture)
        return view
    }
    static func dismantleUIView(_ view: UIScrollView, coordinator: Coordinator) {
        view.delegate = nil
        coordinator.picture.image = nil
        NativeTrace.record(.released)
    }
    func updateUIView(_ view: UIScrollView, context: Context) {
        let picture = context.coordinator.picture
        if picture.image !== image {
            view.setZoomScale(view.minimumZoomScale,animated:false)
            view.panGestureRecognizer.isEnabled = false
            picture.accessibilityValue = "100%"
            picture.image = image
        }
        picture.accessibilityLabel = caption.isEmpty ? "Фотография" : caption
    }
}

private struct PDFReader: UIViewRepresentable {
    let document: PDFDocument
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.document = document
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {}
}

private struct ShareFile: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url],applicationActivities:nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct FilePreview: View {
    let file: MediaFile
    @Environment(\.dismiss) private var dismiss
    @State private var export: URL?
    @State private var sharing = false
    @State private var failed = false
    var body: some View {
        NavigationStack {
            Group {
                if file.type == "application/pdf", let document = PDFDocument(data: file.bytes) {
                    PDFReader(document: document)
                } else if let image = UIImage(data: file.bytes) {
                    ZoomImage(image: image, caption: "Вложение")
                } else { ContentUnavailableView("Не удалось открыть файл",systemImage:"doc") }
            }
            .navigationTitle("Вложение").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                Button("Закрыть") { dismiss() }
                Button("Поделиться",systemImage:"square.and.arrow.up") {
                    do {
                        let url = FileManager.default.temporaryDirectory
                            .appendingPathComponent("two-export-" + UUID().uuidString).appendingPathExtension(file.suffix)
                        try file.bytes.write(to:url,options:[.atomic,.completeFileProtection])
                        export = url
                        sharing = true
                    } catch { failed = true }
                }
            }
        }
        .sheet(isPresented:$sharing,onDismiss:clean) { if let export { ShareFile(url:export) } }
        .onDisappear(perform:clean)
        .alert("Не удалось подготовить файл",isPresented:$failed) { Button("Закрыть") {} }
    }
    private func clean() {
        if let export { try? FileManager.default.removeItem(at:export) }
        export = nil
    }
}
