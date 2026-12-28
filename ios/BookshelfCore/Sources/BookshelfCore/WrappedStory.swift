import Foundation

/// The year told as slides, ported from `buildSlides()` in `src/wrapped.ts`.
///
/// Everything a slide says and every colour and seed it's painted from, but no
/// drawing: the app draws the same `WrappedSlide` on screen and into the shared
/// image, so a picture can't claim something the screen didn't.
public struct WrappedSlide: Sendable, Hashable, Identifiable {

    public enum Kind: String, Sendable, CaseIterable {
        case intro, books, pages, days, months, rhythm, genres, author, favourite, top
        case longest, formats, mood, quote, oldest, friends, persona, outro, stories
    }

    /// Background shapes, painted under every slide and every shared image.
    public enum Motif: Sendable {
        case orbs, rays, stripes, dots, rings, spines
    }

    public struct Row: Sendable, Hashable {
        public var lead = ""
        public var symbol: String?
        public var text: String
        public var sub: String
    }

    public struct Tile: Sendable, Hashable {
        public var value: String
        public var label: String
    }

    public struct Quote: Sendable, Hashable {
        public var text: String
        public var cite: String
    }

    public var id: Kind { kind }
    public let kind: Kind
    public let theme: WrappedTheme
    public var kicker: String
    /// SF Symbol, drawn large above the words.
    public var symbol: String?
    /// The one big thing. Numbers count up on screen; words don't.
    public var big: String?
    public var bigCount: Double?
    public var label: String?
    public var lines: [String] = []
    public var book: WireBook?
    public var list: [Row] = []
    public var tiles: [Tile] = []
    public var quote: Quote?
    /// Huge outlined word behind the content ("2026", "JAN").
    public var ghost: String?

    public var motifs: [Motif] {
        switch kind {
        case .intro, .favourite, .persona: [.rays, .orbs]
        case .books, .top: [.orbs, .spines]
        case .pages: [.stripes, .orbs]
        case .days: [.dots, .orbs]
        case .months, .outro: [.orbs, .rings]
        case .rhythm, .friends: [.orbs, .dots]
        case .genres: [.stripes]
        case .author: [.rings, .orbs]
        case .longest: [.spines, .orbs]
        case .formats: [.dots]
        case .mood, .quote: [.orbs]
        case .oldest: [.rings]
        case .stories: [.orbs, .rays]
        }
    }

    /// The seed both the screen and the image paint from.
    public func backdropSeed(brand: String) -> UInt32 { "\(kind.rawValue)|\(brand)".stableHash }
}

/// A dark base gradient (`top` to `bottom`), the text colours, and three
/// saturated "pop" colours the background shapes are painted in.
public struct WrappedTheme: Sendable, Hashable {
    public let top: AppTheme.RGB
    public let bottom: AppTheme.RGB
    public let ink: AppTheme.RGB
    public let accent: AppTheme.RGB
    public let pop: [AppTheme.RGB]
    public let isLight: Bool

    private init(_ top: UInt32, _ bottom: UInt32, ink: UInt32, accent: UInt32, pop: [UInt32], isLight: Bool = false) {
        func rgb(_ hex: UInt32) -> AppTheme.RGB {
            AppTheme.RGB(
                red: Double(hex >> 16 & 0xff) / 255,
                green: Double(hex >> 8 & 0xff) / 255,
                blue: Double(hex & 0xff) / 255
            )
        }
        self.top = rgb(top)
        self.bottom = rgb(bottom)
        self.ink = rgb(ink)
        self.accent = rgb(accent)
        self.pop = pop.map(rgb)
        self.isLight = isLight
    }

    static let leather = WrappedTheme(0x2a120c, 0x7a3a22, ink: 0xfff6ec, accent: 0xffc685, pop: [0xff8a3d, 0xffd166, 0xff4f81])
    static let gold = WrappedTheme(0x4a2106, 0xb8691a, ink: 0xfffaf0, accent: 0xffe9a8, pop: [0xffe066, 0xff9f1c, 0xff5d73])
    static let forest = WrappedTheme(0x08241d, 0x1d5e46, ink: 0xf1fbf4, accent: 0xc9f77a, pop: [0xb8f35a, 0x3ddc97, 0xffe066])
    static let ocean = WrappedTheme(0x061630, 0x1b4a87, ink: 0xeef6ff, accent: 0x9fe3ff, pop: [0x4cc9f0, 0x7b61ff, 0xa8ffeb])
    static let plum = WrappedTheme(0x1a0826, 0x561f72, ink: 0xfbf1ff, accent: 0xffb3fb, pop: [0xff5ef7, 0xb388ff, 0xffb86b])
    static let rose = WrappedTheme(0x33081a, 0x9a2b49, ink: 0xfff1f4, accent: 0xffd0dc, pop: [0xff7aa2, 0xffd36e, 0xff4d4d])
    static let night = WrappedTheme(0x060818, 0x232963, ink: 0xeef0ff, accent: 0xc9ccff, pop: [0x7c83ff, 0xff6ec7, 0x5ef2ff])
    static let sand = WrappedTheme(0xf3e4c6, 0xfffaf0, ink: 0x2c2722, accent: 0x9c5b3a, pop: [0xffb4a2, 0x9bd4c4, 0xf6c453], isLight: true)
}

