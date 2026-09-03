import AVFoundation
import BookshelfCore
import PhotosUI
import SwiftUI

/// Photograph a book's spine, so the shelf shows the real thing.
///
/// Two ways in, because the camera isn't always available — no hardware (the
/// Simulator), permission denied, or simply because the book isn't to hand and
/// there's already a photo in the library. Both arrive at the same confirm step,
/// and both can have their crop moved by hand from there, so neither is the
/// second-class path.
struct SpinePhotoView: View {
    @Environment(SpinePhotos.self) private var photos
    @Environment(\.themeBackground) private var background
    @Environment(\.dismiss) private var dismiss

    let book: WireBook

    @StateObject private var camera = SpineCameraController()
    @State private var cameraReady = false
    @State private var cameraDenied = false
    @State private var picked: PhotosPickerItem?
    @State private var pending: PendingSpine?
    @State private var adjusting = false
    @State private var busy = false
    @State private var problem: String?

    private var hasCamera: Bool {
        AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) != nil
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let pending {
                    confirm(pending)
                } else if cameraReady {
                    viewfinder
                } else {
                    unavailable
                }
            }
            .themedPage()
            .navigationTitle("Spine photo")
            .toolbarBackground(background, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                if photos.hasPhoto(for: book.id), pending == nil {
                    ToolbarItem(placement: .destructiveAction) {
                        Button("Remove", role: .destructive) {
                            photos.delete(bookID: book.id)
                            dismiss()
                        }
                    }
                }
            }
            .task { await startCamera() }
            .onDisappear { camera.stop() }
            .onChange(of: picked) { _, item in
                guard let item else { return }
                Task { await loadFromLibrary(item) }
            }
            .fullScreenCover(isPresented: $adjusting) {
                if let pending {
                    SpineCropEditor(photo: pending.photo, quad: pending.quad) { quad in
                        recrop(to: quad)
                    }
                }
            }
            .alert("Couldn't save that", isPresented: .constant(problem != nil), presenting: problem) { _ in
                Button("OK") { problem = nil }
            } message: { Text($0) }
        }
    }

    // MARK: - Viewfinder

    private var viewfinder: some View {
        VStack(spacing: 0) {
            ZStack {
                SpineCameraPreview(controller: camera)
                SpineGuideOverlay(detected: camera.detected, imageAspect: camera.bufferAspect)
                // Tap to focus. Autofocus is continuous, but a spine held close
                // against a busy background is exactly where it guesses wrong,
                // and there has to be a way to say "this bit".
                TapToFocus { point in
                    camera.focus(at: point, in: camera.previewLayer)
                    Haptics.pageTurn()
                }
            }
            .clipped()

            controls {
                Button {
                    Task { await take() }
                } label: {
                    // The system's shutter: a ring with a filled centre. A labelled
                    // button here would be the only place in iOS that has one.
                    // It turns green once a spine is found, so the state is
                    // readable without looking away from the book.
                    ZStack {
                        Circle().strokeBorder(.white, lineWidth: 4).frame(width: 68, height: 68)
                        Circle()
                            .fill(camera.detected == nil ? Color.white : .green)
                            .frame(width: 56, height: 56)
                    }
                }
                .disabled(busy)
                .opacity(busy ? 0.5 : 1)
                .accessibilityLabel("Take the photo")
            }
        }
    }

    @ViewBuilder
    private var unavailable: some View {
        VStack(spacing: 12) {
            Spacer()
            Image(systemName: "camera.metering.unknown")
                .font(.largeTitle)
                .foregroundStyle(.secondary)
            Text(cameraDenied
                 ? "Bookshelf doesn't have camera access. Turn it on in Settings › Bookshelf, or choose a photo instead."
                 : "No camera on this device. Choose a photo instead.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            if cameraDenied, let url = URL(string: UIApplication.openSettingsURLString) {
                Link("Open Settings", destination: url).font(.footnote)
            }
            Spacer()
            controls { EmptyView() }
        }
    }

    /// The bar under the viewfinder: library on the left, shutter in the middle.
    private func controls<Shutter: View>(@ViewBuilder _ shutter: () -> Shutter) -> some View {
        ZStack {
            HStack {
                PhotosPicker(selection: $picked, matching: .images, photoLibrary: .shared()) {
                    Label("Choose a photo", systemImage: "photo.on.rectangle")
                        .labelStyle(.iconOnly)
                        .font(.title2)
                }
                Spacer()
            }
            .padding(.horizontal, 28)
            shutter()
        }
        .frame(height: 110)
        .frame(maxWidth: .infinity)
        .background(.black)
        .foregroundStyle(.white)
    }

    // MARK: - Confirm

    private func confirm(_ pending: PendingSpine) -> some View {
        VStack(spacing: 18) {
            Spacer()
            // Shown at the size and shape it will appear on the shelf, so what's
            // being approved is the actual result rather than a full-bleed
            // version of it.
            // Bounded on both axes, not just height: a hand-adjusted crop can
            // be any shape the user wanted, including the whole photo, and a
            // wide one framed only by its height would run off the screen.
            Image(uiImage: pending.crop)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(maxWidth: .infinity, maxHeight: 260)
                .padding(.horizontal, 40)
                .clipShape(.rect(cornerRadius: 3))
                .shadow(radius: 6, y: 3)
                .opacity(busy ? 0.4 : 1)
                .overlay { if busy { ProgressView().tint(.primary) } }

            Text("This is how \(book.title) will sit on the shelf.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)

            // Offered every time, not only when detection failed: the crop can
            // be plausible and still wrong, and the user is the one looking at
            // the book.
            Button {
                adjusting = true
            } label: {
                Label("Adjust the crop", systemImage: "crop")
                    .font(.footnote.weight(.medium))
            }
            .buttonStyle(.bordered)
            .disabled(busy)

            Spacer()
            HStack(spacing: 14) {
                Button("Retake") { discard() }
                    .buttonStyle(.bordered)
                Button("Use this photo") { save(pending.crop) }
                    .buttonStyle(.borderedProminent)
            }
            .disabled(busy)
            .padding(.bottom, 28)
        }
    }

    // MARK: - Actions

    private func startCamera() async {
        guard hasCamera else { return }
        guard await SpineCameraController.authorized() else {
            cameraDenied = true
            return
        }
        await camera.start()
        cameraReady = camera.failure == nil
        if let failure = camera.failure { problem = failure }
    }

    private func take() async {
        busy = true
        defer { busy = false }
        do {
            let capture = try await camera.capture()
            Haptics.saved()
            pending = PendingSpine(photo: capture.photo, quad: capture.quad, crop: capture.crop)
        } catch {
            problem = error.localizedDescription
        }
    }

    private func discard() {
        pending = nil
        picked = nil
    }

    /// A library photo gets the same treatment as a captured one: cropped to the
    /// spine shape, adjustable by hand, and shrunk on the way out — so the shelf
    /// is consistent whichever way it came.
    ///
    /// The picker has no guide to honour, so the middle of the photo is the only
    /// defensible starting point. It is also frequently wrong, which is exactly
    /// why the corners can be moved afterwards.
    private func loadFromLibrary(_ item: PhotosPickerItem) async {
        busy = true
        defer { busy = false }
        guard let data = try? await item.loadTransferable(type: Data.self),
              let image = UIImage(data: data)
        else {
            problem = "Couldn't read that photo."
            return
        }
        let prepared = await Task.detached(priority: .userInitiated) {
            PendingSpine.centred(on: image)
        }.value
        guard let prepared else {
            problem = "Couldn't read that photo."
            return
        }
        pending = prepared
    }

    /// Re-cut the same photo to corners the user moved.
    ///
    /// Off the main thread: perspective correction on a couple of megapixels is
    /// visible as a stutter, and it happens the moment the editor closes — which
    /// is precisely when the app should look composed.
    private func recrop(to quad: SpineQuad) {
        guard let photo = pending?.photo else { return }
        busy = true
        Task {
            let crop = await Task.detached(priority: .userInitiated) {
                SpineCameraController.extract(quad: quad, from: photo)
            }.value
            busy = false
            guard let crop else {
                problem = "Couldn't use that crop. Try moving the corners a little further apart."
                return
            }
            pending = PendingSpine(photo: photo, quad: quad, crop: crop)
            Haptics.saved()
        }
    }

    private func save(_ image: UIImage) {
        guard let data = SpineCameraController.shrink(image) else {
            problem = "Couldn't prepare that photo."
            return
        }
        photos.save(data, for: book.id)
        Haptics.unlocked()
        dismiss()
    }
}


