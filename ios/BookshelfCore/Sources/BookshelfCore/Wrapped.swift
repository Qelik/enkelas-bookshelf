import Foundation

/// Bookshelf Wrapped: what a reading year amounts to, ported from
/// `wrappedYear()` in `src/wrapped.ts`.
///
/// Both clients are held to `fixtures/wrapped-2026.json` and its hand-worked
/// answers, so every tie-break written next to a stat here is part of that
/// contract. When `WrappedTests` fails after a web change, the port is out of
/// date, not the test.
public struct WrappedFacts: Sendable, Hashable {

    public enum TimeOfDay: String, Sendable, CaseIterable {
        case morning, afternoon, evening, night
    }

    public struct YearTotals: Sendable, Hashable {
        public var booksFinished: Int
        public var pagesRead: Double
    }

    /// A day as the reader's calendar names it, so nothing that prints it needs
    /// a time zone.
    public struct Day: Sendable, Hashable {
        /// 0 is January.
        public var month: Int
        public var dayOfMonth: Int
        public var pages: Double
    }

    public struct Goal: Sendable, Hashable {
        public var target: Double
        public var done: Int
    }

    public struct Genre: Sendable, Hashable {
        public var name: String
        public var count: Int
    }

    public struct Author: Sendable, Hashable {
        public var name: String
        public var books: Int
        public var pages: Double
    }

    public struct TimedRead: Sendable, Hashable {
        public var book: WireBook
        public var days: Int
    }

    public struct Formats: Sendable, Hashable {
        public var physical = 0
        public var ebook = 0
        public var audio = 0
    }

    public struct Mood: Sendable, Hashable {
        public var mood: String
        public var count: Int
    }

    public struct Quote: Sendable, Hashable {
        public var text: String
        public var page: Double?
        public var book: WireBook
    }

    public struct Oldest: Sendable, Hashable {
        public var book: WireBook
        public var year: Int
    }

    public var year: Int
    /// The year isn't over yet, so every number is "so far".
    public var partial: Bool
    /// Days of the year the numbers cover: to today while partial.
    public var daysElapsed: Int
    public var hasData: Bool

    /// Distinct books with a finish dated this year.
    public var booksFinished: Int
    /// Every finish this year, re-reads included.
    public var reads: Int
    public var rereads: Int
    public var dnf: Int

    /// Pages from page-counted books. Audiobook logs hold minutes, so they are
    /// never added in here: they go to `minutesListened` instead.
    public var pagesRead: Double
    public var minutesListened: Double
    /// Timer minutes on page-counted books, and how many sessions carried them.
    public var minutesRead: Double
    public var timedSessions: Int
    /// Logged sessions that stand for real reading, not a whole book entered in
    /// one go (see `isWholeBook`).
    public var sessions: Int

    public var daysReading: Int
    public var longestStreak: Int
    public var bestDay: Day?
    public var monthPages: [Double]
    public var monthBooks: [Int]
    /// 0 is January.
    public var busiestMonth: Int?
    public var timeOfDay: TimeOfDay?
    /// 0 is Sunday, as in JavaScript.
    public var weekday: Int?

    public var lastYear: YearTotals
    public var goal: Goal?

    public var topGenres: [Genre]
    public var genreCount: Int
    /// Genres on this year's books and on no book finished in an earlier year.
    /// Empty when there's no earlier year to compare with.
    public var newGenres: [String]
    public var topAuthor: Author?
    public var authorCount: Int
    /// Nil when there's no earlier year to compare with.
    public var newAuthors: Int?

    public var topBooks: [WireBook]
    public var favourite: WireBook? { topBooks.first }
    public var longest: WireBook?
    public var shortest: WireBook?
    public var fastest: TimedRead?
    public var slowest: TimedRead?
    public var formats: Formats
    public var topMood: Mood?
    public var quote: Quote?
    public var oldest: Oldest?

    public var persona: WrappedPersona
}

/// The reader type the story ends on.
public enum WrappedPersona: String, Sendable, CaseIterable {
    case devourer, marathoner, audiophile, devotee, nightowl
    case earlybird, explorer, loyalist, rereader, steady

