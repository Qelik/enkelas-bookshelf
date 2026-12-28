import Foundation

/// The two public pages the app has to be able to reach: guideline 5.1.1(i) wants
/// the privacy policy inside the app as well as on the store page, and 1.2 wants
/// the community rules and a way to contact someone about abuse.
///
/// One place, because the store listing uses these same addresses.
enum LegalLinks {
    static let terms = URL(string: "https://qelik.github.io/enkelas-bookshelf/terms.html")!
    static let privacy = URL(string: "https://qelik.github.io/enkelas-bookshelf/privacy.html")!
    static let contact = URL(string: "https://qelik.github.io/enkelas-bookshelf/terms.html#contact")!
}
