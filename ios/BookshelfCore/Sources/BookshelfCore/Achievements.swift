import Foundation

/// Badges, challenges and streaks, ported from `computeBadges()`,
/// `computeChallenges()` and `streakFromDays()` in `src/app.ts`.
///
/// These are user-visible claims about someone's reading. A badge the phone
/// grants and the browser doesn't — or a streak that disagrees by a day — reads
/// as one of the two lying, so the thresholds and the day maths are transcribed
/// rather than reinvented.

public struct Badge: Sendable, Identifiable, Hashable {
    /// The order here is the order the shelves of badges appear, on both clients.
    public enum Group: String, Sendable, CaseIterable {
        case pages, books, streaks, variety, curation, habits, special
        public var label: String {
            switch self {
            case .pages: "Pages read"
            case .books: "Books finished"
            case .streaks: "Streaks"
            case .variety: "Variety"
            case .curation: "Notes and quotes"
            case .habits: "Habits"
            case .special: "Milestones"
            }
        }
    }

    public let id: String
    public let group: Group
    public let emoji: String
    public let title: String
    public let detail: String
    public let value: Int
    public let target: Int

    public var unlocked: Bool { value >= target }
    public var progress: Double { target > 0 ? min(1, Double(value) / Double(target)) : 0 }
}

public extension Array where Element == Badge {
    /// The locked badges closest to being earned.
    ///
    /// Someone sitting on "58 of 71" learns nothing from the count — what they
    /// want is which ones are within reach. Ties break towards the smaller
    /// target, then by id, so the list doesn't reshuffle between launches.
    func nearest(_ limit: Int = 3) -> [Badge] {
        Array(
            filter { !$0.unlocked && $0.target != .max }
                .sorted {
                    if $0.progress != $1.progress { return $0.progress > $1.progress }
                    if $0.target != $1.target { return $0.target < $1.target }
                    return $0.id < $1.id
                }
                .prefix(limit)
        )
    }
}

public struct Challenge: Sendable, Identifiable, Hashable {
    public let id: String
    public let emoji: String
    public let title: String
    public let detail: String
    public let value: Int
    public let target: Int

    public var unlocked: Bool { value >= target }
    public var progress: Double { target > 0 ? min(1, Double(value) / Double(target)) : 0 }
}

public struct ReadingStreak: Sendable, Hashable {
    public let current: Int
    public let longest: Int
    public static let none = ReadingStreak(current: 0, longest: 0)
}

public extension WireState {

    // MARK: - Days and streaks

    /// Every distinct day something was read, at local midnight.
    ///
    /// Local, not UTC: a session logged at 11pm belongs to that evening, and
    /// bucketing by UTC would move half of everyone's late-night reading onto
    /// the next day and break their streak.
    func readingDays(calendar: Calendar = .current) -> Set<Date> {
        var days: Set<Date> = []
        for book in books {
            for log in book.logs {
                guard let date = ISO8601.date(from: log.date) else { continue }
                days.insert(calendar.startOfDay(for: date))
            }
        }
        return days
    }

    /// Pages read per day.
    func pagesPerDay(calendar: Calendar = .current) -> [Date: Double] {
        var map: [Date: Double] = [:]
        for book in books {
            for log in book.logs {
                guard let date = ISO8601.date(from: log.date) else { continue }
                map[calendar.startOfDay(for: date), default: 0] += log.pages
            }
        }
        return map
    }

    func readingStreak(now: Date = Date(), calendar: Calendar = .current) -> ReadingStreak {
        Self.streak(from: readingDays(calendar: calendar), now: now, calendar: calendar)
    }

    /// Split out so the day maths can be tested without building a shelf.
    static func streak(from days: Set<Date>, now: Date = Date(), calendar: Calendar = .current) -> ReadingStreak {
        guard !days.isEmpty else { return .none }
        let sorted = days.sorted()

        var longest = 1
        var run = 1
        for i in 1..<max(1, sorted.count) {
            if let next = calendar.date(byAdding: .day, value: 1, to: sorted[i - 1]),
               calendar.isDate(next, inSameDayAs: sorted[i]) {
                run += 1
                longest = max(longest, run)
            } else {
                run = 1
            }
        }

        // Today *or* yesterday keeps a streak alive: someone who hasn't read yet
        // today at 9am has not broken anything.
        let today = calendar.startOfDay(for: now)
        let yesterday = calendar.date(byAdding: .day, value: -1, to: today) ?? today
        var current = 0
        var cursor: Date?
        if days.contains(today) { cursor = today }
        else if days.contains(yesterday) { cursor = yesterday }
        while let c = cursor, days.contains(c) {
            current += 1
            cursor = calendar.date(byAdding: .day, value: -1, to: c)
        }
        return ReadingStreak(current: current, longest: longest)
    }