    public var title: String {
        switch self {
        case .devourer: "The Devourer"
        case .marathoner: "The Marathoner"
        case .audiophile: "The Audiophile"
        case .devotee: "The Daily Devotee"
        case .nightowl: "The Night Owl"
        case .earlybird: "The Early Bird"
        case .explorer: "The Explorer"
        case .loyalist: "The Loyalist"
        case .rereader: "The Comfort Rereader"
        case .steady: "The Steady Page-Turner"
        }
    }

    public var blurb: String {
        switch self {
        case .devourer: "More than a book a week. Your to-read pile never stood a chance."
        case .marathoner: "Doorstoppers don't scare you. The longer the book, the better."
        case .audiophile: "Stories went everywhere with you — half your books came in through your ears."
        case .devotee: "A month or more without missing a day. Reading isn't a hobby for you, it's a habit."
        case .nightowl: "Your best chapters happen after dark."
        case .earlybird: "Pages before the world wakes up — the best part of your day."
        case .explorer: "Eight genres or more. You read wherever the story leads."
        case .loyalist: "When you find an author you love, you stay."
        case .rereader: "Some books are worth more than one visit."
        case .steady: "Book by book, page by page — a year well read."
        }
    }

    /// SF Symbol standing in for the web app's Tabler icon.
    public var symbol: String {
        switch self {
        case .devourer: "flame"
        case .marathoner: "mountain.2"
        case .audiophile: "headphones"
        case .devotee: "calendar"
        case .nightowl: "moon.stars"
        case .earlybird: "sunrise"
        case .explorer: "safari"
        case .loyalist: "heart"
        case .rereader: "repeat"
        case .steady: "book"
        }
    }

    /// First rule that matches wins, so the order below is the contract.
    static func of(_ f: WrappedFacts, pageCounts: [Double]) -> WrappedPersona {
        let average = pageCounts.isEmpty ? 0 : pageCounts.reduce(0, +) / Double(pageCounts.count)
        if f.booksFinished >= 52 { return .devourer }
        if pageCounts.count >= 3, average >= 450 { return .marathoner }
        if f.formats.audio >= 3, f.formats.audio * 2 >= f.booksFinished { return .audiophile }
        if f.longestStreak >= 30 { return .devotee }
        if f.timeOfDay == .night, f.sessions >= 10 { return .nightowl }
        if f.timeOfDay == .morning, f.sessions >= 10 { return .earlybird }
        if f.genreCount >= 8 { return .explorer }
        if let author = f.topAuthor, author.books >= 3 { return .loyalist }
        if f.rereads >= 2 { return .rereader }
        return .steady
    }
}

// MARK: - When a book was finished

public extension WireBook {

    /// Every finished read of this book, oldest first. Ported from
    /// `finishDates()` in `src/wrapped.ts`.
    ///
    /// `finishHistory` has one entry per read. `finishedAt` is the current
    /// read's date, and it's what the edit form changes, without touching the
    /// history. So for a finished book the read recorded last takes
    /// `finishedAt`'s date: someone who fixes a finish date expects the fix to
    /// count. Goodreads imports have no history at all, which leaves
    /// `finishedAt` as the only read.
    func finishDates(calendar: Calendar = .current) -> [Date] {
        let calendar = calendar.gregorian
        // In the order they were recorded, which isn't always by date: a read
        // from years ago can be added after a recent one.
        var dates = finishHistory.map { $0.date.flatMap { ISO8601.date(from: $0, localTo: calendar) } }
        if status == .finished {
            // finishedAt dates its own entry, or the last one if the edit form
            // has changed or cleared the date since.
            let current = finishedAt.flatMap { ISO8601.date(from: $0, localTo: calendar) }
            let own = current.flatMap { date in dates.firstIndex { $0 == date } } ?? dates.count - 1
            if dates.indices.contains(own) { dates.remove(at: own) }
            dates.append(current)
        } else {
            // Not finished now: it was only finished before if this read began
            // later. Otherwise the entry is left over from an undone finish.
            let latest = dates.compactMap { $0 }.max() ?? Date(timeIntervalSince1970: 0)
            guard let started = startedAt.flatMap({ ISO8601.date(from: $0, localTo: calendar) }),
                  started > max(latest, Date(timeIntervalSince1970: 0))
            else { return [] }
        }
        // One per read: a finish undone and then done again leaves an extra
        // entry in front.
        let count = Int(max(1, min(readCount, 10_000)))
        return dates.suffix(count).compactMap { $0 }.sorted()
    }
}

