import BookshelfCore
import SwiftUI
import UIKit

/// Bookshelf Wrapped: the reading year as a full-screen story you tap through.
///
/// Tap the right or left side to move, swipe sideways to do the same, hold to
/// pause, swipe down to close. It moves on by itself, except under Reduce Motion
/// or VoiceOver, where nothing should change until you ask.
struct WrappedView: View {
    @Environment(BookshelfStore.self) private var store
    @Environment(SyncEngine.self) private var sync
    @State private var facts: WrappedFacts

    init(facts: WrappedFacts) {
        _facts = State(initialValue: facts)
    }

    var body: some View {
        WrappedStory(
            facts: facts,
            name: name,
            appTitle: sync.displayTitle,
            openYear: { year in
                if let other = store.state.wrappedToOpen(year: year) { facts = other }
            }
        )
        // Another year is another story: start it from its first slide.
        .id(facts.year)
    }

    /// "Enkela", from "Enkela's Bookshelf".
    private var name: String {
        let title = sync.displayTitle
        let suffix = "'s Bookshelf"
        return title.hasSuffix(suffix) ? String(title.dropLast(suffix.count)) : "A reader"
    }
}

private struct WrappedStory: View {
    @Environment(BookshelfStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    let facts: WrappedFacts
    let appTitle: String
    let openYear: (Int) -> Void
    private let slides: [WrappedSlide]

    /// State, so the images already made survive a redraw.
    @State private var images: WrappedImages
    @State private var index = 0
    @State private var clock = WrappedClock()
    @State private var held = false
    @State private var sheet: StorySheet?
    @State private var preparing = false
    @State private var shareFailed = false
    @State private var stories: [WrappedImages.Story] = []
    @State private var wantsStories = false
    @State private var storiesDone = false

    /// When the finger now on the screen came down.
    @State private var touchedAt: Date?
    @State private var holdTask: Task<Void, Never>?
    @GestureState private var touching = false

    init(facts: WrappedFacts, name: String, appTitle: String, openYear: @escaping (Int) -> Void) {
        self.facts = facts
        self.appTitle = appTitle
        self.openYear = openYear
        slides = facts.slides(name: name)
        _images = State(initialValue: WrappedImages(year: facts.year, brand: facts.brand, footer: appTitle))
    }

    private var slide: WrappedSlide { slides[index] }
    private var isLast: Bool { index == slides.count - 1 }
    private var still: Bool { reduceMotion || voiceOver }
    /// Whether time is passing on this slide.
    private var isPlaying: Bool {
        !still && !isLast && !held && !preparing && sheet == nil && !shareFailed && scenePhase == .active
    }

    private var storySlides: [WrappedSlide] {
        Array(WrappedFacts.storyOrder.compactMap { kind in slides.first { $0.kind == kind } }.prefix(6))
    }

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                DriftingBackdrop(slide: slide, brand: facts.brand, still: reduceMotion)
                    .id(slide.kind)
                    .ignoresSafeArea()
                Color.clear
                    .contentShape(.rect)
                    .ignoresSafeArea()
                    .gesture(touch(width: proxy.size.width))
                    .accessibilityHidden(true)
                VStack(spacing: 12) {
                    progressBars
                    topRow
                    page(width: min(proxy.size.width, 480))
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 12)
                .frame(maxWidth: 524)
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .background(Color(slide.theme.top).ignoresSafeArea())
        .foregroundStyle(Color(slide.theme.ink))
        .statusBarHidden()
        .accessibilityAction(.escape) { dismiss() }
        .onChange(of: isPlaying, initial: true) { _, playing in
            if playing { clock.resume(at: .now) } else { clock.pause(at: .now) }
        }
        // Keyed on the clock itself, so every pause, resume and new slide
        // restarts the wait with whatever time is left.
        .task(id: clock) {
            guard clock.isRunning else { return }
            try? await Task.sleep(for: .seconds(clock.remaining(at: .now)))
            guard !Task.isCancelled else { return }
            show(index + 1)
        }
        .task(id: index) {
            // Covers are fetched while their slide is on screen, so sharing it
            // doesn't have to wait for the network.
            if slide.kind == .outro || slide.kind == .stories { wantsStories = true }
            for s in slides[index...].prefix(2) {
                if let url = s.book?.wrappedCoverURL { _ = await CoverCache.shared.image(for: url) }
            }
        }
        .task(id: wantsStories) {
            guard wantsStories else { return }
            // Drawing one holds the main thread for a moment: let the summary
            // finish arriving first.
            try? await Task.sleep(for: .seconds(1.5))
            for s in storySlides {
                guard !Task.isCancelled else { return }
                if let story = await images.story(for: s) { stories.append(story) }
                await Task.yield()
            }
            storiesDone = true
        }
        // A touch the system takes over (a notification pulled down) ends with
        // no `onEnded`, and would leave the story paused for good.
        .onChange(of: touching) { _, isTouching in
            if !isTouching { endTouch() }
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .share(let files): ShareSheet(files: files)
            case .goal(let year): GoalEditorView(year: year)
            }
        }
        .alert("Couldn't get that ready to share", isPresented: $shareFailed) {
            Button("OK", role: .cancel) {}
        }
    }

    // MARK: - Chrome

    private var progressBars: some View {
        TimelineView(.animation(paused: !clock.isRunning)) { timeline in
            HStack(spacing: 4) {
                ForEach(slides.indices, id: \.self) { i in
                    let filled = i < index || (i == index && (still || isLast)) ? 1
                        : i == index ? clock.progress(at: timeline.date) : 0
                    Capsule()
                        .fill(Color(slide.theme.ink, opacity: 0.28))
                        .overlay(alignment: .leading) {
                            GeometryReader { bar in
                                Rectangle().frame(width: bar.size.width * filled)
                            }
                        }
                        .clipShape(.capsule)
                }
            }
            .frame(height: 3)
        }
        .accessibilityHidden(true)
    }

    private var topRow: some View {
        HStack(spacing: 8) {
            Text(facts.brand.uppercased())
                .font(.system(size: 12, weight: .bold))
                .kerning(1.6)
                .opacity(0.85)
            Spacer()
            Button("Share this slide", systemImage: "square.and.arrow.up") { Task { await shareCurrent() } }
                .disabled(preparing || (slide.kind == .stories && !storiesReady))
            Button("Close Wrapped", systemImage: "xmark") { dismiss() }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(RoundButtonStyle(ink: Color(slide.theme.ink)))
    }

    @ViewBuilder
    private func page(width: CGFloat) -> some View {
        let content = WrappedSlideView(slide: slide, width: width, animated: !still)
        if slide.kind == .stories {
            ScrollView {
                VStack(spacing: 16) {
                    content
                    storyGrid
                    actions
                }
                .padding(.vertical, 18)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .simultaneousGesture(DragGesture(minimumDistance: 50).onEnded { drag in
                if drag.translation.width > 50, drag.translation.width > abs(drag.translation.height) { show(index - 1) }
            })
        } else {
            content
                .frame(maxHeight: .infinity)
                // Touches fall through to the gesture layer underneath.
                .allowsHitTesting(false)
                .accessibilityElement(children: .combine)
                .accessibilityHint("Swipe up or down to change slide")
                .accessibilityAdjustableAction { direction in
                    switch direction {
                    case .increment: show(index + 1)
                    case .decrement: show(index - 1)
                    @unknown default: break
                    }
                }
                .id(slide.kind)
        }
    }

    // MARK: - The last slide

    private var storiesReady: Bool { storiesDone && !stories.isEmpty }

    private var storyGrid: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 3), spacing: 10) {
            ForEach(storySlides) { s in
                if let story = stories.first(where: { $0.id == s.kind }) {
                    Button { sheet = .share([story.file]) } label: {
                        Image(uiImage: story.thumbnail).resizable().scaledToFit()
                    }
                    .buttonStyle(.plain)
                    .clipShape(.rect(cornerRadius: 12))
                    .shadow(color: .black.opacity(0.35), radius: 12, y: 10)
                    .accessibilityLabel("Share the \(s.kind.storyName) image")
                } else if !storiesDone {
                    RoundedRectangle(cornerRadius: 12)
                        .fill(.white.opacity(0.1))
                        .aspectRatio(9 / 16, contentMode: .fit)
                        .overlay { ProgressView().tint(.white) }
                        .accessibilityHidden(true)
                }
            }
        }
        .frame(maxWidth: 330)
    }

    private var actions: some View {
        VStack(spacing: 10) {
            Button { sheet = .share(stories.map(\.file)) } label: {
                Label(
                    storiesReady ? "Share all \(stories.count)" : "Preparing your images…",
                    systemImage: "square.and.arrow.up"
                )
            }
            .buttonStyle(PillButtonStyle(fill: Color(slide.theme.ink), text: Color(slide.theme.top)))
            .disabled(!storiesReady)

            Group {
                Button("Watch again", systemImage: "arrow.counterclockwise") { show(0) }
                Button("\(String(facts.year)) journal (.md)", systemImage: "arrow.down.doc") { shareJournal() }
                if let goalYear {
                    Button("Set a \(String(goalYear)) goal", systemImage: "target") { sheet = .goal(goalYear) }
                }
            }
            .buttonStyle(PillButtonStyle(fill: Color(slide.theme.ink, opacity: 0.14), text: Color(slide.theme.ink)))

            if !otherYears.isEmpty {
                Text("Other years").font(.footnote).padding(.top, 6)
                HStack(spacing: 6) {
                    ForEach(otherYears, id: \.self) { year in
                        Button(String(year)) { openYear(year) }
                            .buttonStyle(PillButtonStyle(fill: Color(slide.theme.ink, opacity: 0.14), text: Color(slide.theme.ink), compact: true))
                    }
                }
            }
        }
    }

    private var otherYears: [Int] {
        // The digest is this shelf's own list, already worked out.
        Array((DigestCache.shared.latest?.wrappedYears ?? []).filter { $0 != facts.year }.prefix(6))
    }

    /// The year a "Set a goal" button may offer. Only in January, and only on
    /// the year just ended: the app keeps one goal, so offering next year's in
    /// December would replace the current one with weeks of it left.
    private var goalYear: Int? {
        let today = Calendar(identifier: .gregorian).dateComponents([.year, .month], from: .now)
        guard today.month == 1, let year = today.year, facts.year == year - 1 else { return nil }
        return year
    }

    // MARK: - Moving

    private func show(_ i: Int) {
        let target = min(max(0, i), slides.count - 1)
        guard target != index else { return }
        index = target
        clock = WrappedClock()
        if isPlaying { clock.resume(at: .now) }
    }

    /// Tap, swipe and hold in one gesture, because they all start as the same
    /// touch.
    private func touch(width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .updating($touching) { _, state, _ in state = true }
            .onChanged { drag in
                guard touchedAt == nil else { return }
                touchedAt = drag.time
                holdTask = Task {
                    try? await Task.sleep(for: .milliseconds(220))
                    if !Task.isCancelled { held = true }
                }
            }
            .onEnded { drag in
                let wasHeld = held || drag.time.timeIntervalSince(touchedAt ?? drag.time) > 0.22
                endTouch()
                let (x, y) = (drag.translation.width, drag.translation.height)
                if abs(x) > 50, abs(x) > abs(y) {
                    show(index + (x < 0 ? 1 : -1))
                } else if y > 90 {
                    dismiss()
                } else if !wasHeld, abs(x) < 10, abs(y) < 10 {
                    show(index + (drag.location.x < width * 0.32 ? -1 : 1))
                }
            }
    }

    private func endTouch() {
        holdTask?.cancel()
        holdTask = nil
        touchedAt = nil
        held = false
    }

    // MARK: - Sharing

    private func shareCurrent() async {
        if slide.kind == .stories {
            sheet = .share(stories.map(\.file))
            return
        }
        preparing = true
        defer { preparing = false }
        if let story = await images.story(for: slide) {
            sheet = .share([story.file])
        } else {
            shareFailed = true
        }
    }

    private func shareJournal() {
        let text = store.state.yearMarkdown(facts.year, appTitle: appTitle)
        let file = FileManager.default.temporaryDirectory.appending(path: "my-\(facts.year)-in-books.md")
        do {
            try Data(text.utf8).write(to: file, options: .atomic)
            sheet = .share([file])
        } catch {
            shareFailed = true
        }
    }
}

