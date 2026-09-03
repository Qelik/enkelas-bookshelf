import BookshelfCore
import SwiftUI

/// Drag the four corners of a spine crop.
///
/// The detector is right most of the time and wrong in exactly the cases that
/// matter to somebody cataloguing a shelf: a dust jacket with a photograph on
/// it, two thin paperbacks read as one, a spine against a busy background, a
/// book held at an angle. The photograph is perfectly good in all of those —
/// only the rectangle is wrong. Without this the answer was "take it again and
/// hope", which for a book already back on the shelf is no answer at all.
///
/// Four corners rather than a rectangle because a book is never held square to
/// the phone. A trapezium that follows the spine's real edges gets straightened
/// on the way out; a rectangle drawn over the same book would keep a wedge of
/// background in two of its corners.
///
/// The crop is held in the photo's own normalised space, never in view points,
/// so a rotation or a layout change can't move it. `SpineManualCrop` owns the
/// mapping and the rule about which moves are allowed.
struct SpineCropEditor: View {
    /// The photo the crop comes out of, already upright.
    let photo: UIImage
    /// Where the corners started — whatever the camera or the detector chose.
    let initial: SpineQuad
    var onUse: (SpineQuad) -> Void

    @Environment(\.dismiss) private var dismiss

    @State private var quad: SpineQuad
    /// What the finger took hold of, and the crop as it was at that moment.
    ///
    /// Deltas are applied to the remembered shape rather than accumulated onto
    /// the live one: a move that gets refused would otherwise lose the offset
    /// for good, and the crop would drift behind the finger.
    @State private var grab: Grab?

    private enum Grab: Equatable {
        case corner(SpineQuad.Corner, from: SpineQuad)
        case whole(from: SpineQuad)
        /// The drag started on empty space. Remembered rather than left nil so a
        /// finger passing over a handle mid-drag doesn't suddenly grab it.
        case nothing
    }

    /// Comfortably bigger than the drawn circle. A thin spine puts two handles
    /// within one finger of each other, which is why the nearest wins rather
    /// than the first found.
    private let grabRadius = 46.0
    private let handleSize = 24.0
    private let loupeSize = 116.0

    init(photo: UIImage, quad: SpineQuad, onUse: @escaping (SpineQuad) -> Void) {
        self.photo = photo
        self.initial = quad
        self.onUse = onUse
        _quad = State(initialValue: quad)
    }

