import CoreGraphics
import Foundation
import Testing
@testable import BookshelfCore

/// Dragging the crop's corners by hand.
///
/// The reason this is tested rather than eyeballed: an illegal quad doesn't
/// throw, it renders. A bow-tie comes out of `CIPerspectiveCorrection` as a
/// smear and a collapsed one as a sliver, and both look like a broken camera
/// rather than a shape nobody should have been allowed to make.
struct SpineManualCropTests {

    static func upright(x: Double, y: Double, w: Double, h: Double) -> SpineQuad {
        SpineQuad(rect: CGRect(x: x, y: y, width: w, height: h))
    }

    // MARK: - Starting shape

    @Test("the default crop is spine-shaped in the photo, not in normalised space")
    func centredQuadIsSpineShaped() {
        // Normalised space is square, so a quad that *looks* spine-shaped by its
        // own numbers is the wrong shape once it's back in a 3:4 photo. Measuring
        // in pixels is the only assertion that catches that.
        let photo = CGSize(width: 3024, height: 4032)
        let quad = SpineManualCrop.centredQuad(imageAspect: photo.width / photo.height)
        let pixels = quad.scaled(to: photo)

        #expect(abs(pixels.aspect - SpineCrop.aspect) < 0.01)
        #expect(abs(quad.boundingBox.midX - 0.5) < 0.001)
        #expect(abs(quad.boundingBox.midY - 0.5) < 0.001)
        #expect(SpineManualCrop.isUsable(quad))
    }

    @Test("a photo narrower than a spine still gets a usable crop")
    func centredQuadFitsNarrowPhoto() {
        // A crop out of a panorama, or a tall strip: width becomes the binding
        // limit and an unconstrained quad would run off both sides.
        let quad = SpineManualCrop.centredQuad(imageAspect: 0.08)
        #expect(SpineManualCrop.isUsable(quad))
        #expect(quad.boundingBox.minX >= 0)
        #expect(quad.boundingBox.maxX <= 1)
        #expect(quad.boundingBox.maxY <= 1)
    }

    @Test("a zero aspect doesn't produce a nonsense quad")
    func centredQuadHandlesZero() {
        // The first layout pass, or a photo that failed to decode its size.
        #expect(SpineManualCrop.isUsable(SpineManualCrop.centredQuad(imageAspect: 0)))
    }

    // MARK: - The photo's frame on screen

    @Test("the photo is fitted, so every part of it can be reached")
    func fitsRatherThanFills() {
        // Aspect-*fit*, unlike the viewfinder: a corner can only be dragged onto
        // something that's actually on screen, and a missed spine is often at
        // the edge of the frame.
        let fitted = SpineManualCrop.fittedRect(imageAspect: 3 / 4, in: CGSize(width: 393, height: 700))
        #expect(fitted.width <= 393.5)
        #expect(fitted.height <= 700.5)
        #expect(abs(fitted.width / fitted.height - 3 / 4) < 0.001)
        #expect(abs(fitted.midX - 196.5) < 0.5)
        #expect(abs(fitted.midY - 350) < 0.5)
    }

    @Test("a wide photo in a tall window is limited by width")
    func fitsWidePhoto() {
        let fitted = SpineManualCrop.fittedRect(imageAspect: 4 / 3, in: CGSize(width: 400, height: 900))
        #expect(fitted.width == 400)
        #expect(abs(fitted.height - 300) < 0.5)
        #expect(fitted.minY > 0, "a fitted photo is centred, not pinned to the top")
    }

    @Test("a zero container refuses instead of dividing by zero")
    func fitsNothing() {
        #expect(SpineManualCrop.fittedRect(imageAspect: 0.75, in: .zero) == .zero)
        #expect(SpineManualCrop.fittedRect(imageAspect: 0, in: CGSize(width: 10, height: 10)) == .zero)
    }

    @Test("placing a point and normalising it back is a round trip")
    func mappingRoundTrips() {
        // Every drag goes through both directions. A scale or origin error here
        // makes the crop land somewhere other than where the finger was.
        let fitted = SpineManualCrop.fittedRect(imageAspect: 3 / 4, in: CGSize(width: 393, height: 700))
        for point in [CGPoint(x: 0, y: 0), CGPoint(x: 0.5, y: 0.5), CGPoint(x: 0.22, y: 0.87), CGPoint(x: 1, y: 1)] {
            let back = SpineManualCrop.normalise(SpineManualCrop.place(point, in: fitted), in: fitted)
            #expect(abs(back.x - point.x) < 0.0001)
            #expect(abs(back.y - point.y) < 0.0001)
        }
    }