// MARK: - The year

public extension WireState {

    /// This year's Wrapped in December; the year before, the rest of the time.
    static func wrappedDefaultYear(now: Date = Date(), calendar: Calendar = .current) -> Int {
        let c = calendar.gregorian.dateComponents([.year, .month], from: now)
        return c.month! == 12 ? c.year! : c.year! - 1
    }

    /// December: the year whose Wrapped the Reading tab offers. Any other
    /// month: nil.
    static func wrappedBannerYear(now: Date = Date(), calendar: Calendar = .current) -> Int? {
        let c = calendar.gregorian.dateComponents([.year, .month], from: now)
        return c.month! == 12 ? c.year! : nil
    }

    /// Every year with a finish or a logged session, newest first.
    func yearsWithReading(calendar: Calendar = .current) -> [Int] {
        let calendar = calendar.gregorian
        var years: Set<Int> = []
        for book in books {
            for date in book.finishDates(calendar: calendar) {
                years.insert(calendar.component(.year, from: date))
            }
            for log in book.logs {
                if let date = ISO8601.date(from: log.date, localTo: calendar) {
                    years.insert(calendar.component(.year, from: date))
                }
            }
        }
        return years.sorted(by: >)
    }

    /// The years whose Wrapped has something to say, newest first: exactly
    /// those where `wrappedYear(_:).hasData`, found in one pass over the logs
    /// instead of one per year.
    func wrappedYears(calendar: Calendar = .current) -> [Int] {
        let calendar = calendar.gregorian
        var years: Set<Int> = []
        var pages: [Int: Double] = [:]
        var listened: [Int: Double] = [:]
        for book in books {
            for date in book.finishDates(calendar: calendar) {
                years.insert(calendar.component(.year, from: date))
            }
            for log in book.logs {
                guard let date = ISO8601.date(from: log.date, localTo: calendar) else { continue }
                let year = calendar.component(.year, from: date)
                if book.format == .audio { listened[year, default: 0] += log.pages }
                else { pages[year, default: 0] += log.pages }
            }
        }
        years.formUnion(pages.filter { $0.value > 0 }.keys)
        years.formUnion(listened.filter { $0.value > 0 }.keys)
        return years.sorted(by: >)
    }

    /// The Wrapped to open: the asked-for year, or the season's default. With
    /// nothing in the default year (someone who only started this year) it's
    /// the newest year that has something, rather than an empty story. Nil when
    /// there is nothing to wrap.
    func wrappedToOpen(year: Int? = nil, now: Date = Date(), calendar: Calendar = .current) -> WrappedFacts? {
        let facts = wrappedYear(year ?? Self.wrappedDefaultYear(now: now, calendar: calendar), now: now, calendar: calendar)
        if facts.hasData { return facts }
        guard year == nil, let newest = wrappedYears(calendar: calendar).first else { return nil }
        return wrappedYear(newest, now: now, calendar: calendar)
    }

