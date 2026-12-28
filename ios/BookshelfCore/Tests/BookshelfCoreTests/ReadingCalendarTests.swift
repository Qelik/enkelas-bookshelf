import Foundation
import Testing
@testable import BookshelfCore

struct ReadingCalendarTests {

    static let now = ISO8601.date(from: "2026-08-04T12:00:00.000Z")!
    static var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }

    static func day(_ offset: Int) -> Date {
        calendar.date(byAdding: .day, value: offset, to: calendar.startOfDay(for: now))!
    }

    static func book(
        _ id: String, title: String = "A Book", pages: Double = 300,
        finishedISO: String?, rating: Double? = nil, tags: [String] = [],
        logs: [(Date, Double)] = []
    ) -> WireBook {
        var b = Fixture.book(id: id, title: title, status: .finished, totalPages: pages)
        b.finishedAt = finishedISO
        b.rating = rating
        b.tags = tags
        b.logs = logs.enumerated().map { i, e in
            WireReadingLog(id: "\(id)-\(i)", date: ISO8601.string(from: e.0), pages: e.1,
                           minutes: 0, mood: "", note: "")
        }
        return b
    }

    static func state(_ books: [WireBook]) -> WireState {
        var s = Normalizer(now: { now }, makeID: { "x" }).defaultState()
        s.books = books
        return s
    }

    @Test("the calendar is whole Sunday-aligned weeks")
    func heatmapShape() {
        // A grid whose first column starts partway down reads as crooked.
        let state = Self.state([])
        let grid = state.readingCalendar(weeks: 26, now: Self.now, calendar: Self.calendar)

        #expect(grid.allSatisfy { $0.count == 7 })
        let firstDay = try? #require(grid.first?.first ?? nil)
        if let firstDay {
            #expect(Self.calendar.component(.weekday, from: firstDay.date) == 1, "columns start on Sunday")
        }
    }

    @Test("days after today are left out, not drawn empty")
    func heatmapStopsAtToday() {
        let grid = Self.state([]).readingCalendar(weeks: 4, now: Self.now, calendar: Self.calendar)
        let days = grid.flatMap { $0 }.compactMap { $0 }
        let today = Self.calendar.startOfDay(for: Self.now)
        #expect(days.allSatisfy { $0.date <= today })
        #expect(days.contains { $0.date == today })
    }

    @Test("shading matches the web app's thresholds", arguments: [
        (0.0, 0), (1.0, 1), (24.0, 1), (25.0, 2), (59.0, 2),
        (60.0, 3), (119.0, 3), (120.0, 4), (500.0, 4),
    ])
    func heatLevels(_ pages: Double, _ expected: Int) {
        // A day should be the same shade in both clients.
        #expect(WireState.heatLevel(pages) == expected)
    }

    @Test("a logged day lands on the right square with the right shade")
    func heatmapPlacesReading() {
        let state = Self.state([
            Self.book("a", finishedISO: nil, logs: [(Self.day(-3), 80)]),
        ])
        let grid = state.readingCalendar(weeks: 4, now: Self.now, calendar: Self.calendar)
        let hit = grid.flatMap { $0 }.compactMap { $0 }.first { $0.pages > 0 }

        let day = try? #require(hit)
        #expect(day?.date == Self.day(-3))
        #expect(day?.pages == 80)
        #expect(day?.level == 3)
    }
}
