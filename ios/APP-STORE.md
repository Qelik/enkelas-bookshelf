# App Store submission

Everything App Store Connect asks for, ready to paste, and the steps in order.
Checked against Apple's pages on 28 December 2026; the links are there because
the rules move.

**Never put the demo account's password in this file.** The repository is public.

## Blocking

- [ ] **A real contact address in `terms.html`.** It still says
      `REPLACE-WITH-ABUSE-CONTACT@example.com`. Guidelines 1.2 and 1.5 require a
      working contact, and 2.1 rejects placeholders. The privacy policy and the
      app's Settings link to that same section, so it is the only place to change.

## Listing

| Field | Text |
|---|---|
| Name (30) | Enkela's Bookshelf |
| Subtitle (30) | Reading tracker & book clubs |
| Primary category | Books |
| Secondary category | Lifestyle |
| Keywords (100) | `tbr,library,goals,streak,reading log,epub,reader,isbn,scanner,quotes,journal,stats,challenge` |
| Support URL | https://qelik.github.io/enkelas-bookshelf/terms.html#contact |
| Privacy Policy URL | https://qelik.github.io/enkelas-bookshelf/privacy.html |
| Copyright | The year and the legal name on the developer account |
| Price | Free, no in-app purchases |

**Promotional text (170)**

> Photograph a shelf to add the books on it, keep a reading timer on the Lock Screen, and read along with friends without spoilers.

**Description**

> Enkela's Bookshelf keeps track of what you're reading, what you've read and what's next.
>
> LOG YOUR READING
> Time a session or type in the page you reached. See how far you've got, your real reading speed, and how long is left.
>
> BUILD YOUR LIBRARY
> Scan a barcode, search for a title, or photograph a whole shelf and pick the books it finds. Keep track of what you own, where it is, and who borrowed it.
>
> SEE IT AS A SHELF
> Your books stand on a bookcase, as thick as they are long. Photograph the real spines, arrange them how you like, and add a plant or a cat.
>
> READ IN THE APP
> Open your own ePub files. Highlight, bookmark, search the whole book and save quotes.
>
> REACH YOUR GOALS
> Set a yearly goal, keep a streak, earn badges, and share your year in books.
>
> READ TOGETHER
> Start a club with up to five friends. Comments stay locked until you've read that far, so nobody spoils the ending. Recommend books on the community board.
>
> ALSO
> Home Screen and Lock Screen widgets, Siri and Shortcuts, reminders, an iPad layout and dark mode.
>
> An account is needed, so your books sync between your devices. No ads and no tracking. You can export your books or delete your account at any time.

## Screenshots

[Apple requires](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)
at least one per set, and takes up to ten:

- iPhone with Dynamic Island, medium display: 1206 × 2622 or 1179 × 2556
- iPad 13-inch: 2064 × 2752 or 2048 × 2732 (needed because the app supports iPad)

Import `fixtures/sample-bookshelf.json` in Settings first, so the shelf isn't
empty. Suggested order: the bookcase, Reading, Progress, the reader, a club,
Bookshelf Wrapped. Don't show another reader's posts.

## App Privacy answers

These must match `BookshelfApp/PrivacyInfo.xcprivacy` and `privacy.html`.

- Tracking: **No**
- Collected, linked to the user, used only for **App Functionality**:
  - Contact Info → **Name**, **Email Address**
  - Identifiers → **User ID**
  - User Content → **Other User Content** (the synced shelf, recommendations,
    club comments, reports)
- Not collected: photos (spine and shelf photos stay on the device), location,
  contacts, usage data, diagnostics.

Searches go straight from the phone to Open Library and Google Books, and carry no
account. They are described in the privacy policy, not declared as Search History,
because we never receive or keep them.

## Age rating

Answer the questionnaire like this and let
[Apple work out the rating](https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/):

- User-Generated Content: **Yes** (the community board)
- Messaging and Chat: **Yes** (club comments)
- Unrestricted Web Access, Advertising, Gambling, Contests: **No**
- Parental Controls, Age Assurance: **No**
- Violence, sexual content, profanity, drugs, medical: **None**

## Export compliance

Already answered by `ITSAppUsesNonExemptEncryption = false` in
`BookshelfApp-Info.plist`: the app uses only Apple's HTTPS and Keychain.

## Review notes

Paste this, and put the demo account in the sign-in fields:

> Enkela's Bookshelf is a reading tracker. An account is required because the
> app's main features depend on one: the bookshelf syncs between a person's
> devices and the web version, and reading clubs and the community board are
> shared with other readers. The demo account has a sample shelf and is a member
> of a club.
>
> Moderation (guideline 1.2): posts are filtered before they are saved. Swipe or
> long-press a recommendation or a club comment to report it or block its author.
> An item reported by three people is hidden automatically, and reports are
> reviewed within 24 hours. New accounts must accept the Terms & Community Rules.
>
> Account deletion: Reading tab, gear icon, Delete account.
>
> The camera scans barcodes and photographs shelves and spines. Photos stay on
> the device. To try the app without a book to hand, use Add a book and search.

**Known risk.** Guideline 5.1.1(v) says an app without significant account-based
features must work without a login. Sync, clubs and the board are the argument that
ours are significant. If Apple disagrees, the fix is a way to use the shelf without
an account; the login wall went in with commit `437b9d8` to stop one account's
shelf being uploaded over another's, so that protection has to survive the change.

## Steps

### On the server, before anyone reviews the app

- [ ] Open <https://enkelas-bookshelf-sync.enkela.workers.dev/api>. `moderation`
      and `passwordReset` must both be `true`: the app always shows "Forgot your
      password?". `DEPLOY.md` says how to turn on password reset.
- [ ] Set `ADMIN_UIDS`, or nobody can open the report queue
      (`sync-worker/README.md`). The terms promise a review within 24 hours.
- [ ] Make the demo account. Import the sample shelf, start a club, and join it from
      a second account that has posted a comment.

### With the Apple account

- [ ] Apple Developer Program membership active, and the current agreements
      accepted in App Store Connect.
- [ ] In Xcode, check the team on both targets. Automatic signing registers
      `com.enkela.bookshelf`, `com.enkela.bookshelf.widgets` and the App Group
      `group.com.enkela.bookshelf`; confirm the group is ticked on both.
- [ ] Create the app in App Store Connect with bundle ID `com.enkela.bookshelf`.
- [ ] Archive with [Xcode 26 or later](https://developer.apple.com/news/upcoming-requirements/)
      and upload. Raise `CURRENT_PROJECT_VERSION` for every upload after the first,
      on both targets.
- [ ] Install from TestFlight on a real iPhone and do the pass below.
- [ ] Fill in the listing, screenshots, App Privacy, age rating and review notes.
- [ ] Answer the EU trader question (Digital Services Act). It is a legal statement
      about whoever holds the account.
- [ ] Submit for review.

### On a real iPhone

The simulator has no camera and forgives a missing App Group, so check these there:

- [ ] Scan a barcode, photograph a shelf, photograph a spine.
- [ ] Widgets show real books, and a session appears on the Lock Screen.
- [ ] VoiceOver: open a book from the bookcase, rate a book, vote, and turn pages
      in the reader with the page buttons.
- [ ] Settings → Accessibility → Larger Text at the largest size: Reading,
      Progress. (Wrapped's slides are fixed posters and don't follow the text size.)
- [ ] Reduce Motion on: pages change without sliding, and Wrapped waits for a tap.
- [ ] Create an account, then delete it.