    func wrappedYear(_ year: Int, now: Date = Date(), calendar: Calendar = .current) -> WrappedFacts {
        let calendar = calendar.gregorian
        func parse(_ iso: String?) -> Date? { iso.flatMap { ISO8601.date(from: $0, localTo: calendar) } }
        func yearOf(_ date: Date) -> Int { calendar.component(.year, from: date) }
        func daysBetween(_ from: Date, _ to: Date) -> Int { Int((to.timeIntervalSince(from) / 86_400).rounded()) }
        func newYear(_ y: Int) -> Date { calendar.date(from: DateComponents(year: y, month: 1, day: 1)) ?? .distantPast }
        let start = newYear(year), end = newYear(year + 1), lastStart = newYear(year - 1)

        // MARK: Finishes

        typealias Finish = (book: WireBook, date: Date)
        var reads: [(finish: Finish, reread: Bool)] = []
        var firstRead: [String: Date] = [:]
        var earlier = false
        var earlierGenres: Set<String> = []
        var earlierAuthors: Set<String> = []
        var lastYearBooks: Set<String> = []
        for book in books {
            let dates = book.finishDates(calendar: calendar)
            if let first = dates.first { firstRead[book.id] = first }
            for (i, date) in dates.enumerated() {
                let y = yearOf(date)
                if y == year {
                    reads.append(((book, date), i > 0))
                } else if y < year {
                    earlier = true
                    earlierGenres.formUnion(book.tags.map(Self.tagKey).filter { !$0.isEmpty })
                    let author = Self.authorKey(book.author)
                    if !author.isEmpty { earlierAuthors.insert(author) }
                    if y == year - 1 { lastYearBooks.insert(book.id) }
                }
            }
        }
        // One entry per book, carrying its latest finish this year. Kept in the
        // shelf's order, which the tie-breaks below fall back on.
        var finished: [Finish] = []
        var position: [String: Int] = [:]
        for read in reads {
            if let i = position[read.finish.book.id] {
                if read.finish.date > finished[i].date { finished[i] = read.finish }
            } else {
                position[read.finish.book.id] = finished.count
                finished.append(read.finish)
            }
        }
        var monthBooks = [Int](repeating: 0, count: 12)
        for read in reads { monthBooks[calendar.component(.month, from: read.finish.date) - 1] += 1 }

        let dnf = books.filter { $0.status == .dnf && parse($0.finishedAt).map(yearOf) == year }.count

        // MARK: Sessions

        var pagesRead = 0.0, minutesListened = 0.0, minutesRead = 0.0, lastYearPages = 0.0
        var timedSessions = 0, sessions = 0, rhythm = 0
        var days: Set<Date> = []
        var realPerDay: [Date: Double] = [:]
        var monthPages = [Double](repeating: 0, count: 12)
        var times: [WrappedFacts.TimeOfDay: Int] = [:]
        var weekdays = [Int](repeating: 0, count: 7)
        var moods: [String: Int] = [:]
        var realSessionBooks: Set<String> = []
        for book in books {
            let audio = book.format == .audio
            for log in book.logs {
                guard let date = parse(log.date) else { continue }
                if date >= lastStart, date < start, !audio { lastYearPages += log.pages }
                guard date >= start, date < end else { continue }
                let wholeBook = Self.isWholeBook(log)
                let day = calendar.startOfDay(for: date)
                let c = calendar.dateComponents([.month, .weekday, .hour, .minute, .second], from: date)
                days.insert(day)
                if audio {
                    minutesListened += log.pages
                } else {
                    pagesRead += log.pages
                    monthPages[c.month! - 1] += log.pages
                    if log.minutes > 0 { minutesRead += log.minutes; timedSessions += 1 }
                    if !wholeBook, log.pages > 0 { realPerDay[day, default: 0] += log.pages }
                }
                if wholeBook { continue }
                sessions += 1
                realSessionBooks.insert(book.id)
                // Exactly local midnight is a date someone typed without a
                // time, not a session at 00:00, so it says nothing about *when*
                // you read.
                if c.hour! != 0 || c.minute! != 0 || c.second! != 0 {
                    rhythm += 1
                    times[Self.timeOfDay(hour: c.hour!), default: 0] += 1
                    weekdays[c.weekday! - 1] += 1
                }
                let mood = log.mood.trimmingCharacters(in: .whitespacesAndNewlines)
                if !mood.isEmpty { moods[mood, default: 0] += 1 }
            }
        }

        // Longest run of consecutive reading days inside the year. Stepped
        // through the calendar, never by 86,400 seconds, or a clock change
        // breaks every streak that crosses it.
        var longestStreak = 0, run = 0
        var previous: Date?
        for day in days.sorted() {
            let expected = previous
                .flatMap { calendar.date(byAdding: .day, value: 1, to: $0) }
                .map { calendar.startOfDay(for: $0) }
            run = expected == day ? run + 1 : 1
            longestStreak = max(longestStreak, run)
            previous = day
        }
        // Biggest day: most real pages; the earlier day wins a tie.
        let bestDay = realPerDay
            .min { $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value }
            .map { day, pages in
                let c = calendar.dateComponents([.month, .day], from: day)
                return WrappedFacts.Day(month: c.month! - 1, dayOfMonth: c.day!, pages: pages)
            }
        // Busiest month by pages, else by finishes; the earlier month wins a tie.
        let busiestMonth = Self.firstPeak(monthPages) ?? Self.firstPeak(monthBooks.map(Double.init))
        // When you read: needs five timed sessions before it claims anything. A
        // tie goes to the earlier bucket (morning first) and earlier weekday.
        var timeOfDay: WrappedFacts.TimeOfDay?
        var weekday: Int?
        if rhythm >= 5 {
            let buckets = WrappedFacts.TimeOfDay.allCases
            timeOfDay = Self.firstPeak(buckets.map { Double(times[$0] ?? 0) }).map { buckets[$0] }
            weekday = Self.firstPeak(weekdays.map(Double.init))
        }

        // MARK: Taste

        // A genre keeps the spelling it first appears with, walking the shelf in
        // order.
        var genres: [String: WrappedFacts.Genre] = [:]
        for (book, _) in finished {
            var seen: Set<String> = []
            for tag in book.tags {
                let key = Self.tagKey(tag)
                guard !key.isEmpty, seen.insert(key).inserted else { continue }
                genres[key, default: .init(name: tag.trimmingCharacters(in: .whitespacesAndNewlines), count: 0)].count += 1
            }
        }
        let genreRank = genres.sorted {
            $0.value.count == $1.value.count ? Self.precedes($0.key, $1.key) : $0.value.count > $1.value.count
        }

        var authors: [String: WrappedFacts.Author] = [:]
        for (book, _) in finished {
            let key = Self.authorKey(book.author)
            guard !key.isEmpty else { continue }
            let name = book.author.trimmingCharacters(in: .whitespacesAndNewlines)
            authors[key, default: .init(name: name, books: 0, pages: 0)].books += 1
            if book.format != .audio { authors[key]?.pages += book.totalPages }
        }
        let authorRank = authors.sorted { a, b in
            if a.value.books != b.value.books { return a.value.books > b.value.books }
            if a.value.pages != b.value.pages { return a.value.pages > b.value.pages }
            return Self.precedes(a.key, b.key)
        }

        // Highest rating; then the most recent finish; then title.
        let rated = finished
            .filter { ($0.book.rating ?? 0) > 0 }
            .stablySorted { a, b in
                Self.order(b.book.rating ?? 0, a.book.rating ?? 0)
                    ?? Self.order(b.date, a.date)
                    ?? Self.titleOrder(a.book, b.book)
            }

        // Length only means pages for page-counted books.
        let paged = finished
            .filter { $0.book.format != .audio && $0.book.totalPages > 0 }
            .stablySorted { a, b in
                Self.order(b.book.totalPages, a.book.totalPages) ?? Self.titleOrder(a.book, b.book)
            }

        // Start to finish, for first reads with at least one real session: a
        // book added as already read gets startedAt = finishedAt, which would
        // make every import the "fastest finish" at zero days.
        let timed: [WrappedFacts.TimedRead] = finished.compactMap { book, date in
            guard firstRead[book.id] == date, realSessionBooks.contains(book.id),
                  let started = parse(book.startedAt)
            else { return nil }
            // Reading a book again moves startedAt past this finish, which would
            // clamp to zero days and win "fastest".
            if !book.finishHistory.isEmpty, book.status == .reading { return nil }
            if book.readCount > 1, started > date { return nil }
            let span = daysBetween(calendar.startOfDay(for: started), calendar.startOfDay(for: date))
            return .init(book: book, days: max(0, span))
        }
        var fastest: WrappedFacts.TimedRead?
        var slowest: WrappedFacts.TimedRead?
        if timed.count >= 2 {
            // Quickest: fewest days, then more pages, then title. Slowest: most
            // days, then title.
            fastest = timed.stablySorted { a, b in
                Self.order(a.days, b.days)
                    ?? Self.order(b.book.totalPages, a.book.totalPages)
                    ?? Self.titleOrder(a.book, b.book)
            }.first
            let slow = timed.stablySorted { a, b in
                Self.order(b.days, a.days) ?? Self.titleOrder(a.book, b.book)
            }.first
            if let slow, let fastest, slow.days > fastest.days { slowest = slow }
        }

        var formats = WrappedFacts.Formats()
        for (book, _) in finished {
            switch book.format {
            case .physical: formats.physical += 1
            case .ebook: formats.ebook += 1
            case .audio: formats.audio += 1
            }
        }

        // Most-logged mood, once it's been logged three times; a tie goes by
        // code point.
        let topMood = moods
            .min { $0.value == $1.value ? Self.precedes($0.key, $1.key) : $0.value > $1.value }
            .flatMap { $0.value >= 3 ? WrappedFacts.Mood(mood: $0.key, count: $0.value) : nil }

        // A quote saved this year (or, undated, from a book finished this year).
        // Best-rated book first, then a stable hash so the pick doesn't change
        // between openings but isn't simply the first quote ever saved.
        var quotes: [(quote: WrappedFacts.Quote, hash: UInt32)] = []
        for book in books {
            for q in book.quotes {
                let text = q.text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard (12...280).contains(text.utf16.count) else { continue }
                if let at = parse(q.at) {
                    guard yearOf(at) == year else { continue }
                } else {
                    guard position[book.id] != nil else { continue }
                }
                let page = q.page.flatMap { $0 == 0 ? nil : $0 }
                quotes.append((.init(text: text, page: page, book: book), "\(q.id):\(year)".stableHash))
            }
        }
        let quote = quotes.stablySorted { a, b in
            Self.order(b.quote.book.rating ?? 0, a.quote.book.rating ?? 0)
                ?? Self.order(a.hash, b.hash)
                ?? Self.textOrder(a.quote.text, b.quote.text)
        }.first?.quote

        let oldest = finished
            .compactMap { book, _ in book.publishedYear.map { (book: book, year: $0) } }
            .filter { $0.year > 0 && $0.year <= Double(year) }
            .stablySorted { a, b in Self.order(a.year, b.year) ?? Self.titleOrder(a.book, b.book) }
            .first
            .map { WrappedFacts.Oldest(book: $0.book, year: Int($0.year)) }

        // MARK: Frame

        let partial = now < end
        let daysElapsed = partial
            ? max(1, daysBetween(start, calendar.startOfDay(for: now)) + 1)
            : daysBetween(start, end)
        let goal = settings.goal
        let target = goal["year"].map(JS.number) == Double(year) ? JS.numberOrZero(goal["target"] ?? .null) : 0

        var facts = WrappedFacts(
            year: year,
            partial: partial,
            daysElapsed: daysElapsed,
            hasData: !finished.isEmpty || pagesRead > 0 || minutesListened > 0,
            booksFinished: finished.count,
            reads: reads.count,
            rereads: reads.filter(\.reread).count,
            dnf: dnf,
            pagesRead: pagesRead,
            minutesListened: minutesListened,
            minutesRead: minutesRead,
            timedSessions: timedSessions,
            sessions: sessions,
            daysReading: days.count,
            longestStreak: longestStreak,
            bestDay: bestDay,
            monthPages: monthPages,
            monthBooks: monthBooks,
            busiestMonth: busiestMonth,
            timeOfDay: timeOfDay,
            weekday: weekday,
            lastYear: .init(booksFinished: lastYearBooks.count, pagesRead: lastYearPages),
            goal: target > 0 ? .init(target: target, done: finished.count) : nil,
            topGenres: genreRank.prefix(5).map(\.value),
            genreCount: genreRank.count,
            newGenres: earlier ? genreRank.filter { !earlierGenres.contains($0.key) }.map(\.value.name) : [],
            topAuthor: authorRank.first?.value,
            authorCount: authorRank.count,
            newAuthors: earlier ? authorRank.filter { !earlierAuthors.contains($0.key) }.count : nil,
            topBooks: rated.prefix(5).map(\.book),
            longest: paged.first?.book,
            shortest: paged.count >= 2 ? paged.last?.book : nil,
            fastest: fastest,
            slowest: slowest,
            formats: formats,
            topMood: topMood,
            quote: quote,
            oldest: oldest,
            persona: .steady
        )
        facts.persona = .of(facts, pageCounts: paged.map(\.book.totalPages))
        return facts
    }

