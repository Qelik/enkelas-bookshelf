import BookshelfCore
import CoreText
import SwiftUI
import UIKit

/// A slide's background, ported from `paintBackdrop()` in `src/wrapped.ts`.
///
/// The screen and the shared image both draw this view from the same seed, so
/// what's posted looks like what was seen. Everything is sized from the canvas,
/// never in points, which is what lets one painter serve both.
struct WrappedBackdrop: View {
    let slide: WrappedSlide
    let brand: String

    var body: some View {
        Canvas(opaque: true, renderer: WrappedPainter.renderer(for: slide, seed: slide.backdropSeed(brand: brand)))
            .accessibilityHidden(true)
    }
}

extension Color {
    init(_ rgb: AppTheme.RGB, opacity: Double = 1) {
        self.init(.sRGB, red: rgb.red, green: rgb.green, blue: rgb.blue, opacity: opacity)
    }
}

/// Outside the view on purpose. A closure written inside a `View` is isolated to
/// the main actor, and SwiftUI may draw from its own render thread; see
/// `ThemeColor.swift` for the crash that caused.
private enum WrappedPainter {

    static func renderer(for slide: WrappedSlide, seed: UInt32) -> @Sendable (inout GraphicsContext, CGSize) -> Void {
        { context, size in
            var random = WrappedRandom(seed: seed)
            paint(slide, in: context, size: size, random: &random)
        }
    }

    private static func paint(_ slide: WrappedSlide, in context: GraphicsContext, size: CGSize, random: inout WrappedRandom) {
        let theme = slide.theme
        let everything = Path(CGRect(origin: .zero, size: size))

        context.fill(everything, with: .linearGradient(
            Gradient(colors: [Color(theme.top), Color(theme.bottom)]),
            startPoint: .zero,
            endPoint: CGPoint(x: size.width * 0.35, y: size.height)
        ))
        for motif in slide.motifs {
            // A copy, so a motif's blend mode or rotation ends with it.
            var layer = context
            switch motif {
            case .orbs: orbs(&layer, size, theme, &random)
            case .rays: rays(&layer, size, theme, &random)
            case .stripes: stripes(&layer, size, theme, &random)
            case .dots: dots(&layer, size, theme, &random)
            case .rings: rings(&layer, size, theme, &random)
            case .spines: spines(&layer, size, theme, &random)
            }
        }
        if let ghost = slide.ghost { outline(ghost, context, size, theme) }

        if let grain {
            var layer = context
            layer.opacity = theme.isLight ? 0.5 : 0.9
            layer.fill(everything, with: .tiledImage(grain))
        }
        if !theme.isLight {
            // Darker edges keep white text readable over the brightest shapes.
            context.fill(everything, with: .radialGradient(
                Gradient(colors: [.black.opacity(0), .black.opacity(0.45)]),
                center: CGPoint(x: size.width / 2, y: size.height * 0.45),
                startRadius: min(size.width, size.height) * 0.3,
                endRadius: max(size.width, size.height) * 0.75
            ))
        }
    }

    // MARK: - Shapes

