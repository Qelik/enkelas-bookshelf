import BookshelfCore
import SwiftUI

/// Whether the signed-out banner has been waved away. Shared by every tab, and
/// reset by `RootView` each time the app comes to the foreground: "Not now" is a
/// reminder deferred to the next time the app is opened, never a wall — and
/// never a trap for an account that no longer exists.
@Observable
final class SignedOutBannerModel {
    var dismissed = false
    /// Sign-in has been put to the person since the app last came forward: by
    /// the app after a signed-out change, or by them opening it from anywhere.
    /// Either way, the next change doesn't ask again until the next open.
    var askedToSignIn = false
}

extension View {
    /// The "you're signed out" banner, pinned under this screen's navigation bar.
    ///
    /// Applied inside each tab's NavigationStack rather than once on the TabView:
    /// a top inset on the TabView doesn't move the tabs' navigation bars, so the
    /// banner sat on top of the title and the settings and add buttons.
    func signedOutBanner() -> some View { modifier(SignedOutBannerModifier()) }
}

private struct SignedOutBannerModifier: ViewModifier {
    @Environment(SyncEngine.self) private var sync
    @Environment(SignedOutBannerModel.self) private var model
    @Environment(\.themeBackground) private var background
    @State private var showingAuth = false

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                // Only a device that WAS syncing and silently stopped. Someone who
                // never signed in chose a local shelf and isn't nagged.
                if !sync.isSignedIn, !model.dismissed, let prev = sync.signedOutAccount {
                    SignedOutBanner(email: prev.email, signIn: { showingAuth = true }, dismiss: { model.dismissed = true })
                        .background(background)
                }
            }
            .sheet(isPresented: $showingAuth) { AuthView() }
    }
}

/// Shown for as long as a session has lapsed — the old footnote in Settings was
/// the only sign, and nobody opens Settings to check whether they're syncing.
private struct SignedOutBanner: View {
    let email: String
    let signIn: () -> Void
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: "key.fill")
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 2) {
                Text("You're signed out").font(.subheadline.bold())
                Text(email.isEmpty
                     ? "New changes are saved on this device only. Sign in to sync them."
                     : "New changes are saved on this device only. Sign in as \(email) to sync them.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            VStack(spacing: 4) {
                Button("Sign in", action: signIn)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                Button("Not now", action: dismiss)
                    .font(.caption)
                    .buttonStyle(.borderless)
            }
        }
        .padding(12)
        .background(.orange.opacity(0.14), in: .rect(cornerRadius: 12))
        .padding(.horizontal)
        .padding(.vertical, 6)
    }
}
