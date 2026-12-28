import Foundation

public extension WireState {

    /// A year's finished books as Markdown, with ratings, reviews and up to
    /// three quotes each. Ported from `yearMarkdown()` in `src/app.ts`.
    func yearMarkdown(
        _ year: Int,
        appTitle: String,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        let calendar = calendar.gregorian
        let dateStyle = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
            .year().month(.abbreviated).day()
        let finished = booksFinished(inYear: year, calendar: calendar)
            .compactMap { book in book.finishedDate.map { (book: book, date: $0) } }
            .sorted { $0.date < $1.date }
        let pages = Int(pagesRead(inYear: year, calendar: calendar).rounded()).formatted(.number.locale(locale))

        var lines = ["# My \(year) in books", "", "\(finished.count) books · \(pages) pages", ""]
        for (book, date) in finished {
            lines += ["## \(book.title)" + (book.author.isEmpty ? "" : " — \(book.author)"), ""]
            var meta = ["Finished \(date.formatted(dateStyle))"]
            if let rating = book.rating { meta.append("\(JS.numberToString((rating * 10).rounded() / 10))★") }
            lines += [meta.joined(separator: " · "), ""]
            if !book.review.isEmpty { lines += [book.review, ""] }
            for quote in book.quotes.prefix(3) {
                let page = quote.page.flatMap { $0 == 0 ? nil : " — p.\(JS.numberToString($0))" } ?? ""
                lines += ["> \(quote.text)\(page)", ""]
            }
        }
        lines += ["---", "*Exported from \(appTitle)*"]
        return lines.joined(separator: "\n")
    }
}