    // MARK: - Year totals

    func booksFinished(inYear year: Int, calendar: Calendar = .current) -> [WireBook] {
        books.filter { book in
            book.status == .finished
                && book.finishedDate.map { calendar.component(.year, from: $0) == year } == true
        }
    }

    func pagesRead(inYear year: Int, calendar: Calendar = .current) -> Double {
        books.reduce(0) { total, book in
            total + book.logs.reduce(0) { sum, log in
                guard let date = ISO8601.date(from: log.date),
                      calendar.component(.year, from: date) == year
                else { return sum }
                return sum + log.pages
            }
        }
    }

    // MARK: - Badges

    static let pageMilestones: [(n: Int, emoji: String, title: String, detail: String)] = [
        (100, "🌱", "First Chapter", "100 pages read"),
        (200, "📖", "Page Turner", "200 pages read"),
        (500, "🔖", "Bookmark Worthy", "500 pages read"),
        (1000, "📚", "Avid Reader", "1,000 pages read"),
        (2500, "🦉", "Night Owl", "2,500 pages read"),
        (5000, "🏛️", "Scholar", "5,000 pages read"),
        (10000, "🐉", "Page Dragon", "10,000 pages read"),
        (25000, "🌌", "Lost in Worlds", "25,000 pages read"),
        (50000, "👑", "Reading Royalty", "50,000 pages read"),
        (75000, "🗺️", "Cartographer", "75,000 pages read"),
        (100000, "🪐", "Six Figures", "100,000 pages read"),
    ]

    static let bookMilestones: [(n: Int, emoji: String, title: String, detail: String)] = [
        (1, "🎉", "First Book", "Finished your 1st book"),
        (5, "⭐", "High Five", "Finished 5 books"),
        (10, "🏅", "Bookworm", "Finished 10 books"),
        (25, "🎖️", "Bibliophile", "Finished 25 books"),
        (50, "🏆", "Shelf Master", "Finished 50 books"),
        (100, "💎", "Centurion", "Finished 100 books"),
        (150, "🪶", "Chronicler", "Finished 150 books"),
        (200, "🗿", "Monument", "Finished 200 books"),
        (300, "🏰", "Private Library", "Finished 300 books"),
    ]

    /// Streak badges, longest-run based. 3/7/30 came from the web app; the rest
    /// extend the same ladder so a long habit still has somewhere to go.
    static let streakMilestones: [(n: Int, emoji: String, title: String)] = [
        (3, "🔥", "On a Roll"),
        (7, "📅", "Weekly Habit"),
        (14, "🌙", "Fortnight"),
        (30, "🚀", "Unstoppable"),
        (60, "🧗", "Two Months Deep"),
        (100, "🎆", "Hundred Days Running"),
        (365, "🗓️", "A Year Unbroken"),
    ]

    // MARK: - One walk of the shelf

    /// Everything the badges beyond "pages" and "books" are counted from.
    ///
    /// Gathered in a single pass because that's what the counters cost: the
    /// behaviour badges want quotes, journal entries, moods, session minutes,
    /// hours of the day and per-day page totals, and asking for each of those
    /// separately would walk every log a dozen times over.
    struct BadgeFacts: Sendable {
        var pagesRead: Double = 0
        var finished = 0
        /// Distinct reading days, at local midnight — also what the streak reads.
        var days: Set<Date> = []

        // Variety, across finished books.
        var authors: Set<String> = []
        var genres: Set<String> = []
        var decades: Set<Int> = []
        var formats: Set<BookFormat> = []
        var initials: Set<String> = []
        var longestSeries = 0
        var oldestPublished: Int?
        var biggestBook = 0

        // Things written down, anywhere on the shelf.
        var quotes = 0
        var journal = 0
        var vocab = 0
        var characters = 0
        var reviews = 0
        var rated = 0
        var oneStar = false
        var abandoned = false
        var collections: Set<String> = []
        var shelfObjects = 0
        var notedSessions = 0

        // Habits, from the session logs.
        var sessions = 0
        var minutes: Double = 0
        var moods: Set<String> = []
        var bestSitting: Double = 0
        var bestDay: Double = 0
        var earlyBird = false
        var midnight = false
        var fullWeekend = false
        var reReads = 0
        var sameDayFinish = false
    }

