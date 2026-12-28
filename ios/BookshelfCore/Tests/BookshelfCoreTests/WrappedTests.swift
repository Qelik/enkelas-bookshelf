import Foundation
import Testing
@testable import BookshelfCore

/// Bookshelf Wrapped against `fixtures/wrapped-2026.json`, the same file
/// `tests.html` runs the web version against, read in place rather than copied
/// so the two can't drift. The working behind the expected answers is written
/// out next to the test in `tests.html`.
///
/// The fixture's dates carry no time zone, so the answers must be the same
/// wherever the phone is. The zones here cross their clock changes on different
/// days, and both changes fall inside the fixture's 26-day streak.
struct WrappedTests {

    static let zones = ["UTC", "Europe/Berlin", "America/New_York", "Pacific/Auckland"]

    static func calendar(_ zone: String = "Europe/Berlin") -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: zone)!
        return c
    }

    static func date(_ local: String, _ calendar: Calendar = calendar()) -> Date {
        ISO8601.date(from: local, localTo: calendar)!
    }

    static func fixture(_ name: String) throws -> JSONValue {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()    // BookshelfCoreTests
            .deletingLastPathComponent()    // Tests
            .deletingLastPathComponent()    // BookshelfCore
            .deletingLastPathComponent()    // ios
            .deletingLastPathComponent()
        return try JSONValue.parse(Data(contentsOf: root.appending(path: "fixtures/\(name).json")))
    }

    static func shelf() throws -> WireState { Normalizer().normalize(try fixture("wrapped-2026")) }

    static let january = "2027-01-10T12:00:00"

    /// A finished 200-page book, changed as each test needs.
    static func book(_ id: String = "x", _ change: (inout WireBook) -> Void = { _ in }) -> WireBook {
        var b = Fixture.book(id: id, title: "X", status: .finished, totalPages: 200)
        b.author = "Someone"
        change(&b)
        return b
    }

    static func log(_ date: String, pages: Double, minutes: Double = 0, note: String = "") -> WireReadingLog {
        WireReadingLog(id: date, date: date, pages: pages, minutes: minutes, mood: "", note: note)
    }

    static func facts(_ books: [WireBook], _ year: Int = 2026, now: String = january) -> WrappedFacts {
        var state = Normalizer().defaultState()
        state.books = books
        return state.wrappedYear(year, now: date(now), calendar: calendar())
    }

    // MARK: - The shared fixture

    /// The facts in the shape `wrapped-2026.expected.json` is written in.
    static func comparable(_ f: WrappedFacts) -> [String: JSONValue] {
        func n(_ v: Int) -> JSONValue { .number(Double(v)) }
        func n(_ v: Int?) -> JSONValue { v.map { .number(Double($0)) } ?? .null }
        func id(_ b: WireBook?) -> JSONValue { b.map { .string($0.id) } ?? .null }
        func timed(_ t: WrappedFacts.TimedRead?) -> JSONValue {
            t.map { .object(["book": id($0.book), "days": n($0.days)]) } ?? .null
        }
        return [
            "partial": .bool(f.partial),
            "daysElapsed": n(f.daysElapsed),
            "hasData": .bool(f.hasData),
            "booksFinished": n(f.booksFinished),
            "reads": n(f.reads),
            "rereads": n(f.rereads),
            "dnf": n(f.dnf),
            "pagesRead": .number(f.pagesRead),
            "minutesListened": .number(f.minutesListened),
            "minutesRead": .number(f.minutesRead),
            "timedSessions": n(f.timedSessions),
            "sessions": n(f.sessions),
            "daysReading": n(f.daysReading),
            "longestStreak": n(f.longestStreak),
            "bestDay": f.bestDay.map {
                .object([
                    "date": .string("\(f.year)-" + String(format: "%02d-%02d", $0.month + 1, $0.dayOfMonth)),
                    "pages": .number($0.pages),
                ])
            } ?? .null,
            "monthPages": .array(f.monthPages.map { .number($0) }),
            "monthBooks": .array(f.monthBooks.map { n($0) }),
            "busiestMonth": n(f.busiestMonth),
            "timeOfDay": f.timeOfDay.map { .string($0.rawValue) } ?? .null,
            "weekday": n(f.weekday),
            "lastYear": .object([
                "booksFinished": n(f.lastYear.booksFinished), "pagesRead": .number(f.lastYear.pagesRead),
            ]),
            "goal": f.goal.map { .object(["target": .number($0.target), "done": n($0.done)]) } ?? .null,
            "topGenres": .array(f.topGenres.map { .object(["name": .string($0.name), "count": n($0.count)]) }),
            "genreCount": n(f.genreCount),
            "newGenres": .array(f.newGenres.map { .string($0) }),
            "topAuthor": f.topAuthor.map {
                .object(["name": .string($0.name), "books": n($0.books), "pages": .number($0.pages)])
            } ?? .null,
            "authorCount": n(f.authorCount),
            "newAuthors": n(f.newAuthors),
            "topBooks": .array(f.topBooks.map { id($0) }),
            "favourite": id(f.favourite),
            "longest": id(f.longest),
            "shortest": id(f.shortest),
            "fastest": timed(f.fastest),
            "slowest": timed(f.slowest),
            "formats": .object([
                "physical": n(f.formats.physical), "ebook": n(f.formats.ebook), "audio": n(f.formats.audio),
            ]),
            "topMood": f.topMood.map { .object(["mood": .string($0.mood), "count": n($0.count)]) } ?? .null,
            "quote": f.quote.map {
                .object(["text": .string($0.text), "page": $0.page.map { .number($0) } ?? .null, "book": id($0.book)])
            } ?? .null,
            "oldest": f.oldest.map { .object(["book": id($0.book), "year": n($0.year)]) } ?? .null,
            "persona": .string(f.persona.rawValue),
        ]
    }

    @Test("every hand-worked answer in the shared fixture", arguments: zones)
    func matchesFixture(_ zone: String) throws {
        let expected = try Self.fixture("wrapped-2026.expected")
        let calendar = Self.calendar(zone)
        let now = Self.date(try #require(expected["now"].stringValue), calendar)
        let facts = try Self.shelf().wrappedYear(2026, now: now, calendar: calendar)

        let diffs = JSONDiff.compare(expected: expected["facts"], actual: .object(Self.comparable(facts)))
        #expect(diffs.isEmpty, "\(diffs.map(\.description).joined(separator: "\n"))")
    }

    @Test("the fixture's year is told in the expected slides")
    func slideOrder() throws {
        let expected = try #require(try Self.fixture("wrapped-2026.expected")["slides"].arrayValue)
        let facts = try Self.shelf().wrappedYear(2026, now: Self.date(Self.january), calendar: Self.calendar())
        #expect(facts.slides(name: "Enkela").map { .string($0.kind.rawValue) } == expected)
    }

    @Test("a phone on another calendar still wraps the same year")
    func otherCalendars() throws {
        var buddhist = Calendar(identifier: .buddhist)
        buddhist.timeZone = Self.calendar().timeZone
        let state = try Self.shelf()
        let now = Self.date(Self.january)
        #expect(state.wrappedYear(2026, now: now, calendar: buddhist) == state.wrappedYear(2026, now: now, calendar: Self.calendar()))
        #expect(state.wrappedYears(calendar: buddhist) == [2026, 2025, 2024])
        #expect(WireState.wrappedDefaultYear(now: now, calendar: buddhist) == 2026)
    }

    // MARK: - Facts

    @Test("an unfinished year is so far, and counts days to today")
    func partialYear() throws {
        let facts = try Self.shelf().wrappedYear(2026, now: Self.date("2026-12-14T09:00:00"), calendar: Self.calendar())
        #expect(facts.partial)
        #expect(facts.daysElapsed == 348, "1 Jan to 14 Dec inclusive")
    }

    @Test("2025 looks back at 2024")
    func earlierYear() throws {
        let facts = try Self.shelf().wrappedYear(2025, now: Self.date(Self.january), calendar: Self.calendar())
        #expect(facts.booksFinished == 1)
        #expect(facts.pagesRead == 200)
        #expect(facts.lastYear == .init(booksFinished: 1, pagesRead: 300))
        #expect(facts.newAuthors == 1, "Eve North is new; Ana Rivers was read in 2024")
        #expect(facts.goal == nil, "the goal belongs to 2026")
    }

    @Test("an empty year has nothing to say")
    func emptyYear() throws {
        let facts = try Self.shelf().wrappedYear(2019, now: Self.date(Self.january), calendar: Self.calendar())
        #expect(!facts.hasData)
        #expect(facts.booksFinished == 0)
        #expect(facts.persona == .steady)
    }

    @Test("an edited finish date moves the book into the year it now says")
    func editedFinish() {
        // The edit form changes finishedAt and leaves finishHistory alone.
        let book = Self.book {
            $0.finishedAt = "2026-01-02T12:00:00"
            $0.finishHistory = [.init(date: "2025-12-30T12:00:00", rating: nil)]
        }
        #expect(Self.facts([book]).booksFinished == 1)
        #expect(Self.facts([book], 2025).booksFinished == 0)
    }

    @Test("a finish that was undone, re-dated or read again is counted once, on the right day")
    func finishDates() {
        func dates(_ status: BookStatus, finished: String? = nil, started: String? = nil, reads: Double = 1, _ history: [String?] = []) -> [String] {
            let book = Self.book {
                $0.status = status
                $0.finishedAt = finished
                $0.startedAt = started
                $0.readCount = reads
                $0.finishHistory = history.map { .init(date: $0, rating: nil) }
            }
            let calendar = Self.calendar("UTC")
            return book.finishDates(calendar: calendar).map { String(ISO8601.string(from: $0).prefix(10)) }
        }
        let noon = "T12:00:00"
        #expect(dates(.finished, finished: "2026-02-01" + noon) == ["2026-02-01"])
        #expect(dates(.finished, finished: "2025-01-01" + noon, ["2024-05-01" + noon, "2026-01-30" + noon]) == ["2025-01-01"])
        #expect(dates(.finished, ["2026-01-20" + noon]) == [], "the date was cleared")
        #expect(dates(.finished, finished: "2019-05-10" + noon, reads: 2, ["2026-01-20" + noon, "2019-05-10" + noon]) == ["2019-05-10", "2026-01-20"])
        #expect(dates(.reading, started: "2026-03-01" + noon, reads: 2, ["2026-01-30" + noon, "2024-05-01" + noon]) == ["2024-05-01", "2026-01-30"], "reading it again")
        #expect(dates(.reading, started: "2026-12-01" + noon, ["2026-12-05" + noon]) == [], "the finish was undone")
        #expect(dates(.dnf, finished: "2026-02-01" + noon) == [])
        #expect(dates(.want) == [])
    }

    @Test("a time of day needs five sessions")
    func timeOfDay() {
        func facts(_ nights: Int) -> WrappedFacts {
            Self.facts([Self.book {
                $0.status = .reading
                $0.logs = (1...nights).map { Self.log("2026-02-0\($0)T23:00:00", pages: 10) }
            }])
        }
        #expect(facts(4).timeOfDay == nil, "four late nights isn't a habit yet")
        #expect(facts(5).timeOfDay == .night)
    }

    @Test("an audiobook-only year reports listening time, not pages")
    func audiobooks() throws {
        let facts = Self.facts([Self.book {
            $0.format = .audio
            $0.totalPages = 480
            $0.finishedAt = "2026-03-01T20:00:00"
            $0.logs = [Self.log("2026-03-01T20:00:00", pages: 480, minutes: 480)]
        }])
        #expect(facts.pagesRead == 0)
        #expect(facts.minutesListened == 480)
        #expect(facts.minutesRead == 0)
        #expect(facts.longest == nil, "an audiobook's length isn't pages")

        let slide = try #require(facts.slides(name: "E").first { $0.kind == .pages })
        #expect(slide.big == "8")
        #expect(slide.label == "hours of audiobooks")
    }

    @Test("the reader type is the first rule that fits")
    func persona() {
        func three(pages: Double, author: String?) -> WrappedFacts {
            Self.facts((1...3).map { i in
                Self.book("b\(i)") {
                    $0.title = "Part \(i)"
                    $0.author = author ?? "Author \(i)"
                    $0.totalPages = pages
                    $0.finishedAt = "2026-0\(i)-10T20:00:00"
                }
            })
        }
        #expect(three(pages: 600, author: "Same Author").persona == .marathoner)
        #expect(three(pages: 200, author: "Same Author").persona == .loyalist)
        #expect(three(pages: 200, author: nil).persona == .steady)
    }

    @Test("the fastest read ignores a start date moved by a re-read")
    func fastestIgnoresReread() {
        func read(_ title: String, _ from: String, _ to: String) -> WireBook {
            Self.book(title) {
                $0.title = title
                $0.startedAt = from
                $0.finishedAt = to
                $0.finishHistory = [.init(date: to, rating: nil)]
                $0.logs = [Self.log(from, pages: 200, minutes: 30)]
            }
        }
        var again = read("Again", "2026-06-01T12:00:00", "2026-06-20T12:00:00")
        again.status = .reading
        again.startedAt = "2026-10-01T12:00:00"
        let facts = Self.facts([
            read("Six", "2026-02-01T12:00:00", "2026-02-07T12:00:00"),
            read("Nine", "2026-04-01T12:00:00", "2026-04-10T12:00:00"),
            again,
        ])
        #expect(facts.fastest?.book.title == "Six")
        #expect(facts.fastest?.days == 6)
        #expect(facts.slowest?.book.title == "Nine")
    }

    // MARK: - Which year

    @Test("the banner shows only in December, and the default is last year's until then", arguments: [
        ("2026-12-01T09:00:00", 2026, 2026),
        ("2026-12-31T23:59:00", 2026, 2026),
        ("2027-01-01T00:01:00", nil, 2026),
        ("2027-07-01T12:00:00", nil, 2026),
        ("2026-11-30T12:00:00", nil, 2025),
    ] as [(String, Int?, Int)])
    func season(_ now: String, _ banner: Int?, _ standard: Int) {
        #expect(WireState.wrappedBannerYear(now: Self.date(now), calendar: Self.calendar()) == banner)
        #expect(WireState.wrappedDefaultYear(now: Self.date(now), calendar: Self.calendar()) == standard)
    }

    @Test("years with reading, and with a Wrapped, newest first")
    func years() throws {
        let state = try Self.shelf()
        #expect(state.yearsWithReading(calendar: Self.calendar()) == [2026, 2025, 2024])
        #expect(state.wrappedYears(calendar: Self.calendar()) == [2026, 2025, 2024])
    }

    @Test("a year of zero-page logs is reading, but nothing to wrap")
    func hollowYear() {
        var state = Normalizer().defaultState()
        state.books = [Self.book {
            $0.status = .reading
            $0.logs = [Self.log("2023-05-01T12:00:00", pages: 0)]
        }]
        #expect(state.yearsWithReading(calendar: Self.calendar()) == [2023])
        #expect(state.wrappedYears(calendar: Self.calendar()).isEmpty)
        #expect(state.wrappedToOpen(now: Self.date(Self.january), calendar: Self.calendar()) == nil)
    }

    @Test("someone who only started this year opens on this year, not an empty one")
    func opensNewestYear() throws {
        let state = try Self.shelf()
        let calendar = Self.calendar()
        // July 2029: the default is 2028, which has nothing in it.
        let july = Self.date("2029-07-01T12:00:00")
        #expect(state.wrappedToOpen(now: july, calendar: calendar)?.year == 2026)
        #expect(state.wrappedToOpen(year: 2025, now: july, calendar: calendar)?.year == 2025)
        #expect(state.wrappedToOpen(year: 2028, now: july, calendar: calendar) == nil)
    }

    // MARK: - Slides

    @Test("the slides say what the web app's say")
    func wording() throws {
        let facts = try Self.shelf().wrappedYear(2026, now: Self.date(Self.january), calendar: Self.calendar())
        let slides = facts.slides(name: "Enkela", locale: Locale(identifier: "en_US"))
        func slide(_ kind: WrappedSlide.Kind) throws -> WrappedSlide { try #require(slides.first { $0.kind == kind }) }

        #expect(try slide(.intro).kicker == "Enkela's")
        #expect(try slide(.books).lines == [
            "1 short of your goal of 6", "4 more books than 2025", "Including 1 re-read",
        ])
        #expect(try slide(.pages).big == "1,260")
        #expect(try slide(.pages).lines == ["About 3 a day", "6× your 2025 total", "Plus 10 hours of audiobooks"])
        #expect(try slide(.days).lines == [
            "Longest streak: 26 days in a row", "6 hours on the timer", "Biggest day: 150 pages on 6 January",
        ])
        let months = try slide(.months)
        #expect(months.big == "January")
        #expect(months.lines == ["500 pages · 1 book"])
        #expect(months.ghost == "JAN")
        #expect(try slide(.favourite).lines == ["by Ana Rivers", "★★★★★"])
        #expect(try slide(.quote).quote?.cite == "— The Long Road, p.42")
        #expect(try slide(.outro).tiles.map(\.value) == ["5", "1,260", "38", "26", "Fantasy", "The Long Road"])
    }

    @Test("the backdrop generator gives the web app's numbers")
    func seededShapes() {
        // hash32("books|2026 Wrapped") and the first three draws from
        // seeded() in src/wrapped.ts.
        let seed = "books|2026 Wrapped".stableHash
        #expect(seed == 3_143_643_993)
        var random = WrappedRandom(seed: seed)
        #expect([random.next(), random.next(), random.next()] == [
            0.7709840831812471, 0.7502704542130232, 0.34450761741027236,
        ])
    }

    @Test("the clock stops while a slide is held")
    func clock() {
        let t0 = Date(timeIntervalSince1970: 0)
        var clock = WrappedClock()
        #expect(clock.remaining(at: t0) == 6.5)
        clock.resume(at: t0)
        clock.pause(at: t0 + 2)
        #expect(clock.remaining(at: t0 + 60) == 4.5)
        clock.resume(at: t0 + 60)
        clock.resume(at: t0 + 61)   // already running: no effect
        #expect(clock.remaining(at: t0 + 62) == 2.5)
        #expect(clock.progress(at: t0 + 100) == 1)
    }

    // MARK: - The year's journal

    @Test("the journal lists the year's finishes, oldest first")
    func journal() throws {
        var state = Normalizer().defaultState()
        state.books = [
            Self.book("late") {
                $0.title = "Second"
                $0.finishedAt = "2026-06-01T12:00:00.000Z"
                $0.rating = 4.5
                $0.review = "Loved it."
                $0.quotes = [.init(id: "q", text: "A line.", page: 12, at: nil)]
                $0.logs = [Self.log("2026-06-01T12:00:00.000Z", pages: 1200)]
            },
            Self.book("early") { $0.title = "First"; $0.author = ""; $0.finishedAt = "2026-02-01T12:00:00.000Z" },
            Self.book("other") { $0.finishedAt = "2025-02-01T12:00:00.000Z" },
        ]
        let text = state.yearMarkdown(
            2026, appTitle: "Enkela's Bookshelf",
            calendar: Self.calendar(), locale: Locale(identifier: "en_US")
        )
        #expect(text == """
            # My 2026 in books

            2 books · 1,200 pages

            ## First

            Finished Feb 1, 2026

            ## Second — Someone

            Finished Jun 1, 2026 · 4.5★

            Loved it.

            > A line. — p.12

            ---
            *Exported from Enkela's Bookshelf*
            """)
    }
}
