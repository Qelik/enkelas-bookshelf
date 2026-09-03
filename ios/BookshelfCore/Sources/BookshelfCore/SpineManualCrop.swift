import CoreGraphics
import Foundation

/// Moving the four corners of a spine crop by hand.
///
/// Detection is right most of the time and wrong in exactly the cases that
/// matter to somebody cataloguing a shelf: a dust jacket with a photograph on
/// it, a spine against a busy background, a book held at an angle, two thin
/// paperbacks read as one. The photograph is perfectly good in all of those —
/// only the rectangle is wrong — so the answer is to fix the rectangle rather
/// than make the user shoot the book again and hope.
///
/// The crop lives in the photo's own normalised space, never in view points, so
/// a rotation or a layout change can't move it. Everything here is the mapping
/// between the two, plus the rule about which moves are allowed: a bow-tie or a
/// collapsed quad is something `CIPerspectiveCorrection` renders as a smear, so
/// those are refused here where it can be tested rather than discovered on
/// screen.
public enum SpineManualCrop {

    /// How short a side may get, normalised. Below this the crop is a line and
    /// the handles sit on top of each other.
    public static let minSide = 0.03

    // MARK: - Where the corners start

    /// The largest spine-shaped quad that fits, centred.
    ///
    /// The starting point for a photo out of the library, which has no guide to
    /// honour, and the honest answer for a capture where nothing was detected:
    /// the middle is the only defensible guess, and now it's a guess the user
    /// can drag into place.
    ///
    /// `imageAspect` is width over height. Normalised space is square, so the
    /// photo's own aspect is what turns a spine's shape into corner coordinates.
    public static func centredQuad(imageAspect: Double, heightFraction: Double = 0.8) -> SpineQuad {
        guard imageAspect > 0 else { return SpineQuad(rect: CGRect(x: 0.4, y: 0.1, width: 0.2, height: 0.8)) }

        var height = min(0.98, max(minSide, heightFraction))
        var width = SpineCrop.aspect * height / imageAspect
        // A photo narrower than a spine is unlikely but not impossible — a crop
        // out of a panorama, say. Width becomes the binding limit there.
        if width > 0.9 {
            width = 0.9
            height = min(0.98, width * imageAspect / SpineCrop.aspect)
        }
        return SpineQuad(rect: CGRect(
            x: (1 - width) / 2,
            y: (1 - height) / 2,
            width: width,
            height: height
        ))
    }

    // MARK: - Photo space ↔ view space

    /// The rectangle an aspect-*fit* photo occupies inside `container`.
    ///
    /// The editor fits rather than fills: adjusting corners against a photo
    /// whose edges are off-screen would mean the crop can't reach the part of
    /// the picture that's hidden, which is precisely where a missed spine
    /// tends to be.
    public static func fittedRect(imageAspect: Double, in container: CGSize) -> CGRect {
        guard imageAspect > 0, container.width > 0, container.height > 0 else { return .zero }

        var width = container.width
        var height = width / imageAspect
        if height > container.height {
            height = container.height
            width = height * imageAspect
        }
        return CGRect(
            x: (container.width - width) / 2,
            y: (container.height - height) / 2,
            width: width,
            height: height
        )
    }

    /// A normalised point, in the coordinates of the photo as it's laid out.
    public static func place(_ normalised: CGPoint, in fitted: CGRect) -> CGPoint {
        CGPoint(
            x: fitted.minX + normalised.x * fitted.width,
            y: fitted.minY + normalised.y * fitted.height
        )
    }

    /// A point in the laid-out photo's coordinates, back to normalised.
    public static func normalise(_ point: CGPoint, in fitted: CGRect) -> CGPoint {
        guard fitted.width > 0, fitted.height > 0 else { return .zero }
        return CGPoint(
            x: (point.x - fitted.minX) / fitted.width,
            y: (point.y - fitted.minY) / fitted.height
        )
    }

    /// The whole quad, in the laid-out photo's coordinates — what gets drawn.
    public static func place(_ quad: SpineQuad, in fitted: CGRect) -> SpineQuad {
        SpineQuad(
            topLeft: place(quad.topLeft, in: fitted),
            topRight: place(quad.topRight, in: fitted),
            bottomRight: place(quad.bottomRight, in: fitted),
            bottomLeft: place(quad.bottomLeft, in: fitted)
        )
    }

    // MARK: - Grabbing

    /// Which corner a touch grabbed, or nil when it landed on none.
    ///
    /// `radius` is in the laid-out photo's coordinates, so the grab area can be
    /// a finger-sized target rather than the small circle that's drawn. Nearest
    /// wins, which matters on a thin spine where two handles are close enough
    /// that both are under the thumb.
    public static func corner(
        near point: CGPoint,
        of quad: SpineQuad,
        in fitted: CGRect,
        radius: Double
    ) -> SpineQuad.Corner? {
        var best: (corner: SpineQuad.Corner, distance: Double)?
        for corner in SpineQuad.Corner.allCases {
            let at = place(quad[corner], in: fitted)
            let dx = at.x - point.x, dy = at.y - point.y
            let distance = Double((dx * dx + dy * dy).squareRoot())
            guard distance <= radius else { continue }
            if best == nil || distance < best!.distance {
                best = (corner: corner, distance: distance)
            }
        }
        return best?.corner
    }

    // MARK: - Moving