    @Test("the placed quad keeps its corners in order")
    func placesWholeQuad() {
        let fitted = CGRect(x: 20, y: 50, width: 200, height: 400)
        let placed = SpineManualCrop.place(Self.upright(x: 0.25, y: 0.1, w: 0.5, h: 0.8), in: fitted)
        #expect(placed.topLeft == CGPoint(x: 70, y: 90))
        #expect(placed.bottomRight == CGPoint(x: 170, y: 410))
        #expect(placed.topLeft.y < placed.bottomLeft.y, "top must stay above bottom")
        #expect(placed.topLeft.x < placed.topRight.x, "left must stay left of right")
    }

    // MARK: - Grabbing a handle

    @Test("a touch near a handle grabs it, and one in open space grabs nothing")
    func grabsNearestHandle() {
        let fitted = CGRect(x: 0, y: 0, width: 400, height: 800)
        let quad = Self.upright(x: 0.25, y: 0.25, w: 0.5, h: 0.5)   // 100,200 … 300,600

        #expect(SpineManualCrop.corner(near: CGPoint(x: 108, y: 210), of: quad, in: fitted, radius: 44) == .topLeft)
        #expect(SpineManualCrop.corner(near: CGPoint(x: 295, y: 590), of: quad, in: fitted, radius: 44) == .bottomRight)
        #expect(SpineManualCrop.corner(near: CGPoint(x: 200, y: 400), of: quad, in: fitted, radius: 44) == nil)
    }

    @Test("with two handles under the thumb, the nearer one wins")
    func grabsTheNearerOfTwo() {
        // A thin spine puts the left and right handles within one finger of each
        // other. Picking the first match instead of the closest makes the wrong
        // corner jump, which reads as the crop fighting back.
        let fitted = CGRect(x: 0, y: 0, width: 400, height: 800)
        let thin = Self.upright(x: 0.45, y: 0.2, w: 0.06, h: 0.6)   // x: 180 … 204
        #expect(SpineManualCrop.corner(near: CGPoint(x: 202, y: 162), of: thin, in: fitted, radius: 44) == .topRight)
        #expect(SpineManualCrop.corner(near: CGPoint(x: 182, y: 162), of: thin, in: fitted, radius: 44) == .topLeft)
    }

    // MARK: - Moving a corner

    @Test("a corner follows the finger")
    func movesCorner() {
        let quad = Self.upright(x: 0.3, y: 0.2, w: 0.3, h: 0.6)
        let moved = SpineManualCrop.moving(quad, corner: .topLeft, to: CGPoint(x: 0.1, y: 0.05))
        #expect(moved.topLeft == CGPoint(x: 0.1, y: 0.05))
        // Only that corner: the others must not be dragged along.
        #expect(moved.topRight == quad.topRight)
        #expect(moved.bottomLeft == quad.bottomLeft)
    }

    @Test("a corner dragged past the photo's edge stops at the edge")
    func clampsToPhoto() {
        let quad = Self.upright(x: 0.3, y: 0.2, w: 0.3, h: 0.6)
        let moved = SpineManualCrop.moving(quad, corner: .topLeft, to: CGPoint(x: -0.4, y: -0.9))
        #expect(moved.topLeft == CGPoint(x: 0, y: 0))
        #expect(SpineManualCrop.isUsable(moved))
    }

    @Test("a corner dragged past its neighbours is refused, not folded")
    func refusesBowTie() {
        // Dragging the top-left corner below and to the right of the bottom-right
        // one makes a bow-tie. Perspective correction renders that as a smear,
        // so the move never happens.
        let quad = Self.upright(x: 0.3, y: 0.2, w: 0.3, h: 0.6)
        let folded = SpineManualCrop.moving(quad, corner: .topLeft, to: CGPoint(x: 0.9, y: 0.95))
        #expect(folded == quad, "the fold should have been refused")
    }

    @Test("a corner dragged onto its neighbour is refused")
    func refusesCollapse() {
        let quad = Self.upright(x: 0.3, y: 0.2, w: 0.3, h: 0.6)
        #expect(SpineManualCrop.moving(quad, corner: .topLeft, to: quad.topRight) == quad)
        // And short of that: squashed to a line the handles overlap and there is
        // nothing left to crop.
        let squashed = SpineManualCrop.moving(quad, corner: .topLeft, to: CGPoint(x: 0.5995, y: 0.2))
        #expect(squashed == quad)
    }

