import Foundation

/// One square in the reading calendar.
public struct HeatmapDay: Sendable, Hashable, Identifiable {
    public var id: Date { date }
    public let date: Date
    public let pages: Double
    /// 0–4, matching the web app's five shades.
    public let level: Int
}

public extension WireState {

    /// The last `weeks` weeks as columns of seven days, Sunday-aligned.
    ///
    /// Aligned to Sunday and padded so every column is a full week — otherwise
    /// the first column starts partway down and the whole grid reads as
    /// crooked. Days after today are omitted rather than drawn empty.
    func readingCalendar(weeks: Int = 26, now: Date = Date(), calendar: Calendar = .current) -> [[HeatmapDay?]] {
        let perDay = pagesPerDay(calendar: calendar)
        let today = calendar.startOfDay(for: now)

        guard let rawStart = calendar.date(byAdding: .day, value: -(weeks * 7 - 1), to: today) else { return [] }
        // Step back to the Sunday on or before the start.
        let weekday = calendar.component(.weekday, from: rawStart) - 1
        guard let start = calendar.date(byAdding: .day, value: -weekday, to: rawStart) else { return [] }

        var columns: [[HeatmapDay?]] = []
        var cursor = start
        while cursor <= today {
            var column: [HeatmapDay?] = []
            for _ in 0..<7 {
                if cursor > today {
                    column.append(nil)
                } else {
                    let pages = perDay[cursor] ?? 0
                    column.append(HeatmapDay(date: cursor, pages: pages, level: Self.heatLevel(pages)))
                }
                guard let next = calendar.date(byAdding: .day, value: 1, to: cursor) else { break }
                cursor = next
            }
            columns.append(column)
        }
        return columns
    }

    /// The web app's thresholds, kept so a day looks the same shade in both.
    static func heatLevel(_ pages: Double) -> Int {
        switch pages {
        case 0: 0
        case ..<25: 1
        case ..<60: 2
        case ..<120: 3
        default: 4
        }
    }
}