    // MARK: - Rules shared by the stats above

    /// Logs the app writes to stand for a whole book at once: adding a book
    /// you'd already read, a Goodreads import, and the remainder logged when you
    /// tap Finish. They count towards pages and reading days, but they are not
    /// sessions: left in, every import becomes "your biggest day: 400 pages, at
    /// midnight".
    private static func isWholeBook(_ log: WireReadingLog) -> Bool {
        ["Added as already read", "Imported from Goodreads", "Finished the book"]
            .contains(log.note.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    private static func timeOfDay(hour: Int) -> WrappedFacts.TimeOfDay {
        switch hour {
        case ..<5: .night
        case ..<12: .morning
        case ..<17: .afternoon
        case ..<22: .evening
        default: .night
        }
    }

    /// The index of the largest value above zero; the earlier one wins a tie.
    private static func firstPeak(_ values: [Double]) -> Int? {
        guard let peak = values.max(), peak > 0 else { return nil }
        return values.firstIndex(of: peak)
    }

    private static func tagKey(_ tag: String) -> String {
        tag.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// Comparable author name in any script: accents, case and punctuation
    /// dropped, so "J. R. R. Tolkien" and "J.R.R. Tolkien" are one person.
    private static func authorKey(_ name: String) -> String {
        var bare = String.UnicodeScalarView()
        for scalar in name.decomposedStringWithCanonicalMapping.unicodeScalars {
            switch scalar.properties.generalCategory {
            case .nonspacingMark, .spacingMark, .enclosingMark: continue
            default: bare.append(scalar)
            }
        }
        let words = String(bare).lowercased().unicodeScalars.split { scalar in
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                 .decimalNumber, .letterNumber, .otherNumber: false
            default: true
            }
        }
        return words.map { String($0) }.joined(separator: " ")
    }

    /// Plain UTF-16 order, which is how JavaScript compares strings. Swift's own
    /// `<` compares normalized text and would break some ties the other way.
    private static func precedes(_ a: String, _ b: String) -> Bool {
        a.utf16.lexicographicallyPrecedes(b.utf16)
    }

    /// Whether `a` comes before `b`, or nil for a tie so the next rule decides.
    private static func order<T: Comparable>(_ a: T, _ b: T) -> Bool? {
        a == b ? nil : a < b
    }

    private static func textOrder(_ a: String, _ b: String) -> Bool? {
        if precedes(a, b) { return true }
        return precedes(b, a) ? false : nil
    }

    private static func titleOrder(_ a: WireBook, _ b: WireBook) -> Bool? {
        textOrder(a.title.lowercased(), b.title.lowercased())
    }
}

private extension Array {
    /// Sorted by a rule that may call a tie, which keeps the original order.
    /// JavaScript's sort promises that; Swift's doesn't.
    func stablySorted(_ order: (Element, Element) -> Bool?) -> [Element] {
        enumerated()
            .sorted { order($0.element, $1.element) ?? ($0.offset < $1.offset) }
            .map(\.element)
    }
}

extension Calendar {
    /// The same time zone on the Gregorian calendar. A phone set to the Buddhist
    /// calendar calls 2026 "2569", and the shelf's goal and fixture don't.
    var gregorian: Calendar {
        if identifier == .gregorian { return self }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = timeZone
        return c
    }
}

extension WrappedFacts: Identifiable {
    public var id: Int { year }
}