/// The web app's seeded generator (mulberry32), so the same slide gets the same
/// shapes in both clients and on every redraw.
public struct WrappedRandom: Sendable {
    private var state: UInt32

    public init(seed: UInt32) { state = seed }

    /// 0..<1.
    public mutating func next() -> Double {
        state = state &+ 0x6d2b_79f5
        var t = (state ^ (state >> 15)) &* (1 | state)
        t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
        return Double(t ^ (t >> 14)) / 4_294_967_296
    }
}

/// How long the current slide has been showing, not counting pauses.
public struct WrappedClock: Sendable, Hashable {
    public static let slideDuration: TimeInterval = 6.5

    private var banked: TimeInterval = 0
    private var runningSince: Date?

    public init() {}

    public var isRunning: Bool { runningSince != nil }

    public func elapsed(at now: Date) -> TimeInterval {
        banked + (runningSince.map { max(0, now.timeIntervalSince($0)) } ?? 0)
    }

    public func remaining(at now: Date) -> TimeInterval { max(0, Self.slideDuration - elapsed(at: now)) }

    /// 0...1, for the bar at the top.
    public func progress(at now: Date) -> Double { min(1, elapsed(at: now) / Self.slideDuration) }

    public mutating func resume(at now: Date) {
        if runningSince == nil { runningSince = now }
    }

    public mutating func pause(at now: Date) {
        banked = elapsed(at: now)
        runningSince = nil
    }
}

public extension WrappedFacts {

    /// "2026 Wrapped". Also what the backdrops are seeded with.
    var brand: String { "\(year) Wrapped" }

    /// The slides offered as story images, best first.
    static let storyOrder: [WrappedSlide.Kind] = [
        .outro, .books, .favourite, .pages, .genres, .persona, .months, .days, .author, .top, .longest,
    ]

