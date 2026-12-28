import BookshelfCore
import Charts
import SwiftUI

/// Goals, stats and achievements — the web app's "Progress" nav group.
///
/// One scrolling screen rather than sub-tabs: on a phone these are all short,
/// and three tabs would be three taps to see six numbers.
struct ProgressTabView: View {
    @Environment(BookshelfStore.self) private var store
    @Environment(\.themeAccent) private var accent
    @Environment(\.themeBackground) private var background
    /// For the reader's own characters-per-minute, which is a finer measurement
    /// than the shelf's pages-per-minute and worth showing alongside it.
    @Environment(EPUBLibrary.self) private var epubs
    @State private var editingGoal = false
    @State private var wrapped: WrappedFacts?
    @State private var nothingToWrap = false

    private var state: WireState { store.state }

    /// Derived once per change to the shelf, off the main actor.
    ///
    /// These statistics used to be read straight out of the bodies below.
    /// Each one walks every book and every session log, a body re-runs on any
    /// observed change, and there were eight calls per pass — ~200 ms on a
    /// 12,000-session shelf, on the main thread, every redraw.
    ///
    /// Seeded from `DigestCache`, which is usually warm by the time this screen is
    /// opened — so it draws real numbers in the first frame instead of a screenful
    /// of zeros that corrects itself a moment later.
    @State private var digest: ProgressDigest

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .caption2) private var genreRow = 26.0

    init() {
        _digest = State(initialValue: DigestCache.shared.latest ?? .placeholder)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    goalCard
                    streakCard
                    paceCard
                    if !digest.insights.isEmpty { insightsCard }
                    heatmapCard
                    dailyChart
                    monthlyChart
                    if !digest.genres.isEmpty { genreChart }
                    if digest.ratings.contains(where: { $0.value > 0 }) { ratingChart }
                    challengesCard
                    badgesCard
                    wrappedCard
                }
                .padding(.horizontal)
                .padding(.bottom, 32)
            }
            .themedPage()
            .themedRows()
            .signedOutBanner()
            .navigationTitle("Progress")
            .toolbarBackground(background, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            // A large title vanishes once the content scrolls, which left a band
            // of empty page above the goal card and no clue which tab this is.
            .navigationBarTitleDisplayMode(.inline)
            // Off the main actor, and only when the shelf actually changed.
            // `updatedAt` moves on every commit, which is precisely the
            // identity this depends on.
            .task(id: store.state.updatedAt) { await refreshDigest() }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Edit goal", systemImage: "target") { editingGoal = true }
                }
            }
            .sheet(isPresented: $editingGoal) { GoalEditorView() }
            .fullScreenCover(item: $wrapped) { WrappedView(facts: $0) }
            .alert("Nothing to wrap yet", isPresented: $nothingToWrap) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Finish a book or log some pages and your Wrapped will be waiting.")
            }
        }
    }

    // MARK: - Goal

    /// Derive off the main actor.
    ///
    /// `WireState` is `Sendable` and every derivation is a pure function of it,
    /// so this can run at utility priority without touching the UI. Only the
    /// finished digest comes back to the main actor.
    private func refreshDigest() async {
        let state = store.state
        // A hit is free and exact — `updatedAt` moves on every commit, so a digest
        // built from this shelf cannot be out of date.
        if let hit = DigestCache.shared.digest(for: state.updatedAt) {
            digest = hit
            return
        }
        let fresh = await DigestCache.shared.make(from: state)
        guard !Task.isCancelled else { return }
        digest = fresh
    }

    private var goalCard: some View {
        let pacing = digest.pacing
        return Card {
            HStack(spacing: 20) {
                Gauge(value: pacing.progress) {
                    EmptyView()
                } currentValueLabel: {
                    VStack(spacing: 0) {
                        Text("\(pacing.done)").font(.title2.bold())
                        if pacing.target > 0 {
                            Text("of \(pacing.target)").font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                }
                .gaugeStyle(.accessoryCircularCapacity)

                .scaleEffect(1.15)
                .frame(width: 90, height: 90)
                .accessibilityLabel("Books finished")
                .accessibilityValue(pacing.target > 0 ? "\(pacing.done) of \(pacing.target)" : "\(pacing.done)")

                VStack(alignment: .leading, spacing: 6) {
                    // String(_:), not interpolation: Text localizes an interpolated Int
                    // and renders 2026 as "2 026".
                    Text(verbatim: "\(String(pacing.year)) reading goal").font(.headline)
                    if let line = pacing.pacingDescription {
                        Text(line).font(.subheadline).foregroundStyle(.secondary)
                    } else {
                        Button("Set a goal") { editingGoal = true }
                            .font(.subheadline)
                    }
                }
                Spacer(minLength: 0)
            }

            if let pages = state.pagesGoal {
                meter(label: "Pages this year", done: pages.done, target: pages.target, unit: "pages")
            }
            if let daily = state.dailyGoal() {
                meter(label: "Today", done: daily.done, target: daily.target, unit: "pages")
            }
        }
    }

    private func meter(label: String, done: Int, target: Int, unit: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(label).font(.subheadline)
                Spacer()
                Text("\(done.formatted()) / \(target.formatted()) \(unit)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            ProgressView(value: min(1, Double(done) / Double(max(1, target))))
                .accessibilityHidden(true)      // the figures are in the line above
        }
        .accessibilityElement(children: .combine)
        .padding(.top, 4)
    }

    // MARK: - Streak

    private var streakCard: some View {
        let streak = digest.streak
        return Card {
            statRow {
                stat("🔥", "\(streak.current)", "day streak")
                statDivider
                stat("🏔", "\(streak.longest)", "longest")
                statDivider
                stat("📄", Int(digest.totalPagesRead).formatted(), "pages read")
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func stat(_ emoji: String, _ value: String, _ label: String) -> some View {
        VStack(spacing: 2) {
            Text(emoji).font(.title3).accessibilityHidden(true)
            Text(value).font(.headline.monospacedDigit())
            Text(label).font(.caption2).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    /// Side by side, or stacked once the text is too big for three across.
    private func statRow<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 16))
            : AnyLayout(HStackLayout(spacing: 24))
        return layout { content() }
    }

    @ViewBuilder
    private var statDivider: some View {
        if !typeSize.isAccessibilitySize { Divider().frame(height: 34) }
    }

    // MARK: - Pace

    /// How fast you actually read — measured, not asked for.
    ///
    /// The card exists in two states on purpose. Before there's evidence it says
    /// so and explains how to produce some; it never fills the gap with an
    /// assumed 200 words a minute, because a guess shown in the same place as a
    /// measurement is indistinguishable from one.
    @ViewBuilder
    private var paceCard: some View {
        if let pace = digest.pace {
            Card(title: "Your pace", subtitle: pace.sittingDescription.map { "\($0) a sitting" }) {
                VStack(alignment: .leading, spacing: 12) {
                    statRow {
                        stat("⏱", "\(pace.pagesPerHour)", "pages an hour")
                        statDivider
                        if let perDay = pace.pagesPerDay {
                            stat("📅", "\(Int(perDay.rounded()))", "pages a day")
                            statDivider
                        }
                        stat("📚", "\(pace.timedSessions)", "timed sittings")
                    }
                    .frame(maxWidth: .infinity)

                    // The provenance line. This is the claim no competitor can
                    // make, so it's worth spelling out that it's a measurement.
                    Text(measuredNote(pace))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        } else {
            Card(title: "Your pace") {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Not measured yet.")
                        .font(.subheadline)
                    Text("Time \(ReadingPace.minimumSessions) sittings — with the stopwatch in “Log a session”, or just by reading in the app's own reader — and this becomes a real number instead of a guess.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// Adds the reader's own measurement when there is one: it counts characters
    /// rather than pages, so it's the more exact of the two and it's the number
    /// people recognise their reading speed by.
    private func measuredNote(_ pace: ReadingPace) -> String {
        var text = "Measured from \(pace.timedSessions) timed sitting\(pace.timedSessions == 1 ? "" : "s")"
        if pace.pagesPerDay != nil, pace.activeDays > 0 {
            text += ", and \(pace.activeDays) day\(pace.activeDays == 1 ? "" : "s") of reading in the last \(pace.windowDays)"
        }
        text += "."
        if let wpm = readerWordsPerMinute {
            text += " In the reader you average about \(wpm) words a minute."
        }
        return text
    }

    /// The reader's learned characters-per-minute, blended across every ePub
    /// that has one. Nil until a book has been read long enough to learn from.
    private var readerWordsPerMinute: Int? {
        let rates = epubs.books.compactMap(\.charactersPerMinute).filter { $0 > 0 }
        guard !rates.isEmpty else { return nil }
        return ReadingPace.wordsPerMinute(charactersPerMinute: rates.reduce(0, +) / Double(rates.count))
    }

    private var insightsCard: some View {
        Card(title: "Your reading") {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(digest.insights, id: \.self) { line in
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "sparkle").font(.caption).foregroundStyle(.tint)
                        Text(line).font(.subheadline)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: - Calendar

    /// Half a year of reading at a glance. The web app's heatmap, same five
    /// shades and the same thresholds, so a day looks identical in both.
    private var heatmapCard: some View {
        let grid = digest.calendar
        let active = grid.flatMap { $0 }.compactMap { $0 }.filter { $0.pages > 0 }.count
        return Card(title: "Reading calendar", subtitle: "\(active) day\(active == 1 ? "" : "s")") {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 3) {
                    ForEach(Array(grid.enumerated()), id: \.offset) { _, week in
                        VStack(spacing: 3) {
                            ForEach(Array(week.enumerated()), id: \.offset) { _, day in
                                if let day {
                                    RoundedRectangle(cornerRadius: 2.5)
                                        .fill(shade(day.level))
                                        .frame(width: 12, height: 12)
                                        // Only the days with reading in them: half
                                        // a year of empty squares is a lot of swipes.
                                        .accessibilityHidden(day.pages == 0)
                                        .accessibilityLabel("\(day.date.formatted(date: .abbreviated, time: .omitted)): \(Int(day.pages)) pages")
                                } else {
                                    // A day in the future — kept as a spacer so
                                    // the last column doesn't shift upwards.
                                    Color.clear.frame(width: 12, height: 12)
                                }
                            }
                        }
                    }
                }
                .padding(.vertical, 2)
            }
            .defaultScrollAnchor(.trailing)   // today, not six months ago
        }
    }

    private func shade(_ level: Int) -> Color {
        switch level {
        case 0: Color.secondary.opacity(0.12)
        case 1: accent.opacity(0.3)
        case 2: accent.opacity(0.5)
        case 3: accent.opacity(0.75)
        default: accent
        }
    }

    /// This year's Wrapped in December, last year's until the next one.
    private var wrappedCard: some View {
        let year = WireState.wrappedDefaultYear()
        return Card {
            Button {
                wrapped = store.state.wrappedToOpen()
                nothingToWrap = wrapped == nil
            } label: {
                HStack(spacing: 14) {
                    Image(systemName: "sparkles")
                        .font(.title2)
                        .foregroundStyle(.tint)
                    VStack(alignment: .leading, spacing: 2) {
                        // verbatim: Text would localize the year into "2 026".
                        Text(verbatim: digest.wrappedYears.contains(year) ? "\(year) Wrapped" : "Wrapped")
                            .font(.headline).foregroundStyle(.primary)
                        Text("Your year in books, as a story worth sharing").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                }
            }
            .buttonStyle(.plain)
        }
    }

    // MARK: - Charts

    private var dailyChart: some View {
        let points = digest.pagesPerDay
        let total = Int(points.reduce(0) { $0 + $1.value })
        return Card(title: "Last 30 days", subtitle: "\(total.formatted()) pages") {
            Chart(points) { point in
                BarMark(
                    x: .value("Day", point.date, unit: .day),
                    y: .value("Pages", point.value)
                )
                .foregroundStyle(.tint)
                .cornerRadius(2)
            }
            .chartXAxis {
                AxisMarks(values: .stride(by: .day, count: 7)) { value in
                    AxisValueLabel(format: .dateTime.month(.abbreviated).day())
                }
            }
            .chartYAxis { AxisMarks(position: .leading) }
            .frame(height: 140)
        }
    }

    private var monthlyChart: some View {
        let points = digest.pagesPerMonth
        return Card(title: "Last 12 months") {
            Chart(points) { point in
                BarMark(
                    x: .value("Month", point.date, unit: .month),
                    y: .value("Pages", point.value)
                )
                .foregroundStyle(.tint)
                .cornerRadius(3)
            }
            .chartXAxis {
                AxisMarks(values: .stride(by: .month, count: 2)) { _ in
                    AxisValueLabel(format: .dateTime.month(.narrow))
                }
            }
            .chartYAxis { AxisMarks(position: .leading) }
            .frame(height: 140)
        }
    }

    private var genreChart: some View {
        let genres = digest.genres
        return Card(title: "What you read") {
            Chart(genres) { genre in
                BarMark(
                    x: .value("Books", genre.value),
                    y: .value("Genre", genre.label)
                )
                .foregroundStyle(.tint)
                .cornerRadius(3)
                .annotation(position: .trailing) {
                    Text("\(genre.value)").font(.caption2).foregroundStyle(.secondary)
                }
            }
            .chartXAxis(.hidden)
            .frame(height: CGFloat(genres.count) * genreRow + 10)
        }
    }

    private var ratingChart: some View {
        Card(title: "How you rate") {
            Chart(digest.ratings) { point in
                BarMark(
                    x: .value("Stars", point.label),
                    y: .value("Books", point.value)
                )
                .foregroundStyle(.orange)
                .cornerRadius(3)
            }
            .chartYAxis { AxisMarks(position: .leading) }
            .frame(height: 120)
        }
    }

    // MARK: - Challenges and badges

    private var challengesCard: some View {
        let challenges = digest.challenges
        return Card(title: "Challenges", subtitle: "\(challenges.filter(\.unlocked).count) of \(challenges.count)") {
            VStack(spacing: 10) {
                ForEach(challenges) { challenge in
                    HStack(spacing: 12) {
                        Text(challenge.emoji)
                            .font(.title3)
                            .opacity(challenge.unlocked ? 1 : 0.35)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(challenge.title)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(challenge.unlocked ? .primary : .secondary)
                            Text(challenge.detail).font(.caption).foregroundStyle(.secondary)
                            if !challenge.unlocked, challenge.target > 1 {
                                ProgressView(value: challenge.progress).tint(.secondary)
                            }
                        }
                        Spacer(minLength: 0)
                        if challenge.unlocked {
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                                .accessibilityLabel("Earned")
                        } else if challenge.target > 1 {
                            Text("\(challenge.value)/\(challenge.target)")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.tertiary)
                        }
                    }
                }
            }
        }
    }

    private var badgesCard: some View {
        let badges = digest.badges
        let earned = badges.filter(\.unlocked)
        return Card(title: "Badges", subtitle: "\(earned.count) of \(badges.count)") {
            NavigationLink {
                BadgesView(badges: digest.badges)
            } label: {
                VStack(alignment: .leading, spacing: 10) {
                    if earned.isEmpty {
                        Text("Log some reading and they'll start unlocking.")
                            .font(.subheadline).foregroundStyle(.secondary)
                    } else {
                        // The most recently reached ones, which is what someone
                        // wants to see at a glance.
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 5), spacing: 12) {
                            ForEach(earned.suffix(10)) { badge in
                                Text(badge.emoji).font(.title2)
                            }
                        }
                    }
                    // "58 of 71" says nothing about what's left to go for. Name
                    // the nearest one, which is the only part that's actionable.
                    if let next = badges.nearest(1).first {
                        Divider()
                        HStack(spacing: 10) {
                            Text(next.emoji).font(.title3)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Next: \(next.title)").font(.subheadline.weight(.medium))
                                Text(next.detail).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                            if next.target > 1 {
                                Text("\(next.value)/\(next.target)")
                                    .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                            }
                        }
                    }
                    HStack {
                        Text("See all").font(.subheadline)
                        Image(systemName: "chevron.right").font(.caption)
                    }
                    .foregroundStyle(.tint)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
        }
    }
}

/// One badge, in a list. Shared by the full ladder and the "almost there" pick,
/// so the two can't drift apart.
struct BadgeRow: View {
    let badge: Badge

    var body: some View {
        HStack(spacing: 14) {
            Text(badge.emoji)
                .font(.title)
                .opacity(badge.unlocked ? 1 : 0.3)
                .grayscale(badge.unlocked ? 0 : 1)
            VStack(alignment: .leading, spacing: 3) {
                Text(badge.title).font(.subheadline.weight(.medium))
                Text(badge.detail).font(.caption).foregroundStyle(.secondary)
                if !badge.unlocked, badge.target != .max, badge.target > 1 {
                    ProgressView(value: badge.progress).tint(.secondary)
                }
            }
            Spacer(minLength: 0)
            if badge.unlocked {
                Image(systemName: "checkmark.seal.fill").foregroundStyle(.green)
                    .accessibilityLabel("Earned")
            } else if badge.target != .max, badge.target > 1 {
                Text("\(badge.value)/\(badge.target)")
                    .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 3)
    }
}

/// Every badge, earned or not — locked ones show what they'd take.
struct BadgesView: View {
    @Environment(\.themeBackground) private var background
    /// Passed in, not derived here. This used to call `badges()` *inside* the
    /// loop over groups, so a full walk of every book and session ran once per
    /// group, on every redraw.
    let badges: [Badge]

    var body: some View {
        List {
            // Within reach, before the full ladder — with most of them earned,
            // the interesting question is which ones are still going.
            let nearest = badges.nearest(3)
            if !nearest.isEmpty {
                Section("Almost there") {
                    ForEach(nearest) { badge in
                        BadgeRow(badge: badge)
                    }
                }
            }
            ForEach(Badge.Group.allCases, id: \.self) { group in
                let badges = badges.filter { $0.group == group }
                if !badges.isEmpty {
                    Section {
                        ForEach(badges) { badge in
                            BadgeRow(badge: badge)
                        }
                    } header: {
                        // The count per shelf, so a group that's finished reads
                        // as finished rather than as more of the same.
                        Text("\(group.label) · \(badges.filter(\.unlocked).count)/\(badges.count)")
                    }
                }
            }
        }
        .themedPage()
        .themedRows()
        .navigationTitle("Badges")
        .toolbarBackground(background, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Set the yearly, pages and daily goals.
struct GoalEditorView: View {
    /// A year to start from instead of the current goal's, for setting up the
    /// next one.
    private let year: Int?

    @Environment(\.themeBackground) private var background
    @Environment(BookshelfStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var yearText = ""
    @State private var target = ""
    @State private var pages = ""
    @State private var daily = ""

    init(year: Int? = nil) { self.year = year }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Year") {
                        TextField("2026", text: $yearText)
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Books") {
                        TextField("12", text: $target)
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                    }
                } footer: {
                    Text("How many books you'd like to finish this year.")
                }

                Section {
                    LabeledContent("Pages this year") {
                        TextField("Optional", text: $pages)
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Pages a day") {
                        TextField("Optional", text: $daily)
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                    }
                } footer: {
                    Text("Optional. Leave blank to hide them.")
                }
            }
            .themedPage()
            .themedRows()
            .navigationTitle("Reading goal")
            .toolbarBackground(background, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save", action: save) }
            }
            .onAppear(perform: load)
        }
    }

    private func load() {
        let goal = store.state.settings
        yearText = (year ?? goal.goalYear).map(String.init) ?? String(Calendar.current.component(.year, from: Date()))
        target = goal.goalTarget.map(String.init) ?? ""
        pages = (goal.goalPagesTarget ?? 0) > 0 ? String(goal.goalPagesTarget!) : ""
        daily = (goal.goalDailyPages ?? 0) > 0 ? String(goal.goalDailyPages!) : ""
    }

    private func save() {
        store.commit { state in
            // Written back as plain numbers into the same `settings.goal`
            // dictionary the web app merges — anything unknown in there is left
            // untouched.
            state.settings.goal["year"] = .number(Double(yearText) ?? Double(Calendar.current.component(.year, from: Date())))
            state.settings.goal["target"] = .number(Double(target) ?? 0)
            state.settings.goal["pagesTarget"] = .number(Double(pages) ?? 0)
            state.settings.goal["dailyPages"] = .number(Double(daily) ?? 0)
        }
        dismiss()
    }
}

/// The rounded container every section on this screen sits in.
struct Card<Content: View>: View {
    @Environment(\.themeSurface) private var surface
    var title: String?
    var subtitle: String?
    @ViewBuilder var content: Content

    init(title: String? = nil, subtitle: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.subtitle = subtitle
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if title != nil || subtitle != nil {
                HStack(alignment: .firstTextBaseline) {
                    if let title { Text(title).font(.headline) }
                    Spacer()
                    if let subtitle {
                        Text(subtitle).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            content
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(surface, in: .rect(cornerRadius: 16))
    }
}
