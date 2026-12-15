import BookshelfCore
import SwiftUI

/// Signed out, this is the whole app. A full screen rather than a sheet over a
/// shelf that can still be edited: every change needs an account, so there is
/// no signed-out shelf to protect, sync later, or carry into somebody else's
/// account by mistake. Signing in swaps it for the tab shell (BookshelfApp).
struct LoginScreen: View {
    var body: some View {
        AuthView(gated: true)
    }
}