/// A photo waiting to be approved, and the crop currently taken from it.
///
/// The photo is kept, not just the crop, because the crop is a proposal: the
/// detector misses spines on patterned dust jackets and busy shelves, and
/// re-cutting the picture the user already took beats making them take it again.
struct PendingSpine: Sendable {
    /// The source photo, upright and no larger than `SpineCrop.editingEdge`.
    var photo: UIImage
    /// The region currently kept, in the photo's normalised space.
    var quad: SpineQuad
    /// That region, straightened — what goes on the shelf if this is approved.
    var crop: UIImage

    /// The largest spine-shaped crop in the middle of a photo. The starting
    /// point for anything that arrives without a guide.
    static func centred(on image: UIImage) -> PendingSpine? {
        let photo = image.limited(toLongestEdge: SpineCrop.editingEdge)
        guard photo.size.width > 0, photo.size.height > 0 else { return nil }

        let quad = SpineManualCrop.centredQuad(imageAspect: photo.size.width / photo.size.height)
        guard let crop = SpineCameraController.extract(quad: quad, from: photo) else { return nil }
        return PendingSpine(photo: photo, quad: quad, crop: crop)
    }
}


/// A transparent layer that reports where it was tapped.
///
/// `onTapGesture` gives no location in the view's own coordinates before iOS 18,
/// and the focus conversion needs exactly that — so the tap is read from a
/// gesture with a coordinate space instead of guessed at.
private struct TapToFocus: View {
    var onTap: (CGPoint) -> Void

    @State private var ring: CGPoint?

    var body: some View {
        GeometryReader { geo in
            Color.clear
                .contentShape(.rect)
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onEnded { value in
                            let point = value.location
                            guard geo.frame(in: .local).contains(point) else { return }
                            onTap(point)
                            withAnimation(.easeOut(duration: 0.15)) { ring = point }
                            // The confirmation fades on its own; a marker that
                            // stayed would look like a permanent focus lock.
                            Task {
                                try? await Task.sleep(for: .seconds(0.9))
                                withAnimation(.easeOut(duration: 0.25)) { ring = nil }
                            }
                        }
                )
                .overlay {
                    if let ring {
                        RoundedRectangle(cornerRadius: 6)
                            .strokeBorder(.yellow, lineWidth: 1.5)
                            .frame(width: 64, height: 64)
                            .position(ring)
                            .transition(.opacity)
                    }
                }
        }
    }
}
