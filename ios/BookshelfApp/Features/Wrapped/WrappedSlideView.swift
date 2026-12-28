import BookshelfCore
import SwiftUI

/// What one slide says. The same view is on screen and in the shared image.
///
/// Type is sized from the width rather than Dynamic Type: a slide is a fixed
/// poster that can't scroll, and the image it becomes is always 9:16. VoiceOver
/// reads it as one piece.
struct WrappedSlideView: View {
    let slide: WrappedSlide
    let width: CGFloat
    /// Off for the shared image and under Reduce Motion: `ImageRenderer` never
    /// runs `onAppear`, so anything waiting to rise in would be missing.
    var animated = false

    private var ink: Color { Color(slide.theme.ink) }
    private var accent: Color { Color(slide.theme.accent) }

    var body: some View {
        VStack(spacing: 10) {
            Text(slide.kicker)
                .font(.system(size: sized(0.046, 17...21), weight: .semibold))
                .foregroundStyle(accent)
                .rise(0, animated)
            if let book = slide.book {
                WrappedCover(book: book, width: min(width * 0.46, 190))
                    .padding(.vertical, 6)
                    .rise(1, animated)
            }
            if let symbol = slide.symbol {
                Image(systemName: symbol)
                    .font(.system(size: sized(0.24, 78...104), weight: .light))
                    .padding(.vertical, 6)
                    .rise(1, animated)
            }
            if let big = slide.big {
                bigText(big).rise(2, animated)
            }
            if let label = slide.label {
                Text(label)
                    .font(.system(size: sized(0.064, 22...30), weight: .semibold, design: .serif))
                    .lineLimit(4)
                    .minimumScaleFactor(0.7)
                    .rise(3, animated)
            }
            if !slide.list.isEmpty { list }
            if let quote = slide.quote { quoteText(quote).rise(1, animated) }
            if !slide.tiles.isEmpty { tiles.rise(4, animated) }
            if !slide.lines.isEmpty { lines }
        }
        .multilineTextAlignment(.center)
        .foregroundStyle(ink)
        .shadow(color: .black.opacity(slide.theme.isLight ? 0 : 0.35), radius: 8, y: 2)
        .frame(maxWidth: .infinity)
    }

    private func sized(_ share: CGFloat, _ limits: ClosedRange<CGFloat>) -> CGFloat {
        min(max(width * share, limits.lowerBound), limits.upperBound)
    }

    private func bigText(_ text: String) -> some View {
        let size: CGFloat = switch slide.kind {
        case .intro: sized(0.32, 96...160)
        case .mood: sized(0.27, 88...128)
        default:
            if slide.bigCount != nil { sized(0.3, 84...150) }
            else if text.count > 14 { sized(0.095, 32...50) }
            else { sized(0.14, 46...74) }
        }
        return Group {
            if let count = slide.bigCount, animated {
                CountingText(target: count, finalText: text)
            } else {
                // verbatim, so a year isn't localized into "2 026".
                Text(verbatim: text)
            }
        }
        .font(.system(size: size, weight: .bold, design: .serif).monospacedDigit())
        .lineLimit(slide.bigCount == nil ? 3 : 1)
        .minimumScaleFactor(0.4)
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(slide.list.enumerated()), id: \.offset) { i, row in
                HStack(spacing: 16) {
                    Group {
                        if let symbol = row.symbol {
                            Image(systemName: symbol).font(.system(size: 26))
                        } else {
                            Text(row.lead).font(.system(size: 30, weight: .bold, design: .serif))
                        }
                    }
                    .foregroundStyle(accent)
                    .frame(width: 38)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.text)
                            .font(.system(size: 20, weight: .semibold, design: .serif))
                            .lineLimit(1)
                        Text(row.sub)
                            .font(.system(size: 13.5))
                            .opacity(0.8)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .rise(1 + i, animated)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: 380)
        .padding(.top, 8)
    }

    private func quoteText(_ quote: WrappedSlide.Quote) -> some View {
        VStack(spacing: 14) {
            Text("“\(quote.text)”")
                .font(.system(size: sized(0.058, 21...27), design: .serif).italic())
                .lineSpacing(6)
                .minimumScaleFactor(0.6)
            Text(quote.cite)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(accent)
        }
        .frame(maxWidth: 420)
        .padding(.top, 8)
    }

    private var tiles: some View {
        Grid(horizontalSpacing: 10, verticalSpacing: 10) {
            ForEach(Array(stride(from: 0, to: slide.tiles.count, by: 2)), id: \.self) { start in
                GridRow {
                    ForEach(slide.tiles[start..<min(start + 2, slide.tiles.count)], id: \.label) { tile in
                        VStack(spacing: 4) {
                            Text(tile.value)
                                .font(.system(size: tile.value.count > 9 ? 17 : 26, weight: .bold, design: .serif))
                                .lineLimit(2)
                                .minimumScaleFactor(0.7)
                            Text(tile.label.uppercased())
                                .font(.system(size: 10.5, weight: .semibold))
                                .kerning(0.8)
                                .opacity(0.8)
                        }
                        .frame(maxWidth: .infinity, minHeight: 70)
                        .padding(.horizontal, 10)
                        .background(ink.opacity(0.12), in: .rect(cornerRadius: 16))
                    }
                }
            }
        }
        .frame(maxWidth: 400)
        .padding(.top, 8)
    }

    private var lines: some View {
        VStack(spacing: 6) {
            ForEach(Array(slide.lines.enumerated()), id: \.offset) { i, line in
                Text(line)
                    .font(.system(size: 16))
                    .opacity(0.92)
                    .rise(4 + i, animated)
            }
        }
        .frame(maxWidth: 420)
        .padding(.top, 8)
    }
}