    /// `quad` with one corner moved, or `quad` unchanged when the move would
    /// break it.
    ///
    /// Refusing outright rather than clamping to the nearest legal spot is
    /// deliberate: a handle that stops dead reads as a limit, while one that
    /// slides off to somewhere the finger isn't reads as a bug.
    public static func moving(
        _ quad: SpineQuad,
        corner: SpineQuad.Corner,
        to point: CGPoint
    ) -> SpineQuad {
        let candidate = quad.moving(corner, to: clampedToPhoto(point))
        return isUsable(candidate) ? candidate : quad
    }

    /// The whole crop moved, held inside the photo.
    ///
    /// Clamped rather than refused, unlike a corner: dragging a thing until it
    /// stops against the edge is what dragging anything on iOS does, and here
    /// the shape is preserved so there's nothing to break.
    public static func offsetting(_ quad: SpineQuad, by delta: CGSize) -> SpineQuad {
        let box = quad.boundingBox
        let dx = min(max(delta.width, -box.minX), max(0, 1 - box.maxX))
        let dy = min(max(delta.height, -box.minY), max(0, 1 - box.maxY))
        return quad.offset(by: CGSize(width: dx, height: dy))
    }

    /// Whether a quad is something the crop can actually be made from: inside
    /// the photo, not folded over itself, and not squashed to a line.
    public static func isUsable(_ quad: SpineQuad) -> Bool {
        let slack = 0.0005
        let inside = quad.corners.allSatisfy {
            $0.x >= -slack && $0.x <= 1 + slack && $0.y >= -slack && $0.y <= 1 + slack
        }
        return inside && quad.isConvex && quad.shortestSide >= minSide
    }

    private static func clampedToPhoto(_ point: CGPoint) -> CGPoint {
        CGPoint(x: min(max(point.x, 0), 1), y: min(max(point.y, 0), 1))
    }
}


public extension SpineQuad {

    /// One of the four handles.
    enum Corner: Hashable, Sendable, CaseIterable {
        case topLeft, topRight, bottomRight, bottomLeft
    }

    subscript(corner: Corner) -> CGPoint {
        get {
            switch corner {
            case .topLeft: topLeft
            case .topRight: topRight
            case .bottomRight: bottomRight
            case .bottomLeft: bottomLeft
            }
        }
        set {
            switch corner {
            case .topLeft: topLeft = newValue
            case .topRight: topRight = newValue
            case .bottomRight: bottomRight = newValue
            case .bottomLeft: bottomLeft = newValue
            }
        }
    }

    /// An axis-aligned quad from a rect in the same coordinate space.
    init(rect: CGRect) {
        self.init(
            topLeft: CGPoint(x: rect.minX, y: rect.minY),
            topRight: CGPoint(x: rect.maxX, y: rect.minY),
            bottomRight: CGPoint(x: rect.maxX, y: rect.maxY),
            bottomLeft: CGPoint(x: rect.minX, y: rect.maxY)
        )
    }

    /// An axis-aligned quad from a rect in pixels, normalised against the image
    /// it was measured in. The bridge from `SpineCrop.cropRect` — a guide the
    /// user lined a book up in — to something whose corners can be dragged.
    init?(pixelRect: CGRect, in imageSize: CGSize) {
        guard imageSize.width > 0, imageSize.height > 0 else { return nil }
        self.init(rect: CGRect(
            x: pixelRect.minX / imageSize.width,
            y: pixelRect.minY / imageSize.height,
            width: pixelRect.width / imageSize.width,
            height: pixelRect.height / imageSize.height
        ))
    }

    func moving(_ corner: Corner, to point: CGPoint) -> SpineQuad {
        var moved = self
        moved[corner] = point
        return moved
    }

    func offset(by delta: CGSize) -> SpineQuad {
        func shift(_ p: CGPoint) -> CGPoint {
            CGPoint(x: p.x + delta.width, y: p.y + delta.height)
        }
        return SpineQuad(
            topLeft: shift(topLeft), topRight: shift(topRight),
            bottomRight: shift(bottomRight), bottomLeft: shift(bottomLeft)
        )
    }

    /// The shortest of the four edges. Averages hide a collapsed side — a quad
    /// with one edge of zero and one long one still averages to something
    /// respectable — and a collapsed side is a triangle, not a crop.
    var shortestSide: Double {
        func length(_ a: CGPoint, _ b: CGPoint) -> Double {
            ((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)).squareRoot()
        }
        return [
            length(topLeft, topRight),
            length(topRight, bottomRight),
            length(bottomRight, bottomLeft),
            length(bottomLeft, topLeft),
        ].min() ?? 0
    }

    /// True when the corners still make a simple, non-degenerate quadrilateral.
    ///
    /// Dragging one corner past its neighbours makes a bow-tie, which
    /// perspective correction renders as a smear. The test is that every turn
    /// goes the same way round; a zero turn means two corners have met, or all
    /// three are in a line, and that's no longer a shape either.
    var isConvex: Bool {
        let points = corners
        var sign = 0.0
        for index in 0..<4 {
            let a = points[index]
            let b = points[(index + 1) % 4]
            let c = points[(index + 2) % 4]
            let cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
            if abs(cross) < 1e-6 { return false }
            if sign == 0 {
                sign = cross
            } else if cross * sign < 0 {
                return false
            }
        }
        return true
    }
}