    /// Big soft glowing colour fields, like stage lights.
    private static func orbs(_ context: inout GraphicsContext, _ size: CGSize, _ theme: WrappedTheme, _ random: inout WrappedRandom) {
        if !theme.isLight { context.blendMode = .screen }
        for i in 0..<4 {
            let center = CGPoint(x: random.next() * size.width, y: random.next() * size.height)
            let radius = max(size.width, size.height) * (0.28 + random.next() * 0.3)
            let color = theme.pop[i % 3]
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .radialGradient(
                Gradient(colors: [Color(color, opacity: theme.isLight ? 0.55 : 0.62), Color(color, opacity: 0)]),
                center: center, startRadius: 0, endRadius: radius
            ))
        }
    }

    /// A sunburst behind the big reveal.
    private static func rays(_ context: inout GraphicsContext, _ size: CGSize, _ theme: WrappedTheme, _ random: inout WrappedRandom) {
        if !theme.isLight { context.blendMode = .screen }
        let center = CGPoint(x: size.width / 2, y: size.height * 0.42)
        let reach = hypot(size.width, size.height)
        let offset = random.next() * .pi
        let count = 18
        for i in stride(from: 0, to: count, by: 2) {
            let color = theme.pop[(i / 2) % 3]
            var ray = Path()
            ray.move(to: center)
            ray.addArc(
                center: center, radius: reach,
                startAngle: .radians(offset + Double(i) / Double(count) * 2 * .pi),
                endAngle: .radians(offset + Double(i + 1) / Double(count) * 2 * .pi),
                clockwise: false
            )
            ray.closeSubpath()
            context.fill(ray, with: .radialGradient(
                Gradient(colors: [Color(color, opacity: 0.34), Color(color, opacity: 0)]),
                center: center, startRadius: 0, endRadius: reach * 0.62
            ))
        }
    }

    /// Bold diagonal bands.
    private static func stripes(_ context: inout GraphicsContext, _ size: CGSize, _ theme: WrappedTheme, _ random: inout WrappedRandom) {
        let length = hypot(size.width, size.height)
        context.translateBy(x: size.width / 2, y: size.height / 2)
        context.rotate(by: .radians(-0.38 + random.next() * 0.2))
        var y = -length / 2
        var i = 0
        while y < length / 2 {
            let band = length * (0.035 + random.next() * 0.07)
            context.fill(
                Path(CGRect(x: -length / 2, y: y, width: length, height: band)),
                with: .color(Color(theme.pop[i % 3], opacity: 0.32))
            )
            y += band + length * (0.05 + random.next() * 0.08)
            i += 1
        }
    }

    /// A halftone field that swells towards one corner.
    private static func dots(_ context: inout GraphicsContext, _ size: CGSize, _ theme: WrappedTheme, _ random: inout WrappedRandom) {
        let step = min(size.width, size.height) / 11
        guard step > 0 else { return }
        let focus = CGPoint(x: random.next() * size.width, y: random.next() * size.height)
        let reach = hypot(size.width, size.height) * 0.6
        var field = Path()
        for y in stride(from: step / 2, to: size.height, by: step) {
            for x in stride(from: step / 2, to: size.width, by: step) {
                let r = step * 0.38 * max(0, 1 - hypot(x - focus.x, y - focus.y) / reach)
                if r > step * 0.01 {
                    field.addEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
                }
            }
        }
        context.fill(field, with: .color(Color(theme.pop[0], opacity: theme.isLight ? 0.45 : 0.5)))
    }

    /// Two clusters of thick concentric rings, top and bottom.
    private static func rings(_ context: inout GraphicsContext, _ size: CGSize, _ theme: WrappedTheme, _ random: inout WrappedRandom) {
        let unit = min(size.width, size.height)
        for cluster in 0..<2 {
            let x = random.next() * size.width
            let y = cluster == 1 ? size.height * (0.72 + random.next() * 0.28) : size.height * random.next() * 0.28
            for k in 1...6 {
                let r = unit * 0.12 * Double(k)
                context.stroke(
                    Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)),
                    with: .color(Color(theme.pop[(k + cluster) % 3], opacity: theme.isLight ? 0.4 : 0.35)),
                    lineWidth: unit * 0.022
                )
            }
        }
    }

    /// A shelf of brightly coloured spines along the bottom.
    private static func spines(_ context: inout GraphicsContext, _ size: CGSize, _ theme: WrappedTheme, _ random: inout WrappedRandom) {
        guard size.width > 0 else { return }
        let shelf = size.height * 0.9
        let ink = Color(theme.ink, opacity: 0.25)
        var x = -size.width * 0.02
        while x < size.width {
            let width = size.width * (0.05 + random.next() * 0.05)
            let height = size.height * (0.09 + random.next() * 0.11)
            let leans = random.next() < 0.15
            let lean = leans ? (random.next() < 0.5 ? -0.12 : 0.12) : 0
            var book = context
            book.translateBy(x: x + width / 2, y: shelf)
            book.rotate(by: .radians(lean))
            let color = theme.pop[Int(random.next() * 3)]
            book.fill(
                Path(roundedRect: CGRect(x: -width / 2, y: -height, width: width, height: height), cornerRadius: width * 0.12),
                with: .color(Color(color, opacity: theme.isLight ? 0.7 : 0.85))
            )
            book.fill(Path(CGRect(x: -width / 2, y: -height * 0.78, width: width, height: height * 0.05)), with: .color(ink))
            book.fill(Path(CGRect(x: -width / 2, y: -height * 0.3, width: width, height: height * 0.03)), with: .color(ink))
            x += width + size.width * 0.006 + (leans ? width * 0.3 : 0)
        }
        context.fill(
            Path(CGRect(x: 0, y: shelf, width: size.width, height: size.height * 0.012)),
            with: .color(Color(theme.ink, opacity: 0.35))
        )
    }

    // MARK: - The word behind it all

    /// A huge outlined word, tilted and cropped by the edges.
    ///
    /// Drawn from the glyphs' own outlines, because SwiftUI can fill text in a
    /// canvas but not stroke it.
    private static func outline(_ word: String, _ context: GraphicsContext, _ size: CGSize, _ theme: WrappedTheme) {
        let shape = glyphs(of: word, pointSize: 200)
        let bounds = shape.boundingRect
        guard bounds.width > 0 else { return }
        // 0.6 of the width in type size, shrunk if the word would run past 1.25.
        let scale = min(size.width * 0.6 / 200, size.width * 1.25 / bounds.width)
        let placed = shape.applying(
            // Font outlines run upwards; the canvas runs down.
            CGAffineTransform(scaleX: scale, y: -scale).translatedBy(x: -bounds.midX, y: -bounds.midY)
        )
        var layer = context
        layer.translateBy(x: size.width / 2, y: size.height * 0.3)
        layer.rotate(by: .radians(-0.14))
        layer.stroke(placed, with: .color(Color(theme.ink, opacity: 0.2)), lineWidth: max(1, size.width * 0.004))
    }

    private static func glyphs(of word: String, pointSize: CGFloat) -> Path {
        let system = UIFont.systemFont(ofSize: pointSize, weight: .heavy)
        let font = system.fontDescriptor.withDesign(.serif).map { UIFont(descriptor: $0, size: pointSize) } ?? system
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: word, attributes: [.font: font]))
        let path = CGMutablePath()
        for run in CTLineGetGlyphRuns(line) as! [CTRun] {
            let count = CTRunGetGlyphCount(run)
            var ids = [CGGlyph](repeating: 0, count: count)
            var positions = [CGPoint](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(location: 0, length: 0), &ids)
            CTRunGetPositions(run, CFRange(location: 0, length: 0), &positions)
            for (id, position) in zip(ids, positions) {
                // The words are years and month names, so the font never falls
                // back to another one mid-line.
                guard let shape = CTFontCreatePathForGlyph(font as CTFont, id, nil) else { continue }
                path.addPath(shape, transform: CGAffineTransform(translationX: position.x, y: position.y))
            }
        }
        return Path(path)
    }

    // MARK: - Grain

    /// A 128-pixel tile of film grain, made once and repeated: it's what stops
    /// the colour fields looking flat and digital.
    private static let grain: Image? = {
        let side = 128
        var random = WrappedRandom(seed: 1)
        var pixels = [UInt8]()
        pixels.reserveCapacity(side * side * 4)
        for _ in 0..<(side * side) {
            let isWhite = random.next() >= 0.5
            let alpha = UInt8(random.next() * 46)
            // Premultiplied, so white at this alpha is the alpha itself.
            let value = isWhite ? alpha : 0
            pixels += [value, value, value, alpha]
        }
        guard let provider = CGDataProvider(data: Data(pixels) as CFData),
              let tile = CGImage(
                  width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: side * 4,
                  space: CGColorSpaceCreateDeviceRGB(),
                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                  provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
              )
        else { return nil }
        return Image(decorative: tile, scale: 2)
    }()
}