/// The slide as a story-sized picture: drawn at 360×640 points and rendered at
/// 3×, which is the 1080×1920 Instagram asks for.
struct WrappedStoryCard: View {
    static let size = CGSize(width: 360, height: 640)

    let slide: WrappedSlide
    let brand: String
    let footer: String

    var body: some View {
        VStack {
            Text(brand.uppercased())
                .font(.system(size: 11, weight: .bold))
                .kerning(1.6)
                .opacity(0.8)
            Spacer(minLength: 12)
            WrappedSlideView(slide: slide, width: Self.size.width)
            Spacer(minLength: 12)
            Text(footer)
                .font(.system(size: 11, weight: .semibold))
                .opacity(0.75)
        }
        .foregroundStyle(Color(slide.theme.ink))
        .padding(.horizontal, 30)
        .padding(.vertical, 38)
        .frame(width: Self.size.width, height: Self.size.height)
        .background { WrappedBackdrop(slide: slide, brand: brand) }
    }
}

/// A cover with the title on a coloured block behind it, for books without one.
private struct WrappedCover: View {
    let book: WireBook
    let width: CGFloat

    var body: some View {
        CoverImage(url: book.wrappedCoverURL) {
            // The web app's hsl(hue 38% 42%), as hue, saturation and brightness.
            Color(hue: Double(book.title.stableHue) / 360, saturation: 0.55, brightness: 0.58)
                .overlay {
                    Text(book.title)
                        .font(.system(size: width / 9, weight: .semibold, design: .serif))
                        .foregroundStyle(.white)
                        .minimumScaleFactor(0.6)
                        .padding(10)
                }
        }
        .frame(width: width, height: width * 1.5)
        .clipShape(.rect(cornerRadius: 8))
        .shadow(color: .black.opacity(0.35), radius: 17, y: 14)
        .accessibilityHidden(true)      // the title is right below it
    }
}

extension WireBook {
    var wrappedCoverURL: URL? { coverUrl.isEmpty ? nil : URL(string: coverUrl) }
}

/// A number that counts up to itself, easing out over 1.1 seconds.
private struct CountingText: View {
    let target: Double
    /// The finished text, which the slide has already formatted.
    let finalText: String

    @State private var start = Date()
    @State private var finished = false
    private let duration = 1.1

    var body: some View {
        TimelineView(.animation(paused: finished)) { timeline in
            Text(verbatim: text(at: timeline.date))
        }
        .accessibilityLabel(finalText)
        .task {
            try? await Task.sleep(for: .seconds(duration))
            finished = true
        }
    }

    private func text(at date: Date) -> String {
        let p = max(0, date.timeIntervalSince(start) / duration)
        guard !finished, p < 1 else { return finalText }
        let eased = 1 - pow(1 - p, 3)
        return Int(target * eased).formatted()
    }
}

private struct Rise: ViewModifier {
    let step: Int
    @State private var risen = false

    func body(content: Content) -> some View {
        content
            .opacity(risen ? 1 : 0)
            .offset(y: risen ? 0 : 18)
            .onAppear {
                withAnimation(.timingCurve(0.2, 0.7, 0.2, 1, duration: 0.6).delay(0.08 + Double(step) * 0.11)) {
                    risen = true
                }
            }
    }
}

private extension View {
    /// Fades and lifts in, a beat after the piece before it.
    @ViewBuilder
    func rise(_ step: Int, _ animated: Bool) -> some View {
        if animated { modifier(Rise(step: step)) } else { self }
    }
}