    /// The year as a story. A slide with too little to say is left out.
    ///
    /// The words are English, as in the rest of the app; `locale` only groups
    /// the digits.
    func slides(name: String, locale: Locale = .current) -> [WrappedSlide] {
        // Halves round up, as in JavaScript.
        func num(_ n: Double) -> String { Int((n + 0.5).rounded(.down)).formatted(.number.locale(locale)) }
        func plural(_ n: Double, _ one: String) -> String { "\(num(n)) \(one)\(n == 1 ? "" : "s")" }
        func count(_ n: Int, _ one: String) -> String { plural(Double(n), one) }
        func hours(_ minutes: Double) -> String {
            minutes < 60 ? plural(minutes, "minute") : plural((minutes / 60 + 0.5).rounded(.down), "hour")
        }
        func stars(_ rating: Double?) -> String {
            let halves = Int(((rating ?? 0) * 2 + 0.5).rounded(.down))
            return String(repeating: "★", count: max(0, halves / 2)) + (halves % 2 == 1 ? "½" : "")
        }

        var slides: [WrappedSlide] = []
        func add(_ kind: WrappedSlide.Kind, _ theme: WrappedTheme, _ kicker: String, _ fill: (inout WrappedSlide) -> Void) {
            var slide = WrappedSlide(kind: kind, theme: theme, kicker: kicker)
            fill(&slide)
            slides.append(slide)
        }

        add(.intro, .leather, "\(name)'s") {
            $0.big = String(year)
            $0.label = "Wrapped"
            $0.lines = ["Your year in books" + (partial ? ", so far." : "."), "Tap to begin"]
            $0.ghost = String(year)
        }

        add(.books, .gold, "This year you finished") {
            $0.big = num(Double(booksFinished))
            $0.bigCount = Double(booksFinished)
            $0.label = booksFinished == 1 ? "book" : "books"
            if let goal {
                let target = JS.numberToString(goal.target)
                let over = Double(goal.done) - goal.target
                $0.lines.append(
                    over > 0 ? "Goal of \(target): done — and \(JS.numberToString(over)) more"
                    : over == 0 ? "Goal of \(target): done!"
                    : "\(JS.numberToString(-over)) short of your goal of \(target)" + (partial ? " — there's still time" : "")
                )
            }
            if lastYear.booksFinished > 0 {
                let more = booksFinished - lastYear.booksFinished
                $0.lines.append(
                    more > 0 ? "\(count(more, "more book")) than \(year - 1)"
                    : more < 0 ? "\(count(-more, "fewer book")) than \(year - 1) — quality over quantity"
                    : "The same as \(year - 1). Consistent!"
                )
            }
            if rereads > 0 { $0.lines.append("Including \(count(rereads, "re-read"))") }
        }

        if pagesRead > 0 {
            add(.pages, .forest, "You turned") {
                $0.big = num(pagesRead)
                $0.bigCount = pagesRead
                $0.label = "pages"
                let perDay = pagesRead / Double(daysElapsed)
                if perDay >= 1 { $0.lines.append("About \(num(perDay)) a day") }
                if lastYear.pagesRead > 0 {
                    // "Up 530%" is true and reads like a typo; past double, say
                    // it as a multiple.
                    let ratio = pagesRead / lastYear.pagesRead
                    let percent = Int(((ratio - 1) * 100 + 0.5).rounded(.down))
                    if ratio >= 2 {
                        $0.lines.append("\(Int(ratio))× your \(year - 1) total")
                    } else if percent != 0 {
                        $0.lines.append("\(percent > 0 ? "Up" : "Down") \(abs(percent))% on \(year - 1)")
                    }
                }
                if minutesListened > 0 { $0.lines.append("Plus \(hours(minutesListened)) of audiobooks") }
            }
        } else if minutesListened > 0 {
            add(.pages, .forest, "You listened to") {
                let wholeHours = (minutesListened / 60 + 0.5).rounded(.down)
                let amount = wholeHours >= 1 ? wholeHours : minutesListened
                $0.big = num(amount)
                $0.bigCount = amount
                $0.label = wholeHours < 1 ? "minutes of audiobooks"
                    : wholeHours == 1 ? "hour of audiobooks" : "hours of audiobooks"
            }
        }

        if daysReading > 0 {
            add(.days, .ocean, "You picked up a book on") {
                $0.big = num(Double(daysReading))
                $0.bigCount = Double(daysReading)
                $0.label = daysReading == 1 ? "day" : "days"
                if longestStreak >= 2 { $0.lines.append("Longest streak: \(longestStreak) days in a row") }
                if timedSessions >= 3, minutesRead > 0 { $0.lines.append("\(hours(minutesRead)) on the timer") }
                if let bestDay {
                    $0.lines.append("Biggest day: \(plural(bestDay.pages, "page")) on \(bestDay.dayOfMonth) \(Self.months[bestDay.month])")
                }
            }
        }

        let activeMonths = zip(monthPages, monthBooks).filter { $0 > 0 || $1 > 0 }.count
        if activeMonths >= 2, let month = busiestMonth {
            // Just the month: a twelve-bar chart that's mostly empty months says
            // "you barely read" louder than it says "January was huge".
            add(.months, .plum, "Your biggest month was") {
                $0.big = Self.months[month]
                $0.lines = [[
                    monthPages[month] != 0 ? plural(monthPages[month], "page") : nil,
                    monthBooks[month] != 0 ? count(monthBooks[month], "book") : nil,
                ].compactMap { $0 }.joined(separator: " · ")]
                $0.ghost = Self.months[month].prefix(3).uppercased()
            }
        }

        if let timeOfDay {
            add(.rhythm, .night, "You read best in") {
                $0.symbol = timeOfDay.symbol
                $0.big = timeOfDay.title
                $0.lines = ["Most of your sessions started in \(timeOfDay.phrase)"]
                if let weekday { $0.lines.append("Favourite day to read: \(Self.weekdays[weekday])") }
            }
        }

        if !topGenres.isEmpty {
            add(.genres, .rose, topGenres.count == 1 ? "Your genre of the year" : "Your top genres") {
                $0.list = topGenres.enumerated().map { i, genre in
                    .init(lead: String(i + 1), text: genre.name, sub: count(genre.count, "book"))
                }
                if genreCount > topGenres.count { $0.lines.append("\(count(genreCount, "genre")) in all") }
                if !newGenres.isEmpty { $0.lines.append("New to you: " + newGenres.prefix(3).joined(separator: ", ")) }
            }
        }

        if let author = topAuthor, author.books >= 2 {
            add(.author, .leather, "Your most-read author") {
                $0.big = author.name
                $0.label = count(author.books, "book") + (author.pages != 0 ? " · " + plural(author.pages, "page") : "")
                if let newAuthors, newAuthors > 0 {
                    $0.lines = ["…and \(count(newAuthors, "author")) you'd never read before"]
                }
            }
        }

        if let favourite {
            add(.favourite, .gold, "Your favourite read") {
                $0.book = favourite
                $0.label = favourite.title
                $0.lines = [favourite.author.isEmpty ? "" : "by \(favourite.author)", stars(favourite.rating)].filter { !$0.isEmpty }
            }
            if topBooks.count >= 3 {
                add(.top, .plum, "Rounding out your top \(topBooks.count)") {
                    $0.list = topBooks.enumerated().dropFirst().map { i, book in
                        .init(lead: String(i + 1), text: book.title, sub: (book.author.isEmpty ? "" : "\(book.author) · ") + stars(book.rating))
                    }
                }
            }
        }

        if let longest, booksFinished >= 2 {
            add(.longest, .forest, "The heavyweight") {
                $0.book = longest
                $0.label = "\(longest.title) · \(num(longest.totalPages)) pages"
                if let shortest, shortest.id != longest.id {
                    $0.lines.append("Shortest: \(shortest.title) (\(num(shortest.totalPages)))")
                }
                if let fastest {
                    $0.lines.append("Quickest finish: \(fastest.book.title)" + (fastest.days == 0 ? ", in a single day" : ", in \(count(fastest.days, "day"))"))
                }
                if let slowest { $0.lines.append("Slow burn: \(slowest.book.title), \(count(slowest.days, "day"))") }
            }
        }

        let kinds = [("book", "Paper", formats.physical), ("iphone", "Ebook", formats.ebook), ("headphones", "Audio", formats.audio)]
            .filter { $0.2 > 0 }
        if kinds.count >= 2 {
            add(.formats, .ocean, "How you read") {
                $0.list = kinds.enumerated()
                    // Paper, ebook, audio on a tie.
                    .sorted { $0.element.2 == $1.element.2 ? $0.offset < $1.offset : $0.element.2 > $1.element.2 }
                    .map { .init(symbol: $0.element.0, text: $0.element.1, sub: count($0.element.2, "book")) }
            }
        }

        if let topMood {
            add(.mood, .rose, "Your reading mood") {
                $0.big = topMood.mood
                $0.label = "logged \(count(topMood.count, "time"))"
            }
        }

        if let quote {
            add(.quote, .sand, "A line you kept") {
                $0.quote = .init(
                    text: quote.text,
                    cite: "— \(quote.book.title)" + (quote.page.map { ", p.\(JS.numberToString($0))" } ?? "")
                )
            }
        }

        if let oldest, year - oldest.year >= 30 {
            add(.oldest, .night, "Time travel") {
                $0.big = String(oldest.year)
                $0.label = oldest.book.title
                $0.lines = ["The oldest book you read — \(num(Double(year - oldest.year))) years old"]
            }
        }

        if rereads > 0 || dnf > 0 {
            add(.friends, .sand, "Old friends & fresh starts") {
                if rereads > 0 { $0.lines.append("You went back to \(count(rereads, "old favourite"))") }
                if dnf > 0 { $0.lines.append("You set \(num(Double(dnf))) aside. Life's too short for books you don't love.") }
            }
        }

        add(.persona, .night, "Your reader type") {
            $0.symbol = persona.symbol
            $0.label = persona.title
            $0.lines = [persona.blurb]
        }

        add(.outro, .leather, "\(name)'s \(year)" + (partial ? " so far" : "")) {
            $0.label = persona.title
            $0.tiles = [
                .init(value: num(Double(booksFinished)), label: booksFinished == 1 ? "book" : "books"),
                pagesRead != 0 ? .init(value: num(pagesRead), label: "pages")
                    : minutesListened >= 60 ? .init(value: num(minutesListened / 60), label: "hours listened")
                    : .init(value: num(minutesListened), label: "minutes listened"),
                .init(value: num(Double(daysReading)), label: "reading days"),
                .init(value: num(Double(longestStreak)), label: "day streak"),
            ]
            if let genre = topGenres.first { $0.tiles.append(.init(value: genre.name, label: "top genre")) }
            if let favourite {
                $0.tiles.append(.init(value: favourite.title, label: "favourite"))
            } else if let topAuthor {
                $0.tiles.append(.init(value: topAuthor.name, label: "top author"))
            }
        }

        // The last stop: the story as a set of images to post.
        add(.stories, .plum, "Made for your stories") {
            $0.lines = ["Tap one to share it, or share the whole set."]
        }
        return slides
    }

    private static let months = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ]
    private static let weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
}

private extension WrappedFacts.TimeOfDay {
    var symbol: String {
        switch self {
        case .morning: "sunrise"
        case .afternoon: "sun.max"
        case .evening: "sunset"
        case .night: "moon"
        }
    }

    var title: String {
        switch self {
        case .morning: "Mornings"
        case .afternoon: "Afternoons"
        case .evening: "Evenings"
        case .night: "Late nights"
        }
    }

    var phrase: String {
        switch self {
        case .morning: "the morning"
        case .afternoon: "the afternoon"
        case .evening: "the evening"
        case .night: "the small hours"
        }
    }
}