private enum StorySheet: Identifiable {
    case share([URL])
    case goal(Int)

    var id: String {
        switch self {
        case .share(let files): files.map(\.lastPathComponent).joined()
        case .goal(let year): "goal-\(year)"
        }
    }
}

// MARK: - Images

/// Draws slides as 1080×1920 JPEGs, each at most once.
///
/// JPEG, not PNG: film grain makes a PNG of a card this size several megabytes.
@MainActor
private final class WrappedImages {
    struct Story: Identifiable {
        let id: WrappedSlide.Kind
        let file: URL
        let thumbnail: UIImage
    }

    private let year: Int
    private let brand: String
    private let footer: String
    private var made: [WrappedSlide.Kind: Story] = [:]

    init(year: Int, brand: String, footer: String) {
        self.year = year
        self.brand = brand
        self.footer = footer
    }

    func story(for slide: WrappedSlide) async -> Story? {
        if let done = made[slide.kind] { return done }
        if let url = slide.book?.wrappedCoverURL { await waitForCover(url) }

        let renderer = ImageRenderer(content: WrappedStoryCard(slide: slide, brand: brand, footer: footer))
        renderer.scale = 1080 / WrappedStoryCard.size.width
        renderer.isOpaque = true
        guard let image = renderer.uiImage, let data = image.jpegData(compressionQuality: 0.92) else { return nil }
        let file = FileManager.default.temporaryDirectory.appending(path: "wrapped-\(year)-\(slide.kind.rawValue).jpg")
        do { try data.write(to: file, options: .atomic) } catch { return nil }

        let thumbnail = await image.byPreparingThumbnail(ofSize: image.size) ?? image
        let story = Story(id: slide.kind, file: file, thumbnail: thumbnail)
        made[slide.kind] = story
        return story
    }

