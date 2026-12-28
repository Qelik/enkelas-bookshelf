import BookshelfCore
import SwiftUI

/// Sign in or create an account. With `gated`, this is the login screen: the
/// whole app while signed out (see `LoginScreen`), with no way to dismiss it.
///
/// The password rules are the server's — it rejects anything under ten
/// characters, on a common-passwords list, or containing your own name or email.
/// Rather than duplicating that logic here and risking the two drifting apart,
/// the field states the minimum and the server's own sentence is shown verbatim
/// when it refuses.
struct AuthView: View {
    @Environment(SyncEngine.self) private var sync
    @Environment(\.themeBackground) private var background
    @Environment(\.dismiss) private var dismiss
    /// Absent outside the tab shell (previews); present everywhere in the app.
    @Environment(SignedOutBannerModel.self) private var signedOutBanner: SignedOutBannerModel?

    /// Why the app opened this on its own, shown above the form. Nil when the
    /// person asked to sign in.
    var reason: String? = nil
    /// The full-screen login: no Cancel, a brand header, a big submit button.
    var gated = false

    enum Mode: String, CaseIterable { case signIn = "Log in", register = "Create an account" }

    /// The session that ended, named, so the screen says whose it was.
    private var shownReason: String? {
        if let reason { return reason }
        guard gated, let prev = sync.signedOutAccount else { return nil }
        let whose = prev.email.isEmpty ? "" : " for \(prev.email)"
        return "Your session\(whose) ended. Log in again to keep going — anything you changed on this \(UIDevice.current.localizedModel) is kept."
    }

    @State private var mode: Mode = .signIn
    @State private var email = ""
    @State private var fullName = ""
    @State private var password = ""
    @State private var confirmPassword = ""
    @State private var acceptedTerms = false
    @State private var busy = false
    @State private var errorMessage: String?
    @State private var resetSent = false

    private var canSubmit: Bool {
        guard !busy, email.contains("@"), password.count >= 10 else { return false }
        if mode == .register {
            return acceptedTerms
                && !fullName.trimmingCharacters(in: .whitespaces).isEmpty
                && password == confirmPassword
        }
        return true
    }

    var body: some View {
        NavigationStack {
            Form {
                if gated {
                    Section {
                        VStack(spacing: 6) {
                            Text("📚").font(.system(size: 52)).accessibilityHidden(true)
                            Text("Enkela's Bookshelf").font(.title2.weight(.semibold))
                            Text("Track every page, celebrate every milestone.")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .themedPlainRows()
                    }
                }
                // Sign-in only: "sign in again" above a create-account form is wrong.
                if let reason = shownReason, mode == .signIn {
                    Section {
                        Label(reason, systemImage: "key.fill")
                            .font(.subheadline)
                            .foregroundStyle(.primary)
                    }
                    .listRowBackground(Color.orange.opacity(0.14))
                }
                Section {
                    Picker("Mode", selection: $mode) {
                        ForEach(Mode.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .listRowInsets(EdgeInsets())
                    .themedPlainRows()
                }

                Section {
                    if mode == .register {
                        TextField("Full name", text: $fullName)
                            .textContentType(.name)
                            .textInputAutocapitalization(.words)
                    }
                    TextField("Email", text: $email)
                        .textContentType(.emailAddress)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("Password", text: $password)
                        // newPassword tells the password manager to offer a
                        // generated one; the wrong hint here is why people reuse
                        // passwords.
                        .textContentType(mode == .register ? .newPassword : .password)
                    if mode == .register {
                        SecureField("Confirm password", text: $confirmPassword)
                            .textContentType(.newPassword)
                        if !confirmPassword.isEmpty, password != confirmPassword {
                            Label("Those don't match", systemImage: "exclamationmark.circle")
                                .font(.footnote)
                                .foregroundStyle(.orange)
                        }
                    }
                } footer: {
                    if mode == .register {
                        Text("At least 10 characters, and not your name or email address.")
                    }
                }

                // A switch rather than a line of small print: anyone who can post to
                // the board has to have agreed to its rules (guideline 1.2).
                if mode == .register {
                    Section {
                        Toggle("I agree to the Terms & Community Rules", isOn: $acceptedTerms)
                        Link("Read the Terms & Community Rules", destination: LegalLinks.terms)
                        Link("Read the Privacy Policy", destination: LegalLinks.privacy)
                    }
                }

                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.red)
                            .font(.footnote)
                    }
                }

                if gated {
                    Section {
                        Button {
                            Task { await submit() }
                        } label: {
                            Group {
                                if busy { ProgressView() } else { Text(mode == .signIn ? "Log in" : "Create account").bold() }
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(!canSubmit)
                        .listRowInsets(EdgeInsets())
                        .themedPlainRows()
                    }
                }

                if mode == .signIn {
                    Section {
                        Button("Forgot your password?") {
                            Task { await sendReset() }
                        }
                        .disabled(!email.contains("@") || busy)
                        if resetSent {
                            Text("If that email has an account, a reset link is on its way.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                Section {
                    EmptyView()
                } footer: {
                    Text("Your bookshelf syncs privately to your account — nobody else can see it.\n\n[Terms & Community Rules](https://qelik.github.io/enkelas-bookshelf/terms.html) · [Privacy Policy](https://qelik.github.io/enkelas-bookshelf/privacy.html)")
                        .font(.footnote)
                }
            }
            .themedPage()
            .themedRows()
            .navigationTitle(gated ? "" : mode.rawValue)
            // Coming back after a lapsed session: it's the same person, so don't
            // make them retype an address the app already knows.
            .onAppear {
                if email.isEmpty, let prev = sync.signedOutAccount { email = prev.email }
                // Opened by hand or by the app, it has now been asked: a change
                // queued behind it mustn't open a second one after a Cancel.
                signedOutBanner?.askedToSignIn = true
            }
            .toolbarBackground(background, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !gated {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if gated {
                        EmptyView()
                    } else if busy {
                        ProgressView()
                    } else {
                        Button(mode == .signIn ? "Sign in" : "Create") {
                            Task { await submit() }
                        }
                        .disabled(!canSubmit)
                    }
                }
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func submit() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            switch mode {
            case .signIn:
                try await sync.signIn(email: email, password: password)
            case .register:
                try await sync.register(email: email, fullName: fullName, password: password)
            }
            // Clear before dismissing: SwiftUI can keep this view alive behind
            // the sheet animation, and a password has no business sitting in a
            // detached view's state.
            password = ""
            confirmPassword = ""
            if !gated { dismiss() }
        } catch {
            // The Worker's own wording ("That password isn't right", "Too many
            // sign-in attempts") is more useful than anything invented here.
            errorMessage = error.localizedDescription
        }
    }

    private func sendReset() async {
        busy = true
        defer { busy = false }
        try? await sync.requestPasswordReset(email: email)
        // Always the same answer, whether or not the address has an account —
        // otherwise this becomes a free membership lookup.
        resetSent = true
    }
}