    private var imageAspect: Double {
        photo.size.height > 0 ? photo.size.width / photo.size.height : 1
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                canvas
                footer
            }
            .background(.black)
            .navigationTitle("Adjust the crop")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.black, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Use crop") {
                        onUse(quad)
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        // The whole screen is a photograph on black; a light navigation bar over
        // that would be the only bright thing on it.
        .preferredColorScheme(.dark)
    }

    // MARK: - The photo, and the crop over it

    private var canvas: some View {
        GeometryReader { geo in
            // Fitted, not filled, unlike the viewfinder: a corner can only be
            // dragged onto something that is actually on screen, and the spine
            // the detector missed is often at the very edge of the frame.
            let fitted = SpineManualCrop.fittedRect(imageAspect: imageAspect, in: geo.size)
            let placed = SpineManualCrop.place(quad, in: fitted)

            ZStack {
                Image(uiImage: photo)
                    .resizable()
                    .frame(width: fitted.width, height: fitted.height)
                    .position(x: fitted.midX, y: fitted.midY)

                Rectangle()
                    .fill(.black.opacity(0.6))
                    .reverseMask { QuadShape(quad: placed) }

                QuadShape(quad: placed)
                    .stroke(.white, lineWidth: 2)

                ForEach(SpineQuad.Corner.allCases, id: \.self) { corner in
                    handle(active: activeCorner == corner)
                        .position(placed[corner])
                }

                // The thumb sits exactly on top of the corner being placed, so
                // the one thing the user needs to see is the one thing they
                // can't. The loupe shows it, pinned to the opposite corner of
                // the screen so it never ends up under the same hand.
                if let corner = activeCorner {
                    loupe(at: quad[corner], fitted: fitted)
                        .frame(width: loupeSize, height: loupeSize)
                        .position(loupeCentre(opposite: placed[corner], in: geo.size))
                        .allowsHitTesting(false)
                        .transition(.opacity)
                }
            }
            .contentShape(.rect)
            .gesture(drag(in: fitted))
            .animation(.easeOut(duration: 0.12), value: activeCorner)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
    }

    private func handle(active: Bool) -> some View {
        Circle()
            .fill(.white)
            .frame(width: active ? handleSize + 8 : handleSize,
                   height: active ? handleSize + 8 : handleSize)
            .overlay { Circle().strokeBorder(.black.opacity(0.35), lineWidth: 1.5) }
            .shadow(radius: 3)
    }

    /// The photo around `point` at 2.5×, with a crosshair on the corner itself.
    ///
    /// `point` is normalised, so the photo is drawn at 2.5× the size it has on
    /// screen and then shifted until that point lands in the middle of the
    /// circle — no second coordinate space to get wrong.
    private func loupe(at point: CGPoint, fitted: CGRect, magnification: Double = 2.5) -> some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height)
            let big = CGSize(width: fitted.width * magnification,
                             height: fitted.height * magnification)
            ZStack(alignment: .topLeading) {
                Color.black
                Image(uiImage: photo)
                    .resizable()
                    .frame(width: big.width, height: big.height)
                    .offset(x: side / 2 - point.x * big.width,
                            y: side / 2 - point.y * big.height)
            }
            .frame(width: side, height: side)
            .clipShape(.circle)
            .overlay {
                // A crosshair, so what's being placed is the centre of the loupe
                // rather than "somewhere in this circle".
                ZStack {
                    Rectangle().fill(.white.opacity(0.8)).frame(width: 1, height: 18)
                    Rectangle().fill(.white.opacity(0.8)).frame(width: 18, height: 1)
                }
            }
            .overlay { Circle().strokeBorder(.white.opacity(0.75), lineWidth: 2) }
            .shadow(radius: 6)
        }
    }

    private func loupeCentre(opposite point: CGPoint, in size: CGSize) -> CGPoint {
        let inset = loupeSize / 2 + 18
        return CGPoint(
            x: point.x < size.width / 2 ? size.width - inset : inset,
            y: point.y < size.height / 2 ? size.height - inset : inset
        )
    }

    private var activeCorner: SpineQuad.Corner? {
        if case .corner(let corner, _) = grab { return corner }
        return nil
    }

    // MARK: - Dragging

    private func drag(in fitted: CGRect) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                guard fitted.width > 0, fitted.height > 0 else { return }
                if grab == nil { take(hold: value.startLocation, in: fitted) }
                apply(value.translation, in: fitted)
            }
            .onEnded { _ in
                if activeCorner != nil { Haptics.pageTurn() }
                grab = nil
            }
    }

    private func take(hold point: CGPoint, in fitted: CGRect) {
        if let corner = SpineManualCrop.corner(near: point, of: quad, in: fitted, radius: grabRadius) {
            grab = .corner(corner, from: quad)
            Haptics.pageTurn()
        } else if QuadShape(quad: SpineManualCrop.place(quad, in: fitted)).path(in: .zero).contains(point) {
            // Inside the crop, so the whole thing moves. Reframing a crop that
            // is the right shape in the wrong place is otherwise four separate
            // drags that have to agree with each other.
            grab = .whole(from: quad)
        } else {
            grab = .nothing
        }
    }

    private func apply(_ translation: CGSize, in fitted: CGRect) {
        switch grab {
        case .corner(let corner, let from):
            // Translation from where the handle was, not the raw finger
            // position: grabbing a handle slightly off-centre shouldn't make the
            // corner jump to meet the thumb.
            let was = SpineManualCrop.place(from[corner], in: fitted)
            let target = CGPoint(x: was.x + translation.width, y: was.y + translation.height)
            quad = SpineManualCrop.moving(
                from,
                corner: corner,
                to: SpineManualCrop.normalise(target, in: fitted)
            )
        case .whole(let from):
            quad = SpineManualCrop.offsetting(from, by: CGSize(
                width: translation.width / fitted.width,
                height: translation.height / fitted.height
            ))
        case .nothing, nil:
            break
        }
    }

    // MARK: - Footer

    private var footer: some View {
        VStack(spacing: 10) {
            Text("Drag the corners onto the spine. A tilted book can have a tilted crop — it gets straightened.")
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.75))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28)

            HStack(spacing: 18) {
                Button("Start again") { reset(to: initial) }
                    .disabled(quad == initial)
                Button("Whole photo") { reset(to: SpineQuad(rect: CGRect(x: 0, y: 0, width: 1, height: 1))) }
            }
            .font(.footnote)
            .tint(.white)
        }
        .padding(.vertical, 18)
        .frame(maxWidth: .infinity)
        .background(.black)
    }

    private func reset(to target: SpineQuad) {
        withAnimation(.easeOut(duration: 0.2)) { quad = target }
        Haptics.pageTurn()
    }
}