    /// Up to four seconds for a cover still on its way. Without it the image is
    /// drawn with the title block instead, which is better than not at all.
    private func waitForCover(_ url: URL) async {
        Task { _ = await CoverCache.shared.image(for: url) }
        let deadline = Date.now + 4
        while !CoverCache.shared.isSettled(url), Date.now < deadline, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }
}

private extension WrappedSlide.Kind {
    var storyName: String {
        switch self {
        case .outro: "summary"
        case .favourite: "favourite book"
        case .persona: "reader type"
        case .months: "biggest month"
        case .days: "reading days"
        case .top: "top books"
        case .longest: "longest book"
        default: rawValue
        }
    }
}

// MARK: - Pieces

/// The backdrop, drifting slowly so the shapes feel alive.
private struct DriftingBackdrop: View {
    let slide: WrappedSlide
    let brand: String
    let still: Bool
    @State private var drifted = false

    var body: some View {
        WrappedBackdrop(slide: slide, brand: brand)
            .scaleEffect(still ? 1 : drifted ? 1.1 : 1.03)
            .rotationEffect(.degrees(!still && drifted ? 0.6 : 0))
            .clipped()
            .onAppear {
                guard !still else { return }
                withAnimation(.easeInOut(duration: 16).repeatForever(autoreverses: true)) { drifted = true }
            }
    }
}