    func badgeFacts(calendar: Calendar = .current) -> BadgeFacts {
        var f = BadgeFacts()
        f.shelfObjects = shelfObjects.count
        var seriesCounts: [String: Int] = [:]
        var perDay: [Date: Double] = [:]

        for book in books {
            f.quotes += book.quotes.count
            f.journal += book.journal.count
            f.vocab += book.vocab.count
            f.characters += book.characters.count
            for c in book.collections where !c.isEmpty { f.collections.insert(c.lowercased()) }
            if book.rating != nil { f.rated += 1 }
            if book.rating == 1 { f.oneStar = true }
            f.reReads = max(f.reReads, Int(book.readCount))
            // A book put down on purpose, with a reason: deliberate, not a failure.
            if book.status == .dnf, !book.dnfReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                f.abandoned = true
            }

            for log in book.logs {
                f.sessions += 1
                f.pagesRead += log.pages
                f.minutes += log.minutes
                f.bestSitting = max(f.bestSitting, log.pages)
                if !log.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { f.notedSessions += 1 }
                let mood = log.mood.trimmingCharacters(in: .whitespacesAndNewlines)
                if !mood.isEmpty { f.moods.insert(mood.lowercased()) }
                guard let date = ISO8601.date(from: log.date) else { continue }
                let day = calendar.startOfDay(for: date)
                f.days.insert(day)
                perDay[day, default: 0] += log.pages
                // Local hour, like the day buckets: a sitting at half past midnight
                // in Lisbon isn't a dawn one because UTC says so.
                let hour = calendar.component(.hour, from: date)
                if hour < 7 { f.earlyBird = true }
                if hour >= 23 { f.midnight = true }
            }

            guard book.status == .finished else { continue }
            f.finished += 1
            if !book.review.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { f.reviews += 1 }
            f.formats.insert(book.format)
            f.biggestBook = max(f.biggestBook, Int(book.totalPages))
            let author = book.author.trimmingCharacters(in: .whitespacesAndNewlines)
            if !author.isEmpty {
                f.authors.insert(author.lowercased())
                if let first = author.first, first.isLetter {
                    f.initials.insert(String(first).uppercased())
                }
            }
            for tag in book.tags where !tag.isEmpty { f.genres.insert(tag.lowercased()) }
            if let year = book.publishedYear {
                f.decades.insert(Int(year / 10))
                f.oldestPublished = min(f.oldestPublished ?? Int(year), Int(year))
            }
            let series = book.seriesName.trimmingCharacters(in: .whitespacesAndNewlines)
            if !series.isEmpty {
                let n = (seriesCounts[series.lowercased()] ?? 0) + 1
                seriesCounts[series.lowercased()] = n
                f.longestSeries = max(f.longestSeries, n)
            }
            if let started = book.startedDate, let finished = book.finishedDate,
               calendar.isDate(started, inSameDayAs: finished) {
                f.sameDayFinish = true
            }
        }