    @Test("a legitimate tilt is allowed — books are not held square")
    func allowsTilt() {
        // The whole point of four corners rather than a rectangle: a book
        // photographed at an angle is a trapezium, and straightening it is what
        // keeps the background out of the crop.
        let quad = Self.upright(x: 0.3, y: 0.2, w: 0.3, h: 0.6)
        let tilted = SpineManualCrop.moving(quad, corner: .topRight, to: CGPoint(x: 0.55, y: 0.14))
        #expect(tilted.topRight == CGPoint(x: 0.55, y: 0.14))
        #expect(SpineManualCrop.isUsable(tilted))
    }

    // MARK: - Moving the whole crop

    @Test("the whole crop can be dragged, keeping its shape")
    func offsetsWholeQuad() {
        let quad = Self.upright(x: 0.3, y: 0.2, w: 0.2, h: 0.5)
        let moved = SpineManualCrop.offsetting(quad, by: CGSize(width: 0.1, height: -0.1))
        #expect(abs(moved.topLeft.x - 0.4) < 0.0001)
        #expect(abs(moved.topLeft.y - 0.1) < 0.0001)
        #expect(abs(moved.shortestSide - quad.shortestSide) < 0.0001, "the shape must survive the move")
    }

    @Test("dragging the crop off the photo stops it at the edge")
    func offsetClampsAtTheEdge() {
        let quad = Self.upright(x: 0.3, y: 0.2, w: 0.2, h: 0.5)
        let moved = SpineManualCrop.offsetting(quad, by: CGSize(width: 5, height: 5))
        let box = moved.boundingBox
        #expect(abs(box.maxX - 1) < 0.0001)
        #expect(abs(box.maxY - 1) < 0.0001)
        #expect(SpineManualCrop.isUsable(moved))
    }

    // MARK: - Convexity, on its own

    @Test("convexity tells a shape from a fold")
    func detectsConvexity() {
        #expect(Self.upright(x: 0.2, y: 0.2, w: 0.4, h: 0.4).isConvex)
        // Swapping two adjacent corners is the fold, whichever way round.
        let folded = SpineQuad(
            topLeft: CGPoint(x: 0.6, y: 0.2),
            topRight: CGPoint(x: 0.2, y: 0.2),
            bottomRight: CGPoint(x: 0.6, y: 0.6),
            bottomLeft: CGPoint(x: 0.2, y: 0.6)
        )
        #expect(!folded.isConvex)
        // Three corners in a line is not a quadrilateral either.
        let flat = SpineQuad(
            topLeft: CGPoint(x: 0.2, y: 0.2),
            topRight: CGPoint(x: 0.6, y: 0.2),
            bottomRight: CGPoint(x: 0.6, y: 0.2),
            bottomLeft: CGPoint(x: 0.2, y: 0.6)
        )
        #expect(!flat.isConvex)
    }

    // MARK: - From a guide to draggable corners

    @Test("the guide the user framed becomes the crop they can adjust")
    func guideBecomesQuad() {
        // The handoff that makes "it didn't detect it, let me fix it by hand"
        // possible at all: whatever the shutter kept has to arrive as four
        // corners in the photo's own space.
        let preview = CGSize(width: 393, height: 380)
        let image = CGSize(width: 3024, height: 4032)
        let guide = SpineCrop.guideRect(in: preview)
        let rect = try! #require(SpineCrop.cropRect(guide: guide, previewSize: preview, imageSize: image))

        let quad = try! #require(SpineQuad(pixelRect: rect, in: image))
        #expect(SpineManualCrop.isUsable(quad))
        // Same region, same shape, just expressed as corners.
        #expect(abs(quad.scaled(to: image).boundingBox.midX - rect.midX) < 1)
        #expect(abs(quad.scaled(to: image).boundingBox.midY - rect.midY) < 1)
        #expect(abs(quad.scaled(to: image).aspect - SpineCrop.aspect) < 0.02)
    }

    @Test("a zero-sized image refuses rather than dividing by zero")
    func rejectsZeroImage() {
        #expect(SpineQuad(pixelRect: CGRect(x: 0, y: 0, width: 10, height: 10), in: .zero) == nil)
    }
}