private struct RoundButtonStyle: ButtonStyle {
    let ink: Color
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .semibold))
            .frame(width: 38, height: 38)
            .background(ink.opacity(configuration.isPressed ? 0.28 : 0.14), in: .circle)
            // 44 points to hit, without a bigger circle.
            .padding(3)
            .contentShape(.rect)
    }
}

private struct PillButtonStyle: ButtonStyle {
    let fill: Color
    let text: Color
    var compact = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: compact ? 13 : 15, weight: .semibold))
            .foregroundStyle(text)
            .padding(.horizontal, compact ? 12 : 18)
            .padding(.vertical, compact ? 7 : 11)
            .background(fill, in: .capsule)
            .opacity(!isEnabled ? 0.6 : configuration.isPressed ? 0.8 : 1)
    }
}

// MARK: - The way in

/// December's invitation at the top of the Reading tab. No close button and no
/// "seen" state on purpose: it stays until 31 December, then hands over to
/// Progress.
struct WrappedBanner: View {
    let year: Int
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 14) {
                Image(systemName: "sparkles").font(.title2)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "Your \(year) Wrapped is here")
                        .font(.system(.headline, design: .serif))
                    Text("Your year in books, one slide at a time. Here until 31 December, then in Progress.")
                        .font(.caption)
                        .opacity(0.85)
                }
                Spacer(minLength: 0)
                Image(systemName: "arrow.right").opacity(0.8)
            }
            .multilineTextAlignment(.leading)
            .foregroundStyle(Color(red: 1, green: 0.965, blue: 0.925))
            .padding(16)
            .background(
                LinearGradient(
                    colors: [
                        Color(red: 0.23, green: 0.11, blue: 0.08),
                        Color(red: 0.61, green: 0.36, blue: 0.23),
                        Color(red: 0.79, green: 0.54, blue: 0.29),
                    ],
                    startPoint: .topLeading, endPoint: .bottomTrailing
                ),
                in: .rect(cornerRadius: 16)
            )
        }
        .buttonStyle(.plain)
    }
}