        f.bestDay = perDay.values.max() ?? 0
        // Both halves of one weekend. Saturday is weekday 7, and the Sunday that
        // follows it is the next day — not any Sunday in the set.
        f.fullWeekend = f.days.contains { day in
            calendar.component(.weekday, from: day) == 7
                && calendar.date(byAdding: .day, value: 1, to: day).map(f.days.contains) == true
        }
        return f
    }

    func badges(now: Date = Date(), calendar: Calendar = .current) -> [Badge] {
        let facts = badgeFacts(calendar: calendar)
        let totalPages = Int(facts.pagesRead)
        let goalYear = settings.goalYear ?? calendar.component(.year, from: now)
        let goalTarget = settings.goalTarget ?? 0
        let finishedThisYear = booksFinished(inYear: goalYear, calendar: calendar).count
        let streak = Self.streak(from: facts.days, now: now, calendar: calendar)

        var list: [Badge] = []
        func add(_ id: String, _ group: Badge.Group, _ emoji: String, _ title: String,
                 _ detail: String, value: Int, target: Int) {
            list.append(Badge(id: id, group: group, emoji: emoji, title: title,
                              detail: detail, value: value, target: target))
        }
        /// A badge that either has happened or hasn't — no half-way to show.
        func flag(_ id: String, _ group: Badge.Group, _ emoji: String, _ title: String,
                  _ detail: String, _ done: Bool) {
            add(id, group, emoji, title, detail, value: done ? 1 : 0, target: 1)
        }

        for m in Self.pageMilestones {
            add("pages-\(m.n)", .pages, m.emoji, m.title, m.detail, value: totalPages, target: m.n)
        }
        for m in Self.bookMilestones {
            add("books-\(m.n)", .books, m.emoji, m.title, m.detail, value: facts.finished, target: m.n)
        }

        // Streak badges measure the *longest* run, not the current one — losing
        // a streak shouldn't take a badge away that was genuinely earned.
        for m in Self.streakMilestones {
            add("streak-\(m.n)", .streaks, m.emoji, m.title, "\(m.n)-day reading streak",
                value: streak.longest, target: m.n)
        }

        // MARK: Variety — what she reads, not how much
        add("genres-10", .variety, "🎭", "Genre Hopper", "Finished books in 10 genres",
            value: facts.genres.count, target: 10)
        add("genres-20", .variety, "🧬", "Omnivore", "Finished books in 20 genres",
            value: facts.genres.count, target: 20)
        add("authors-10", .variety, "👥", "Ten Voices", "Finished 10 different authors",
            value: facts.authors.count, target: 10)
        add("authors-50", .variety, "🏟️", "Fifty Voices", "Finished 50 different authors",
            value: facts.authors.count, target: 50)
        add("initials-10", .variety, "🔤", "A to Z", "Authors starting with 10 different letters",
            value: facts.initials.count, target: 10)
        add("formats-all", .variety, "🎛️", "Every Format", "Finished a paper book, an ebook and an audiobook",
            value: facts.formats.count, target: BookFormat.allCases.count)
        add("decades-5", .variety, "⏳", "Five Decades", "Finished books from 5 decades",
            value: facts.decades.count, target: 5)
        add("decades-10", .variety, "🏺", "A Century Apart", "Finished books from 10 decades",
            value: facts.decades.count, target: 10)
        flag("pre1900", .variety, "🪔", "Classicist", "Finished something written before 1900",
             (facts.oldestPublished ?? 9999) < 1900)
        add("series-3", .variety, "🔗", "Series Devotee", "Finished 3 books in one series",
            value: facts.longestSeries, target: 3)
        add("series-7", .variety, "🧶", "Saga Reader", "Finished 7 books in one series",
            value: facts.longestSeries, target: 7)
        flag("everest", .variety, "🏔️", "Everest", "Finished an 800-page book", facts.biggestBook >= 800)

        // MARK: Notes and quotes — the shelf as a scrapbook
        add("quotes-1", .curation, "💬", "First Quote", "Saved a quote", value: facts.quotes, target: 1)
        add("quotes-25", .curation, "🪞", "Commonplace Book", "Saved 25 quotes",
            value: facts.quotes, target: 25)
        add("journal-1", .curation, "🗒️", "First Note", "Wrote a journal entry",
            value: facts.journal, target: 1)
        add("journal-50", .curation, "📔", "Journal Keeper", "Wrote 50 journal entries",
            value: facts.journal, target: 50)
        add("vocab-10", .curation, "🧠", "Word Hoard", "Noted 10 new words", value: facts.vocab, target: 10)
        add("characters-5", .curation, "🕵️", "Cast List", "Noted 5 characters",
            value: facts.characters, target: 5)
        add("reviews-25", .curation, "📰", "Regular Reviewer", "Reviewed 25 books",
            value: facts.reviews, target: 25)
        add("rated-25", .curation, "🌠", "Star Giver", "Rated 25 books", value: facts.rated, target: 25)
        flag("onestar", .curation, "🗯️", "Honest Critic", "Gave a one-star rating", facts.oneStar)
        flag("dnf-said-why", .curation, "🚪", "Life's Too Short", "Put a book down and said why",
             facts.abandoned)
        add("collections-3", .curation, "🗂️", "Curator", "Sorted books into 3 collections",
            value: facts.collections.count, target: 3)
        add("shelf-objects-5", .curation, "🪴", "Interior Decorator", "Put 5 things on your shelf",
            value: facts.shelfObjects, target: 5)
        add("noted-20", .curation, "🖊️", "Margin Notes", "Left a note on 20 sittings",
            value: facts.notedSessions, target: 20)

        // MARK: Habits — when and how she reads
        flag("early-bird", .habits, "🌅", "Early Bird", "Read before 7am", facts.earlyBird)
        flag("midnight", .habits, "🌜", "Midnight Reader", "Read after 11pm", facts.midnight)
        flag("weekend", .habits, "🛋️", "Whole Weekend", "Read both days of one weekend", facts.fullWeekend)
        flag("day-200", .habits, "🏃", "Marathon Day", "200 pages in one day", facts.bestDay >= 200)
        flag("day-500", .habits, "🌪️", "Whirlwind", "500 pages in one day", facts.bestDay >= 500)
        flag("sitting-150", .habits, "🪑", "One Sitting", "150 pages in a single sitting",
             facts.bestSitting >= 150)
        add("minutes-600", .habits, "🎧", "Ten Hours In", "10 hours of timed reading",
            value: Int(facts.minutes), target: 600)
        add("minutes-3000", .habits, "🎙️", "Fifty Hours In", "50 hours of timed reading",
            value: Int(facts.minutes), target: 3000)
        add("sessions-100", .habits, "⏱️", "A Hundred Sittings", "Logged 100 reading sessions",
            value: facts.sessions, target: 100)
        add("sessions-500", .habits, "🧾", "Five Hundred Sittings", "Logged 500 reading sessions",
            value: facts.sessions, target: 500)
        add("days-100", .habits, "🌤️", "Hundred Days Read", "Read on 100 different days",
            value: facts.days.count, target: 100)
        add("days-365", .habits, "🌞", "A Year of Days", "Read on 365 different days",
            value: facts.days.count, target: 365)
        add("reread-2", .habits, "🔁", "Second Time Around", "Read a book twice",
            value: facts.reReads, target: 2)
        add("reread-3", .habits, "♾️", "Old Friend", "Read a book three times",
            value: facts.reReads, target: 3)
        add("moods-5", .habits, "🎨", "Many Moods", "Logged 5 different moods",
            value: facts.moods.count, target: 5)
        flag("one-day-read", .habits, "🎬", "One-Day Read", "Started and finished a book in a day",
             facts.sameDayFinish)

        // MARK: Milestones
        add("goal-\(goalYear)", .special, "🎯", "Goal Crusher", "Hit your \(goalYear) reading goal",
            value: finishedThisYear,
            // A target of zero would otherwise unlock on day one for anyone who
            // hasn't set a goal.
            target: goalTarget > 0 ? goalTarget : Int.max)
        flag("first-rating", .special, "🌟", "Critic", "Rated your first book", facts.rated > 0)
        return list
    }

    // MARK: - Challenges

    func challenges(now: Date = Date(), calendar: Calendar = .current) -> [Challenge] {
        let year = settings.goalYear ?? calendar.component(.year, from: now)
        let finishedThisYear = booksFinished(inYear: year, calendar: calendar)

        let genres = Set(finishedThisYear.flatMap { $0.tags.map { $0.lowercased() } })
        let chunky = books.contains { $0.status == .finished && $0.totalPages >= 500 }
        let decades = Set(books.compactMap { book -> Int? in
            guard book.status == .finished, let year = book.publishedYear else { return nil }
            return Int(year / 10)
        })
        let reviews = books.filter {
            $0.status == .finished && !$0.review.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }.count
        let months = Set(finishedThisYear.compactMap { $0.finishedDate.map { calendar.component(.month, from: $0) } })
        let fiveStar = books.contains { $0.status == .finished && $0.rating == 5 }
        let speedy = books.contains { book in
            guard book.status == .finished,
                  let started = book.startedDate, let finished = book.finishedDate
            else { return false }
            let days = finished.timeIntervalSince(started) / 86400
            return days >= 0 && days <= 7
        }

        // Part-way through a year, "a book every month" means every month *so
        // far* — otherwise the challenge reads as failed until December.
        let isCurrentYear = calendar.component(.year, from: now) == year
        let monthTarget = isCurrentYear ? calendar.component(.month, from: now) : 12

        return [
            Challenge(id: "genres5", emoji: "🌈", title: "Well-Rounded",
                      detail: "Read 5 genres in \(year)", value: genres.count, target: 5),
            Challenge(id: "chunky", emoji: "🧱", title: "Chunky Read",
                      detail: "Finish a 500+ page book", value: chunky ? 1 : 0, target: 1),
            Challenge(id: "decades3", emoji: "🕰️", title: "Time Traveler",
                      detail: "Books from 3 decades", value: decades.count, target: 3),
            Challenge(id: "reviews5", emoji: "✍️", title: "The Reviewer",
                      detail: "Write 5 reviews", value: reviews, target: 5),
            Challenge(id: "months", emoji: "📆", title: "Every Month",
                      detail: "A book each month of \(year)", value: months.count, target: monthTarget),
            Challenge(id: "fivestar", emoji: "💯", title: "Instant Classic",
                      detail: "Give a 5-star rating", value: fiveStar ? 1 : 0, target: 1),
            Challenge(id: "speed", emoji: "⚡", title: "Speed Reader",
                      detail: "Finish a book in ≤7 days", value: speedy ? 1 : 0, target: 1),
        ]
    }
}
