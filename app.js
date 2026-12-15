/* Enkela's Bookshelf — a no-backend reading tracker.
 * Data lives in a single JSON object, auto-saved to localStorage, and
 * optionally synced to a real bookshelf.json file via the File System Access API.
 */
import * as Spines from "./spines.js";
/* reader.js is ~60KB and paints an overlay most sessions never open, so it is
 * imported on demand instead of at startup. Every caller below is already async
 * or fire-and-forget, so nothing had to change shape to wait for it.
 *
 * initReader() runs here, on first load, rather than on DOMContentLoaded: every
 * listener it attaches lives inside the reader's own overlay, so there is no
 * window in which a tap can reach a control the module hasn't wired up yet.
 *
 * A failed import clears the cache, so the next tap retries rather than
 * inheriting a rejected promise from minutes ago. window.EReader therefore
 * appears at first open, not at startup — console-only, nothing reads it. */
let readerLoad = null;
function loadReader() {
    if (!readerLoad) {
        readerLoad = import("./reader.js")
            .then((m) => { m.initReader(); return m; })
            .catch((e) => { readerLoad = null; throw e; });
    }
    return readerLoad;
}
/* The shelf-photo importer is the one feature that has to walk every pixel of a
 * photograph, and it is reached from exactly one button. Holding it out of the
 * startup bundle costs a single await on the way into the modal — and the modal
 * is already an explicit, deliberate action.
 *
 * Non-null assertions below are load-bearing but safe: openShelfieModal is the
 * only door into this flow and it awaits the module before showing anything, so
 * nothing that touches `Shelfie` can run while it is still null. */
let Shelfie = null;
async function loadShelfie() {
    if (!Shelfie)
        Shelfie = await import("./shelfie.js");
    return Shelfie;
}
/* Wrapped is a once-a-year screen, so it loads the first time it's opened. */
let Wrapped = null;
async function loadWrapped() {
    if (!Wrapped)
        Wrapped = await import("./wrapped.js");
    return Wrapped;
}
// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const STORAGE_KEY = "enkelas-bookshelf-v1";
const THEME_KEY = "enkelas-bookshelf-theme";
const AUTH_KEY = "enkelas-bookshelf-auth";
const SYNCBASE_KEY = "enkelas-bookshelf-syncbase";
const LASTSYNC_KEY = "enkelas-bookshelf-lastsync";
const LASTEXPORT_KEY = "enkelas-last-export";
const BACKUPNAG_KEY = "enkelas-backup-nag";
const CONFLICTLOG_KEY = "enkelas-conflict-log";
// Who was signed in when the session expired. Survives reloads so the login
// screen can name the account, and lets the next sign-in tell "the same person
// coming back" from "someone else".
const SIGNEDOUT_KEY = "enkelas-bookshelf-signedout";
// The copy a sync or a sign-in replaced — this device's, or the account's when
// this device's was uploaded over it. The undo for picking the wrong side, and
// the reason nothing is ever overwritten without a way back.
const REPLACED_KEY = "enkelas-bookshelf-replaced";
// Another account's unsynced changes, set aside when someone else signed in on
// this device. Offered back only to that account; never mixed into another.
const ASIDE_KEY = "enkelas-bookshelf-aside";
const SCHEMA_VERSION = 1;
const APP_VERSION = "2026.12.15b"; // bump alongside the sw.js CACHE version on each release
const DAY = 86400000;
// URL of the Cloudflare sync worker. Empty = no accounts/sync (app stays fully local).
// Set after deploy; a per-device override can be set via localStorage "enkelas-sync-api".
let SYNC_API = "https://enkelas-bookshelf-sync.enkela.workers.dev";
try {
    SYNC_API = localStorage.getItem("enkelas-sync-api") || SYNC_API;
}
catch (e) { /* ignore */ }
const FORMAT_ICON = { physical: "📖", ebook: "📱", audio: "🎧" };
const PAGE_MILESTONES = [
    { n: 100, emoji: "🌱", title: "First Chapter", desc: "100 pages read" },
    { n: 200, emoji: "📖", title: "Page Turner", desc: "200 pages read" },
    { n: 500, emoji: "🔖", title: "Bookmark Worthy", desc: "500 pages read" },
    { n: 1000, emoji: "📚", title: "Avid Reader", desc: "1,000 pages read" },
    { n: 2500, emoji: "🦉", title: "Night Owl", desc: "2,500 pages read" },
    { n: 5000, emoji: "🏛️", title: "Scholar", desc: "5,000 pages read" },
    { n: 10000, emoji: "🐉", title: "Page Dragon", desc: "10,000 pages read" },
    { n: 25000, emoji: "🌌", title: "Lost in Worlds", desc: "25,000 pages read" },
    { n: 50000, emoji: "👑", title: "Reading Royalty", desc: "50,000 pages read" },
    { n: 75000, emoji: "🗺️", title: "Cartographer", desc: "75,000 pages read" },
    { n: 100000, emoji: "🪐", title: "Six Figures", desc: "100,000 pages read" },
];
const BOOK_MILESTONES = [
    { n: 1, emoji: "🎉", title: "First Book", desc: "Finished your 1st book" },
    { n: 5, emoji: "⭐", title: "High Five", desc: "Finished 5 books" },
    { n: 10, emoji: "🏅", title: "Bookworm", desc: "Finished 10 books" },
    { n: 25, emoji: "🎖️", title: "Bibliophile", desc: "Finished 25 books" },
    { n: 50, emoji: "🏆", title: "Shelf Master", desc: "Finished 50 books" },
    { n: 100, emoji: "💎", title: "Centurion", desc: "Finished 100 books" },
    { n: 150, emoji: "🪶", title: "Chronicler", desc: "Finished 150 books" },
    { n: 200, emoji: "🗿", title: "Monument", desc: "Finished 200 books" },
    { n: 300, emoji: "🏰", title: "Private Library", desc: "Finished 300 books" },
];
// Longest-run based, like the badges themselves. 3/7/30 are the original three;
// the rest extend the same ladder so a long habit still has somewhere to go.
const STREAK_MILESTONES = [
    { n: 3, emoji: "🔥", title: "On a Roll" },
    { n: 7, emoji: "📅", title: "Weekly Habit" },
    { n: 14, emoji: "🌙", title: "Fortnight" },
    { n: 30, emoji: "🚀", title: "Unstoppable" },
    { n: 60, emoji: "🧗", title: "Two Months Deep" },
    { n: 100, emoji: "🎆", title: "Hundred Days Running" },
    { n: 365, emoji: "🗓️", title: "A Year Unbroken" },
];
// The shelves of badges, in display order. Must stay in step with Badge.Group in
// the iOS core: a badge filed under a group one client doesn't know about would
// simply vanish there.
const BADGE_GROUPS = [
    { id: "pages", emoji: "📄", label: "Pages read" },
    { id: "books", emoji: "📚", label: "Books finished" },
    { id: "streaks", emoji: "🔥", label: "Streaks" },
    { id: "variety", emoji: "🌍", label: "Variety" },
    { id: "curation", emoji: "📝", label: "Notes and quotes" },
    { id: "habits", emoji: "⏰", label: "Habits" },
    { id: "special", emoji: "✨", label: "Milestones" },
];
// Goodreads "Bookshelves" are folders (statuses, "why-did-i-read-this",
// "serie:…"), not genres. Keep them out of tags — normalize() also applies
// this to already-imported data, so old junk tags heal on next load.
// NOTE: must be declared before `state = loadState()` below (normalize uses it).
const JUNK_TAG = /^(to-read|currently-reading|read|did-not-finish|dnf|abandoned|why-did-i(-.*)?)$/i;
const SERIES_TAG = /^series?[-_: ]+(.+)$/i;
function isJunkTag(tag) { return JUNK_TAG.test(tag) || SERIES_TAG.test(tag); }
// The kind list is shared with `ShelfObjectKind` in BookshelfCore and has to
// stay in step: a kind only one client knows is a kind the other one drops.
// NOTE: same as JUNK_TAG above — this has to be declared before
// `state = loadState()`, because normalize() reads it. Declared below it, a
// saved shelf with so much as one plant on it threw on load and the app
// silently "started fresh", i.e. threw the whole shelf away.
const SHELF_OBJECT_KINDS = [
    "plant", "stackedBooks", "candle", "bookend", "photo", "clock",
    "cat", "crystal", "bust", "dragonPerched", "dragonCoiled",
];
// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let state = loadState();
let fileHandle = null;
let knownBadges = new Set();
let activeView = "reading";
let storagePersisted = false;
const NAV_GROUPS = [
    { group: "reading", icon: "📖", label: "Reading", views: [
            { view: "reading", icon: "📖", label: "Reading" },
        ] },
    { group: "shelf", icon: "📚", label: "Shelf", views: [
            { view: "want", icon: "📌", label: "Want to Read" },
            { view: "library", icon: "🗂️", label: "Library" },
            { view: "owned", icon: "🏠", label: "Owned" },
        ] },
    { group: "progress", icon: "📊", label: "Progress", views: [
            { view: "journey", icon: "🧭", label: "Journey" },
            { view: "goals", icon: "🎯", label: "Goals" },
            { view: "stats", icon: "📊", label: "Stats" },
            { view: "achievements", icon: "🏅", label: "Achievements" },
        ] },
    { group: "community", icon: "🌟", label: "Community", views: [
            { view: "community", icon: "🌟", label: "Community" },
        ] },
];
const groupForView = (view) => NAV_GROUPS.find((g) => g.views.some((v) => v.view === view));
const lastViewPerGroup = {};
let readingQuery = "", wantQuery = "", libraryQuery = "", ownedQuery = "";
let ownedLocation = "", ownedUnreadOnly = false;
let libraryTag = "", libraryCollection = "", libraryView = "grid";
let libraryFormat = "", libraryRating = 0;
let currentDetailId = null;
const supportsFS = "showSaveFilePicker" in window && "showOpenFilePicker" in window;
// Dev-mode perf logging: run `localStorage.setItem("enkelas-perf","1")` then reload.
const PERF = (() => { try {
    return localStorage.getItem("enkelas-perf") === "1";
}
catch (e) {
    return false;
} })();
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
function uid() {
    if (window.crypto && crypto.randomUUID)
        return crypto.randomUUID();
    return "id-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e9).toString(36);
}
function todayISODate() { return new Date().toISOString().slice(0, 10); }
function nowLocalInput() {
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
}
function toLocalInput(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime()))
        return nowLocalInput();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
}
function startOfDay(date) { const d = new Date(date); d.setHours(0, 0, 0, 0); return d.getTime(); }
// A "day key" is a local-midnight timestamp (what startOfDay returns) and every
// per-day map/set in here is keyed by one. Local days are NOT all DAY ms long —
// a daylight-saving change makes one 23h and another 25h — so stepping keys with
// ±DAY drifts an hour past the boundary and then every lookup misses (blank
// chart bars, broken streaks). Step through the Date API instead: it knows the
// calendar. setHours re-normalizes because the target day may sit in a different
// UTC offset than the day we started from.
function shiftDay(dayTs, days) {
    const d = new Date(dayTs);
    d.setDate(d.getDate() + days);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}
// Whole calendar days from one day key to another. Rounding absorbs the ±1h
// wobble a DST change leaves in the raw millisecond difference.
function dayspan(fromTs, toTs) { return Math.round((toTs - fromTs) / DAY); }
function fmtDate(iso) {
    if (!iso)
        return "";
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
function fmtDateTime(iso) {
    if (!iso)
        return "";
    const d = new Date(iso);
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => (({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]));
}
function num(n) { return Number(n || 0).toLocaleString(); }
function unitLabel(book) { return book && book.format === "audio" ? "min" : "pages"; }
function unitShort(book) { return book && book.format === "audio" ? "m" : "p"; }
function hashHue(str) { let h = 0; for (let i = 0; i < str.length; i++)
    h = (h * 31 + str.charCodeAt(i)) >>> 0; return h % 360; }
// ---- ISBNs -----------------------------------------------------------------
// A barcode is always 13 digits, but shelves are full of 10s — that is what
// Goodreads exports and what is printed inside older books. Comparing whichever
// form each side happens to hold means the same book never matches itself: the
// shop scanner said "safe to buy" about a copy already at home, and the
// community board failed to hide books you had read. Everything that COMPARES
// two ISBNs must go through canonicalISBN; the API query builders don't need
// to, since Open Library and Google Books both accept either form.
function isbn10Valid(s) {
    if (s.length !== 10)
        return false;
    let sum = 0;
    for (let i = 0; i < 10; i++) {
        const c = s[i];
        const v = c === "X" ? (i === 9 ? 10 : NaN) : Number(c);
        if (!Number.isFinite(v))
            return false;
        sum += v * (10 - i);
    }
    return sum % 11 === 0;
}
function isbn13CheckDigit(body12) {
    let sum = 0;
    for (let i = 0; i < 12; i++)
        sum += Number(body12[i]) * (i % 2 === 0 ? 1 : 3);
    return String((10 - (sum % 10)) % 10);
}
/** ISBN-10 or -13, in one comparable form. Anything invalid falls back to its
 *  bare digits, so two identically-mistyped numbers still match each other. */
function canonicalISBN(raw) {
    const s = String(raw || "").toUpperCase().replace(/[^0-9X]/g, "");
    if (s.length === 10 && isbn10Valid(s)) {
        const body = "978" + s.slice(0, 9);
        return body + isbn13CheckDigit(body);
    }
    if (s.length === 13 && /^97[89]/.test(s)) {
        let sum = 0;
        for (let i = 0; i < 13; i++)
            sum += Number(s[i]) * (i % 2 === 0 ? 1 : 3);
        if (sum % 10 === 0)
            return s;
    }
    return s;
}
function parseList(str) {
    const seen = new Set(), out = [];
    String(str || "").split(",").forEach((t) => {
        const v = t.trim(), key = v.toLowerCase();
        if (v && !seen.has(key)) {
            seen.add(key);
            out.push(v);
        }
    });
    return out;
}
const parseTags = parseList;
function uniqueValues(getter) {
    const seen = new Map();
    state.books.forEach((b) => (getter(b) || []).forEach((t) => {
        const key = String(t).toLowerCase();
        if (!seen.has(key))
            seen.set(key, t);
    }));
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}
function allTags() { return derived("allTags", () => uniqueValues((b) => b.tags)); }
function allCollections() { return derived("allCollections", () => uniqueValues((b) => b.collections)); }
function allLocations() {
    return derived("allLocations", () => {
        const seen = new Map();
        state.books.forEach((b) => { const l = (b.location || "").trim(); if (l) {
            const k = l.toLowerCase();
            if (!seen.has(k))
                seen.set(k, l);
        } });
        return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
    });
}
function bookMatches(book, q) {
    if (!q)
        return true;
    q = q.toLowerCase();
    return book.title.toLowerCase().includes(q)
        || (book.author || "").toLowerCase().includes(q)
        || (book.seriesName || "").toLowerCase().includes(q)
        || (book.isbn || "").toLowerCase().includes(q)
        || (book.description || "").toLowerCase().includes(q)
        || (book.review || "").toLowerCase().includes(q)
        || (book.tags || []).some((t) => t.toLowerCase().includes(q))
        || (book.collections || []).some((t) => t.toLowerCase().includes(q));
}
function fmtIcon(b) { return `<span class="fmt" title="${b.format || "physical"}">${FORMAT_ICON[b.format] || FORMAT_ICON.physical}</span> `; }
function seriesLabel(b) { return b.seriesName ? ` · <span class="series">${esc(b.seriesName)}${b.seriesNumber ? " #" + b.seriesNumber : ""}</span>` : ""; }
function chipsHTML(book, clickable) {
    const t = (book.tags || []).map((x) => `<span class="tag${clickable ? " clickable" : ""}"${clickable ? ` data-tag="${esc(x)}"` : ""}>${esc(x)}</span>`);
    const c = (book.collections || []).map((x) => `<span class="tag coll${clickable ? " clickable" : ""}"${clickable ? ` data-collection="${esc(x)}"` : ""}>📁 ${esc(x)}</span>`);
    const all = t.concat(c);
    return all.length ? `<div class="tags">${all.join("")}</div>` : "";
}
// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------
function defaultState() {
    return {
        version: SCHEMA_VERSION,
        updatedAt: new Date().toISOString(),
        settings: { goal: { year: new Date().getFullYear(), target: 12, pagesTarget: 0, dailyPages: 0 } },
        shelfOrder: [],
        books: [],
        shelfObjects: [],
    };
}
function loadState() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw)
            return defaultState();
        return normalize(JSON.parse(raw));
    }
    catch (e) {
        console.warn("Could not load saved data, starting fresh.", e);
        return defaultState();
    }
}
// Decorative objects on the bookcase. The iOS app draws these; this client
// doesn't yet, but it MUST carry them through normalize() — which is a rebuild
// whitelist, so a field it doesn't know about is a field it silently deletes.
// Without this, opening the browser once would wipe every object off the shelf
// and sync that deletion back to the phone.
//
function normalizeShelfObjects(raw) {
    if (!Array.isArray(raw))
        return [];
    return raw.reduce((out, o) => {
        if (!o || SHELF_OBJECT_KINDS.indexOf(String(o.kind)) === -1)
            return out;
        const tint = Number(o.tint);
        out.push({
            id: String(o.id || uid()),
            kind: String(o.kind),
            // A hue is a circle, so wrap rather than clamp: 380 is 20.
            tint: Number.isFinite(tint) ? ((tint % 360) + 360) % 360 : 0,
            label: String(o.label || ""),
        });
        return out;
    }, []);
}
function normalize(data) {
    const base = defaultState();
    if (!data || typeof data !== "object")
        return base;
    if (data.updatedAt)
        base.updatedAt = data.updatedAt;
    base.settings.goal = Object.assign(base.settings.goal, (data.settings && data.settings.goal) || {});
    base.shelfOrder = Array.isArray(data.shelfOrder) ? data.shelfOrder.map(String) : [];
    base.shelfObjects = normalizeShelfObjects(data.shelfObjects);
    const STATUSES = ["want", "reading", "finished", "dnf"];
    base.books = Array.isArray(data.books) ? data.books.map((b) => ({
        id: b.id || uid(),
        title: b.title || "Untitled",
        author: b.author || "",
        totalPages: Number(b.totalPages) || 0,
        coverUrl: b.coverUrl || "",
        isbn: b.isbn || "",
        review: b.review || "",
        description: b.description || "",
        tags: Array.isArray(b.tags) ? b.tags.map((t) => String(t).trim()).filter((t) => t && !isJunkTag(t)) : [],
        collections: Array.isArray(b.collections) ? b.collections.map((t) => String(t).trim()).filter(Boolean) : [],
        format: ["physical", "ebook", "audio"].indexOf(b.format) >= 0 ? b.format : "physical",
        seriesName: b.seriesName || "",
        seriesNumber: b.seriesNumber != null && b.seriesNumber !== "" ? Number(b.seriesNumber) : null,
        publishedYear: b.publishedYear ? Number(b.publishedYear) : null,
        quotes: Array.isArray(b.quotes) ? b.quotes.map((q) => ({ id: q.id || uid(), text: q.text || "", page: q.page != null ? Number(q.page) : null, at: q.at || null })) : [],
        readCount: Number(b.readCount) || 1,
        finishHistory: Array.isArray(b.finishHistory) ? b.finishHistory.map((f) => typeof f === "string" ? { date: f, rating: null } : { date: f.date || null, rating: f.rating ? Number(f.rating) : null }) : [],
        journal: Array.isArray(b.journal) ? b.journal.map((j) => ({ id: j.id || uid(), date: j.date || new Date().toISOString(), page: j.page != null && j.page !== "" ? Number(j.page) : null, text: j.text || "" })) : [],
        characters: Array.isArray(b.characters) ? b.characters.map((c) => ({ id: c.id || uid(), name: c.name || "", desc: c.desc || "" })) : [],
        vocab: Array.isArray(b.vocab) ? b.vocab.map((v) => ({ id: v.id || uid(), word: v.word || "", def: v.def || "", page: v.page != null && v.page !== "" ? Number(v.page) : null })) : [],
        bookmark: b.bookmark && (b.bookmark.note || b.bookmark.page != null) ? { page: b.bookmark.page != null && b.bookmark.page !== "" ? Number(b.bookmark.page) : null, note: String(b.bookmark.note || ""), date: b.bookmark.date || null } : null,
        dnfReason: b.dnfReason || "",
        pickReason: b.pickReason || "",
        expectation: b.expectation ? Number(b.expectation) : null,
        loanDue: b.loanDue || "",
        owned: !!b.owned,
        location: b.location || "",
        coverTriedAt: b.coverTriedAt || null,
        lentTo: b.lentTo || "",
        lentAt: b.lentAt || null,
        // When you asked for it back, as a bare YYYY-MM-DD like loanDue. Carried here
        // even though only the phone sets it: a field this normalizer doesn't know is
        // a field the browser silently deletes on the next save.
        lentDue: b.lentDue || "",
        status: STATUSES.indexOf(b.status) >= 0 ? b.status : "reading",
        rating: b.rating ? Number(b.rating) : null,
        startedAt: b.startedAt || null,
        finishedAt: b.finishedAt || null,
        addedAt: b.addedAt || new Date().toISOString(),
        logs: Array.isArray(b.logs) ? b.logs.map((l) => ({
            id: l.id || uid(),
            date: l.date || new Date().toISOString(),
            pages: Number(l.pages) || 0,
            minutes: Number(l.minutes) || 0,
            mood: l.mood || "",
            note: l.note || "",
        })) : [],
    })) : [];
    // Heal an old import quirk: "read" books without a Goodreads Date Read were
    // stamped finished-on-import-day plus a same-moment log, inflating that
    // year's goals. Signature: finishedAt within a minute of addedAt, plus
    // exactly one "Imported from Goodreads" log at that same moment.
    base.books.forEach((b) => {
        if (b.status !== "finished" || !b.finishedAt || !b.addedAt)
            return;
        if (Math.abs(new Date(b.finishedAt).getTime() - new Date(b.addedAt).getTime()) > 60000)
            return;
        const l = b.logs.length === 1 ? b.logs[0] : null;
        if (!l || l.note !== "Imported from Goodreads" || Math.abs(new Date(l.date).getTime() - new Date(b.finishedAt).getTime()) > 60000)
            return;
        b.finishedAt = null;
        b.logs = [];
    });
    return base;
}
// ---------------------------------------------------------------------------
// Derived-value cache
// ---------------------------------------------------------------------------
// Several derived values walk every book and every log — readingStreak,
// totalPagesRead, perDayMap, computeBadges, duplicateGroups, journeyEvents. A
// single render pass used to recompute readingStreak 4× and totalPagesRead 4×
// (renderStats, renderAchievements, renderStatsView and checkNewBadges each ask
// independently). Cache them against an epoch that every state mutation bumps,
// so a pass computes each at most once.
let dataEpoch = 0;
let derivedEpoch = -1;
const derivedCache = new Map();
function invalidateDerived() { dataEpoch++; }
function derived(key, compute) {
    if (derivedEpoch !== dataEpoch) {
        derivedCache.clear();
        derivedEpoch = dataEpoch;
    }
    if (!derivedCache.has(key))
        derivedCache.set(key, compute());
    return derivedCache.get(key);
}
// A failed local save used to be a console.warn and nothing else: the user kept
// editing a bookshelf that wasn't being written anywhere. Say it out loud, once
// (a toast per keystroke would be its own problem), and reflect it in the
// header's status so the state is visible rather than momentary.
let storageFull = false;
async function persist() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        // commit() renders BEFORE it persists, so clearing the flag has to repaint
        // the status itself or the warning lingers for one more commit.
        if (storageFull) {
            storageFull = false;
            renderStorageStatus();
        }
    }
    catch (e) {
        console.warn(e);
        const quota = e && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED" || e.code === 22);
        if (!storageFull) {
            storageFull = true;
            toast("⚠️", quota ? "This device is out of storage" : "Couldn't save on this device", quota ? "Your latest changes aren't saved locally. Export a backup, then remove some ePubs or books."
                : "Your latest changes aren't saved locally. Export a backup to be safe.");
        }
        renderStorageStatus();
    }
    if (fileHandle) {
        try {
            const writable = await fileHandle.createWritable();
            await writable.write(JSON.stringify(state, null, 2));
            await writable.close();
        }
        catch (e) {
            console.warn("File write failed:", e);
            toast("⚠️", "Couldn't write file", "Falling back to in-browser storage.");
            fileHandle = null;
            renderStorageStatus();
        }
    }
}
// Every change is saved here and sent to the account straight away. Signed out
// there is nothing to change: the login screen covers the app (renderGate). The
// options bag is kept for callers that mark housekeeping (the cover backfill).
function commit(_opts) { state.updatedAt = new Date().toISOString(); invalidateDerived(); render(); persist(); schedulePush(); }
// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
function loadTheme() { try {
    return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
}
catch (e) {
    return "light";
} }
function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    const btn = $("#btn-theme");
    if (btn) {
        btn.textContent = theme === "dark" ? "☀️" : "🌙";
        btn.title = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
    }
}
function toggleTheme() {
    const next = loadTheme() === "dark" ? "light" : "dark";
    try {
        localStorage.setItem(THEME_KEY, next);
    }
    catch (e) { /* ignore */ }
    applyTheme(next);
}
// ---------------------------------------------------------------------------
// Accounts + cross-device sync (optional; active only when SYNC_API is set)
// ---------------------------------------------------------------------------
let auth = loadAuth();
let pushTimer = null;
let authMode = "login";
let lastPullAt = 0;
// Every change syncs right away. The short delay only folds a burst (a drag
// that commits per step, a multi-field save) into one write; it is not a quota
// throttle. Workers KV's free tier is ~1k writes/day, so heavy eReader use (one
// write a minute while reading) is what to watch on the Cloudflare dashboard.
const PUSH_DELAY_MS = 400;
const PULL_MIN_MS = 60000; // ≥1 min between automatic pulls
// Pushes run one at a time. Two in flight would both carry the same base, and
// the second would come back as a 409 against this device's own first write —
// a "changed on another device" question about nothing.
let pushChain = Promise.resolve();
function isDirty() { return (state.updatedAt || "") > (loadSyncBase() || ""); }
function syncEnabled() { return !!SYNC_API; }
function loadAuth() { try {
    return JSON.parse(localStorage.getItem(AUTH_KEY) || "null") || null;
}
catch (e) {
    return null;
} }
function saveAuth(a) { auth = a; try {
    a ? localStorage.setItem(AUTH_KEY, JSON.stringify(a)) : localStorage.removeItem(AUTH_KEY);
}
catch (e) { /* ignore */ } }
function loadSyncBase() { try {
    return localStorage.getItem(SYNCBASE_KEY) || null;
}
catch (e) {
    return null;
} }
function saveSyncBase(v) { try {
    v ? localStorage.setItem(SYNCBASE_KEY, v) : localStorage.removeItem(SYNCBASE_KEY);
}
catch (e) { /* ignore */ } }
function loadSignedOut() { try {
    return JSON.parse(localStorage.getItem(SIGNEDOUT_KEY) || "null") || null;
}
catch (e) {
    return null;
} }
function saveSignedOut(u) { try {
    u ? localStorage.setItem(SIGNEDOUT_KEY, JSON.stringify(u)) : localStorage.removeItem(SIGNEDOUT_KEY);
}
catch (e) { /* ignore */ } }
function sameAccount(a, b) {
    if (!a || !b)
        return false;
    if (a.id && b.id)
        return a.id === b.id;
    return !!a.email && (a.email || "").toLowerCase() === (b.email || "").toLowerCase();
}
// The payload is readable without the secret; only the server can trust it, but
// the client can still tell a token is past its expiry without a round trip —
// which matters offline, where no 401 would ever arrive to say so.
function tokenExpired(token) {
    try {
        const p = token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
        const exp = Number(JSON.parse(atob(p + "=".repeat((4 - p.length % 4) % 4))).exp) || 0;
        return !!exp && exp * 1000 < Date.now();
    }
    catch (e) {
        return false;
    } // unreadable: let the server decide
}
// A session that lapsed before the signed-out marker existed left nothing behind:
// the old expiry path cleared the login and the sync base without recording who
// it was. The last-sync stamp survives that, so a device that has synced before
// and still holds books, with no login and no marker, is one of those. It gets
// the banner too, just without an email to prefill.
function looksLikeLapsedSession(signedIn, hasMarker, lastSync, books) {
    return !signedIn && !hasMarker && !!lastSync && books > 0;
}
function loadReplaced() { try {
    return JSON.parse(localStorage.getItem(REPLACED_KEY) || "null") || null;
}
catch (e) {
    return null;
} }
function saveReplaced(r) {
    try {
        r ? localStorage.setItem(REPLACED_KEY, JSON.stringify(r)) : localStorage.removeItem(REPLACED_KEY);
        return true;
    }
    catch (e) {
        return false;
    }
}
/** The kept copy, but only when it's the signed-in account's to restore. */
function ownReplaced() {
    const r = loadReplaced();
    return r && (!r.owner || !auth || sameAccount(r.owner, auth.user)) ? r : null;
}
function keepAside(reason, kept, owner) {
    return kept.books.length ? saveReplaced({ at: new Date().toISOString(), reason, books: kept.books.length, state: kept, owner }) : false;
}
function loadAside() { try {
    return JSON.parse(localStorage.getItem(ASIDE_KEY) || "null") || null;
}
catch (e) {
    return null;
} }
function saveAside(r) {
    try {
        r ? localStorage.setItem(ASIDE_KEY, JSON.stringify(r)) : localStorage.removeItem(ASIDE_KEY);
        return true;
    }
    catch (e) {
        return false;
    }
}
function signInAction(o) {
    if (o.localBooks === 0)
        return o.serverHasShelf ? "adopt" : "none";
    if (o.otherOwner)
        return "switch";
    if (o.mode === "register" || !o.serverHasShelf || o.serverBooks === 0)
        return "seed";
    return "ask";
}
/** How many of this device's books taking `incoming` would remove. */
function droppedBooks(local, incoming) {
    const ids = new Set(((incoming && incoming.books) || []).map((b) => b.id));
    return local.books.filter((b) => !ids.has(b.id)).length;
}
// Sync status surfaced in the header + Settings: idle | syncing | offline | error | needslogin
let syncStatus = (typeof navigator !== "undefined" && navigator.onLine === false) ? "offline" : "idle";
function setSyncStatus(s) {
    syncStatus = s;
    renderStorageStatus();
    const sm = $("#settings-modal");
    if (sm && !sm.hidden)
        renderSettings();
}
function loadLastSync() { try {
    return localStorage.getItem(LASTSYNC_KEY) || null;
}
catch (e) {
    return null;
} }
function markSynced() { try {
    localStorage.setItem(LASTSYNC_KEY, new Date().toISOString());
}
catch (e) { /* ignore */ } }
function loadLastExport() { try {
    return localStorage.getItem(LASTEXPORT_KEY) || null;
}
catch (e) {
    return null;
} }
function markExported() {
    try {
        localStorage.setItem(LASTEXPORT_KEY, new Date().toISOString());
    }
    catch (e) { /* ignore */ }
    const sm = $("#settings-modal"); // $ asserts non-null; tests.html has no app shell
    if (sm && !sm.hidden)
        renderSettings();
}
// Every sync conflict (two devices disagreeing) is remembered, so "wait, where
// did that change go?" always has an answer. Capped, newest first.
function loadConflictLog() { try {
    return JSON.parse(localStorage.getItem(CONFLICTLOG_KEY) || "null") || [];
}
catch (e) {
    return [];
} }
function logConflict(where, choice) {
    try {
        const log = loadConflictLog();
        log.unshift({ at: new Date().toISOString(), where, choice, books: state.books.length });
        localStorage.setItem(CONFLICTLOG_KEY, JSON.stringify(log.slice(0, 20)));
    }
    catch (e) { /* ignore */ }
}
function relTimeShort(iso) {
    if (!iso)
        return "";
    const diff = Date.now() - new Date(iso).getTime();
    if (isNaN(diff) || diff < 0)
        return "";
    if (diff < 45000)
        return "just now";
    const m = Math.round(diff / 60000);
    if (m < 60)
        return m + "m ago";
    const h = Math.round(diff / 3600000);
    if (h < 24)
        return h + "h ago";
    const d = Math.round(diff / 86400000);
    if (d < 7)
        return d + "d ago";
    return fmtDate(iso);
}
function relTimeLong(iso) {
    if (!iso)
        return "";
    const diff = Date.now() - new Date(iso).getTime();
    if (isNaN(diff) || diff < 0)
        return "";
    if (diff < 45000)
        return "just now";
    const m = Math.round(diff / 60000);
    if (m < 60)
        return m + " minute" + (m === 1 ? "" : "s") + " ago";
    const h = Math.round(diff / 3600000);
    if (h < 24)
        return h + " hour" + (h === 1 ? "" : "s") + " ago";
    const d = Math.round(diff / 86400000);
    if (d < 7)
        return d + " day" + (d === 1 ? "" : "s") + " ago";
    return "on " + fmtDate(iso);
}
async function apiFetch(path, opts) {
    opts = opts || {};
    const headers = Object.assign({ "Content-Type": "application/json" }, (opts && opts.headers) || {});
    if (auth && auth.token)
        headers["Authorization"] = "Bearer " + auth.token;
    const sentToken = auth && auth.token;
    const res = await fetch(SYNC_API.replace(/\/$/, "") + path, Object.assign({}, opts, { headers }));
    // Sliding session: the server swaps in a fresh token once ours is a day old.
    // Only adopt it if we're still on the session that asked — a sign-out or a
    // new sign-in during the request must not be overwritten by a stale one.
    const renewed = res.headers.get("X-Session-Token");
    if (renewed && auth && auth.token === sentToken)
        saveAuth({ token: renewed, user: auth.user });
    let data = null;
    try {
        data = await res.json();
    }
    catch (e) { /* ignore */ }
    return { res, data };
}
async function doAuth(mode, creds) {
    const path = mode === "register" ? "/api/register" : "/api/login";
    const body = mode === "register"
        ? { email: creds.email, fullName: creds.fullName, password: creds.password }
        : { email: creds.email, password: creds.password };
    const { res, data } = await apiFetch(path, { method: "POST", body: JSON.stringify(body) });
    if (!res.ok)
        throw new Error((data && data.error) || "Something went wrong. Please try again.");
    const { resumed, prev } = beginSession(data);
    return { user: data.user, resumed, prev };
}
// True from a fresh sign-in until afterSignIn has settled which shelf this
// device holds. Until then there is no sync base, so an automatic pull or push
// would meet the account's shelf as a 409 and ask a second, wrong question
// ("changed on another device") on top of the sign-in one.
let reconciling = false;
/**
 * Store a new session. `resumed` is true when it's the same account whose
 * session expired on this device: then the sync base is still valid, and the
 * next sync can tell exactly what changed on each side instead of asking.
 */
function beginSession(data) {
    const prev = { owner: loadSignedOut(), base: loadSyncBase(), dirty: isDirty() };
    const resumed = sameAccount(prev.owner, data.user) && !!prev.base;
    reconciling = !resumed;
    clearTimeout(pushTimer);
    saveAuth({ token: data.token, user: data.user });
    if (!resumed)
        saveSyncBase(null);
    saveSignedOut(null);
    renderAccount();
    return { resumed, prev };
}
// ---------------------------------------------------------------------------
// Password rules — a mirror of the worker's policy so mistakes are caught as
// you type instead of after a round trip. The SERVER is the authority: this
// copy exists for the error message, never as the check that matters.
// Keep in step with passwordProblem() in sync-worker/src/worker.ts.
// ---------------------------------------------------------------------------
const PW_MIN = 10, PW_MAX = 200;
const PW_BLOCKLIST = new Set([
    "password12", "password123", "password1234", "passw0rd123", "p@ssword123",
    "1234567890", "12345678910", "qwertyuiop", "qwerty12345", "1q2w3e4r5t",
    "letmein123", "iloveyou123", "welcome123", "admin12345", "adminadmin", "changeme123",
    "abc12345678", "monkey12345", "dragon12345", "sunshine123", "princess123", "football123",
    "baseball123", "trustno1234", "superman123", "starwars123", "whatever123", "qazwsxedc123",
    "bookshelf1", "bookshelf123", "enkela1234", "readingbooks",
]);
function passwordProblem(password, email, fullName) {
    if (password.length < PW_MIN)
        return "Password must be at least " + PW_MIN + " characters.";
    if (password.length > PW_MAX)
        return "Password must be at most " + PW_MAX + " characters.";
    const lower = password.toLowerCase();
    if (PW_BLOCKLIST.has(lower))
        return "That's one of the most commonly guessed passwords — please pick another.";
    if (/^(.)\1+$/.test(password))
        return "Please use more than one repeated character.";
    if (new Set(lower).size < 5)
        return "Please use a few more different characters.";
    const local = String(email || "").split("@")[0].toLowerCase();
    if (local.length >= 3 && lower.indexOf(local) >= 0)
        return "Your password can't contain your email address.";
    for (const part of String(fullName || "").toLowerCase().split(/\s+/)) {
        if (part.length >= 4 && lower.indexOf(part) >= 0)
            return "Your password can't contain your name.";
    }
    return null;
}
/** 0–4 for the meter. Length dominates, because in practice it does. */
function passwordStrength(password) {
    if (!password)
        return { score: 0, label: "" };
    if (passwordProblem(password))
        return { score: 1, label: "too weak" };
    let score = 2;
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((re) => re.test(password)).length;
    if (password.length >= 14 || (password.length >= 12 && classes >= 3))
        score = 3;
    if (password.length >= 18 || (password.length >= 14 && classes >= 3))
        score = 4;
    return { score, label: ["", "too weak", "okay", "good", "strong"][score] };
}
function renderStrength(prefix, password) {
    const fill = document.getElementById(prefix + "-strength-fill");
    const label = document.getElementById(prefix + "-strength-label");
    if (!fill || !label)
        return;
    const { score, label: text } = passwordStrength(password);
    fill.style.width = (score * 25) + "%";
    fill.className = score >= 2 ? "s" + score : "";
    label.textContent = text;
}
// Replace local state with the account's copy. If this device still holds
// changes the account never received, OR the account's copy would take away
// books this device has, this device's copy is kept first — a sync must never
// be the thing that quietly loses a shelf. (That second case is the one where
// someone else's device force-uploaded over the account: without it, the next
// open here would have dropped the only remaining copy without a trace.)
// Only unsynced changes get the Undo toast; a big drop is kept silently and
// offered in Settings, since an ordinary delete elsewhere shouldn't nag.
function adoptServer(blob, updatedAt, reason = "sync") {
    const incoming = normalize(blob);
    const dirty = isDirty();
    if (state.books.length && (dirty || droppedBooks(state, incoming) >= 3) && !sameShelf(state, incoming)) {
        const kept = keepAside(reason, state, auth ? auth.user : null);
        if (kept && dirty)
            toastAction("🛟", "Account copy loaded", "This device's " + state.books.length + " book" + (state.books.length === 1 ? " was" : "s were") + " saved first.", "Undo", () => restoreReplaced(false));
    }
    replaceLocal(incoming, updatedAt);
}
function replaceLocal(next, updatedAt) {
    state = next;
    invalidateDerived(); // computeBadges below must see the adopted books, not the old cache
    if (updatedAt)
        state.updatedAt = updatedAt;
    saveSyncBase(updatedAt || null);
    knownBadges = new Set(computeBadges().filter((b) => b.unlocked).map((b) => b.id));
    persist();
    render();
}
/** Same books and settings, whatever the timestamps say. */
function sameShelf(a, b) {
    return JSON.stringify(Object.assign({}, a, { updatedAt: "" })) === JSON.stringify(Object.assign({}, b, { updatedAt: "" }));
}
// After sign-in, reconcile this device's shelf with the account. See
// signInAction for the rule; the short version is that another account's books
// never go into this one, and whatever gets replaced is kept on this device.
async function afterSignIn(mode, prev) {
    try {
        // The same account coming back after its session expired: the sync base
        // still says which version both sides last agreed on, so an ordinary sync
        // can merge it — only a real two-sided conflict needs a question.
        if (mode === "resume") {
            await pullData();
            offerAside();
            return;
        }
        const { res, data } = await apiFetch("/api/data", { method: "GET" });
        if (res.status === 401) {
            expiredDuringSync();
            return;
        }
        if (!res.ok || !auth)
            return;
        const serverBlob = data && data.blob;
        const owner = prev ? prev.owner : null;
        // The marker for a session that lapsed before markers existed has no email
        // and no id: whose books those are is unknown, so that device gets asked.
        const otherOwner = !!owner && !!(owner.id || owner.email) && !sameAccount(owner, auth.user);
        const action = signInAction({
            mode, localBooks: state.books.length, otherOwner,
            serverHasShelf: !!serverBlob, serverBooks: serverBlob ? (serverBlob.books || []).length : 0,
        });
        if (action === "adopt")
            adoptServer(serverBlob, data.updatedAt, "sign-in");
        else if (action === "seed")
            await pushData(true);
        else if (action === "switch")
            switchShelf(owner, !!(prev && prev.dirty), serverBlob, data.updatedAt);
        else if (action === "ask") {
            await askSignInChoice(serverBlob, data.updatedAt, prev || null);
            if (!auth)
                return;
        }
        offerAside();
    }
    catch (e) { /* offline; will sync on next change/load */ }
    finally {
        reconciling = false;
        renderAccount();
        renderStorageStatus();
        if (auth)
            maybePendingClubJoin(); // an invite link may have been waiting on this sign-in
    }
}
function accountFirstName(u) { return ((u && u.fullName) || "").trim().split(/\s+/)[0] || (u && u.email) || "this account"; }
// This device held another account's shelf. It leaves; this account's arrives.
// Changes the other account never received are set aside for when it signs in
// here again, and offered only to it.
function switchShelf(owner, dirty, serverBlob, updatedAt) {
    const books = state.books.length;
    if (dirty)
        saveAside({ at: new Date().toISOString(), reason: "other-account", books, state, owner });
    // A kept copy from before copies had owners is the previous account's too.
    const r = loadReplaced();
    if (r && !r.owner)
        saveReplaced(Object.assign({}, r, { owner }));
    forgetPersonalCaches();
    replaceLocal(serverBlob ? normalize(serverBlob) : defaultState(), serverBlob ? updatedAt : null);
    const who = owner.email || "the previous account";
    logConflict("sign-in", "switched account; left " + who + "'s " + books + " books out of it");
    toast("🔀", "Signed in as " + accountFirstName(auth && auth.user), dirty ? "The " + books + " books here were " + who + "'s. Their unsynced changes are kept on this device for when they sign in again."
        : "The " + books + " books here were " + who + "'s, and they're safe in that account.");
}
// The account's books have been waiting here since someone else signed in on
// this device: hand them back as the kept copy, with a way to restore it.
function offerAside() {
    const a = loadAside();
    if (!a || !auth || !a.owner || !sameAccount(a.owner, auth.user))
        return;
    saveAside(null);
    saveReplaced(Object.assign({}, a, { reason: "unsynced" }));
    toastAction("🛟", "Unsynced changes found", "This device kept " + a.books + " book" + (a.books === 1 ? "" : "s") + " from your last session that never reached your account.", "Restore", () => restoreReplaced(false));
}
// Both sides have books. Every option says what it does to which shelf, and
// whichever shelf loses is kept on this device first. No OK/Cancel: Cancel is
// how a mistaken sign-in once uploaded one person's shelf over another's.
async function askSignInChoice(serverBlob, updatedAt, prev) {
    const mine = state.books.length, theirs = (serverBlob.books || []).length;
    const me = auth.user;
    const pl = (n) => n + " book" + (n === 1 ? "" : "s");
    const pick = await askChoice("This account already has books", "You signed in as " + me.email + ". Its shelf has " + pl(theirs) + "; this device has " + pl(mine) + " that aren't in it.", [
        { id: "account", primary: true, label: "Use " + accountFirstName(me) + "'s " + pl(theirs), detail: "This device's " + pl(mine) + " are kept here, so you can switch back." },
        { id: "device", label: "Upload this device's " + pl(mine) + " instead", detail: "Replaces the account's " + pl(theirs) + ". They're kept on this device, so you can undo." },
        { id: "abort", label: "Wrong account? Sign out", detail: "Nothing changes on this device or in the account." },
    ]);
    if (pick === "abort") {
        await abandonSignIn(prev);
        return;
    }
    if (pick === "account") {
        logConflict("sign-in", "kept the account's copy");
        adoptServer(serverBlob, updatedAt, "sign-in");
        return;
    }
    logConflict("sign-in", "uploaded this device's copy; kept the account's here");
    keepAside("account", normalize(serverBlob), me);
    if (await pushData(true))
        toastAction("🛟", "Uploaded this device's books", "The account's " + pl(theirs) + " were saved on this device first.", "Undo", () => restoreReplaced(false));
}
// Undo a sign-in that hasn't changed anything yet: end the session and put the
// device back exactly as it was, signed out with its own shelf and sync base.
async function abandonSignIn(prev) {
    clearTimeout(pushTimer);
    if (auth)
        await Promise.race([apiFetch("/api/logout", { method: "POST" }).catch(() => null), sleep(4000)]);
    saveAuth(null);
    saveSignedOut(prev ? prev.owner : null);
    saveSyncBase(prev ? prev.base : null);
    renderAccount();
    toast("👋", "Signed out", "Nothing was changed.");
}
function schedulePush() {
    if (!syncEnabled() || !auth)
        return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { pushTimer = null; pushData(false); }, PUSH_DELAY_MS);
}
// Resolves true when the account now holds this device's latest data
// (or a consciously chosen version) — logout uses this before wiping.
// Queued behind any push already in flight; see pushChain.
function pushData(force) {
    const run = pushChain.then(() => pushNow(force));
    pushChain = run.catch(() => false);
    return run;
}
async function pushNow(force) {
    if (!syncEnabled() || !auth)
        return false;
    // Mid sign-in only the sign-in's own (forced) writes go out; see reconciling.
    if (reconciling && !force)
        return false;
    // Queued behind a push that already carried this change: nothing new to send.
    if (!force && !isDirty())
        return true;
    setSyncStatus("syncing");
    const sentAs = auth.user; // a renewed token is the same session; a different user is not
    const body = { blob: state, updatedAt: state.updatedAt };
    if (force)
        body.force = true;
    else
        body.baseUpdatedAt = loadSyncBase();
    try {
        const { res, data } = await apiFetch("/api/data", { method: "PUT", body: JSON.stringify(body) });
        if (res.status === 401) {
            expiredDuringSync();
            return false;
        }
        if (res.status === 409 && data && data.blob) {
            const pick = await askChoice("Changed on another device too", "Your bookshelf was changed on another device while this one had changes of its own.", [
                { id: "server", primary: true, label: "Use the other device's version", detail: "This device's copy is kept here, so you can switch back." },
                { id: "device", label: "Keep this device's version", detail: "Replaces the other version. It's kept on this device, so you can undo." },
            ]);
            // Answered after the session ended or changed hands: moot, change nothing.
            if (!auth || !sameAccount(auth.user, sentAs))
                return false;
            logConflict("sync push", pick === "server" ? "took the other device's newer copy" : "overwrote with this device's copy; kept the other here");
            if (pick === "server") {
                adoptServer(data.blob, data.updatedAt, "sync");
                markSynced();
                setSyncStatus("idle");
                return true;
            }
            keepAside("other-device", normalize(data.blob), auth.user);
            const ok = await pushNow(true); // not pushData: this IS the queue's current turn
            if (ok)
                toastAction("🛟", "Kept this device's version", "The other version was saved on this device first.", "Undo", () => restoreReplaced(false));
            return ok;
        }
        if (res.ok && data) {
            saveSyncBase(data.updatedAt);
            markSynced();
            setSyncStatus("idle");
            return true;
        }
        setSyncStatus("error");
        return false;
    }
    catch (e) {
        setSyncStatus(navigator.onLine === false ? "offline" : "error");
        return false; /* saved locally; retries on next change */
    }
}
async function pullData() {
    if (!syncEnabled() || !auth || reconciling)
        return;
    setSyncStatus("syncing");
    lastPullAt = Date.now();
    try {
        const { res, data } = await apiFetch("/api/data", { method: "GET" });
        if (res.status === 401) {
            expiredDuringSync();
            return;
        }
        if (!res.ok || !data) {
            setSyncStatus("error");
            return;
        }
        if (data.blob) {
            const serverU = data.updatedAt || "";
            const base = loadSyncBase();
            if (base) {
                // Three-way, against the version both sides last agreed on — clocks on
                // two devices can't settle this, and "server newer" used to adopt the
                // server even when this device had changes of its own.
                if (isDirty()) {
                    await pushData(false);
                    return;
                } // a changed server → 409 → the conflict question
                if (serverU !== base)
                    adoptServer(data.blob, serverU);
                else
                    saveSyncBase(serverU);
            }
            else if (serverU > (state.updatedAt || ""))
                adoptServer(data.blob, serverU);
            else if ((state.updatedAt || "") > serverU) {
                await pushData(false);
                return;
            } // pushData sets status + markSynced
            else
                saveSyncBase(serverU);
        }
        else if (state.books.length) {
            await pushData(true);
            return;
        }
        markSynced();
        setSyncStatus("idle");
    }
    catch (e) {
        setSyncStatus(navigator.onLine === false ? "offline" : "error");
    }
}
// Autosync. Every commit already pushes (debounced 1.2s). On top of that:
// flush the pending push the moment the app is backgrounded (iOS may kill a
// PWA before a debounce fires), pull fresh data when it returns to the
// foreground or comes back online, and refresh every few minutes while open.
function setupAutoSync() {
    const maybePull = () => { if (syncEnabled() && auth && Date.now() - lastPullAt >= PULL_MIN_MS)
        pullData(); };
    document.addEventListener("visibilitychange", () => {
        if (!syncEnabled() || !auth)
            return;
        // Only flush on background when there's actually something new — avoids a
        // wasted KV write every time the app is switched away with nothing changed.
        if (document.hidden) {
            clearTimeout(pushTimer);
            if (isDirty())
                pushData(false);
        }
        else
            maybePull();
    });
    window.addEventListener("online", () => { if (syncEnabled() && auth)
        pullData(); });
    window.addEventListener("offline", () => { if (syncEnabled() && auth)
        setSyncStatus("offline"); });
    setInterval(() => { if (!document.hidden)
        maybePull(); }, 15 * 60 * 1000);
}
// The sync base is KEPT: it's what lets the same account signing back in merge
// this device's offline changes instead of asking which copy to throw away.
function handleAuthExpired() {
    if (auth && auth.user)
        saveSignedOut(auth.user);
    saveAuth(null);
    renderAccount();
    setSyncStatus("needslogin");
    toast("🔑", "Please log in again", "Your session ended. Anything you changed on this device is kept and syncs once you're back.");
}
// A sync just found the session over. The login screen takes over at once, so
// nothing more can be changed until the account is back.
function expiredDuringSync() { handleAuthExpired(); }
// Per-person caches that must not outlive the person on this device.
function forgetPersonalCaches() {
    // What she waved away says something about her taste; it goes with her too.
    try {
        localStorage.removeItem(DISCOVER_DISMISSED_KEY);
        localStorage.removeItem(DISCOVER_CACHE_KEY);
    }
    catch (e) { /* ignore */ }
    discoverCache = null;
    lastDiscoverPicks = [];
}
// Signing out is a privacy boundary: back the data up to the account,
// then leave this device as a blank shelf (nothing of the previous user).
async function logout() {
    closeAccountMenu();
    if (!confirm("Sign out on this device?\n\nYour books stay safely in your account, but they'll be removed from this device until you sign in again."))
        return;
    clearTimeout(pushTimer);
    const backedUp = await pushData(false);
    if (!backedUp && !confirm("Couldn't back up your latest changes — are you offline?\n\nSign out anyway? Changes made since the last sync will be lost."))
        return;
    // End the session on the server too, so a copy of this token (a synced browser
    // profile, a shared computer) stops working with it. Best effort and capped:
    // offline, signing out still has to happen.
    if (auth)
        await Promise.race([apiFetch("/api/logout", { method: "POST" }).catch(() => null), sleep(4000)]);
    saveAuth(null);
    saveSyncBase(null);
    saveSignedOut(null);
    // A copy of this person's shelf goes with them. Another account's set-aside
    // changes stay: they're waiting for THAT person to sign in here again.
    if (ownReplaced())
        saveReplaced(null);
    // A deliberate sign-out isn't a lapsed session; without this, looksLikeLapsedSession
    // would call it one the moment books were added here again.
    try {
        localStorage.removeItem(LASTSYNC_KEY);
    }
    catch (e) { /* ignore */ }
    try {
        localStorage.removeItem(STORAGE_KEY);
    }
    catch (e) { /* ignore */ }
    forgetPersonalCaches();
    state = loadState(); // fresh, empty shelf
    invalidateDerived();
    fileHandle = null;
    knownBadges = new Set();
    currentDetailId = null;
    coverBackfillRan = false;
    leaveBookPage();
    switchView("reading");
    render();
    renderAccount();
    renderStorageStatus();
    toast("👋", "Signed out", "Your books are safe in your account. Log in to bring them back.");
}
// ---- the login screen --------------------------------------------------------
// Signed out, the login screen IS the app: a full page, not a popup over a shelf
// that can still be edited. Every change needs an account, so there's no
// signed-out shelf to protect or to sync later — and no way for a mistaken
// sign-in to carry one person's local changes into somebody else's account.
let gateShownBefore = false;
function renderGate() {
    const gate = document.getElementById("auth-gate");
    if (!gate)
        return;
    const gated = syncEnabled() && !auth;
    const opening = gated && gate.hidden;
    gate.hidden = !gated;
    document.body.classList.toggle("gated", gated);
    // Covered isn't enough: keyboard focus and screen readers would still reach
    // the app behind it. Modals and toasts stay live (forgot-password, notices).
    Array.from(document.body.children).forEach((el) => {
        if (el === gate || el.classList.contains("modal-backdrop") || el.classList.contains("toast-stack") || el.tagName === "SCRIPT")
            return;
        el.inert = gated;
    });
    if (!opening)
        return;
    // Signed out mid-use: nothing open behind the screen may keep a half-made
    // change. (Not at launch, where a password-reset link may have just opened.)
    if (gateShownBefore)
        closeModals();
    gateShownBefore = true;
    const prev = loadSignedOut();
    openAuthGate("login", prev
        ? "Your session" + (prev.email ? " for " + prev.email : "") + " ended. Log in again to keep going — anything you changed on this device is kept."
        : "");
}
function openAuthGate(mode, why = "") {
    if (!syncEnabled() || auth)
        return;
    $("#auth-why").textContent = why;
    setAuthMode(mode || "login");
    clearPasswordFields("#auth-form");
    const prev = loadSignedOut();
    $("#auth-name").value = "";
    $("#auth-email").value = (mode !== "register" && prev && prev.email) || "";
    $("#auth-error").textContent = "";
    // Only offer "Forgot your password?" once we know the server can actually
    // send the email — a link that never arrives is worse than no link.
    serverCaps().then((caps) => { const b = $("#auth-forgot"); if (b)
        b.hidden = authMode !== "login" || !caps.passwordReset; });
    setTimeout(() => { const f = $($("#auth-email").value ? "#auth-password" : "#auth-email"); if (f && !document.querySelector(".modal-backdrop:not([hidden])"))
        f.focus(); }, 50);
}
function setAuthMode(mode) {
    authMode = mode;
    $("#tab-login").classList.toggle("active", mode === "login");
    $("#tab-register").classList.toggle("active", mode === "register");
    $("#auth-name-row").hidden = mode !== "register";
    $("#auth-password2-row").hidden = mode !== "register";
    $("#auth-strength").hidden = mode !== "register";
    $("#auth-forgot").hidden = mode !== "login";
    $("#auth-terms").hidden = mode !== "register";
    // "Sign in again" above a create-account form would be wrong.
    $("#auth-why").hidden = mode !== "login" || !$("#auth-why").textContent;
    $("#auth-title").textContent = mode === "register" ? "Create your account" : "Welcome back";
    $("#auth-submit").textContent = mode === "register" ? "Create account" : "Log in";
    // Tells a password manager to offer a generated password rather than the one
    // it has on file — the wrong hint here is why people reuse passwords.
    $("#auth-password").autocomplete = mode === "register" ? "new-password" : "current-password";
    $("#auth-error").textContent = "";
    if (mode === "login") {
        $("#auth-password2").value = "";
        renderStrength("auth", "");
    }
    else
        serverCaps().then((caps) => { const b = $("#auth-forgot"); if (b && authMode === "register")
            b.hidden = true;
        else if (b)
            b.hidden = !caps.passwordReset; });
}
/** Never leave a password sitting in a detached DOM node after the modal closes. */
function clearPasswordFields(scope) {
    const form = document.querySelector(scope);
    if (!form)
        return;
    form.querySelectorAll('input[type="password"]').forEach((i) => { i.value = ""; i.type = "password"; });
    form.querySelectorAll(".pw-reveal").forEach((b) => { b.classList.remove("on"); b.textContent = "👁️"; });
    ["auth", "reset", "pw"].forEach((p) => renderStrength(p, ""));
}
// The health endpoint says which optional features this deployment has. Fetched
// at most once per session, and a failure just means "assume not available".
let serverCapsCache = null;
function serverCaps() {
    if (!serverCapsCache) {
        serverCapsCache = apiFetch("/api", { method: "GET" })
            .then(({ data }) => ({ passwordReset: !!(data && data.passwordReset) }))
            .catch(() => ({ passwordReset: false }));
    }
    return serverCapsCache;
}
async function onAuthSubmit(e) {
    e.preventDefault();
    const creds = { email: $("#auth-email").value.trim(), password: $("#auth-password").value, fullName: $("#auth-name").value.trim() };
    const err = $("#auth-error");
    err.textContent = "";
    // Register-only checks. Login deliberately validates nothing beyond "not
    // empty": an old account may hold a password that today's rules would reject,
    // and refusing to even try would lock its owner out of their own shelf.
    if (authMode === "register") {
        if (!creds.email) {
            err.textContent = "Please enter your email address.";
            return;
        }
        if (!creds.fullName) {
            err.textContent = "Please enter your full name.";
            return;
        }
        const bad = passwordProblem(creds.password, creds.email, creds.fullName);
        if (bad) {
            err.textContent = bad;
            return;
        }
        if (creds.password !== $("#auth-password2").value) {
            err.textContent = "The two passwords don't match.";
            return;
        }
    }
    else if (!creds.email || !creds.password) {
        err.textContent = "Please enter your email and password.";
        return;
    }
    const submit = $("#auth-submit");
    submit.disabled = true;
    try {
        const { user, resumed, prev } = await doAuth(authMode, creds);
        const mode = authMode;
        clearPasswordFields("#auth-form");
        closeModals();
        toast("✅", mode === "register" ? "Account created" : "Signed in", user.fullName);
        await afterSignIn(resumed ? "resume" : mode, prev);
    }
    catch (err2) {
        err.textContent = err2.message || "Something went wrong.";
    }
    finally {
        submit.disabled = false;
    }
}
// ---- forgot / reset password ------------------------------------------------
// Two panels in #reset-modal: "ask" mails a link, "set" redeems one. The token
// arrives in the URL FRAGMENT (#reset/<token>) so it never reaches a server log,
// and init() strips it from the address bar the moment it's been read.
let pendingResetToken = null;
function openForgotModal(prefillEmail) {
    closeModals();
    pendingResetToken = null;
    $("#reset-title").textContent = "Reset your password";
    $("#reset-ask-form").hidden = false;
    $("#reset-set-form").hidden = true;
    $("#reset-ask-error").textContent = "";
    $("#reset-ask-done").hidden = true;
    $("#reset-ask-submit").disabled = false;
    $("#reset-email").value = prefillEmail || "";
    clearPasswordFields("#reset-set-form");
    showModal("reset-modal");
    setTimeout(() => $("#reset-email").focus(), 50);
}
function openResetModal(token) {
    closeModals();
    pendingResetToken = token;
    $("#reset-title").textContent = "Choose a new password";
    $("#reset-ask-form").hidden = true;
    $("#reset-set-form").hidden = false;
    $("#reset-set-error").textContent = "";
    clearPasswordFields("#reset-set-form");
    showModal("reset-modal");
    setTimeout(() => $("#reset-password").focus(), 50);
}
async function onForgotSubmit(e) {
    e.preventDefault();
    const email = $("#reset-email").value.trim();
    const err = $("#reset-ask-error");
    err.textContent = "";
    if (!email) {
        err.textContent = "Please enter your email address.";
        return;
    }
    const submit = $("#reset-ask-submit");
    submit.disabled = true;
    try {
        const { res, data } = await apiFetch("/api/password/forgot", { method: "POST", body: JSON.stringify({ email }) });
        if (!res.ok) {
            err.textContent = (data && data.error) || "Something went wrong. Please try again.";
            submit.disabled = false;
            return;
        }
        // The server answers the same way whether or not that address has an
        // account, so this message can't confirm one either.
        const done = $("#reset-ask-done");
        done.textContent = (data && data.message) || "If that email has an account, a reset link is on its way.";
        done.hidden = false;
        // Local dev without a mailer hands the link back so the flow is testable.
        if (data && data.devResetLink) {
            done.textContent += " (dev: " + data.devResetLink + ")";
        }
    }
    catch (e2) {
        err.textContent = "Couldn't reach the server. Check your connection and try again.";
        submit.disabled = false;
    }
}
async function onResetSubmit(e) {
    e.preventDefault();
    const err = $("#reset-set-error");
    err.textContent = "";
    const pw = $("#reset-password").value;
    if (!pendingResetToken) {
        err.textContent = "That reset link is invalid. Please request a new one.";
        return;
    }
    const bad = passwordProblem(pw);
    if (bad) {
        err.textContent = bad;
        return;
    }
    if (pw !== $("#reset-password2").value) {
        err.textContent = "The two passwords don't match.";
        return;
    }
    const submit = $("#reset-set-submit");
    submit.disabled = true;
    try {
        const { res, data } = await apiFetch("/api/password/reset", { method: "POST", body: JSON.stringify({ token: pendingResetToken, newPassword: pw }) });
        if (!res.ok) {
            err.textContent = (data && data.error) || "Something went wrong. Please try again.";
            return;
        }
        pendingResetToken = null;
        const { resumed, prev } = beginSession(data);
        clearPasswordFields("#reset-set-form");
        closeModals();
        await afterSignIn(resumed ? "resume" : "login", prev);
        toast("🔑", "Password changed", "You're signed in on this device. Other devices need the new password.");
    }
    catch (e2) {
        err.textContent = "Couldn't reach the server. Check your connection and try again.";
    }
    finally {
        submit.disabled = false;
    }
}
// ---- change password (signed in) --------------------------------------------
function openPasswordModal() {
    closeAccountMenu();
    if (!auth) {
        openAuthGate("login");
        return;
    }
    clearPasswordFields("#password-form");
    $("#password-error").textContent = "";
    showModal("password-modal");
    setTimeout(() => $("#pw-current").focus(), 50);
}
async function onPasswordSubmit(e) {
    e.preventDefault();
    const err = $("#password-error");
    err.textContent = "";
    const current = $("#pw-current").value;
    const next = $("#pw-new").value;
    if (!current) {
        err.textContent = "Please enter your current password.";
        return;
    }
    const bad = passwordProblem(next, auth && auth.user ? auth.user.email : "", auth && auth.user ? auth.user.fullName : "");
    if (bad) {
        err.textContent = bad;
        return;
    }
    if (next === current) {
        err.textContent = "That's the password you already have.";
        return;
    }
    if (next !== $("#pw-new2").value) {
        err.textContent = "The two passwords don't match.";
        return;
    }
    const submit = $("#password-submit");
    submit.disabled = true;
    try {
        // The email is a hint, not a credential: accounts created before the server
        // kept a uid→email index can't be looked up from the token alone until their
        // next login, and without this every existing signed-in user would get
        // "we couldn't find your account". The server still requires the record's id
        // to match the signed token, so naming someone else's address gets nowhere.
        const body = { currentPassword: current, newPassword: next, email: (auth && auth.user && auth.user.email) || "" };
        const { res, data } = await apiFetch("/api/password/change", { method: "POST", body: JSON.stringify(body) });
        if (res.status === 401 && data && data.error && /current password/i.test(data.error)) {
            err.textContent = data.error;
            return;
        }
        if (res.status === 401) {
            handleAuthExpired();
            closeModals();
            return;
        }
        if (!res.ok) {
            err.textContent = (data && data.error) || "Something went wrong. Please try again.";
            return;
        }
        // The server revoked every older token, including the one we were using —
        // adopt the replacement it just issued or this device signs itself out.
        saveAuth({ token: data.token, user: data.user });
        clearPasswordFields("#password-form");
        closeModals();
        renderAccount();
        toast("🔑", "Password changed", "Your other devices have been signed out.");
    }
    catch (e2) {
        err.textContent = "Couldn't reach the server. Check your connection and try again.";
    }
    finally {
        submit.disabled = false;
    }
}
function closeAccountMenu() { const m = $("#account-menu"); if (m)
    m.hidden = true; }
function renderTitle() {
    const first = auth && auth.user ? (auth.user.fullName || "").trim().split(/\s+/)[0] : "";
    const title = first ? first + "'s Bookshelf" : "Enkela's Bookshelf";
    const h1 = $("#app-title");
    if (h1)
        h1.textContent = title;
    document.title = title;
}
function renderAccount() {
    renderTitle();
    const wrap = $("#account-wrap");
    if (!wrap)
        return;
    if (!syncEnabled()) {
        wrap.style.display = "none";
        return;
    }
    wrap.style.display = "";
    const btn = $("#btn-account");
    if (auth && auth.user) {
        const first = (auth.user.fullName || "").split(" ")[0] || "Account";
        btn.textContent = "☁️ " + first;
        btn.title = "Signed in as " + auth.user.fullName + " (" + auth.user.email + ")";
        $("#am-name").textContent = auth.user.fullName + " · " + auth.user.email;
    }
    else {
        btn.textContent = "👤 Sign in";
        btn.title = "Sign in to sync your books across devices";
    }
    closeAccountMenu();
    renderGate();
}
// ---------------------------------------------------------------------------
// Offline + persistent storage
// ---------------------------------------------------------------------------
// Someone is in the middle of something a reload would lose: an open modal, the
// eReader, or a focused field (the book page's journal and quote boxes included).
function appIsBusy() {
    if (document.querySelector(".modal-backdrop:not([hidden])"))
        return true;
    const reader = document.getElementById("reader-overlay");
    if (reader && !reader.hidden)
        return true;
    const a = document.activeElement;
    return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
}
async function setupOfflineAndPersistence() {
    if ("serviceWorker" in navigator && location.protocol.indexOf("http") === 0) {
        // A release reaches an open app in two steps. This load's HTML is fresh (the
        // worker fetches pages network-first), but its scripts came from the previous
        // version's cache, and the new worker only takes over a moment later
        // (skipWaiting + claim). Without a reload the release runs on the SECOND
        // open, and anything the first open does, it does with the old code. So
        // reload once when the new worker takes over. If something is mid-edit,
        // offer the reload instead of yanking the page away.
        const hadController = !!navigator.serviceWorker.controller; // false on first install: nothing to replace
        let reloading = false;
        navigator.serviceWorker.addEventListener("controllerchange", () => {
            if (!hadController || reloading)
                return;
            if (appIsBusy()) {
                toastAction("✨", "Update ready", "Reload to finish updating the app.", "Reload", () => location.reload());
                return;
            }
            reloading = true;
            location.reload();
        });
        try {
            await navigator.serviceWorker.register("sw.js");
        }
        catch (e) { /* ignore */ }
    }
    if (navigator.storage && navigator.storage.persist) {
        try {
            storagePersisted = await navigator.storage.persisted();
            if (!storagePersisted)
                storagePersisted = await navigator.storage.persist();
        }
        catch (e) { /* ignore */ }
    }
    renderStorageStatus();
}
// ---------------------------------------------------------------------------
// Derived values
// ---------------------------------------------------------------------------
function pagesRead(book) { return book.logs.reduce((s, l) => s + (Number(l.pages) || 0), 0); }
// Cumulative pages read *before* a given session — i.e. the page you were on
// when that session began. For a brand-new log (log == null) that's everything
// read so far. For an edit, it's the sum of every earlier session by date.
function pagesBefore(book, log) {
    if (!log)
        return pagesRead(book);
    const sorted = [...book.logs].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    let sum = 0;
    for (const l of sorted) {
        if (l.id === log.id)
            break;
        sum += Number(l.pages) || 0;
    }
    return sum;
}
// NB: the cached list getters below hand back a shared array — read it, filter
// it, or sort a copy, but never sort or splice the returned value in place.
function totalPagesRead() { return derived("totalPagesRead", () => state.books.reduce((s, b) => s + pagesRead(b), 0)); }
function booksFinished() { return derived("booksFinished", () => state.books.filter((b) => b.status === "finished")); }
function libraryBooks() { return derived("libraryBooks", () => state.books.filter((b) => b.status === "finished" || b.status === "dnf")); }
function booksFinishedInYear(year) {
    return booksFinished().filter((b) => b.finishedAt && new Date(b.finishedAt).getFullYear() === year).length;
}
function pagesReadInYear(year) {
    let s = 0;
    state.books.forEach((b) => b.logs.forEach((l) => { const d = new Date(l.date); if (!isNaN(d.getTime()) && d.getFullYear() === year)
        s += Number(l.pages) || 0; }));
    return s;
}
function pagesOnDay(t) {
    let s = 0;
    state.books.forEach((b) => b.logs.forEach((l) => { const d = new Date(l.date); if (!isNaN(d.getTime()) && startOfDay(d) === t)
        s += Number(l.pages) || 0; }));
    return s;
}
function perDayMap() {
    return derived("perDayMap", () => {
        const m = {};
        state.books.forEach((b) => b.logs.forEach((l) => { const d = new Date(l.date); if (!isNaN(d.getTime())) {
            const k = startOfDay(d);
            m[k] = (m[k] || 0) + (Number(l.pages) || 0);
        } }));
        return m;
    });
}
function readingDaySet() {
    return derived("readingDaySet", () => {
        const days = new Set();
        state.books.forEach((b) => b.logs.forEach((l) => { const d = new Date(l.date); if (!isNaN(d.getTime()))
            days.add(startOfDay(d)); }));
        return days;
    });
}
// Split out from readingStreak so the day maths can be tested without a state.
function streakFromDays(days) {
    if (days.size === 0)
        return { current: 0, longest: 0 };
    const sorted = Array.from(days).sort((a, b) => a - b);
    let longest = 1, run = 1;
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] === shiftDay(sorted[i - 1], 1)) {
            run++;
            longest = Math.max(longest, run);
        }
        else
            run = 1;
    }
    const today = startOfDay(new Date());
    const yesterday = shiftDay(today, -1);
    let current = 0;
    if (days.has(today) || days.has(yesterday)) {
        let cursor = days.has(today) ? today : yesterday;
        while (days.has(cursor)) {
            current++;
            cursor = shiftDay(cursor, -1);
        }
    }
    return { current, longest };
}
function readingStreak() { return derived("readingStreak", () => streakFromDays(readingDaySet())); }
// Estimated finish date for a book being read, based on recent pace.
function estimateFinish(book) {
    if (book.status !== "reading" || !book.totalPages)
        return null;
    const read = pagesRead(book);
    const remaining = book.totalPages - read;
    if (remaining <= 0)
        return null;
    const days = Array.from(new Set(book.logs.map((l) => startOfDay(new Date(l.date))))).filter((n) => !isNaN(n)).sort((a, b) => a - b);
    if (days.length < 2)
        return null;
    const spanDays = Math.max(1, dayspan(days[0], days[days.length - 1]) + 1);
    const pace = read / spanDays;
    if (pace <= 0)
        return null;
    const daysLeft = Math.ceil(remaining / pace);
    if (daysLeft > 3650)
        return null;
    const d = new Date();
    d.setDate(d.getDate() + daysLeft);
    return { date: d, daysLeft };
}
function badgeFacts() { return derived("badgeFacts", () => badgeFactsFrom(state.books, state.shelfObjects || [])); }
// Pure over its arguments rather than reading `state`, so the whole tally is
// exercisable from tests.html — these are the numbers the iOS core has to agree
// with, and the only way to check that is to be able to run them on a fixture.
function badgeFactsFrom(books, shelfObjects) {
    const f = {
        pagesRead: 0, finished: 0, days: new Set(), authors: new Set(), genres: new Set(),
        decades: new Set(), formats: new Set(), initials: new Set(), longestSeries: 0,
        oldestPublished: null, biggestBook: 0, quotes: 0, journal: 0, vocab: 0, characters: 0,
        reviews: 0, rated: 0, oneStar: false, abandoned: false, collections: new Set(),
        shelfObjects: shelfObjects.length, notedSessions: 0, sessions: 0,
        minutes: 0, moods: new Set(), bestSitting: 0, bestDay: 0, earlyBird: false,
        midnight: false, fullWeekend: false, reReads: 0, sameDayFinish: false,
    };
    const seriesCounts = {};
    const perDay = {};
    books.forEach((b) => {
        f.quotes += (b.quotes || []).length;
        f.journal += (b.journal || []).length;
        f.vocab += (b.vocab || []).length;
        f.characters += (b.characters || []).length;
        (b.collections || []).forEach((c) => { if (c)
            f.collections.add(c.toLowerCase()); });
        if (b.rating)
            f.rated++;
        if (Number(b.rating) === 1)
            f.oneStar = true;
        f.reReads = Math.max(f.reReads, Number(b.readCount) || 0);
        // A book put down on purpose, with a reason: deliberate, not a failure.
        if (b.status === "dnf" && b.dnfReason && b.dnfReason.trim())
            f.abandoned = true;
        b.logs.forEach((l) => {
            const pages = Number(l.pages) || 0;
            f.sessions++;
            f.pagesRead += pages;
            f.minutes += Number(l.minutes) || 0;
            f.bestSitting = Math.max(f.bestSitting, pages);
            if (l.note && l.note.trim())
                f.notedSessions++;
            if (l.mood && l.mood.trim())
                f.moods.add(l.mood.trim().toLowerCase());
            const d = new Date(l.date);
            if (isNaN(d.getTime()))
                return;
            const day = startOfDay(d);
            f.days.add(day);
            perDay[day] = (perDay[day] || 0) + pages;
            // Local hour, like the day buckets: a sitting at half past midnight in
            // Lisbon isn't a dawn one because UTC says so.
            const hour = d.getHours();
            if (hour < 7)
                f.earlyBird = true;
            if (hour >= 23)
                f.midnight = true;
        });
        if (b.status !== "finished")
            return;
        f.finished++;
        if (b.review && b.review.trim())
            f.reviews++;
        f.formats.add(b.format);
        f.biggestBook = Math.max(f.biggestBook, Number(b.totalPages) || 0);
        const author = (b.author || "").trim();
        if (author) {
            f.authors.add(author.toLowerCase());
            const first = author[0].toUpperCase();
            if (/\p{L}/u.test(first))
                f.initials.add(first);
        }
        (b.tags || []).forEach((t) => { if (t)
            f.genres.add(t.toLowerCase()); });
        if (b.publishedYear) {
            f.decades.add(Math.floor(b.publishedYear / 10));
            f.oldestPublished = f.oldestPublished === null ? b.publishedYear : Math.min(f.oldestPublished, b.publishedYear);
        }
        const series = (b.seriesName || "").trim().toLowerCase();
        if (series) {
            seriesCounts[series] = (seriesCounts[series] || 0) + 1;
            f.longestSeries = Math.max(f.longestSeries, seriesCounts[series]);
        }
        if (b.startedAt && b.finishedAt && startOfDay(new Date(b.startedAt)) === startOfDay(new Date(b.finishedAt))) {
            f.sameDayFinish = true;
        }
    });
    f.bestDay = Object.values(perDay).reduce((m, v) => Math.max(m, v), 0);
    // Both halves of one weekend. Saturday is day 6, and the Sunday that follows
    // it is the next day — not any Sunday in the set.
    f.fullWeekend = Array.from(f.days).some((day) => new Date(day).getDay() === 6 && f.days.has(shiftDay(day, 1)));
    return f;
}
function computeBadges() { return derived("computeBadges", computeBadgesUncached); }
function computeBadgesUncached() {
    const f = badgeFacts();
    const goal = state.settings.goal;
    const streak = streakFromDays(f.days);
    const list = [];
    const add = (id, group, emoji, title, desc, value, target) => list.push({ id, group, emoji, title, desc, value, target, unlocked: value >= target });
    // A badge that either has happened or hasn't — no half-way to show.
    const flag = (id, group, emoji, title, desc, done) => add(id, group, emoji, title, desc, done ? 1 : 0, 1);
    PAGE_MILESTONES.forEach((m) => add("pages-" + m.n, "pages", m.emoji, m.title, m.desc, f.pagesRead, m.n));
    BOOK_MILESTONES.forEach((m) => add("books-" + m.n, "books", m.emoji, m.title, m.desc, f.finished, m.n));
    // Streak badges measure the *longest* run, not the current one — losing a
    // streak shouldn't take a badge away that was genuinely earned.
    STREAK_MILESTONES.forEach((m) => add("streak-" + m.n, "streaks", m.emoji, m.title, m.n + "-day reading streak", streak.longest, m.n));
    // Variety — what she reads, not how much.
    add("genres-10", "variety", "🎭", "Genre Hopper", "Finished books in 10 genres", f.genres.size, 10);
    add("genres-20", "variety", "🧬", "Omnivore", "Finished books in 20 genres", f.genres.size, 20);
    add("authors-10", "variety", "👥", "Ten Voices", "Finished 10 different authors", f.authors.size, 10);
    add("authors-50", "variety", "🏟️", "Fifty Voices", "Finished 50 different authors", f.authors.size, 50);
    add("initials-10", "variety", "🔤", "A to Z", "Authors starting with 10 different letters", f.initials.size, 10);
    add("formats-all", "variety", "🎛️", "Every Format", "Finished a paper book, an ebook and an audiobook", f.formats.size, 3);
    add("decades-5", "variety", "⏳", "Five Decades", "Finished books from 5 decades", f.decades.size, 5);
    add("decades-10", "variety", "🏺", "A Century Apart", "Finished books from 10 decades", f.decades.size, 10);
    flag("pre1900", "variety", "🪔", "Classicist", "Finished something written before 1900", (f.oldestPublished ?? 9999) < 1900);
    add("series-3", "variety", "🔗", "Series Devotee", "Finished 3 books in one series", f.longestSeries, 3);
    add("series-7", "variety", "🧶", "Saga Reader", "Finished 7 books in one series", f.longestSeries, 7);
    flag("everest", "variety", "🏔️", "Everest", "Finished an 800-page book", f.biggestBook >= 800);
    // Notes and quotes — the shelf as a scrapbook.
    add("quotes-1", "curation", "💬", "First Quote", "Saved a quote", f.quotes, 1);
    add("quotes-25", "curation", "🪞", "Commonplace Book", "Saved 25 quotes", f.quotes, 25);
    add("journal-1", "curation", "🗒️", "First Note", "Wrote a journal entry", f.journal, 1);
    add("journal-50", "curation", "📔", "Journal Keeper", "Wrote 50 journal entries", f.journal, 50);
    add("vocab-10", "curation", "🧠", "Word Hoard", "Noted 10 new words", f.vocab, 10);
    add("characters-5", "curation", "🕵️", "Cast List", "Noted 5 characters", f.characters, 5);
    add("reviews-25", "curation", "📰", "Regular Reviewer", "Reviewed 25 books", f.reviews, 25);
    add("rated-25", "curation", "🌠", "Star Giver", "Rated 25 books", f.rated, 25);
    flag("onestar", "curation", "🗯️", "Honest Critic", "Gave a one-star rating", f.oneStar);
    flag("dnf-said-why", "curation", "🚪", "Life's Too Short", "Put a book down and said why", f.abandoned);
    add("collections-3", "curation", "🗂️", "Curator", "Sorted books into 3 collections", f.collections.size, 3);
    add("shelf-objects-5", "curation", "🪴", "Interior Decorator", "Put 5 things on your shelf", f.shelfObjects, 5);
    add("noted-20", "curation", "🖊️", "Margin Notes", "Left a note on 20 sittings", f.notedSessions, 20);
    // Habits — when and how she reads.
    flag("early-bird", "habits", "🌅", "Early Bird", "Read before 7am", f.earlyBird);
    flag("midnight", "habits", "🌜", "Midnight Reader", "Read after 11pm", f.midnight);
    flag("weekend", "habits", "🛋️", "Whole Weekend", "Read both days of one weekend", f.fullWeekend);
    flag("day-200", "habits", "🏃", "Marathon Day", "200 pages in one day", f.bestDay >= 200);
    flag("day-500", "habits", "🌪️", "Whirlwind", "500 pages in one day", f.bestDay >= 500);
    flag("sitting-150", "habits", "🪑", "One Sitting", "150 pages in a single sitting", f.bestSitting >= 150);
    add("minutes-600", "habits", "🎧", "Ten Hours In", "10 hours of timed reading", Math.floor(f.minutes), 600);
    add("minutes-3000", "habits", "🎙️", "Fifty Hours In", "50 hours of timed reading", Math.floor(f.minutes), 3000);
    add("sessions-100", "habits", "⏱️", "A Hundred Sittings", "Logged 100 reading sessions", f.sessions, 100);
    add("sessions-500", "habits", "🧾", "Five Hundred Sittings", "Logged 500 reading sessions", f.sessions, 500);
    add("days-100", "habits", "🌤️", "Hundred Days Read", "Read on 100 different days", f.days.size, 100);
    add("days-365", "habits", "🌞", "A Year of Days", "Read on 365 different days", f.days.size, 365);
    add("reread-2", "habits", "🔁", "Second Time Around", "Read a book twice", f.reReads, 2);
    add("reread-3", "habits", "♾️", "Old Friend", "Read a book three times", f.reReads, 3);
    add("moods-5", "habits", "🎨", "Many Moods", "Logged 5 different moods", f.moods.size, 5);
    flag("one-day-read", "habits", "🎬", "One-Day Read", "Started and finished a book in a day", f.sameDayFinish);
    // Milestones. A goal target of zero is "no goal", not "a goal of nothing" —
    // Infinity keeps it locked rather than unlocking on day one for everybody.
    add("goal-" + goal.year, "special", "🎯", "Goal Crusher", "Hit your " + goal.year + " reading goal", booksFinishedInYear(goal.year), goal.target > 0 ? goal.target : Infinity);
    flag("first-rating", "special", "🌟", "Critic", "Rated your first book", f.rated > 0);
    return list;
}
// The locked badges closest to being earned. Someone sitting on "58 of 71"
// learns nothing from the count — what they want is which ones are in reach.
// Ties break towards the smaller target, then by id, so the list is stable.
function nearestBadges(limit = 3) {
    return computeBadges()
        .filter((b) => !b.unlocked && isFinite(b.target))
        .map((b) => ({ ...b, pct: b.target > 0 ? Math.min(1, b.value / b.target) : 0 }))
        .sort((a, b) => b.pct - a.pct || a.target - b.target || a.id.localeCompare(b.id))
        .slice(0, limit);
}
function checkNewBadges() {
    const badges = computeBadges();
    if (knownBadges.size === 0) {
        badges.forEach((b) => { if (b.unlocked)
            knownBadges.add(b.id); });
        return;
    }
    badges.forEach((b) => {
        if (b.unlocked && !knownBadges.has(b.id)) {
            knownBadges.add(b.id);
            toast(b.emoji, "Achievement unlocked!", b.title + " — " + b.desc, true);
            if (b.id.indexOf("goal-") === 0)
                confetti();
        }
    });
}
// Reading challenges (computed, like badges).
function computeChallenges() {
    const year = state.settings.goal.year || new Date().getFullYear();
    const finishedYr = booksFinished().filter((b) => b.finishedAt && new Date(b.finishedAt).getFullYear() === year);
    const genresYr = new Set();
    finishedYr.forEach((b) => (b.tags || []).forEach((t) => genresYr.add(t.toLowerCase())));
    const chunky = state.books.some((b) => b.status === "finished" && b.totalPages >= 500);
    const decades = new Set();
    state.books.filter((b) => b.status === "finished" && b.publishedYear).forEach((b) => decades.add(Math.floor(b.publishedYear / 10)));
    const reviews = state.books.filter((b) => b.status === "finished" && b.review && b.review.trim()).length;
    const monthsRead = new Set();
    finishedYr.forEach((b) => monthsRead.add(new Date(b.finishedAt).getMonth()));
    const fiveStar = state.books.some((b) => b.status === "finished" && b.rating === 5);
    const speed = state.books.some((b) => b.status === "finished" && b.startedAt && b.finishedAt && (() => { const d = (new Date(b.finishedAt).getTime() - new Date(b.startedAt).getTime()) / DAY; return d >= 0 && d <= 7; })());
    const monthTarget = new Date().getFullYear() === year ? new Date().getMonth() + 1 : 12;
    const list = [
        { id: "genres5", emoji: "🌈", title: "Well-Rounded", desc: "Read 5 genres in " + year, value: genresYr.size, target: 5 },
        { id: "chunky", emoji: "🧱", title: "Chunky Read", desc: "Finish a 500+ page book", value: chunky ? 1 : 0, target: 1 },
        { id: "decades3", emoji: "🕰️", title: "Time Traveler", desc: "Books from 3 decades", value: decades.size, target: 3 },
        { id: "reviews5", emoji: "✍️", title: "The Reviewer", desc: "Write 5 reviews", value: reviews, target: 5 },
        { id: "months", emoji: "📆", title: "Every Month", desc: "A book each month of " + year, value: monthsRead.size, target: monthTarget },
        { id: "fivestar", emoji: "💯", title: "Instant Classic", desc: "Give a 5-star rating", value: fiveStar ? 1 : 0, target: 1 },
        { id: "speed", emoji: "⚡", title: "Speed Reader", desc: "Finish a book in ≤7 days", value: speed ? 1 : 0, target: 1 },
    ];
    return list.map((c) => ({ ...c, unlocked: c.value >= c.target }));
}
// ---------------------------------------------------------------------------
// Confetti 🎉
// ---------------------------------------------------------------------------
function confetti() {
    if (typeof window.matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)
        return;
    const colors = ["#9c5b3a", "#c98a4b", "#4f7d56", "#c0392b", "#e0a960", "#6a8caf"];
    for (let i = 0; i < 90; i++) {
        const p = document.createElement("div");
        p.className = "confetti-bit";
        const size = 6 + Math.random() * 8;
        p.style.left = (Math.random() * 100) + "vw";
        p.style.background = colors[i % colors.length];
        p.style.width = size + "px";
        p.style.height = (size * 0.5) + "px";
        p.style.animationDelay = (Math.random() * 0.3) + "s";
        p.style.animationDuration = (2.4 + Math.random() * 1.6) + "s";
        document.body.appendChild(p);
        setTimeout(() => p.remove(), 4200);
    }
}
// ---------------------------------------------------------------------------
// Open Library
// ---------------------------------------------------------------------------
function coverFromId(id, size) { return `https://covers.openlibrary.org/b/id/${id}-${size || "L"}.jpg`; }
// default=false makes unknown ISBNs 404 (so swapBrokenImage shows the title tile)
// instead of silently serving a blank 1×1 GIF.
function coverFromIsbn(isbn, size) { return `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(isbn)}-${size || "L"}.jpg?default=false`; }
// Does an Open Library doc's author agree with what the user typed? Used to
// stop a same-title book by a DIFFERENT author winning the lookup. Matches on
// whole-string containment or a shared surname (last name token, ≥3 chars).
function normName(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function lastNameTok(s) { const p = normName(s).split(" ").filter(Boolean); return p.length ? p[p.length - 1] : ""; }
function authorMatches(query, names) {
    const q = normName(query);
    if (!q)
        return true; // no author given → nothing to disagree with
    const qTok = new Set(q.split(" ").filter((w) => w.length >= 3));
    const qLast = lastNameTok(query);
    return (names || []).some((n) => {
        const a = normName(n);
        if (!a)
            return false;
        if (a === q || a.includes(q) || q.includes(a))
            return true;
        // Surname agreement, handling "First Last" vs "Last, First" ordering.
        const aTok = a.split(" ").filter((w) => w.length >= 3);
        if (qLast.length >= 3 && aTok.indexOf(qLast) >= 0)
            return true;
        const aLast = lastNameTok(n);
        return aLast.length >= 3 && qTok.has(aLast);
    });
}
window.__authorMatches = authorMatches; // test hook (no network needed)
async function searchOpenLibrary(title, author, isbn) {
    const params = new URLSearchParams();
    if (isbn)
        params.set("isbn", isbn.replace(/[^0-9Xx]/g, ""));
    if (title)
        params.set("title", title);
    if (author)
        params.set("author", author);
    params.set("limit", "10");
    params.set("fields", "key,title,author_name,cover_i,number_of_pages_median,first_publish_year,isbn,subject");
    const res = await fetch("https://openlibrary.org/search.json?" + params.toString());
    if (!res.ok)
        throw new Error("Search failed");
    const data = await res.json();
    let docs = (data.docs || []).filter((d) => d.cover_i || (d.isbn && d.isbn.length));
    // Float author matches to the top so downstream callers pick the right one.
    if (author)
        docs = docs.slice().sort((a, b) => (authorMatches(author, b.author_name) ? 1 : 0) - (authorMatches(author, a.author_name) ? 1 : 0));
    return docs;
}
// Cover backfill — Goodreads exports often lack ISBNs, and Open Library's
// ISBN endpoint doesn't know every edition, so imported libraries end up
// with a chunk of coverless books. Quietly re-find those in the background:
// OL title/author search first (best coverage), then the ISBN image
// (validated), then Google Books (unauthenticated → rate-limited → last).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A hung request fires neither onload nor onerror for as long as the browser
// feels like waiting, and backfillCovers awaits this once per book in sequence —
// so one stalled cover stalled the entire backfill. Give up after 5s.
function imgOk(url) {
    return new Promise((resolve) => {
        const im = new Image();
        let settled = false;
        const done = (v) => { if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(v);
        } };
        const timer = setTimeout(() => { im.src = ""; done(false); }, 5000);
        im.onload = () => done(im.naturalWidth > 10); // OL's "missing" image is 1×1
        im.onerror = () => done(false);
        im.src = url;
    });
}
// Goodreads titles carry "(Series, #1)" / "[Series]" suffixes and long
// ": subtitle" tails that break OL search — search progressively barer forms.
function bareTitle(b) { return bareTitleOf(b.title); }
function coreTitle(b) { const t = bareTitle(b), i = t.indexOf(":"); return i > 0 ? t.slice(0, i).trim() : ""; }
async function findCoverFor(book) {
    for (const t of new Set([bareTitle(book), coreTitle(book)].filter(Boolean))) {
        try {
            const docs = await searchOpenLibrary(t, book.author, "");
            const hit = docs.find((d) => d.cover_i);
            if (hit)
                return coverFromId(hit.cover_i);
        }
        catch (e) { /* offline or OL hiccup — try the next form/source */ }
    }
    if (book.isbn && (await imgOk(coverFromIsbn(book.isbn))))
        return coverFromIsbn(book.isbn);
    // Fuzzy OL search: translated books are indexed under their original-
    // language title (e.g. "Emerald Green" lives as "Smaragdgrün"), which
    // strict title= search misses. Guard with an author match so a fuzzy hit
    // can't attach a random wrong cover.
    try {
        const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const params = new URLSearchParams({ q: (coreTitle(book) || bareTitle(book)) + " " + (book.author || ""), limit: "5", fields: "cover_i,author_name" });
        const res = await fetch("https://openlibrary.org/search.json?" + params.toString());
        if (res.ok) {
            const data = await res.json();
            const a = norm(book.author);
            const hit = (data.docs || []).find((d) => d.cover_i && (!a || (d.author_name || []).some((x) => norm(x).includes(a) || a.includes(norm(x)))));
            if (hit)
                return coverFromId(hit.cover_i);
        }
    }
    catch (e) { /* fall through */ }
    try {
        const q = book.isbn ? "isbn:" + book.isbn.replace(/[^0-9Xx]/g, "")
            : "intitle:" + bareTitle(book) + (book.author ? " inauthor:" + book.author : "");
        const res = await fetch("https://www.googleapis.com/books/v1/volumes?q=" + encodeURIComponent(q) + "&maxResults=3&fields=items(volumeInfo(imageLinks))");
        if (res.ok) {
            const data = await res.json();
            const link = (data.items || []).map((it) => (it.volumeInfo || {}).imageLinks || {}).map((l) => l.thumbnail || l.smallThumbnail).find(Boolean);
            if (link)
                return link.replace(/^http:/, "https:").replace("&edge=curl", "");
        }
    }
    catch (e) { /* rate-limited or offline */ }
    return "";
}
let coverBackfillBusy = false, coverBackfillRan = false;
async function backfillCovers(force) {
    if (coverBackfillBusy || (coverBackfillRan && !force) || navigator.onLine === false)
        return;
    coverBackfillBusy = true;
    coverBackfillRan = true;
    try {
        const WEEK = 7 * 24 * 3600 * 1000;
        const isbnCover = /covers\.openlibrary\.org\/b\/isbn\//;
        const todo = [];
        for (const b of state.books) {
            if (!force && b.coverTriedAt && Date.now() - new Date(b.coverTriedAt).getTime() < WEEK)
                continue;
            if (!b.coverUrl)
                todo.push(b);
            else if (isbnCover.test(b.coverUrl) && !(await imgOk(b.coverUrl)))
                todo.push(b);
        }
        let found = 0;
        for (const b of todo) {
            if (!state.books.includes(b))
                continue; // a sync pull may have replaced the list
            const url = await findCoverFor(b);
            if (url) {
                b.coverUrl = url;
                found++;
            }
            else {
                // A confirmed-blank ISBN cover would keep rendering as an empty
                // image; drop it so the title tile shows instead.
                if (isbnCover.test(b.coverUrl || ""))
                    b.coverUrl = "";
                b.coverTriedAt = new Date().toISOString();
            }
            await sleep(350);
        }
        if (todo.length)
            commit({ background: true });
        if (found)
            toast("🖼", "Covers found", found + " missing cover" + (found === 1 ? "" : "s") + " filled in");
    }
    finally {
        coverBackfillBusy = false;
    }
}
// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
// One renderer per view. Each writes only into its own `#view-*` section, so a
// hidden view can safely be left untouched until it's shown again.
const VIEW_RENDERERS = {
    reading: () => renderReading(),
    want: () => renderWant(),
    library: () => renderLibrary(),
    owned: () => renderOwned(),
    journey: () => renderJourney(),
    goals: () => renderGoal(),
    stats: () => { renderStatsView(); renderInsights(); },
    achievements: () => renderAchievements(),
};
// Views whose DOM no longer matches the data because they were hidden when it
// changed. switchView rebuilds one the moment it becomes visible.
const staleViews = new Set(Object.keys(VIEW_RENDERERS));
function renderActiveView() {
    const fn = VIEW_RENDERERS[activeView];
    if (!fn)
        return; // "book" and "community" render through their own paths
    staleViews.delete(activeView);
    fn();
}
function render() {
    const perfT0 = PERF ? performance.now() : 0;
    renderStats(); // header strip — on screen for every view
    renderStorageStatus();
    // Only the view you're looking at is rebuilt; the other eight are marked
    // stale and rebuilt when you navigate to them. Rebuilding all nine on every
    // commit was pure waste — and the eReader commits once a minute while you read.
    Object.keys(VIEW_RENDERERS).forEach((v) => staleViews.add(v));
    renderActiveView();
    const sm = $("#settings-modal");
    if (sm && !sm.hidden)
        renderSettings(); // keep Settings live if it's open
    refreshDetail(); // keep the open book page in sync with data changes
    if (PERF)
        console.log("[perf] render " + Math.round(performance.now() - perfT0) + "ms · " + activeView + " · " + state.books.length + " books");
}
function renderStats() {
    const streak = readingStreak();
    $("#stats-strip").innerHTML = `
      <div class="stat"><div class="num">${num(booksFinished().length)}</div><div class="lbl">Books read</div></div>
      <div class="stat"><div class="num">${num(totalPagesRead())}</div><div class="lbl">Pages read</div></div>
      <div class="stat"><div class="num">${num(state.books.filter((b) => b.status === "reading").length)}</div><div class="lbl">Reading now</div></div>
      <div class="stat"><div class="num">${num(streak.current)}</div><div class="lbl">Day streak 🔥</div></div>
      <div class="stat"><div class="num">${num(state.books.filter((b) => b.owned).length)}</div><div class="lbl">Books owned 🏠</div></div>
      <div class="stat"><div class="num">${num(computeBadges().filter((b) => b.unlocked).length)}</div><div class="lbl">Badges earned</div></div>`;
}
// --- Insights: reading rhythm (#9), taste profile (#6), gentle coach (#3) ---
function sessionInsights() {
    const logs = [];
    state.books.forEach((b) => (b.logs || []).forEach((l) => { if (l.date)
        logs.push({ date: l.date, pages: l.pages || 0, minutes: l.minutes || 0, format: b.format }); }));
    if (!logs.length)
        return null;
    const buckets = { Morning: 0, Afternoon: 0, Evening: 0, Night: 0 };
    const bucketOf = (h) => (h < 5 ? "Night" : h < 12 ? "Morning" : h < 17 ? "Afternoon" : h < 22 ? "Evening" : "Night");
    const dow = [0, 0, 0, 0, 0, 0, 0];
    let totalMin = 0, sessWithMin = 0, audioPages = 0, totalPages = 0;
    logs.forEach((l) => {
        const d = new Date(l.date);
        const weight = l.pages || 1;
        if (!isNaN(d.getTime())) {
            buckets[bucketOf(d.getHours())] += weight;
            dow[d.getDay()] += weight;
        }
        if (l.minutes > 0) {
            totalMin += l.minutes;
            sessWithMin++;
        }
        totalPages += l.pages || 0;
        if (l.format === "audio")
            audioPages += l.pages || 0;
    });
    const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const bucketSum = Object.keys(buckets).reduce((a, k) => a + buckets[k], 0);
    const dowSum = dow.reduce((a, b) => a + b, 0);
    return {
        bestTime: bucketSum ? Object.keys(buckets).sort((a, b) => buckets[b] - buckets[a])[0] : "",
        bestDay: dowSum ? DOW[dow.indexOf(Math.max.apply(null, dow))] : "",
        avgMin: sessWithMin ? Math.round(totalMin / sessWithMin) : 0,
        audioPct: totalPages ? Math.round((audioPages / totalPages) * 100) : 0,
        totalMin: totalMin,
    };
}
function tasteProfile() {
    const finished = state.books.filter((b) => b.status === "finished");
    if (finished.length < 2)
        return null;
    const genre = {};
    finished.forEach((b) => (b.tags || []).forEach((t) => { genre[t] = (genre[t] || 0) + 1; }));
    const topGenres = Object.keys(genre).sort((a, b) => genre[b] - genre[a]).slice(0, 3);
    const byAuthor = {};
    finished.forEach((b) => { if (b.rating && b.author)
        (byAuthor[b.author] = byAuthor[b.author] || []).push(b.rating); });
    let bestAuthor = null, bestAvg = 0;
    Object.keys(byAuthor).forEach((a) => { if (byAuthor[a].length >= 2) {
        const avg = byAuthor[a].reduce((s, r) => s + r, 0) / byAuthor[a].length;
        if (avg > bestAvg) {
            bestAvg = avg;
            bestAuthor = a;
        }
    } });
    const withPages = finished.filter((b) => b.totalPages);
    const longest = withPages.slice().sort((a, b) => b.totalPages - a.totalPages)[0];
    const avgLen = withPages.length ? Math.round(withPages.reduce((s, b) => s + b.totalPages, 0) / withPages.length) : 0;
    return { topGenres, bestAuthor, bestAvg, longest, avgLen };
}
function coachNudges() {
    const nudges = [];
    const unreadOwned = state.books.filter((b) => b.owned && b.status !== "finished" && b.status !== "dnf" && pagesRead(b) === 0);
    if (unreadOwned.length >= 3)
        nudges.push(`You already own <strong>${unreadOwned.length}</strong> unread books — a ready-made shelf, no shopping needed. 📚`);
    const tbr = state.books.filter((b) => b.status === "want").slice().sort((a, b) => new Date(a.addedAt || 0).getTime() - new Date(b.addedAt || 0).getTime())[0];
    if (tbr) {
        const days = Math.floor((Date.now() - new Date(tbr.addedAt).getTime()) / DAY);
        if (days >= 120)
            nudges.push(`“${esc(tbr.title)}” has waited <strong>${days} days</strong> on your list. Read it soon, or let it go — both are fine. 🕊️`);
    }
    const dnf = state.books.filter((b) => b.status === "dnf");
    if (dnf.length >= 2)
        nudges.push(`You set aside <strong>${dnf.length}</strong> books this year — that's time saved for books you'll love, not something to feel bad about. ✨`);
    return nudges;
}
function insightCard(emoji, title, lines) {
    const items = lines.filter(Boolean).map((l) => `<p>${l}</p>`).join("");
    if (!items)
        return "";
    return `<div class="insight-card"><div class="insight-emoji">${emoji}</div><div><h4>${esc(title)}</h4>${items}</div></div>`;
}
// ---- Shelf intelligence: what's sitting on the shelf, and what's missing --
function unreadOwnedBooks() {
    return state.books.filter((b) => b.owned && b.status !== "finished" && b.status !== "dnf" && pagesRead(b) === 0);
}
function shelfInsightLines() {
    const lines = [];
    const unread = unreadOwnedBooks();
    if (unread.length) {
        const oldest = unread.slice().sort((a, b) => new Date(a.addedAt || 0).getTime() - new Date(b.addedAt || 0).getTime())[0];
        const months = Math.floor((Date.now() - new Date(oldest.addedAt || Date.now()).getTime()) / (30.44 * DAY));
        lines.push(`<strong>${unread.length}</strong> owned book${unread.length === 1 ? "" : "s"} still unread${months >= 3 ? ` — <strong>${esc(oldest.title)}</strong> has waited longest (${months} months)` : ""}`);
    }
    // Series started but not finished — with the concrete next step.
    const bySeries = {};
    state.books.forEach((b) => { if (b.seriesName) {
        const k = b.seriesName.toLowerCase();
        (bySeries[k] = bySeries[k] || []).push(b);
    } });
    let openSeries = 0, ex = null;
    Object.values(bySeries).forEach((list) => {
        if (!list.some((b) => b.status === "finished"))
            return;
        const next = list.filter((b) => b.status !== "finished" && b.status !== "dnf")
            .sort((a, b) => (a.seriesNumber == null ? 999 : a.seriesNumber) - (b.seriesNumber == null ? 999 : b.seriesNumber))[0];
        if (next) {
            openSeries++;
            if (!ex)
                ex = next;
        }
    });
    if (openSeries)
        lines.push(`<strong>${openSeries}</strong> series waiting to be continued${ex ? ` — next up: <strong>${esc(ex.title)}</strong>` : ""}`);
    const dupes = duplicateGroups();
    if (dupes.length)
        lines.push(`<strong>${dupes.length}</strong> possible duplicate edition${dupes.length === 1 ? "" : "s"} — Shelf Doctor can merge them`);
    // Genre gap: a favourite genre with nothing waiting on the TBR/shelf.
    const finished = state.books.filter((b) => b.status === "finished");
    if (finished.length >= 3) {
        const tally = {};
        finished.forEach((b) => (b.tags || []).forEach((t) => { tally[t] = (tally[t] || 0) + 1; }));
        const waiting = new Set();
        state.books.filter((b) => b.status === "want").concat(unread).forEach((b) => (b.tags || []).forEach((t) => waiting.add(t.toLowerCase())));
        const gap = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 3).find(([t]) => !waiting.has(t.toLowerCase()));
        if (gap)
            lines.push(`You've finished <strong>${gap[1]} ${esc(gap[0])}</strong> books but have none waiting — a gap on your shelf`);
        // Author gap: someone you rate highly with nothing of theirs queued.
        const byAuthor = {};
        finished.forEach((b) => { const k = (b.author || "").trim(); if (k && b.rating) {
            (byAuthor[k] = byAuthor[k] || []).push(Number(b.rating));
        } });
        const tbrAuthors = new Set(state.books.filter((b) => b.status === "want").concat(unread).map((b) => (b.author || "").trim().toLowerCase()));
        const fav = Object.entries(byAuthor)
            .filter(([, rs]) => rs.length >= 2 && rs.reduce((a, r) => a + r, 0) / rs.length >= 4)
            .sort((a, b) => b[1].length - a[1].length)
            .find(([a]) => !tbrAuthors.has(a.toLowerCase()));
        if (fav)
            lines.push(`You rate <strong>${esc(fav[0])}</strong> ${(fav[1].reduce((a, r) => a + r, 0) / fav[1].length).toFixed(1)}★ on average — nothing of theirs is on your list`);
    }
    return lines;
}
// A pick that fits HOW the reader is reading right now (recent session size),
// with the mood of recent sessions as colour.
function moodMatchLine() {
    const cutoff = Date.now() - 21 * DAY;
    const recent = [];
    state.books.forEach((b) => (b.logs || []).forEach((l) => { if (new Date(l.date).getTime() >= cutoff && l.pages > 0)
        recent.push(l); }));
    if (recent.length < 3)
        return "";
    const avg = recent.reduce((a, l) => a + l.pages, 0) / recent.length;
    // Most common mood. The old form ran two filters inside a sort comparator
    // (O(n² log n)) over the array being sorted; a tally is one pass.
    const tally = {};
    recent.forEach((l) => { if (l.mood)
        tally[l.mood] = (tally[l.mood] || 0) + 1; });
    const topMood = Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0] || "";
    const pool = state.books.filter((b) => (b.status === "want" || (b.owned && b.status !== "finished" && b.status !== "dnf" && pagesRead(b) === 0)) && b.totalPages);
    if (!pool.length)
        return "";
    const short = avg < 22;
    const pick = pool.slice().sort((a, b) => short ? a.totalPages - b.totalPages : b.totalPages - a.totalPages)[0];
    return `Lately you read in ${short ? "short bursts" : "long, deep sessions"}${topMood ? ` (mostly feeling ${esc(topMood)})` : ""} — <strong>${esc(pick.title)}</strong> (${num(pick.totalPages)}p) fits that rhythm`;
}
function renderInsights() {
    const el = $("#insights");
    if (!el)
        return;
    const s = sessionInsights(), t = tasteProfile(), nudges = coachNudges();
    const cards = [];
    const shelf = shelfInsightLines();
    const mood = moodMatchLine();
    if (shelf.length)
        cards.push(insightCard("🧭", "Shelf insights", shelf));
    if (mood)
        cards.push(insightCard("🎯", "For right now", [mood]));
    if (s)
        cards.push(insightCard("⏰", "Your reading rhythm", [
            s.bestTime ? `You read most in the <strong>${s.bestTime.toLowerCase()}</strong>` : "",
            s.bestDay ? `Your biggest reading day is <strong>${s.bestDay}</strong>` : "",
            s.avgMin ? `A typical session runs <strong>${s.avgMin} min</strong>` : "",
            s.audioPct ? `<strong>${s.audioPct}%</strong> of your pages come from audiobooks` : "",
        ]));
    if (t)
        cards.push(insightCard("🧬", "Your book DNA", [
            t.topGenres.length ? `You gravitate toward <strong>${t.topGenres.map(esc).join(", ")}</strong>` : "",
            t.bestAuthor ? `Your highest-rated author is <strong>${esc(t.bestAuthor)}</strong> (${t.bestAvg.toFixed(1)}★ avg)` : "",
            t.avgLen ? `You usually finish <strong>~${num(t.avgLen)}-page</strong> books` : "",
            t.longest ? `Your longest finish: <strong>${esc(t.longest.title)}</strong> · ${num(t.longest.totalPages)}p` : "",
        ]));
    if (nudges.length)
        cards.push(`<div class="insight-card coach"><div class="insight-emoji">🌱</div><div><h4>A gentle nudge</h4>${nudges.map((n) => `<p>${n}</p>`).join("")}</div></div>`);
    el.innerHTML = cards.length ? `<h3 class="insights-h">Your reading, understood</h3><div class="insights-grid">${cards.join("")}</div>` : "";
}
function coverHTML(book, cls) {
    if (book.coverUrl) {
        return `<img class="cover ${cls || ""}" src="${esc(book.coverUrl)}" alt="Cover of ${esc(book.title)}" loading="lazy" decoding="async"
              data-fallback="tile" data-title="${esc(book.title)}" />`;
    }
    return `<div class="cover ${cls || ""}">${esc(book.title)}</div>`;
}
// What a broken cover turns into. The CSP (script-src 'self') blocks inline
// onerror attributes, so an <img> that may fail carries data-fallback instead
// and the one capture-phase listener below swaps it — `error` doesn't bubble,
// so delegation has to catch it on the way down.
//   tile — coverHTML's coverless title tile: same classes, title from data-title
//   ph   — the add/edit form preview's "No cover" (replaces the whole box)
//   cand — an Auto-fetch candidate's 📕
//   rec  — a community recommendation's 📖 placeholder, as recCardHTML draws it with no URL
// Text goes in through textContent, so a title is never parsed as markup.
function fallbackEl(tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
}
function swapBrokenImage(img) {
    const kind = img.dataset.fallback;
    if (kind === "tile")
        img.replaceWith(fallbackEl("div", img.className, img.dataset.title || ""));
    else if (kind === "ph")
        img.parentElement?.replaceChildren(fallbackEl("span", "cover-ph", "No cover"));
    else if (kind === "cand")
        img.replaceWith(fallbackEl("span", "cand-noimg", "📕"));
    else if (kind === "rec")
        img.replaceWith(fallbackEl("div", "rec-cover rec-cover-ph", "📖"));
}
document.addEventListener("error", (e) => {
    if (e.target instanceof HTMLImageElement && e.target.dataset.fallback)
        swapBrokenImage(e.target);
}, true);
function starsHTML(rating) {
    const r = Number(rating) || 0;
    let out = "";
    for (let i = 1; i <= 5; i++) {
        if (r >= i)
            out += `<span>★</span>`;
        else if (r >= i - 0.5)
            out += `<span class="half">★</span>`;
        else
            out += `<span class="off">★</span>`;
    }
    return `<span class="stars">${out}</span>`;
}
function fmtRating(r) { return r == null ? "" : (r % 1 === 0 ? String(r) : r.toFixed(1)); }
// Small per-book badges used across cards
function lentBadgeHTML(b) {
    if (!b.lentTo)
        return "";
    const days = b.lentAt ? Math.floor((Date.now() - new Date(b.lentAt).getTime()) / DAY) : 0;
    const long = days >= 45; // gentle nudge once it's been out ~6 weeks
    return `<span class="lent-badge${long ? " overdue" : ""}" title="Lent out${b.lentAt ? " " + fmtDate(b.lentAt) : ""}${long ? " — maybe ask for it back?" : ""}">📤 ${esc(b.lentTo)}${days > 0 ? " · " + days + "d" : ""}</span>`;
}
function loanBadgeHTML(b) {
    if (!b.loanDue)
        return "";
    const due = startOfDay(new Date(b.loanDue + "T12:00:00"));
    if (isNaN(due))
        return "";
    const days = dayspan(startOfDay(new Date()), due);
    const cls = days < 0 ? " overdue" : days <= 5 ? " soon" : "";
    const label = days < 0 ? `overdue by ${Math.abs(days)}d` : days === 0 ? "due back today" : days <= 14 ? `due back in ${days}d` : `due ${fmtDate(new Date(due).toISOString())}`;
    return `<span class="loan-badge${cls}" title="Borrowed copy — due back ${fmtDate(new Date(due).toISOString())}">📅 ${label}</span>`;
}
function tbrAgeHTML(b) {
    const months = Math.floor((Date.now() - new Date(b.addedAt).getTime()) / (DAY * 30.44));
    if (!(months >= 6))
        return "";
    return `<span class="tbr-badge" title="On your list since ${fmtDate(b.addedAt)}">🕰 ${months} months on your list</span>`;
}
function ownFlag(b) { return b.owned ? `<span class="own-flag" title="On your home shelf">🏠</span>` : ""; }
function bookmarkHTML(b) {
    if (!b.bookmark)
        return "";
    return `<p class="bookmark-line" title="Bookmark saved ${fmtDate(b.bookmark.date)}">🔖 ${b.bookmark.page ? "p." + b.bookmark.page : "Where I left off"}${b.bookmark.note ? " — “" + esc(b.bookmark.note) + "”" : ""}</p>`;
}
function renderReading() {
    renderWrappedBanner();
    const all = state.books.filter((b) => b.status === "reading");
    const list = all.filter((b) => bookMatches(b, readingQuery)).sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime());
    const empty = $("#reading-empty");
    empty.hidden = list.length > 0;
    empty.textContent = all.length === 0 ? "You're not reading anything yet. Add a book to start logging your pages." : "No books match your search.";
    $("#reading-list").innerHTML = list.map((b) => {
        const read = pagesRead(b);
        const pct = b.totalPages ? Math.min(100, Math.round((read / b.totalPages) * 100)) : 0;
        const est = estimateFinish(b);
        return `<article class="book-card" data-id="${b.id}">
        ${coverHTML(b)}
        <div class="book-meta">
          <h3 class="book-title">${fmtIcon(b)}${esc(b.title)}${ownFlag(b)}</h3>
          <p class="book-author">${esc(b.author) || "Unknown author"}${seriesLabel(b)} ${lentBadgeHTML(b)}${loanBadgeHTML(b)}</p>
          <div class="progress"><span style="width:${pct}%"></span></div>
          <p class="progress-label">${num(read)}${b.totalPages ? " / " + num(b.totalPages) : ""} ${unitLabel(b)}${b.totalPages ? " · " + pct + "%" : ""}${est ? ` · <span class="eta">≈ done ${fmtDate(est.date.toISOString())}</span>` : ""}</p>
          ${bookmarkHTML(b)}
          ${chipsHTML(b, true)}
          <div class="card-actions">
            <button class="mini" data-action="log" data-id="${b.id}">＋ Log</button>
            <button class="mini" data-action="bookmark" data-id="${b.id}" title="Where did you leave off?">🔖</button>
            <button class="mini" data-action="detail" data-id="${b.id}">📈 Progress</button>
            <button class="mini" data-action="finish" data-id="${b.id}">✓ Finish</button>
            <button class="mini" data-action="dnf" data-id="${b.id}">✕ DNF</button>
            <button class="mini" data-action="edit" data-id="${b.id}">✎ Edit</button>
            <button class="mini danger" data-action="delete" data-id="${b.id}">🗑</button>
          </div>
          ${b.review ? `<details class="review"><summary>My notes</summary><p class="review-text">${esc(b.review)}</p></details>` : ""}
        </div>
      </article>`;
    }).join("");
}
// Comparable author name in any script. normName keeps only a-z and digits,
// which turns "Фёдор Достоевский" or "村上春樹" into an empty key, so their
// books would carry no author signal at all.
function authorKey(name) {
    return String(name || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
// Taste weights: loved = +2 … hated = -2; an unrated finish is a mild +.
function tasteOf(b) { return b.rating ? Number(b.rating) - 3 : 0.5; }
function readerTaste(src) {
    const finished = src.filter((b) => b.status === "finished");
    const dnf = src.filter((b) => b.status === "dnf");
    const genre = {};
    const author = {};
    const genreOf = (t) => { const k = t.toLowerCase(); return genre[k] = genre[k] || { sum: 0, n: 0, label: t }; };
    const authorOf = (name) => {
        const k = authorKey(name);
        return k ? (author[k] = author[k] || { sum: 0, n: 0, dnf: 0, name: name.trim(), best: null }) : null;
    };
    finished.forEach((b) => {
        const w = tasteOf(b);
        (b.tags || []).forEach((t) => { const e = genreOf(t); e.sum += w; e.n++; });
        const e = authorOf(b.author || "");
        if (e) {
            e.sum += w;
            e.n++;
            if (b.rating && (!e.best || Number(b.rating) > Number(e.best.rating)))
                e.best = b;
        }
    });
    dnf.forEach((b) => {
        (b.tags || []).forEach((t) => { const e = genreOf(t); e.sum -= 1; e.n++; });
        const e = authorOf(b.author || "");
        if (e)
            e.dnf++;
    });
    const seriesDone = {};
    finished.forEach((b) => {
        if (!b.seriesName)
            return;
        const k = b.seriesName.toLowerCase();
        seriesDone[k] = Math.max(seriesDone[k] || 0, b.seriesNumber != null ? Number(b.seriesNumber) : 0.5);
    });
    const dnfSeries = new Set(dnf.filter((b) => b.seriesName).map((b) => b.seriesName.toLowerCase()));
    return { finished, dnf, genre, author, seriesDone, dnfSeries };
}
// Average taste for a tag, scaled by how many books it rests on, so one 5★
// book can't make a whole genre a favourite. null = the reader has no history with it.
function genreAffinity(p, tag) {
    const e = p.genre[tag.toLowerCase()];
    return e && e.n ? (e.sum / e.n) * Math.min(1, e.n / 3) : null;
}
// The same for an author, minus a penalty per book of theirs abandoned.
function authorAffinity(p, name) {
    const e = p.author[authorKey(name)];
    return e ? (e.n ? e.sum / e.n : 0) * Math.min(1, e.n / 2) - e.dnf * 1.5 : null;
}
function readNextPicks(books) {
    const src = books || state.books;
    const p = readerTaste(src);
    const want = src.filter((b) => b.status === "want");
    if (want.length < 2 || p.finished.length < 2)
        return [];
    const now = Date.now();
    const picks = want.map((b) => {
        let score = 0;
        const why = [];
        // Genres: confidence-scaled average taste per tag.
        let bestTag = null, bestTagScore = 0;
        (b.tags || []).forEach((t) => {
            const s = genreAffinity(p, t);
            if (s == null)
                return;
            score += s * 2;
            if (s > bestTagScore) {
                bestTag = t;
                bestTagScore = s;
            }
        });
        if (bestTag && bestTagScore >= 0.3)
            why.push(`you rate ${bestTag} highly`);
        // Author: your average with them, minus a penalty per DNF of theirs.
        const s = authorAffinity(p, b.author || "");
        if (s != null) {
            score += s * 3;
            if (s >= 0.5)
                why.push(`more from ${b.author}`);
        }
        // Series: the very next installment is the strongest signal there is.
        if (b.seriesName) {
            const k = b.seriesName.toLowerCase();
            const done = p.seriesDone[k] || 0;
            if (done && b.seriesNumber != null && Number(b.seriesNumber) === Math.floor(done) + 1) {
                score += 4;
                why.push(`next in ${b.seriesName}`);
            }
            else if (done) {
                score += 0.5;
            }
            if (p.dnfSeries.has(k))
                score -= 2;
        }
        if (b.owned) {
            score += 1.5;
            why.push("already on your shelf");
        }
        if (b.expectation) {
            score += Number(b.expectation) - 3;
            if (Number(b.expectation) >= 4)
                why.push("you had high hopes for it");
        }
        const months = (now - new Date(b.addedAt || now).getTime()) / (30.44 * 24 * 3600 * 1000);
        if (months >= 6) {
            score += Math.min(2, months / 12);
            why.push(`${Math.round(months)} months on your list`);
        }
        return { book: b, score: Math.round(score * 100) / 100, why };
    });
    picks.sort((a, b) => b.score - a.score);
    return picks.filter((p) => p.score > 0.5).slice(0, 3);
}
function renderReadNext() {
    const box = $("#read-next");
    if (!box)
        return;
    const picks = readNextPicks();
    if (!picks.length) {
        box.innerHTML = "";
        return;
    }
    box.innerHTML = `<div class="read-next">
      <h3 class="rn-title">✨ Read next? <span class="muted rn-sub">picked from your list, just for you — nothing leaves this device</span></h3>
      <div class="sugg-row">${picks.map(({ book: b, why }) => `
        <article class="sugg-card" data-id="${b.id}">
          <div class="sugg-stage">${coverHTML(b)}</div>
          <div class="sugg-body">
            <button type="button" class="sugg-title sugg-open" data-action="detail" data-id="${b.id}">${esc(b.title)}</button>
            <span class="sugg-author">${esc(b.author) || "Unknown author"}</span>
            ${suggReasonsHTML(why)}
            <button class="sugg-cta" data-action="start" data-id="${b.id}">▶ Start reading</button>
          </div>
        </article>`).join("")}</div>
    </div>`;
}
// The strongest reason leads as a sentence; up to two more follow as a quiet
// line. Picks build their reasons in scoring order, not in order of how
// persuasive they are, so rank them here.
const REASON_ORDER = [/^next in /, /^because you loved |^more from /, /^already on your shelf/, /^you had high hopes/, /^you rate /, /^★/, /months on your list/];
function reasonRank(w) { const i = REASON_ORDER.findIndex((r) => r.test(w)); return i < 0 ? REASON_ORDER.length : i; }
function suggReasonsHTML(why) {
    const ranked = why.slice().sort((a, b) => reasonRank(a) - reasonRank(b));
    if (!ranked.length)
        return "";
    const lead = ranked[0].charAt(0).toUpperCase() + ranked[0].slice(1);
    const rest = ranked.slice(1, 3);
    return `<p class="sugg-why">${esc(lead)}</p>` + (rest.length ? `<p class="sugg-more">${rest.map(esc).join(" · ")}</p>` : "");
}
const DISCOVER_CACHE_KEY = "enkelas-bookshelf-discover";
const DISCOVER_DISMISSED_KEY = "enkelas-bookshelf-discover-dismissed";
const DISCOVER_TTL = 3 * 24 * 3600 * 1000; // a catalogue's "best rated" barely moves
const DISCOVER_RETRY_MS = 10 * 60 * 1000; // after a failed fetch, don't retry on every render
const DISCOVER_FIELDS = "key,title,author_name,cover_i,first_publish_year,number_of_pages_median,isbn,subject,edition_count,ratings_average,ratings_count";
// Which searches the reader's history earns: up to three authors and three
// genres she has rated well. With fewer than two finished books, none.
function discoverQueries(books) {
    const p = readerTaste(books);
    if (p.finished.length < 2)
        return [];
    const authors = Object.keys(p.author)
        .map((k) => ({ name: p.author[k].name, s: authorAffinity(p, p.author[k].name) || 0 }))
        .filter((a) => a.s >= 0.5).sort((a, b) => b.s - a.s).slice(0, 3);
    // "Fiction" is a fine tag but a useless search: it's half the catalogue.
    const genres = Object.keys(p.genre)
        .filter((k) => !/^(fiction|general|literature|novels?|books?|stories)$/.test(k))
        .map((k) => ({ tag: p.genre[k].label, s: genreAffinity(p, k) || 0 }))
        .filter((g) => g.s >= 0.3).sort((a, b) => b.s - a.s).slice(0, 3);
    return authors.map((a) => ({ kind: "author", value: a.name }))
        .concat(genres.map((g) => ({ kind: "subject", value: g.tag.toLowerCase() })));
}
// The reader's language picks which edition's cover comes back, so a result
// fetched for one language mustn't serve another.
function discoverLang() { return String(navigator.language || "en").slice(0, 2).toLowerCase(); }
function discoverQueryKey(q) { return q.kind + ":" + q.value.toLowerCase() + "@" + discoverLang(); }
// One id per catalogue book: the work key, or title+author for the odd row without one.
function discoverKey(doc) { return doc.key || discoverTitleKey(doc); }
// The same book by name: Open Library sometimes lists one book as two works.
function discoverTitleKey(doc) { return "t:" + compareTitle(doc.title) + "|" + authorKey((doc.author_name || [])[0]); }
// Is this catalogue row a book already on the shelf? Same title (ignoring
// series suffixes and subtitles) by an agreeing author, or any shared ISBN.
function shelfHasDoc(books) {
    const byTitle = {};
    const isbns = new Set();
    books.forEach((b) => {
        const t = compareTitle(b.title);
        if (t)
            (byTitle[t] = byTitle[t] || []).push(b.author || "");
        const i = canonicalISBN(b.isbn);
        if (i.length >= 10)
            isbns.add(i);
    });
    return (doc) => {
        const authors = byTitle[compareTitle(doc.title)];
        if (authors && authors.some((a) => !a || !(doc.author_name || []).length || authorMatches(a, doc.author_name)))
            return true;
        return (doc.isbn || []).some((i) => isbns.has(canonicalISBN(i)));
    };
}
// Pure: score a pool of catalogue results against the reader's history. Each
// pool entry carries the search that found it, so a genre search counts as a
// genre match even when the catalogue's own subject list words it differently.
function discoverPicks(books, pool, dismissed, limit) {
    const p = readerTaste(books);
    if (p.finished.length < 2)
        return [];
    const onShelf = shelfHasDoc(books);
    const hidden = new Set(dismissed || []);
    const seen = new Set();
    const scored = [];
    pool.forEach(({ query, docs }) => (docs || []).forEach((doc) => {
        if (!doc || !doc.title)
            return;
        const key = discoverKey(doc);
        // The same book turns up under its author AND its genre; and the catalogue
        // sometimes lists one book as two works, so dedupe on the title too.
        const titleKey = discoverTitleKey(doc);
        if (seen.has(key) || seen.has(titleKey) || hidden.has(key) || hidden.has(titleKey) || onShelf(doc))
            return;
        seen.add(key);
        seen.add(titleKey);
        let score = 0;
        const why = [];
        // Author: the strongest signal. Someone she's abandoned and never loved is out.
        // Three or more names is an anthology, where one story by a favourite
        // doesn't make it "more from" her.
        const authors = doc.author_name || [];
        const name = authors.length <= 2 ? authors.find((n) => authorAffinity(p, n) != null) : undefined;
        if (name) {
            const a = p.author[authorKey(name)];
            const s = authorAffinity(p, name);
            if (a.dnf && s <= 0)
                return;
            score += s * 3;
            if (s >= 0.5)
                why.push(a.best && Number(a.best.rating) >= 4 ? `because you loved ${bareTitleOf(a.best.title)}` : `more from ${a.name}`);
        }
        // Genres: the reader's tags against the catalogue's subjects. Only the best
        // three count toward the score — Open Library lists dozens per book — but
        // a genre she drops books in always counts against it.
        const subjects = new Set((doc.subject || []).map((x) => String(x).toLowerCase().trim()));
        if (query.kind === "subject")
            subjects.add(query.value.toLowerCase());
        const matches = Object.keys(p.genre).filter((t) => subjects.has(t))
            .map((t) => ({ label: p.genre[t].label, s: genreAffinity(p, t) || 0 })).sort((a, b) => b.s - a.s);
        const liked = matches.filter((m) => m.s > 0).slice(0, 3);
        score += liked.reduce((sum, m) => sum + m.s, 0) * 2 + matches.filter((m) => m.s < 0).reduce((sum, m) => sum + m.s, 0) * 2;
        if (liked.length && liked[0].s >= 0.3)
            why.push(`you rate ${liked[0].label} highly`);
        // What other readers think, trusted only once enough of them have rated it.
        const rc = Number(doc.ratings_count) || 0, ra = Number(doc.ratings_average) || 0;
        if (rc >= 5 && ra) {
            score += (ra - 3.5) * Math.min(1, rc / 50);
            if (ra >= 4 && rc >= 20)
                why.push(`★ ${ra.toFixed(1)} · ${rc} ratings`);
        }
        // Lots of editions = a book that has lasted; a small nudge, capped.
        score += Math.min(1, Math.log10((Number(doc.edition_count) || 0) + 1) * 0.4);
        scored.push({ doc, key, score: Math.round(score * 100) / 100, why });
    }));
    scored.sort((a, b) => b.score - a.score);
    // At most two per author, or one loved author fills the whole row.
    const perAuthor = {};
    return scored.filter((s) => {
        if (s.score <= 0.5)
            return false;
        const a = authorKey((s.doc.author_name || [])[0]);
        perAuthor[a] = (perAuthor[a] || 0) + 1;
        return perAuthor[a] <= 2;
    }).slice(0, limit || 4);
}
let discoverCache = null;
let discoverBusy = false, discoverRetryAfter = 0;
let lastDiscoverPicks = [];
function loadDiscoverCache() {
    if (!discoverCache) {
        try {
            discoverCache = JSON.parse(localStorage.getItem(DISCOVER_CACHE_KEY) || "null") || {};
        }
        catch (e) {
            discoverCache = {};
        }
    }
    return discoverCache;
}
function saveDiscoverCache(c) {
    const keep = {};
    Object.keys(c).sort((a, b) => c[b].at - c[a].at).slice(0, 12).forEach((k) => { keep[k] = c[k]; });
    discoverCache = keep;
    try {
        localStorage.setItem(DISCOVER_CACHE_KEY, JSON.stringify(keep));
    }
    catch (e) { /* full — the in-memory copy still serves this visit */ }
}
function loadDiscoverDismissed() {
    try {
        const v = JSON.parse(localStorage.getItem(DISCOVER_DISMISSED_KEY) || "[]");
        return Array.isArray(v) ? v.map(String) : [];
    }
    catch (e) {
        return [];
    }
}
function slimDoc(d) {
    return {
        key: d.key, title: d.title, author_name: (d.author_name || []).slice(0, 3), cover_i: d.cover_i,
        first_publish_year: d.first_publish_year, number_of_pages_median: d.number_of_pages_median,
        isbn: (d.isbn || []).slice(0, 40), subject: (d.subject || []).slice(0, 40),
        edition_count: d.edition_count, ratings_average: d.ratings_average, ratings_count: d.ratings_count,
    };
}
async function fetchDiscoverDocs(q) {
    // `editions.*` asks for each work's best-matching edition in the reader's
    // language: the work-level cover is whichever edition the catalogue picked,
    // often a translation's.
    const params = new URLSearchParams({ sort: "rating", limit: "30", lang: discoverLang(), fields: DISCOVER_FIELDS + ",editions,editions.cover_i" });
    params.set(q.kind, q.value);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
        const res = await fetch("https://openlibrary.org/search.json?" + params.toString(), { signal: ctl.signal });
        if (!res.ok)
            throw new Error("Search failed");
        const data = await res.json();
        return (data.docs || []).filter((d) => d.title && (d.cover_i || (d.isbn && d.isbn.length))).map((d) => {
            const ed = d.editions && d.editions.docs && d.editions.docs[0];
            return slimDoc(ed && ed.cover_i ? Object.assign({}, d, { cover_i: ed.cover_i }) : d);
        });
    }
    finally {
        clearTimeout(timer);
    }
}
// Fetch whichever searches are missing or stale, one at a time, then redraw
// the row if she's still looking at it.
async function refreshDiscover(queries) {
    if (discoverBusy || navigator.onLine === false || Date.now() < discoverRetryAfter)
        return;
    const cache = loadDiscoverCache();
    const stale = queries.filter((q) => { const c = cache[discoverQueryKey(q)]; return !c || Date.now() - c.at > DISCOVER_TTL; });
    if (!stale.length)
        return;
    discoverBusy = true;
    let changed = false, failed = false;
    try {
        for (const q of stale) {
            try {
                cache[discoverQueryKey(q)] = { at: Date.now(), docs: await fetchDiscoverDocs(q) };
                changed = true;
            }
            catch (e) {
                failed = true; /* offline or an Open Library hiccup */
            }
            await sleep(300);
        }
    }
    finally {
        discoverBusy = false;
    }
    if (failed)
        discoverRetryAfter = Date.now() + DISCOVER_RETRY_MS;
    if (changed)
        saveDiscoverCache(cache);
    if (activeView === "want")
        renderDiscover();
}
function renderDiscover() {
    const box = $("#discover");
    if (!box)
        return;
    const queries = discoverQueries(state.books);
    if (!queries.length) {
        box.innerHTML = "";
        lastDiscoverPicks = [];
        return;
    }
    refreshDiscover(queries); // sets discoverBusy before its first await
    const cache = loadDiscoverCache();
    const pool = queries.map((q) => ({ query: q, docs: (cache[discoverQueryKey(q)] || { docs: [] }).docs }));
    const picks = lastDiscoverPicks = discoverPicks(state.books, pool, loadDiscoverDismissed());
    const head = `<h3 class="rn-title">🔭 You might also like <span class="muted rn-sub">not on your list yet — found on Open Library from the books you've finished</span></h3>`;
    if (!picks.length) {
        box.innerHTML = discoverBusy ? `<div class="read-next discover">${head}<p class="muted sugg-loading">Looking through the catalogue…</p></div>` : "";
        return;
    }
    box.innerHTML = `<div class="read-next discover">${head}
      <div class="sugg-row">${picks.map(({ doc: d, key, why }) => {
        const title = d.title || "";
        const author = (d.author_name || [])[0] || "";
        const cover = coverHTML({ title, coverUrl: d.cover_i ? coverFromId(d.cover_i, "M") : "" });
        const link = /^\/works\/OL\d+W$/.test(d.key || "")
            ? `<a class="sugg-title" href="https://openlibrary.org${d.key}" target="_blank" rel="noopener" title="See it on Open Library">${esc(title)}</a>`
            : `<strong class="sugg-title">${esc(title)}</strong>`;
        return `
        <article class="sugg-card sugg-ext">
          <div class="sugg-stage">
            ${cover}
            <button class="sugg-hide" data-discover-hide="${esc(key)}" title="Not for me — don't suggest it again" aria-label="Not for me: ${esc(title)}">✕</button>
          </div>
          <div class="sugg-body">
            ${link}
            <span class="sugg-author">${esc(author) || "Unknown author"}${d.first_publish_year ? `<span class="sugg-year"> · ${d.first_publish_year}</span>` : ""}</span>
            ${suggReasonsHTML(why)}
            <button class="sugg-cta" data-discover-add="${esc(key)}" aria-label="Add ${esc(title)} to Want to Read">＋ Want to read</button>
          </div>
        </article>`;
    }).join("")}</div>
    </div>`;
}
// Onto the want list, filled from the catalogue row. The ISBN is left out on
// purpose: the row's first one is an arbitrary edition, often another language.
function addDiscovered(key) {
    const pick = lastDiscoverPicks.find((p) => p.key === key);
    if (!pick)
        return;
    const d = pick.doc;
    const book = normalize({ books: [{
                title: d.title, author: (d.author_name || [])[0] || "", totalPages: d.number_of_pages_median || 0,
                coverUrl: d.cover_i ? coverFromId(d.cover_i) : "", tags: cleanSubjects(d.subject || []),
                publishedYear: d.first_publish_year || null, status: "want", addedAt: new Date().toISOString(),
            }] }).books[0];
    state.books.push(book);
    commit();
    toast("📚", "Added to Want to Read", book.title);
}
// Remembers the book by name as well as by work id, so a duplicate listing of
// the same book doesn't bring it straight back.
function dismissDiscovered(key) {
    const pick = lastDiscoverPicks.find((p) => p.key === key);
    const keys = pick ? [key, discoverTitleKey(pick.doc)] : [key];
    const list = loadDiscoverDismissed().filter((k) => keys.indexOf(k) < 0);
    list.push(...keys);
    try {
        localStorage.setItem(DISCOVER_DISMISSED_KEY, JSON.stringify(list.slice(-300)));
    }
    catch (e) { /* ignore */ }
    renderDiscover();
}
function renderWant() {
    renderReadNext();
    renderDiscover();
    const all = state.books.filter((b) => b.status === "want");
    const list = all.filter((b) => bookMatches(b, wantQuery)).sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime());
    const empty = $("#want-empty");
    empty.hidden = list.length > 0;
    empty.textContent = all.length === 0 ? "Nothing on your list yet. Add books you'd like to read next." : "No books match your search.";
    $("#want-list").innerHTML = list.map((b) => `
      <article class="book-card" data-id="${b.id}">
        ${coverHTML(b)}
        <div class="book-meta">
          <h3 class="book-title">${fmtIcon(b)}${esc(b.title)}${ownFlag(b)}</h3>
          <p class="book-author">${esc(b.author) || "Unknown author"}${seriesLabel(b)} ${tbrAgeHTML(b)}${lentBadgeHTML(b)}${loanBadgeHTML(b)}</p>
          ${b.pickReason ? `<p class="pick-reason">💭 ${esc(b.pickReason)}</p>` : ""}
          ${b.expectation ? `<p class="pick-reason">Hoping for ${starsHTML(b.expectation)}</p>` : ""}
          ${chipsHTML(b, true)}
          <div class="card-actions">
            <button class="mini" data-action="start" data-id="${b.id}">▶ Start reading</button>
            <button class="mini" data-action="detail" data-id="${b.id}">ℹ️ Details</button>
            <button class="mini" data-action="edit" data-id="${b.id}">✎ Edit</button>
            <button class="mini danger" data-action="delete" data-id="${b.id}">🗑</button>
          </div>
        </div>
      </article>`).join("");
}
function libDate(b) {
    if (b.status === "dnf")
        return `<span class="dnf-badge" title="${b.dnfReason ? esc(b.dnfReason) : "Did not finish"}">Did not finish${b.dnfReason ? " · " + esc(b.dnfReason.length > 40 ? b.dnfReason.slice(0, 38) + "…" : b.dnfReason) : ""}</span>`;
    return `Finished${b.finishedAt ? " " + fmtDate(b.finishedAt) : ""}${b.readCount > 1 ? " · " + b.readCount + "× read" : ""} · ${num(pagesRead(b) || b.totalPages)}${unitShort(b)}${b.loanDue ? " " + loanBadgeHTML(b) : ""}`;
}
function renderLibrary() {
    const tagSel = $("#library-tag"), tags = allTags();
    if (libraryTag && !tags.some((t) => t.toLowerCase() === libraryTag.toLowerCase()))
        libraryTag = "";
    tagSel.innerHTML = `<option value="">All genres</option>` + tags.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
    tagSel.value = libraryTag;
    const colSel = $("#library-collection"), cols = allCollections();
    if (libraryCollection && !cols.some((t) => t.toLowerCase() === libraryCollection.toLowerCase()))
        libraryCollection = "";
    colSel.innerHTML = `<option value="">All shelves</option>` + cols.map((t) => `<option value="${esc(t)}">📁 ${esc(t)}</option>`).join("");
    colSel.value = libraryCollection;
    $$("#library-view-toggle button").forEach((btn) => btn.classList.toggle("active", btn.dataset.libview === libraryView));
    $("#library-format").value = libraryFormat;
    $("#library-rating").value = libraryRating ? String(libraryRating) : "";
    const done = libraryBooks();
    let list = done
        .filter((b) => bookMatches(b, libraryQuery))
        .filter((b) => !libraryTag || (b.tags || []).some((t) => t.toLowerCase() === libraryTag.toLowerCase()))
        .filter((b) => !libraryCollection || (b.collections || []).some((t) => t.toLowerCase() === libraryCollection.toLowerCase()))
        .filter((b) => !libraryFormat || (b.format || "physical") === libraryFormat)
        .filter((b) => !libraryRating || (b.rating || 0) >= libraryRating);
    const sort = $("#library-sort").value;
    list.sort((a, b) => {
        if (sort === "finished-asc")
            return new Date(a.finishedAt || 0).getTime() - new Date(b.finishedAt || 0).getTime();
        if (sort === "rating-desc")
            return (b.rating || 0) - (a.rating || 0);
        if (sort === "pages-desc")
            return (b.totalPages || 0) - (a.totalPages || 0);
        if (sort === "title-asc")
            return a.title.localeCompare(b.title);
        return new Date(b.finishedAt || 0).getTime() - new Date(a.finishedAt || 0).getTime();
    });
    const empty = $("#library-empty");
    empty.hidden = list.length > 0;
    empty.textContent = done.length === 0 ? "No finished books yet. Add books you've already read, or finish one you're reading." : "No books match your search or filter.";
    const wrap = $("#library-list");
    if (libraryView === "shelf") {
        wrap.innerHTML = shelfHTML(list);
        paintShelfPhotos(wrap);
        if (list.length)
            empty.hidden = true;
    }
    else if (libraryView === "author")
        wrap.innerHTML = `<div class="author-view">${authorHTML(list)}</div>`;
    else if (libraryView === "series") {
        wrap.innerHTML = seriesHTML();
        empty.hidden = true;
    }
    else
        wrap.innerHTML = `<div class="card-grid library">${list.map(libraryCardHTML).join("")}</div>`;
}
function libraryCardHTML(b) {
    return `<article class="book-card lib-card ${b.status === "dnf" ? "is-dnf" : ""}" data-id="${b.id}">
      ${coverHTML(b)}
      <h3 class="book-title">${fmtIcon(b)}${esc(b.title)}${ownFlag(b)}</h3>
      <p class="book-author">${esc(b.author) || "Unknown author"}${seriesLabel(b)} ${lentBadgeHTML(b)}</p>
      ${starsHTML(b.rating)}
      <p class="lib-date">${libDate(b)}</p>
      ${chipsHTML(b, true)}
      <div class="card-actions">
        <button class="mini" data-action="detail" data-id="${b.id}">📈 Progress</button>
        <button class="mini" data-action="rate" data-id="${b.id}">★ Rate</button>
        <button class="mini" data-action="edit" data-id="${b.id}">✎ Edit</button>
        <button class="mini danger" data-action="delete" data-id="${b.id}">🗑</button>
      </div>
      ${b.review ? `<details class="review"><summary>My review</summary><p class="review-text">${esc(b.review)}</p></details>` : ""}
    </article>`;
}
function shelfHTML(list) {
    if (!list.length)
        return "";
    // Custom order: the user arranges their own shelf by dragging.
    const idx = {};
    (state.shelfOrder || []).forEach((id, i) => (idx[id] = i));
    const ordered = list.slice().sort((a, b) => (idx[a.id] != null ? idx[a.id] : 1e9) - (idx[b.id] != null ? idx[b.id] : 1e9));
    const slots = ordered.map((b, i) => {
        const hue = hashHue(b.title + b.author);
        const h = Math.max(118, Math.min(205, 118 + (b.totalPages || 200) / 6));
        const w = 34 + (hashHue(b.id) % 14); // varied thickness, stable per book
        const lean = i % 11 === 4 ? " lean-l" : i % 7 === 5 ? " lean-r" : "";
        return `<div class="shelf-slot" draggable="true" data-shelf-id="${b.id}">
        <button class="spine${lean}" data-action="detail" data-id="${b.id}" style="--hue:${hue}; height:${h}px; width:${w}px" title="${esc(b.title)} — ${esc(b.author)}"><span class="spine-title">${esc(b.title)}</span></button>
      </div>`;
    }).join("");
    return `<p class="shelf-hint muted">🖐 Drag books to arrange your shelf however you like — your order is saved.</p><div class="bookshelf">${slots}</div>`;
}
/** Called after a view containing a shelf has been written to the DOM. */
function paintShelfPhotos(root) {
    if (root)
        paintSpinePhotos(root);
}
// Drag & drop shelf rearranging (mouse via HTML5 DnD, touch via long-press).
// The shelf renders the FILTERED library, so the DOM only holds the books
// currently visible. Writing that list straight to state.shelfOrder threw away
// the position of everything a genre/search filter had hidden. Splice the
// visible run back into the stored order instead, keeping hidden books where
// they were relative to it.
// Marks the end of a shelf inside shelfOrder. The iOS app arranges its bookcase
// by *level* — the cat on the top plank, the dragon two down — and records that
// by splitting shelfOrder at these. This app draws one long shelf and so has
// nothing to show for them, but it must not destroy them: both clients write
// this field, and a field one of them mangles is a field the other loses.
const SHELF_BREAK = "--shelf--";
function mergeShelfOrder(prevOrder, visible, knownIds) {
    const onShelf = new Set(visible);
    const known = new Set(knownIds);
    // Shelf breaks are not book ids and must survive this filter. The phone
    // records which plank a thing stands on by putting SHELF_BREAK between the
    // rows of shelfOrder; dropping them here would flatten a case the user
    // arranged on their phone down onto one shelf, the first time anything was
    // dragged in the browser.
    const prev = (prevOrder || []).filter((id) => known.has(id) || id === SHELF_BREAK);
    const out = [];
    let placed = false;
    for (const id of prev) {
        if (onShelf.has(id)) {
            if (!placed) {
                out.push(...visible);
                placed = true;
            } // first slot the run occupied
            continue;
        }
        out.push(id);
    }
    if (!placed)
        out.push(...visible); // nothing was ordered yet, or none of these were
    return out;
}
function saveShelfOrderFromDOM(shelf) {
    const visible = $$(".shelf-slot", shelf).map((s) => s.dataset.shelfId);
    // Anything never ordered before keeps its implicit position at the end.
    // Object ids count as known things. Without them the merge treats every
    // decoration as a deleted book and strips it from the order the first time
    // this shelf is rearranged — which would scatter the phone's arrangement.
    const known = state.books.map((b) => b.id).concat((state.shelfObjects || []).map((o) => o.id));
    state.shelfOrder = mergeShelfOrder(state.shelfOrder || [], visible, known);
    commit();
}
// How far a finger may drift during a long press before it stops being a hold.
// Ten CSS pixels is roughly what iOS itself allows; zero — which is what this
// used to be — is a threshold no hand can meet.
const HOLD_SLOP = 10;
function holdMovedTooFar(startX, startY, x, y) {
    return Math.abs(x - startX) > HOLD_SLOP || Math.abs(y - startY) > HOLD_SLOP;
}
function setupShelfDnD(root) {
    let dragEl = null;
    root.addEventListener("dragstart", (e) => {
        const slot = e.target.closest(".shelf-slot");
        if (!slot)
            return;
        dragEl = slot;
        slot.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        try {
            e.dataTransfer.setData("text/plain", slot.dataset.shelfId);
        }
        catch (err) { /* old browsers */ }
    });
    root.addEventListener("dragover", (e) => {
        if (!dragEl)
            return;
        e.preventDefault();
        const over = e.target.closest(".shelf-slot");
        if (!over || over === dragEl || !over.parentNode)
            return;
        const r = over.getBoundingClientRect();
        over.parentNode.insertBefore(dragEl, e.clientX < r.left + r.width / 2 ? over : over.nextSibling);
    });
    root.addEventListener("drop", (e) => { if (dragEl)
        e.preventDefault(); });
    root.addEventListener("dragend", () => {
        if (!dragEl)
            return;
        dragEl.classList.remove("dragging");
        const shelf = dragEl.closest(".bookshelf");
        dragEl = null;
        if (shelf)
            saveShelfOrderFromDOM(shelf);
    });
    // Touch: hold a book for a moment, then drag it along the shelf.
    let touchDrag = null, holdTimer = null, suppressClick = false;
    // Where the finger landed, so the hold can tolerate the jitter every finger has.
    let holdX = 0, holdY = 0;
    root.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse")
            return;
        const slot = e.target.closest(".shelf-slot");
        if (!slot)
            return;
        holdX = e.clientX;
        holdY = e.clientY;
        clearTimeout(holdTimer); // a previous hold that never resolved
        holdTimer = setTimeout(() => { touchDrag = slot; slot.classList.add("dragging"); }, 350);
    });
    root.addEventListener("pointermove", (e) => {
        if (!touchDrag) {
            // Only a real move cancels the hold. Cancelling on *any* pointermove is
            // what broke this on touch: a finger resting on glass still reports a
            // pixel or two of movement, so the long press almost never completed.
            if (holdMovedTooFar(holdX, holdY, e.clientX, e.clientY))
                clearTimeout(holdTimer);
            return;
        }
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const over = el && el.closest(".shelf-slot");
        if (!over || over === touchDrag || !over.parentNode)
            return;
        const r = over.getBoundingClientRect();
        over.parentNode.insertBefore(touchDrag, e.clientX < r.left + r.width / 2 ? over : over.nextSibling);
    });
    const endTouch = () => {
        clearTimeout(holdTimer);
        if (!touchDrag)
            return;
        touchDrag.classList.remove("dragging");
        const shelf = touchDrag.closest(".bookshelf");
        touchDrag = null;
        suppressClick = true;
        setTimeout(() => (suppressClick = false), 350);
        if (shelf)
            saveShelfOrderFromDOM(shelf);
    };
    root.addEventListener("pointerup", endTouch);
    root.addEventListener("pointercancel", endTouch);
    root.addEventListener("click", (e) => { if (suppressClick) {
        e.stopPropagation();
        e.preventDefault();
    } }, true);
}
// Series progress: every series you've touched, how far you are, what's next.
function seriesHTML() {
    const groups = {};
    state.books.forEach((b) => { if (b.seriesName)
        (groups[b.seriesName] = groups[b.seriesName] || []).push(b); });
    const names = Object.keys(groups).sort((a, b) => a.localeCompare(b));
    if (!names.length)
        return `<p class="empty">No series yet — set “Series” on a book and your progress will show up here.</p>`;
    const STATUS_ICON = { finished: "✅", reading: "📖", want: "⏳", dnf: "🚧" };
    return `<div class="series-view">` + names.map((name) => {
        const books = groups[name].slice().sort((a, b) => (a.seriesNumber || 999) - (b.seriesNumber || 999) || a.title.localeCompare(b.title));
        const read = books.filter((b) => b.status === "finished").length;
        const owned = books.filter((b) => b.owned).length;
        const next = books.find((b) => b.status !== "finished" && b.status !== "dnf");
        const pct = Math.round((read / books.length) * 100);
        // Gaps in the numbering you hold, e.g. you have #1, #2, #4 → #3 is missing.
        const nums = books.map((b) => b.seriesNumber).filter((n) => n != null && Number.isInteger(n)).sort((a, b) => a - b);
        const missing = [];
        if (nums.length)
            for (let n = nums[0]; n < nums[nums.length - 1]; n++)
                if (nums.indexOf(n) === -1)
                    missing.push(n);
        // Own a later book but haven't read the one right before it.
        const gapWarn = books.find((b) => b.owned && b.status !== "finished" && b.seriesNumber != null && books.some((p) => p.seriesNumber === b.seriesNumber - 1 && p.status !== "finished"));
        return `<div class="series-group">
        <h3 class="series-head">${esc(name)} <span class="muted">· ${read} of ${books.length} read${owned ? " · " + owned + " owned" : ""}</span></h3>
        <div class="progress series-progress"><span style="width:${pct}%"></span></div>
        ${next ? `<p class="series-next">👉 Next up: ${next.seriesNumber ? "#" + next.seriesNumber + " · " : ""}${esc(next.title)}${next.owned ? " 🏠" : ` <span class="series-flag">· you don't own this yet</span>`}</p>` : `<p class="series-next done">🎉 Series complete!</p>`}
        ${missing.length ? `<p class="series-flag">🧩 Missing from your shelf: ${missing.map((n) => "#" + n).join(", ")}</p>` : ""}
        ${gapWarn ? `<p class="series-flag">⚠️ You own #${gapWarn.seriesNumber} but haven't read #${gapWarn.seriesNumber - 1} yet.</p>` : ""}
        <div class="author-books">${books.map((b) => `
          <button class="author-book" data-action="detail" data-id="${b.id}">${coverHTML(b)}<span class="ab-title">${STATUS_ICON[b.status] || ""} ${b.seriesNumber ? "#" + b.seriesNumber + " · " : ""}${esc(b.title)}${b.owned ? " 🏠" : ""}</span></button>`).join("")}</div>
      </div>`;
    }).join("") + `</div>`;
}
function authorHTML(list) {
    const groups = {};
    list.forEach((b) => { const a = b.author || "Unknown author"; (groups[a] = groups[a] || []).push(b); });
    return Object.keys(groups).sort((a, b) => a.localeCompare(b)).map((a) => `
      <div class="author-group">
        <h3 class="author-name">${esc(a)} <span class="muted">· ${groups[a].length} book${groups[a].length === 1 ? "" : "s"}</span></h3>
        <div class="author-books">${groups[a].sort((x, y) => (x.seriesNumber || 0) - (y.seriesNumber || 0) || x.title.localeCompare(y.title)).map((b) => `
          <button class="author-book" data-action="detail" data-id="${b.id}">${coverHTML(b)}<span class="ab-title">${esc(b.title)}</span>${b.rating ? starsHTML(b.rating) : ""}</button>`).join("")}</div>
      </div>`).join("");
}
function badgeHTML(b) {
    // No counter on a badge with nothing to count towards: a one-step badge would
    // read "0 / 1", and one gated on a goal that isn't set has no sensible
    // "x of ∞". Both already say the ask in their description.
    const prog = b.unlocked || b.target <= 1 || !isFinite(b.target)
        ? "" : `<div class="b-prog">${num(b.value)} / ${num(b.target)}</div>`;
    return `
      <div class="badge ${b.unlocked ? "unlocked" : "locked"}">
        <div class="emoji">${b.emoji}</div><div class="b-title">${esc(b.title)}</div>
        <div class="b-desc">${esc(b.desc)}</div>${prog}
      </div>`;
}
function renderAchievements() {
    const badges = computeBadges();
    const earned = badges.filter((b) => b.unlocked).length;
    const pct = badges.length ? (earned / badges.length) * 100 : 0;
    $("#ach-summary").innerHTML = `
      <div class="gm-head"><span>${num(earned)} of ${num(badges.length)} badges earned</span><span>${Math.round(pct)}%</span></div>
      <div class="progress"><span style="width:${pct}%"></span></div>`;
    // What's still in reach, first. With most of the shelf earned, the count
    // says nothing and the near-misses are the whole point.
    const nearest = nearestBadges(4);
    $("#ach-nearly").hidden = nearest.length === 0;
    $("#badges-nearly").innerHTML = nearest.map(badgeHTML).join("");
    // The groups are built from BADGE_GROUPS rather than from fixed markup, so a
    // new shelf of badges needs no matching edit to index.html.
    const totals = {
        pages: num(totalPagesRead()) + " read",
        books: num(booksFinished().length) + " finished",
        streaks: num(readingStreak().longest) + "-day best",
    };
    $("#ach-groups").innerHTML = BADGE_GROUPS.map((g) => {
        const mine = badges.filter((b) => b.group === g.id);
        if (!mine.length)
            return "";
        const done = mine.filter((b) => b.unlocked).length;
        const extra = totals[g.id] ? " · " + totals[g.id] : "";
        return `
      <div class="ach-group">
        <h3>${g.emoji} ${esc(g.label)} <span class="muted">· ${done} / ${mine.length}${esc(extra)}</span></h3>
        <div class="badge-grid">${mine.map(badgeHTML).join("")}</div>
      </div>`;
    }).join("");
}
// ---------------------------------------------------------------------------
// Goals + challenges
// ---------------------------------------------------------------------------
function renderGoal() {
    const goal = state.settings.goal;
    const done = booksFinishedInYear(goal.year);
    const target = goal.target || 0;
    const pct = target ? Math.min(100, (done / target) * 100) : 0;
    const circ = 2 * Math.PI * 52;
    const fg = $("#goal-ring-fg");
    fg.style.strokeDasharray = circ.toFixed(1);
    fg.style.strokeDashoffset = (circ * (1 - pct / 100)).toFixed(1);
    $("#goal-count").textContent = String(done);
    $("#goal-of").textContent = "of " + target;
    if (document.activeElement !== $("#goal-year"))
        $("#goal-year").value = String(goal.year);
    if (document.activeElement !== $("#goal-target"))
        $("#goal-target").value = String(target);
    if (document.activeElement !== $("#goal-pages"))
        $("#goal-pages").value = String(goal.pagesTarget || "");
    if (document.activeElement !== $("#goal-daily"))
        $("#goal-daily").value = String(goal.dailyPages || "");
    const hint = $("#goal-hint");
    if (target && done >= target)
        hint.textContent = `🎉 Goal smashed! ${done} books in ${goal.year}.`;
    else if (target)
        hint.textContent = `${target - done} to go in ${goal.year}.`;
    else
        hint.textContent = "";
    renderGoalExtra();
    renderChallenges();
}
function metricHTML(label, valTxt, pct, extra) {
    return `<div class="goal-metric"><div class="gm-head"><span>${label}</span><span>${valTxt}</span></div>
      <div class="progress"><span style="width:${Math.min(100, pct)}%"></span></div>${extra ? `<p class="gm-sub">${extra}</p>` : ""}</div>`;
}
function renderGoalExtra() {
    const g = state.settings.goal;
    const isThisYear = g.year === new Date().getFullYear();
    let html = "";
    if (g.pagesTarget > 0) {
        const pr = pagesReadInYear(g.year);
        html += metricHTML(`Pages in ${g.year}`, `${num(pr)} / ${num(g.pagesTarget)}`, pr / g.pagesTarget * 100, pr >= g.pagesTarget ? "🎉 Page goal reached!" : `${num(g.pagesTarget - pr)} pages to go`);
    }
    if (g.dailyPages > 0) {
        const tp = pagesOnDay(startOfDay(new Date()));
        html += metricHTML("Today's reading", `${num(tp)} / ${num(g.dailyPages)} pages`, tp / g.dailyPages * 100, tp >= g.dailyPages ? "✅ Daily goal done — nice!" : "Read a little more to hit today's goal.");
    }
    if (isThisYear && g.target > 0) {
        const done = booksFinishedInYear(g.year);
        const now = new Date();
        const dayOfYear = dayspan(startOfDay(new Date(now.getFullYear(), 0, 0)), startOfDay(now));
        const expected = g.target * (dayOfYear / 365);
        const diff = done - expected;
        const rounded = Math.abs(Math.round(diff * 10) / 10);
        let pace;
        if (diff >= 0.1)
            pace = `🟢 You're ${rounded} book${rounded === 1 ? "" : "s"} ahead of schedule.`;
        else if (diff <= -0.1)
            pace = `🟠 You're ${rounded} book${rounded === 1 ? "" : "s"} behind schedule.`;
        else
            pace = `🎯 Right on pace.`;
        html += `<div class="goal-metric pacing">${pace}</div>`;
    }
    $("#goal-extra").innerHTML = html;
}
function renderChallenges() {
    const ch = computeChallenges();
    $("#challenge-count").textContent = "· " + ch.filter((c) => c.unlocked).length + " / " + ch.length + " done";
    $("#challenges").innerHTML = ch.map((c) => `
      <div class="badge ${c.unlocked ? "unlocked" : "locked"}">
        <div class="emoji">${c.emoji}</div><div class="b-title">${esc(c.title)}</div>
        <div class="b-desc">${esc(c.desc)}</div>${c.unlocked ? "" : `<div class="b-prog">${num(c.value)} / ${num(c.target)}</div>`}
      </div>`).join("");
}
// ---------------------------------------------------------------------------
// Stats view
// ---------------------------------------------------------------------------
function renderStatsView() {
    const wy = wrappedDefaultYear();
    $("#btn-wrapped").textContent = booksFinishedInYear(wy) > 0 || pagesReadInYear(wy) > 0 ? "✨ " + wy + " Wrapped" : "✨ Wrapped";
    const logs = [];
    state.books.forEach((b) => b.logs.forEach((l) => { const d = new Date(l.date); if (!isNaN(d.getTime()))
        logs.push({ d, pages: Number(l.pages) || 0 }); }));
    const empty = logs.length === 0;
    $("#stats-empty").hidden = !empty;
    const streak = readingStreak();
    const perDay = perDayMap();
    const daysRead = Object.keys(perDay).length;
    const tp = totalPagesRead();
    const best = Object.values(perDay).reduce((m, v) => Math.max(m, v), 0);
    $("#stat-cards").innerHTML = `
      <div class="stat"><div class="num">${num(streak.current)}</div><div class="lbl">Current streak 🔥</div></div>
      <div class="stat"><div class="num">${num(streak.longest)}</div><div class="lbl">Longest streak</div></div>
      <div class="stat"><div class="num">${num(daysRead)}</div><div class="lbl">Days read</div></div>
      <div class="stat"><div class="num">${num(daysRead ? Math.round(tp / daysRead) : 0)}</div><div class="lbl">Avg pages / day read</div></div>
      <div class="stat"><div class="num">${num(best)}</div><div class="lbl">Best day</div></div>`;
    $("#cal-sub").textContent = "· last 6 months";
    $("#chart-calendar").innerHTML = empty ? "" : svgCalendar(perDay);
    $("#chart-daily").innerHTML = empty ? "" : svgBars(dailyItems(perDay), "pages");
    $("#chart-monthly").innerHTML = empty ? "" : svgBars(monthlyItems(logs), "pages");
    const gi = genreItems();
    $("#chart-genre").innerHTML = gi.length ? svgBars(gi, "books") : `<p class="muted">Add genres to your books to see this.</p>`;
    const ri = ratingItems();
    $("#chart-ratings").innerHTML = ri.some((r) => r.value) ? svgBars(ri, "books") : `<p class="muted">Rate some books to see this.</p>`;
}
// endDay overrides "today" — only the tests pass it, so the 30-day window can be
// pinned either side of a DST change.
function dailyItems(perDay, endDay) {
    const today = endDay != null ? endDay : startOfDay(new Date()), items = [];
    for (let i = 29; i >= 0; i--) {
        const t = shiftDay(today, -i), d = new Date(t);
        items.push({ full: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }), value: perDay[t] || 0, tick: i % 5 === 0 ? (d.getMonth() + 1) + "/" + d.getDate() : "" });
    }
    return items;
}
function monthlyItems(logs) {
    const NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const now = new Date(), buckets = [];
    for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        buckets.push({ y: d.getFullYear(), m: d.getMonth(), value: 0 });
    }
    logs.forEach((x) => { const b = buckets.find((bk) => bk.y === x.d.getFullYear() && bk.m === x.d.getMonth()); if (b)
        b.value += x.pages; });
    return buckets.map((b) => ({ full: NAMES[b.m] + " " + b.y, value: b.value, tick: NAMES[b.m] }));
}
function genreItems() {
    const counts = {};
    state.books.forEach((b) => (b.tags || []).forEach((t) => { counts[t] = (counts[t] || 0) + 1; }));
    return Object.keys(counts).map((k) => ({ full: k, value: counts[k], tick: k.length > 14 ? k.slice(0, 13) + "…" : k }))
        .sort((a, b) => b.value - a.value).slice(0, 8);
}
function ratingItems() {
    const counts = [0, 0, 0, 0, 0];
    state.books.forEach((b) => { const r = Math.round(b.rating || 0); if (r >= 1 && r <= 5)
        counts[r - 1]++; });
    return counts.map((v, i) => ({ full: (i + 1) + " star", value: v, tick: (i + 1) + "★" }));
}
function svgBars(items, unit) {
    const slot = 26, padT = 16;
    // Long tick labels (genre names) overlap when drawn flat at 26px slots —
    // angle them instead, and budget bottom/left space for the slanted text.
    const maxTick = Math.max(0, ...items.map((i) => (i.tick || "").length));
    const angled = maxTick > 5;
    const padB = angled ? Math.min(72, 16 + Math.round(maxTick * 3.6)) : 26;
    const padXL = angled ? Math.min(60, 10 + Math.round(maxTick * 3.2)) : 8;
    const padXR = 8;
    const H = 144 + padB; // plot area stays 128px tall in both modes
    const W = Math.max(items.length * slot + padXL + padXR, 320);
    const areaH = H - padT - padB, maxV = Math.max(1, ...items.map((i) => i.value)), baseY = padT + areaH;
    let out = `<line class="grid-line" x1="${padXL}" y1="${padT}" x2="${W - padXR}" y2="${padT}"/>`;
    out += `<text class="val-label" x="${padXL}" y="${padT - 5}" font-size="9">${num(maxV)} ${unit}</text>`;
    out += `<line class="grid-line" x1="${padXL}" y1="${baseY}" x2="${W - padXR}" y2="${baseY}"/>`;
    items.forEach((it, i) => {
        const bh = it.value > 0 ? Math.max(2, (it.value / maxV) * areaH) : 0;
        const x = padXL + i * slot + slot * 0.18, bw = slot * 0.64, y = baseY - bh;
        out += `<rect class="bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2"><title>${esc(it.full)}: ${num(it.value)} ${unit}</title></rect>`;
        if (it.tick) {
            const lx = (padXL + i * slot + slot / 2).toFixed(1);
            out += angled
                ? `<text class="axis-label" x="${lx}" y="${baseY + 10}" text-anchor="end" font-size="9" transform="rotate(-42 ${lx} ${baseY + 10})">${esc(it.tick)}</text>`
                : `<text class="axis-label" x="${lx}" y="${H - 9}" text-anchor="middle" font-size="9">${esc(it.tick)}</text>`;
        }
    });
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMinYMid meet" role="img" aria-label="bar chart">${out}</svg>`;
}
function svgCalendar(perDay) {
    const cell = 13, gap = 3, padT = 4, padL = 4, weeks = 26;
    const today = startOfDay(new Date());
    let start = shiftDay(today, -(weeks * 7 - 1));
    start = shiftDay(start, -new Date(start).getDay()); // align to Sunday
    const cols = Math.floor(dayspan(start, today) / 7) + 1;
    const W = padL + cols * (cell + gap), H = padT + 7 * (cell + gap);
    let cells = "";
    for (let c = 0; c < cols; c++) {
        for (let r = 0; r < 7; r++) {
            const t = shiftDay(start, c * 7 + r);
            if (t > today)
                continue;
            const v = perDay[t] || 0;
            const lvl = v === 0 ? 0 : v < 25 ? 1 : v < 60 ? 2 : v < 120 ? 3 : 4;
            cells += `<rect x="${padL + c * (cell + gap)}" y="${padT + r * (cell + gap)}" width="${cell}" height="${cell}" rx="3" class="cal-cell cal-l${lvl}"><title>${fmtDate(new Date(t).toISOString())}: ${num(v)} pages</title></rect>`;
        }
    }
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMinYMid meet" role="img" aria-label="reading calendar">${cells}</svg>`;
}
// ---------------------------------------------------------------------------
// Book detail + per-book progress chart
// ---------------------------------------------------------------------------
// Full-page book view. Opened by tapping a book card; the phone's back
// button/gesture returns to the list via the #book/<id> history entry.
// History calls are wrapped: they can throw in sandboxed/file:// contexts,
// and the page must still work without them (back button falls back).
let bookReturnView = "reading", bookReturnScroll = 0;
function histPushBook(id) {
    try {
        history.pushState({ bookId: id, fromApp: true }, "", "#book/" + id);
        return true;
    }
    catch (e) {
        return false;
    }
}
function histState() { try {
    return history.state;
}
catch (e) {
    return null;
} }
function histCleanHash() {
    try {
        if (location.hash)
            history.replaceState(null, "", location.pathname + location.search);
    }
    catch (e) { /* sandboxed */ }
}
function openBookPage(book, opts) {
    opts = opts || {};
    currentDetailId = book.id;
    const read = pagesRead(book);
    const pct = book.totalPages ? Math.min(100, Math.round((read / book.totalPages) * 100)) : 0;
    const logs = book.logs.slice().sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    const statusLabels = { want: "Want to read", reading: "Currently reading", finished: "Finished", dnf: "Did not finish" };
    const dates = book.status === "finished" ? (book.finishedAt ? "Finished " + fmtDate(book.finishedAt) : "")
        : book.status === "reading" ? (book.startedAt ? "Started " + fmtDate(book.startedAt) : "") : "";
    const meta = [];
    meta.push(`${FORMAT_ICON[book.format] || "📖"} ${statusLabels[book.status]}${book.rating ? " · " + starsHTML(book.rating) : ""}`);
    if (book.seriesName)
        meta.push(`📚 ${esc(book.seriesName)}${book.seriesNumber ? " #" + book.seriesNumber : ""}`);
    meta.push(`${num(read)}${book.totalPages ? " / " + num(book.totalPages) : ""} ${unitLabel(book)}${book.totalPages ? " · " + pct + "%" : ""}`);
    if (book.publishedYear)
        meta.push(`First published ${book.publishedYear}`);
    if (dates)
        meta.push(dates);
    if (book.readCount > 1)
        meta.push(`Read ${book.readCount}×`);
    if (book.expectation && book.rating) {
        const diff = book.rating - book.expectation;
        meta.push(`🔮 Expected ${starsHTML(book.expectation)} → got ${starsHTML(book.rating)} ${diff > 0 ? "— better than hoped!" : diff < 0 ? "— not quite what you hoped" : "— exactly as expected"}`);
    }
    else if (book.expectation) {
        meta.push(`🔮 Hoping for ${starsHTML(book.expectation)}`);
    }
    if (book.owned)
        meta.push(`🏠 On your home shelf`);
    if (book.lentTo)
        meta.push(`📤 With ${esc(book.lentTo)}${book.lentAt ? " since " + fmtDate(book.lentAt) : ""}`);
    if (book.loanDue)
        meta.push(loanBadgeHTML(book));
    if (book.bookmark)
        meta.push(`🔖 ${book.bookmark.page ? "p." + book.bookmark.page : "Bookmark"}${book.bookmark.note ? " — “" + esc(book.bookmark.note) + "”" : ""}`);
    const quotes = book.quotes || [];
    const journal = (book.journal || []).slice().sort((a, b2) => new Date(b2.date).getTime() - new Date(a.date).getTime());
    const chars = book.characters || [];
    const vocab = book.vocab || [];
    const history = (book.finishHistory || []).filter((f) => f.date);
    $("#detail-body").innerHTML = `
      <div class="detail-top">
        ${coverHTML(book)}
        <div class="detail-info">
          <h4>${esc(book.title)}</h4>
          <p class="by">${esc(book.author) || "Unknown author"}</p>
          <div class="detail-meta">${meta.map((m) => `<span>${m}</span>`).join("")}</div>
          ${chipsHTML(book, false)}
        </div>
      </div>
      <div class="detail-actions">
        ${book.status === "reading" ? `<button class="mini act-main" data-detail-action="log">＋ Log pages</button>
        <button class="mini" data-detail-action="bookmark">🔖 Bookmark</button>
        <button class="mini" data-detail-action="finish">✓ Finish</button>
        <button class="mini" data-detail-action="dnf">✕ DNF</button>` : ""}
        ${book.status === "want" ? `<button class="mini act-main" data-detail-action="start">▶ Start reading</button>` : ""}
        ${book.status === "finished" ? `<button class="mini act-main" data-detail-action="reread">🔁 Read again</button>
        <button class="mini" data-detail-action="rate">★ Rate</button>
        <button class="mini" data-detail-action="recommend">🌟 Recommend</button>` : ""}
        ${book.status === "dnf" ? `<button class="mini act-main" data-detail-action="start">▶ Pick it up again</button>` : ""}
        <button class="mini" data-detail-action="toggle-owned">${book.owned ? "🏠 On my shelf ✓" : "🏠 I own this"}</button>
        <button class="mini" data-detail-action="${book.lentTo ? "lend-return" : "lend"}">${book.lentTo ? "↩ Got it back" : "📤 Lend out"}</button>
        <button class="mini" data-detail-action="spine">📷 Spine photo</button>
        <button class="mini" data-detail-action="share-card">🖼 Share card</button>
        <button class="mini" data-detail-action="export-md">⬇ Journal .md</button>
        <button class="mini" data-detail-action="edit">✎ Edit</button>
        <button class="mini danger" data-detail-action="delete">🗑 Remove</button>
      </div>
      ${book.description ? `<div class="detail-section"><h5>About</h5><p class="detail-desc">${esc(book.description)}</p></div>` : ""}
      ${book.pickReason ? `<div class="detail-section"><h5>💭 Why I picked it up</h5><p class="detail-desc">${esc(book.pickReason)}</p></div>` : ""}
      ${book.dnfReason ? `<div class="detail-section"><h5>🚧 Why I set it aside</h5><p class="detail-desc">${esc(book.dnfReason)}</p></div>` : ""}
      <div class="detail-section">
        <h5>📈 Reading progress</h5>
        <div class="progress-chart">${svgProgress(book)}</div>
      </div>
      <div class="detail-section">
        <h5>📓 Journal (${journal.length})</h5>
        <div class="journal-list">${journal.map((j) => `<div class="journal-entry">
          <div class="j-entry-head"><span class="j-entry-date">${fmtDateTime(j.date)}${j.page ? ` · p.${j.page}` : ""}</span>
          <button class="icon-btn" data-detail-action="del-journal" data-id="${book.id}" data-journal="${j.id}" title="Delete entry">🗑</button></div>
          <p class="j-entry-text">${esc(j.text)}</p>
        </div>`).join("") || `<p class="muted">No entries yet — this is your diary for this book. Thoughts, theories, feelings…</p>`}</div>
        <form id="journal-form" class="quote-form">
          <textarea id="j-text" class="input" rows="2" placeholder="What's happening in the story? What do you think so far?"></textarea>
          <div class="quote-form-row">
            <input type="number" id="j-page" class="input" placeholder="Page #" min="0" max="100000" />
            <button type="submit" class="primary">Add entry</button>
          </div>
        </form>
      </div>
      <div class="detail-section">
        <h5>❝ Quotes &amp; highlights (${quotes.length})</h5>
        <div class="quote-list">${quotes.map((q) => `<div class="quote"><span class="quote-text">“${esc(q.text)}”${q.page ? ` <span class="muted">— p.${q.page}</span>` : ""}</span><button class="icon-btn" data-detail-action="del-quote" data-id="${book.id}" data-quote="${q.id}" title="Delete">🗑</button></div>`).join("") || `<p class="muted">No quotes yet — add a favourite line below.</p>`}</div>
        <form id="quote-form" class="quote-form">
          <textarea id="q-text" class="input" rows="2" placeholder="Paste a quote or highlight…"></textarea>
          <div class="quote-form-row">
            <input type="number" id="q-page" class="input" placeholder="Page #" min="0" max="100000" />
            <button type="submit" class="primary">Add quote</button>
          </div>
        </form>
      </div>
      <div class="detail-section">
        <h5>👥 Characters (${chars.length})</h5>
        <div class="kv-list">${chars.map((c) => `<div class="kv-row"><span class="kv-key">${esc(c.name)}</span><span class="kv-val">${esc(c.desc)}</span><button class="icon-btn" data-detail-action="del-char" data-id="${book.id}" data-char="${c.id}" title="Delete">🗑</button></div>`).join("") || `<p class="muted">Keep track of who's who — handy for big casts and long series.</p>`}</div>
        <form id="char-form" class="kv-form">
          <input type="text" id="char-name" class="input" placeholder="Name" required />
          <input type="text" id="char-desc" class="input" placeholder="Who are they? (your own words)" />
          <button type="submit" class="primary">Add</button>
        </form>
      </div>
      <div class="detail-section">
        <h5>🔤 Vocabulary (${vocab.length})</h5>
        <div class="kv-list">${vocab.map((v) => `<div class="kv-row"><span class="kv-key">${esc(v.word)}</span><span class="kv-val">${esc(v.def)}${v.page ? ` <span class="muted">— p.${v.page}</span>` : ""}</span><button class="icon-btn" data-detail-action="del-vocab" data-id="${book.id}" data-vocab="${v.id}" title="Delete">🗑</button></div>`).join("") || `<p class="muted">New words you met in this book, with what they mean.</p>`}</div>
        <form id="vocab-form" class="kv-form">
          <input type="text" id="vocab-word" class="input" placeholder="Word" required />
          <input type="text" id="vocab-def" class="input" placeholder="Meaning" />
          <input type="number" id="vocab-page" class="input kv-page" placeholder="p." min="0" max="100000" />
          <button type="submit" class="primary">Add</button>
        </form>
      </div>
      ${history.length ? `<div class="detail-section">
        <h5>🔁 Read history</h5>
        <div class="kv-list">${history.map((f, i) => `<div class="kv-row"><span class="kv-key">Read #${i + 1}</span><span class="kv-val">${fmtDate(f.date)}${f.rating ? " · " + starsHTML(f.rating) : ""}</span></div>`).join("")}</div>
      </div>` : ""}
      <div class="detail-section">
        <h5>Sessions (${book.logs.length})</h5>
        <div class="logs detail-logs">
          ${logs.length ? logs.map((l) => `<div class="log-row">
            <span class="l-pages">+${num(l.pages)}${unitShort(book)}</span>
            <span class="l-when">${fmtDateTime(l.date)}${l.minutes ? " · " + l.minutes + "m" : ""}</span>
            <span class="l-note">${l.mood ? l.mood + " " : ""}${l.note ? "“" + esc(l.note) + "”" : ""}</span>
            <span class="log-actions">
              <button data-detail-action="edit-log" data-log="${l.id}" title="Edit log">✎</button>
              <button data-detail-action="del-log" data-log="${l.id}" title="Delete log">🗑</button>
            </span>
          </div>`).join("") : `<p class="muted">No sessions logged yet.</p>`}
        </div>
        <button class="primary add-session" data-detail-action="log">＋ Log a session</button>
      </div>
      ${book.review ? `<div class="detail-section"><h5>My notes</h5><p class="detail-review">${esc(book.review)}</p></div>` : ""}`;
    if (activeView !== "book") {
        bookReturnView = activeView;
        bookReturnScroll = window.scrollY;
    }
    switchView("book");
    if (!opts.keepScroll)
        window.scrollTo(0, 0);
    if (opts.push !== false) {
        const st = histState();
        if (!(st && st.bookId === book.id))
            histPushBook(book.id);
    }
}
function closeBookPage() {
    if (activeView !== "book")
        return;
    switchView(bookReturnView);
    // Restore where you were in the list. Double-rAF: iOS applies its own
    // (now-disabled) scroll handling on popstate a frame late, and the list
    // needs a layout pass before the offset exists.
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, bookReturnScroll)));
}
function goBackFromBook() {
    // If we pushed the #book/<id> entry ourselves, real history.back() keeps
    // the phone's back gesture consistent; otherwise (opened from a direct
    // link) just close and clean the hash.
    const st = histState();
    if (st && st.fromApp)
        history.back();
    else {
        closeBookPage();
        histCleanHash();
    }
}
// Synchronous exit for flows that immediately navigate elsewhere (tag chips
// etc.) — closes the page now and cleans the URL without waiting on popstate.
function leaveBookPage() {
    if (activeView !== "book")
        return;
    closeBookPage();
    histCleanHash();
}
function refreshDetail(force) {
    if (!currentDetailId || activeView !== "book")
        return;
    // The book page holds the journal / quote / character / vocab forms, and this
    // rebuilds all of #detail-body. A background commit — the eReader logs a
    // session every minute, and a sync pull can adopt server data at any moment —
    // would then wipe whatever was half-typed. If a field in there has focus, the
    // page is already showing the user's own edit; leave it be. Anything that
    // needs an immediate redraw (submitting the form) blurs or re-renders anyway.
    const active = document.activeElement;
    if (!force && active && $("#detail-body").contains(active) && /^(input|textarea|select)$/i.test(active.tagName))
        return;
    const b = state.books.find((x) => x.id === currentDetailId);
    if (b)
        openBookPage(b, { push: false, keepScroll: true });
}
// A cumulative pages-over-time line only tells a story once there are a couple
// of days to plot; on day one it's a flat sliver pinned to the bottom of the
// box. Until then, show a clean progress meter toward the goal instead.
function progressMeter(book, logs) {
    const read = logs.reduce((s, l) => s + (Number(l.pages) || 0), 0);
    const total = book.totalPages || 0;
    const unit = unitLabel(book);
    const pct = total ? Math.max(0, Math.min(100, Math.round((read / total) * 100))) : 0;
    const left = total ? Math.max(0, total - read) : 0;
    const startedISO = book.startedAt || logs[0].date;
    const started = !isNaN(new Date(startedISO).getTime()) ? "started " + fmtDate(startedISO) : "";
    const head = total
        ? `<span>${num(read)} / ${num(total)} ${unit}</span><span>${pct}%</span>`
        : `<span>${num(read)} ${unit} read</span><span></span>`;
    const ticks = total ? [25, 50, 75].map((p) => `<span class="pm-tick" style="left:${p}%"></span>`).join("") : "";
    const sub = total
        ? `${num(left)} ${unit} to go${started ? " · " + started : ""}`
        : started;
    return `<div class="progress-meter">
      <div class="pm-head">${head}</div>
      <div class="progress pm-bar">${ticks}<span style="width:${pct}%"></span></div>
      ${sub ? `<p class="gm-sub">${sub}</p>` : ""}
      <p class="pm-note">Log a session on another day to chart your pace and a finish estimate.</p>
    </div>`;
}
function svgProgress(book) {
    const logs = book.logs.slice().filter((l) => !isNaN(new Date(l.date).getTime())).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    if (!logs.length)
        return `<p class="muted">No reading sessions yet — log some pages to see your progress.</p>`;
    const distinctDays = new Set(logs.map((l) => startOfDay(new Date(l.date)))).size;
    if (distinctDays < 2)
        return progressMeter(book, logs);
    const W = 520, H = 200, padL = 44, padR = 16, padT = 14, padB = 30;
    const aw = W - padL - padR, ah = H - padT - padB;
    let cum = 0;
    const pts = logs.map((l) => { cum += Number(l.pages) || 0; return { t: new Date(l.date).getTime(), y: cum, date: l.date }; });
    const total = book.totalPages || cum, maxY = Math.max(total, cum, 1);
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t, span = t1 - t0;
    const xOf = (t, i) => span > 0 ? padL + ((t - t0) / span) * aw : padL + (pts.length === 1 ? aw : (i / (pts.length - 1)) * aw);
    const yOf = (v) => padT + ah - (v / maxY) * ah, baseY = padT + ah;
    const linePath = pts.map((p, i) => (i ? "L" : "M") + xOf(p.t, i).toFixed(1) + " " + yOf(p.y).toFixed(1)).join(" ");
    const areaPath = `M${xOf(pts[0].t, 0).toFixed(1)} ${baseY.toFixed(1)} ` + pts.map((p, i) => "L" + xOf(p.t, i).toFixed(1) + " " + yOf(p.y).toFixed(1)).join(" ") + ` L${xOf(t1, pts.length - 1).toFixed(1)} ${baseY.toFixed(1)} Z`;
    const dots = pts.map((p, i) => `<circle class="prog-dot" cx="${xOf(p.t, i).toFixed(1)}" cy="${yOf(p.y).toFixed(1)}" r="3.5"><title>${fmtDate(p.date)}: ${num(p.y)}${book.totalPages ? " / " + num(book.totalPages) : ""} ${unitLabel(book)}</title></circle>`).join("");
    let target = "";
    if (book.totalPages) {
        const ty = yOf(book.totalPages);
        target = `<line class="prog-target" x1="${padL}" y1="${ty.toFixed(1)}" x2="${W - padR}" y2="${ty.toFixed(1)}"/><text class="prog-axis" x="${W - padR}" y="${(ty - 4).toFixed(1)}" text-anchor="end" font-size="9">goal ${num(book.totalPages)}${unitShort(book)}</text>`;
    }
    const axis = `<line x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}" stroke="var(--line)" stroke-width="1"/>`
        + `<text class="prog-axis" x="${padL - 6}" y="${(padT + 4).toFixed(1)}" text-anchor="end" font-size="9">${num(maxY)}</text>`
        + `<text class="prog-axis" x="${padL - 6}" y="${baseY.toFixed(1)}" text-anchor="end" font-size="9">0</text>`
        + `<text class="prog-axis" x="${padL}" y="${H - 10}" font-size="9">${fmtDate(pts[0].date)}</text>`
        + (pts.length > 1 ? `<text class="prog-axis" x="${W - padR}" y="${H - 10}" text-anchor="end" font-size="9">${fmtDate(pts[pts.length - 1].date)}</text>` : "");
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="reading progress over time">${axis}${target}<path class="prog-area" d="${areaPath}"/><path class="prog-line" d="${linePath}"/>${dots}</svg>`;
}
// ---------------------------------------------------------------------------
// Bookshelf Wrapped — the year as a tap-through story (src/wrapped.ts)
// ---------------------------------------------------------------------------
// Took over from the Year in Review modal: the same numbers and more, plus a
// story-sized image per slide. The year's journal export moved into its last slide.
//
// Where it lives: all of December, a banner at the top of the Reading tab (the
// page the app opens on) that stays put until 31 December, opened or not. From
// 1 January the banner is gone and the year's Wrapped is the Stats button's
// (Progress › Stats) until the next December brings a new one.
/** This year's Wrapped in December; the year before, the rest of the time. */
function wrappedDefaultYear(now = new Date()) { return now.getMonth() === 11 ? now.getFullYear() : now.getFullYear() - 1; }
let wrappedOpening = false;
async function openWrapped(year) {
    if (wrappedOpening)
        return;
    wrappedOpening = true;
    try {
        const W = await loadWrapped();
        const now = new Date();
        const goal = state.settings.goal;
        const factsFor = (y) => W.wrappedYear(state.books, goal, y, now);
        const years = W.yearsWithReading(state.books).filter((y) => factsFor(y).hasData);
        let facts = factsFor(year ?? wrappedDefaultYear(now));
        // Nothing in the default year (someone who only started this year): open
        // the newest year that has something rather than an empty story.
        if (!facts.hasData && year === undefined && years.length)
            facts = factsFor(years[0]);
        if (!facts.hasData) {
            toast("📚", "Nothing to wrap yet", "Finish a book or log some pages and your Wrapped will be waiting.");
            return;
        }
        const shown = facts.year;
        W.showWrapped($("#wrapped"), facts, {
            name: sharerName(),
            appTitle: appTitle(),
            years,
            goalYear: now.getMonth() === 0 ? now.getFullYear() : null,
            toast,
            download: downloadFileBlob,
            exportMarkdown: (y) => { downloadText("my-" + y + "-in-books.md", yearMarkdown(y)); toast("⬇️", "Year journal exported", y + " as Markdown"); },
            openYear: (y) => { openWrapped(y); },
            setGoal: () => {
                switchView("goals");
                $("#goal-year").value = String(shown + 1);
                $("#goal-target").focus();
            },
            onClose: () => { },
        });
    }
    catch (e) {
        // Only a failed module fetch lands here (offline before it was ever cached).
        toast("⚠️", "Couldn't open Wrapped", "Check your connection and try again.");
    }
    finally {
        wrappedOpening = false;
    }
}
/** December: the year whose Wrapped the banner offers. Any other month: 0. */
function wrappedBannerYear(now = new Date()) { return now.getMonth() === 11 ? now.getFullYear() : 0; }
/** The December banner on the Reading tab. No close button and no "seen"
 *  state on purpose: it stays until 31 December, then hands over to Stats. */
function renderWrappedBanner() {
    const el = $("#wrapped-banner");
    if (!el)
        return;
    const y = wrappedBannerYear();
    const show = !!y && (booksFinishedInYear(y) > 0 || pagesReadInYear(y) > 0);
    el.hidden = !show;
    el.innerHTML = show ? `
      <button class="wb-open" data-wrapped-open="${y}">
        <span class="wb-spark" aria-hidden="true">✨</span>
        <span class="wb-text"><strong>Your ${y} Wrapped is here</strong><small>Your year in books, one slide at a time. Here until 31 December, then in Progress › Stats.</small></span>
        <span class="wb-go" aria-hidden="true">→</span>
      </button>` : "";
}
// ---------------------------------------------------------------------------
// Keepsakes: downloads, markdown journals, shareable cards, monthly recap
// ---------------------------------------------------------------------------
// The anchor has to be IN the document for the click to count in Firefox, and
// the object URL must outlive the click — revoking it synchronously afterwards
// races the download and loses it in Safari/Firefox. Tear both down on a later
// task instead.
function downloadFileBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 30000);
}
function downloadText(name, text) { downloadFileBlob(name, new Blob([text], { type: "text/markdown;charset=utf-8" })); }
function slugify(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "book"; }
function appTitle() { return $("#app-title") ? $("#app-title").textContent : "Enkela's Bookshelf"; }
function bookMarkdown(b) {
    const lines = [`# ${b.title}`, ""];
    if (b.author)
        lines.push(`*by ${b.author}*`, "");
    const meta = [];
    if (b.rating)
        meta.push(`Rating: ${fmtRating(b.rating)}★`);
    if (b.expectation)
        meta.push(`Expected: ${fmtRating(b.expectation)}★`);
    if (b.status === "finished" && b.finishedAt)
        meta.push(`Finished: ${fmtDate(b.finishedAt)}`);
    if (b.readCount > 1)
        meta.push(`Read ${b.readCount}×`);
    if (b.totalPages)
        meta.push(`${num(b.totalPages)} ${unitLabel(b)}`);
    if (b.seriesName)
        meta.push(`${b.seriesName}${b.seriesNumber ? " #" + b.seriesNumber : ""}`);
    if (meta.length)
        lines.push(meta.join(" · "), "");
    if (b.pickReason)
        lines.push(`## Why I picked it up`, "", b.pickReason, "");
    if (b.review)
        lines.push(`## My review`, "", b.review, "");
    if (b.dnfReason)
        lines.push(`## Why I set it aside`, "", b.dnfReason, "");
    if ((b.journal || []).length) {
        lines.push(`## Journal`, "");
        b.journal.slice().sort((x, y) => new Date(x.date).getTime() - new Date(y.date).getTime())
            .forEach((j) => lines.push(`- **${fmtDate(j.date)}**${j.page ? ` (p.${j.page})` : ""} — ${j.text}`));
        lines.push("");
    }
    if ((b.quotes || []).length) {
        lines.push(`## Quotes & highlights`, "");
        b.quotes.forEach((q) => lines.push(`> ${q.text}${q.page ? ` — p.${q.page}` : ""}`, ""));
    }
    if ((b.characters || []).length) {
        lines.push(`## Characters`, "");
        b.characters.forEach((c) => lines.push(`- **${c.name}**${c.desc ? ` — ${c.desc}` : ""}`));
        lines.push("");
    }
    if ((b.vocab || []).length) {
        lines.push(`## Vocabulary`, "");
        b.vocab.forEach((v) => lines.push(`- **${v.word}**${v.page ? ` (p.${v.page})` : ""}${v.def ? ` — ${v.def}` : ""}`));
        lines.push("");
    }
    if (b.logs.length) {
        lines.push(`## Reading sessions`, "");
        b.logs.slice().sort((x, y) => new Date(x.date).getTime() - new Date(y.date).getTime())
            .forEach((l) => lines.push(`- ${fmtDateTime(l.date)}: ${num(l.pages)} ${unitLabel(b)}${l.minutes ? `, ${l.minutes} min` : ""}${l.mood ? " " + l.mood : ""}${l.note ? ` — “${l.note}”` : ""}`));
        lines.push("");
    }
    lines.push("---", `*Exported from ${appTitle()} on ${fmtDate(new Date().toISOString())}*`);
    return lines.join("\n");
}
function yearMarkdown(year) {
    const finished = booksFinished().filter((b) => b.finishedAt && new Date(b.finishedAt).getFullYear() === year)
        .sort((a, b) => new Date(a.finishedAt).getTime() - new Date(b.finishedAt).getTime());
    const lines = [`# My ${year} in books`, "", `${finished.length} books · ${num(pagesReadInYear(year))} pages`, ""];
    finished.forEach((b) => {
        lines.push(`## ${b.title}${b.author ? ` — ${b.author}` : ""}`, "");
        const meta = [`Finished ${fmtDate(b.finishedAt)}`];
        if (b.rating)
            meta.push(`${fmtRating(b.rating)}★`);
        lines.push(meta.join(" · "), "");
        if (b.review)
            lines.push(b.review, "");
        (b.quotes || []).slice(0, 3).forEach((q) => lines.push(`> ${q.text}${q.page ? ` — p.${q.page}` : ""}`, ""));
    });
    lines.push("---", `*Exported from ${appTitle()}*`);
    return lines.join("\n");
}
// --- Shareable card images (canvas → PNG download) ---
function loadImage(url) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = url;
    });
}
function wrapText(ctx, text, x, y, maxW, lh, maxLines) {
    const words = String(text).split(/\s+/);
    let line = "", lines = 0;
    for (let i = 0; i < words.length; i++) {
        const test = line ? line + " " + words[i] : words[i];
        if (ctx.measureText(test).width > maxW && line) {
            if (lines + 1 >= maxLines) {
                ctx.fillText(line.replace(/.{3}$/, "") + "…", x, y);
                return y + lh;
            }
            ctx.fillText(line, x, y);
            y += lh;
            lines++;
            line = words[i];
        }
        else
            line = test;
    }
    if (line) {
        ctx.fillText(line, x, y);
        y += lh;
    }
    return y;
}
function drawStars(ctx, rating, x, y, size) {
    ctx.font = `${size}px serif`;
    for (let i = 1; i <= 5; i++) {
        const sx = x + (i - 1) * (size + 6);
        ctx.fillStyle = rating >= i - 0.5 ? "#c98a4b" : "#e7d3bd";
        ctx.fillText("★", sx, y);
        if (rating >= i - 0.5 && rating < i) {
            // half star: repaint the right half in the soft colour
            ctx.save();
            ctx.beginPath();
            ctx.rect(sx + size / 2, y - size, size / 2 + 4, size * 1.3);
            ctx.clip();
            ctx.fillStyle = "#e7d3bd";
            ctx.fillText("★", sx, y);
            ctx.restore();
        }
    }
}
async function shareBookCard(b) {
    const W = 1000, H = 1400;
    const cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#fbf7ef");
    g.addColorStop(1, "#efe2ca");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#c98a4b";
    ctx.lineWidth = 5;
    ctx.strokeRect(42, 42, W - 84, H - 84);
    ctx.strokeStyle = "rgba(201,138,75,.45)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(56, 56, W - 112, H - 112);
    const cw = 320, ch = 470, cx = (W - cw) / 2, cy = 110;
    let drewCover = false;
    if (b.coverUrl) {
        try {
            const img = await loadImage(b.coverUrl);
            ctx.save();
            ctx.shadowColor = "rgba(60,40,20,.4)";
            ctx.shadowBlur = 34;
            ctx.shadowOffsetY = 14;
            ctx.drawImage(img, cx, cy, cw, ch);
            ctx.restore();
            drewCover = true;
        }
        catch (e) { /* CORS or broken cover — fall back */ }
    }
    if (!drewCover) {
        const hue = hashHue(b.title + b.author);
        ctx.save();
        ctx.shadowColor = "rgba(60,40,20,.4)";
        ctx.shadowBlur = 34;
        ctx.shadowOffsetY = 14;
        ctx.fillStyle = `hsl(${hue}, 38%, 42%)`;
        ctx.fillRect(cx, cy, cw, ch);
        ctx.restore();
        ctx.fillStyle = "rgba(255,255,255,.92)";
        ctx.font = "italic 30px Georgia, serif";
        ctx.textAlign = "center";
        wrapText(ctx, b.title, cx + cw / 2, cy + ch / 2 - 20, cw - 60, 38, 5);
        ctx.textAlign = "left";
    }
    let y = cy + ch + 90;
    ctx.textAlign = "center";
    ctx.fillStyle = "#2c2722";
    ctx.font = "600 52px Georgia, serif";
    y = wrapText(ctx, b.title, W / 2, y, W - 220, 60, 2);
    if (b.author) {
        ctx.fillStyle = "#6b6258";
        ctx.font = "italic 32px Georgia, serif";
        ctx.fillText("by " + b.author, W / 2, y + 8);
        y += 56;
    }
    if (b.rating) {
        ctx.textAlign = "left";
        const sw = 5 * 52 + 4 * 6;
        drawStars(ctx, b.rating, (W - sw) / 2, y + 40, 52);
        y += 80;
        ctx.textAlign = "center";
    }
    ctx.fillStyle = "#6b6258";
    ctx.font = "26px Georgia, serif";
    const bits = [];
    if (b.status === "finished" && b.finishedAt)
        bits.push("Finished " + fmtDate(b.finishedAt));
    if (b.totalPages)
        bits.push(num(b.totalPages) + " " + unitLabel(b));
    if (b.readCount > 1)
        bits.push("read " + b.readCount + "×");
    if (bits.length) {
        ctx.fillText(bits.join("  ·  "), W / 2, y + 16);
        y += 60;
    }
    const quote = (b.quotes || [])[0];
    if (quote && y < H - 300) {
        ctx.fillStyle = "#9c5b3a";
        ctx.font = "72px Georgia, serif";
        ctx.fillText("“", W / 2, y + 60);
        ctx.fillStyle = "#4a4238";
        ctx.font = "italic 30px Georgia, serif";
        y = wrapText(ctx, quote.text, W / 2, y + 100, W - 260, 42, 4) + 10;
    }
    ctx.fillStyle = "#9c5b3a";
    ctx.font = "600 26px Georgia, serif";
    ctx.fillText("📚 " + appTitle(), W / 2, H - 90);
    try {
        cv.toBlob((blob) => {
            if (!blob) {
                toast("⚠️", "Couldn't create the card", "The cover image blocked export — try removing it.");
                return;
            }
            downloadFileBlob(slugify(b.title) + "-card.png", blob);
            toast("🖼", "Book card saved", "A shareable image of “" + b.title + "”");
        }, "image/png");
    }
    catch (e) {
        toast("⚠️", "Couldn't create the card", "The cover image blocked export.");
    }
}
// "My reading right now" keepsake — a shareable snapshot of the whole shelf.
async function shareSnapshotCard() {
    const W = 1000, H = 1000;
    const cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#fbf7ef");
    g.addColorStop(1, "#efe2ca");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#c98a4b";
    ctx.lineWidth = 5;
    ctx.strokeRect(42, 42, W - 84, H - 84);
    ctx.textAlign = "center";
    ctx.fillStyle = "#9c5b3a";
    ctx.font = "600 46px Georgia, serif";
    ctx.fillText("📚 " + appTitle(), W / 2, 135);
    ctx.fillStyle = "#6b6258";
    ctx.font = "italic 30px Georgia, serif";
    ctx.fillText("My reading, right now", W / 2, 185);
    const streak = readingStreak();
    const stats = [
        [num(booksFinished().length), "books read"],
        [num(totalPagesRead()), "pages"],
        [num(state.books.filter((b) => b.status === "reading").length), "reading now"],
        [num(streak.current), "day streak"],
        [num(state.books.filter((b) => b.owned).length), "owned"],
        [num(state.books.filter((b) => b.status === "want").length), "on the list"],
    ];
    const cols = 2, cellW = (W - 160) / cols, startX = 80, startY = 320, rowH = 200;
    stats.forEach((s, i) => {
        const cxp = startX + (i % cols) * cellW + cellW / 2;
        const cyp = startY + Math.floor(i / cols) * rowH;
        ctx.fillStyle = "#9c5b3a";
        ctx.font = "700 76px Georgia, serif";
        ctx.fillText(s[0], cxp, cyp);
        ctx.fillStyle = "#6b6258";
        ctx.font = "26px Georgia, serif";
        ctx.fillText(s[1], cxp, cyp + 42);
    });
    const genre = {};
    booksFinished().forEach((b) => (b.tags || []).forEach((t) => { genre[t] = (genre[t] || 0) + 1; }));
    const top = Object.keys(genre).sort((a, b) => genre[b] - genre[a])[0];
    if (top) {
        ctx.fillStyle = "#4a4238";
        ctx.font = "italic 30px Georgia, serif";
        ctx.fillText("Favourite genre: " + top, W / 2, H - 135);
    }
    ctx.fillStyle = "#9c5b3a";
    ctx.font = "600 24px Georgia, serif";
    ctx.fillText(new Date().toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }), W / 2, H - 85);
    ctx.textAlign = "left";
    try {
        cv.toBlob((blob) => {
            if (!blob) {
                toast("⚠️", "Couldn't create the card", "");
                return;
            }
            downloadFileBlob("my-reading-snapshot.png", blob);
            toast("📸", "Snapshot saved", "A shareable picture of your reading right now");
        }, "image/png");
    }
    catch (e) {
        toast("⚠️", "Couldn't create the card", "");
    }
}
// --- Gift list ---------------------------------------------------------------
// Share the Want-to-Read books you don't own yet, so someone can buy them for
// you. Two ways out: a PNG card, or a self-contained #gift/… link that renders
// a read-only wishlist (with buy-search links) when a friend opens it.
/** Want-to-Read books not already on the home shelf — the giftable ones. */
function giftEligible() {
    return state.books
        .filter((b) => b.status === "want" && !b.owned)
        .sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime());
}
/** First name to sign the wishlist with — account name, else the shelf title. */
function sharerName() {
    const full = (auth && auth.user && auth.user.fullName || "").trim();
    if (full)
        return full.split(/\s+/)[0];
    const m = /^(.*?)'s Bookshelf$/.exec(appTitle() || "");
    return (m && m[1]) || "A reader";
}
// URL-safe base64 of a UTF-8 string (payload rides in the link fragment).
function b64urlEncode(s) {
    let bin = "";
    new TextEncoder().encode(s).forEach((c) => (bin += String.fromCharCode(c)));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s) {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function giftListUrl(books) {
    if (!/^https?:/.test(location.protocol))
        return ""; // file:// has no shareable origin
    const payload = { v: 1, n: sharerName(), b: books.map((b) => [b.title, b.author || "", b.isbn || ""]) };
    return location.origin + location.pathname + "#gift/" + b64urlEncode(JSON.stringify(payload));
}
function openGiftList() {
    const books = giftEligible();
    const box = $("#giftlist-books");
    const none = books.length === 0;
    box.innerHTML = none
        ? `<p class="empty">Every book on your Want-to-Read list is already marked as owned (🏠). Add books you don't own yet and they'll show up here to gift.</p>`
        : books.map((b) => `
        <label class="giftlist-book">
          <input type="checkbox" class="giftlist-check" data-id="${esc(b.id)}" checked>
          <span class="giftlist-book-main"><strong>${esc(b.title)}</strong>${b.author ? ` <span class="muted">— ${esc(b.author)}</span>` : ""}</span>
        </label>`).join("");
    $("#btn-giftlist-image").disabled = none;
    $("#btn-giftlist-link").disabled = none;
    showModal("giftlist-modal");
}
/** The eligible books whose checkbox is ticked in the composer. */
function selectedGiftBooks() {
    const ids = $$(".giftlist-check").filter((c) => c.checked).map((c) => c.dataset.id);
    return giftEligible().filter((b) => ids.indexOf(b.id) >= 0);
}
function toBlobAsync(cv) {
    return new Promise((resolve) => { try {
        cv.toBlob(resolve, "image/png");
    }
    catch (e) {
        resolve(null);
    } });
}
function drawGiftCard(books) {
    const W = 1000, marginX = 74, headerH = 300, rowH = 96, footerH = 150;
    const shown = books.slice(0, 40), extra = books.length - shown.length;
    const H = headerH + shown.length * rowH + footerH;
    const cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#fbf7ef");
    g.addColorStop(1, "#efe2ca");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#c98a4b";
    ctx.lineWidth = 5;
    ctx.strokeRect(42, 42, W - 84, H - 84);
    ctx.strokeStyle = "rgba(201,138,75,.45)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(56, 56, W - 112, H - 112);
    ctx.textAlign = "center";
    ctx.fillStyle = "#9c5b3a";
    ctx.font = "600 60px Georgia, serif";
    ctx.fillText("🎁 Books I'd love", W / 2, 150);
    ctx.fillText("to be gifted", W / 2, 218);
    ctx.fillStyle = "#6b6258";
    ctx.font = "italic 30px Georgia, serif";
    ctx.fillText(sharerName() + "'s reading wishlist", W / 2, 268);
    ctx.textAlign = "left";
    shown.forEach((b, i) => {
        const y = headerH + i * rowH;
        ctx.fillStyle = "#c98a4b";
        ctx.font = "600 30px Georgia, serif";
        ctx.textAlign = "right";
        ctx.fillText(String(i + 1) + ".", marginX + 34, y + 34);
        ctx.textAlign = "left";
        ctx.fillStyle = "#2c2722";
        ctx.font = "600 34px Georgia, serif";
        const tx = marginX + 56, maxW = W - tx - marginX;
        let ty = y + 34;
        ctx.fillText(clampText(ctx, b.title, maxW), tx, ty);
        ty += 38;
        if (b.author) {
            ctx.fillStyle = "#6b6258";
            ctx.font = "italic 26px Georgia, serif";
            ctx.fillText(clampText(ctx, "by " + b.author, maxW), tx, ty);
        }
        ctx.strokeStyle = "rgba(201,138,75,.25)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(marginX, y + rowH - 14);
        ctx.lineTo(W - marginX, y + rowH - 14);
        ctx.stroke();
    });
    ctx.textAlign = "center";
    ctx.fillStyle = "#6b6258";
    ctx.font = "italic 26px Georgia, serif";
    if (extra > 0)
        ctx.fillText("…and " + extra + " more", W / 2, H - footerH + 60);
    ctx.fillStyle = "#9c5b3a";
    ctx.font = "600 26px Georgia, serif";
    ctx.fillText("📚 " + appTitle(), W / 2, H - 78);
    ctx.textAlign = "left";
    return cv;
}
/** Truncate to one line with an ellipsis at the given pixel width. */
function clampText(ctx, text, maxW) {
    let s = String(text);
    if (ctx.measureText(s).width <= maxW)
        return s;
    while (s.length > 1 && ctx.measureText(s + "…").width > maxW)
        s = s.slice(0, -1);
    return s.replace(/\s+$/, "") + "…";
}
async function shareGiftListImage() {
    const books = selectedGiftBooks();
    if (!books.length) {
        toast("📋", "Pick at least one book", "Tick the books you'd like to include.");
        return;
    }
    const blob = await toBlobAsync(drawGiftCard(books));
    if (!blob) {
        toast("⚠️", "Couldn't create the image", "");
        return;
    }
    const file = new File([blob], "gift-list.png", { type: "image/png" });
    const text = sharerName() + "'s reading wishlist — " + books.length + " book" + (books.length === 1 ? "" : "s");
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
            await navigator.share({ files: [file], title: "Books I'd love to be gifted", text });
            return;
        }
        catch (e) {
            if (e && e.name === "AbortError")
                return; /* fall through to download */
        }
    }
    downloadFileBlob("gift-list.png", blob);
    toast("🖼", "Wishlist image saved", "Send it to whoever's spoiling you.");
}
async function shareGiftListLink() {
    const books = selectedGiftBooks();
    if (!books.length) {
        toast("📋", "Pick at least one book", "Tick the books you'd like to include.");
        return;
    }
    const url = giftListUrl(books);
    const text = sharerName() + "'s reading wishlist — " + books.length + " book" + (books.length === 1 ? "" : "s");
    if (url && navigator.share) {
        try {
            await navigator.share({ title: "Books I'd love to be gifted", text, url });
            return;
        }
        catch (e) {
            if (e && e.name === "AbortError")
                return; /* fall through to clipboard */
        }
    }
    const body = url ? text + "\n" + url
        : text + "\n\n" + books.map((b, i) => `${i + 1}. ${b.title}${b.author ? " — " + b.author : ""}`).join("\n");
    try {
        await navigator.clipboard.writeText(body);
        toast("📋", "Wishlist copied", url ? "Send the link to a friend." : "Paste it to a friend.");
    }
    catch (e) {
        toast("ℹ️", "Your wishlist", body);
    }
}
// Buy-search links a gift-giver can act on — ISBN when we have it, else title+author.
function buyLinks(title, author, isbn) {
    const q = (isbn || (title + " " + author)).trim();
    const e = encodeURIComponent(q);
    return [
        { label: "Bookshop.org", url: "https://bookshop.org/search?keywords=" + e },
        { label: "Amazon", url: "https://www.amazon.com/s?k=" + e + "&i=stripbooks" },
        { label: "Google Books", url: "https://www.google.com/search?tbm=bks&q=" + e },
    ];
}
/** Render a wishlist a friend opened via a #gift/… link (read-only). */
function openReceivedGiftList(payload) {
    const name = (payload.n || "A reader").trim();
    const books = Array.isArray(payload.b) ? payload.b : [];
    $("#giftgot-title").textContent = "🎁 " + name + "'s wishlist";
    $("#giftgot-body").innerHTML =
        `<p class="muted">${esc(name)} would love to be gifted ${books.length === 1 ? "this book" : "any of these " + books.length + " books"}. Tap a title to find it in a shop.</p>` +
            `<div class="giftgot-list">` + books.map(([title, author, isbn]) => {
            const links = buyLinks(title || "", author || "", isbn || "");
            return `<div class="giftgot-book">
        <div class="giftgot-book-main"><strong>${esc(title)}</strong>${author ? `<span class="muted"> — ${esc(author)}</span>` : ""}</div>
        <div class="giftgot-buy">${links.map((l) => `<a class="mini" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join("")}</div>
      </div>`;
        }).join("") + `</div>`;
    showModal("giftgot-modal");
}
function maybeOpenGiftLink() {
    const m = (location.hash || "").match(/^#gift\/(.+)$/);
    if (!m)
        return;
    histCleanHash();
    try {
        const payload = JSON.parse(b64urlDecode(m[1]));
        if (payload && Array.isArray(payload.b))
            openReceivedGiftList(payload);
    }
    catch (e) {
        toast("⚠️", "Couldn't open that wishlist", "The link looks incomplete.");
    }
}
// --- Monthly wrap-up ---
function monthLogs(y, m) {
    const logs = [];
    state.books.forEach((b) => b.logs.forEach((l) => {
        const d = new Date(l.date);
        if (!isNaN(d.getTime()) && d.getFullYear() === y && d.getMonth() === m)
            logs.push({ d, pages: Number(l.pages) || 0, minutes: Number(l.minutes) || 0 });
    }));
    return logs;
}
function openMonthlyRecap(y, m) {
    const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const logs = monthLogs(y, m);
    const finished = booksFinished().filter((b) => { const d = new Date(b.finishedAt); return b.finishedAt && d.getFullYear() === y && d.getMonth() === m; });
    const pages = logs.reduce((s, l) => s + l.pages, 0);
    const minutes = logs.reduce((s, l) => s + l.minutes, 0);
    const days = new Set(logs.map((l) => startOfDay(l.d))).size;
    const perDay = {};
    logs.forEach((l) => { const k = startOfDay(l.d); perDay[k] = (perDay[k] || 0) + l.pages; });
    const best = Object.values(perDay).reduce((mx, v) => Math.max(mx, v), 0);
    const genres = {};
    finished.forEach((b) => (b.tags || []).forEach((t) => genres[t] = (genres[t] || 0) + 1));
    const topGenre = Object.keys(genres).sort((a, b) => genres[b] - genres[a])[0];
    const now = new Date();
    const isCurrent = y === now.getFullYear() && m === now.getMonth();
    const prev = new Date(y, m - 1, 1), next = new Date(y, m + 1, 1);
    const tile = (n, l) => `<div class="yr-tile"><div class="yr-num">${n}</div><div class="yr-lbl">${l}</div></div>`;
    $("#month-title").textContent = "📅 " + MONTHS[m] + " " + y;
    $("#month-body").innerHTML = `
      <div class="yr-nav">
        <button class="ghost" data-month-nav="${prev.getFullYear()}-${prev.getMonth()}">◀ ${MONTHS[prev.getMonth()]}</button>
        <strong>${MONTHS[m]} ${y}</strong>
        <button class="ghost" data-month-nav="${next.getFullYear()}-${next.getMonth()}"${isCurrent ? " disabled" : ""}>${MONTHS[next.getMonth()]} ▶</button>
      </div>
      ${(logs.length || finished.length) ? `
      <div class="yr-tiles">
        ${tile(num(finished.length), "books finished")}
        ${tile(num(pages), "pages read")}
        ${tile(minutes ? num(minutes) + "m" : "—", "time logged")}
        ${tile(num(days), "days reading")}
        ${tile(num(best), "best day (pages)")}
        ${tile(topGenre ? esc(topGenre) : "—", "top genre")}
      </div>
      ${finished.length ? `<div class="yr-highlight"><h5>Finished this month</h5>${finished.map((b) => `<div class="yr-book">${coverHTML(b)}<div><strong>${esc(b.title)}</strong><br><span class="muted">${esc(b.author)}</span>${b.rating ? "<br>" + starsHTML(b.rating) : ""}</div></div>`).join("")}</div>` : ""}
      ` : `<p class="empty">No reading logged in ${MONTHS[m]} ${y}.</p>`}`;
    showModal("month-modal");
}
function maybeShowMonthlyRecap() {
    const curMonth = new Date().toISOString().slice(0, 7);
    let lastSeen = null;
    try {
        lastSeen = localStorage.getItem("enkelas-last-recap");
    }
    catch (e) { /* ignore */ }
    try {
        localStorage.setItem("enkelas-last-recap", curMonth);
    }
    catch (e) { /* ignore */ }
    if (!lastSeen || lastSeen === curMonth)
        return;
    const prev = new Date();
    prev.setDate(1);
    prev.setMonth(prev.getMonth() - 1);
    if (monthLogs(prev.getFullYear(), prev.getMonth()).length) {
        setTimeout(() => { openMonthlyRecap(prev.getFullYear(), prev.getMonth()); toast("📅", "Your month in books", "Here's your " + prev.toLocaleDateString(undefined, { month: "long" }) + " recap!"); }, 900);
    }
}
// ---------------------------------------------------------------------------
// Journey timeline — your whole reading life as one scrolling story
// ---------------------------------------------------------------------------
function journeyEvents() { return derived("journeyEvents", journeyEventsUncached); }
function journeyEventsUncached() {
    const ev = [];
    state.books.forEach((b) => {
        if (b.addedAt)
            ev.push({ t: b.addedAt, icon: "➕", title: `Added “${b.title}”`, sub: b.pickReason ? "💭 " + b.pickReason : "", id: b.id });
        if (b.startedAt && b.status !== "want")
            ev.push({ t: b.startedAt, icon: "▶️", title: `Started “${b.title}”`, sub: "", id: b.id });
        b.logs.forEach((l) => ev.push({
            t: l.date, icon: "📖",
            title: `Read ${num(l.pages)} ${unitLabel(b)} of “${b.title}”`,
            sub: [l.mood, l.minutes ? l.minutes + " min" : "", l.note ? "“" + l.note + "”" : ""].filter(Boolean).join(" · "),
            id: b.id,
        }));
        (b.journal || []).forEach((j) => ev.push({ t: j.date, icon: "📓", title: `Journal — “${b.title}”`, sub: (j.page ? "p." + j.page + " · " : "") + j.text, id: b.id }));
        (b.quotes || []).forEach((q) => { if (q.at)
            ev.push({ t: q.at, icon: "❝", title: `Saved a quote from “${b.title}”`, sub: "“" + q.text + "”", id: b.id }); });
        const history = (b.finishHistory || []).filter((f) => f.date);
        history.forEach((f, i) => ev.push({ t: f.date, icon: "🏁", title: (i > 0 ? "Re-read" : "Finished") + ` “${b.title}”`, sub: f.rating ? "Rated " + fmtRating(f.rating) + "★" : "", id: b.id }));
        if (b.status === "finished" && b.finishedAt && !history.length)
            ev.push({ t: b.finishedAt, icon: "🏁", title: `Finished “${b.title}”`, sub: b.rating ? "Rated " + fmtRating(b.rating) + "★" : "", id: b.id });
        if (b.status === "dnf" && b.finishedAt)
            ev.push({ t: b.finishedAt, icon: "🚧", title: `Set aside “${b.title}”`, sub: b.dnfReason ? "“" + b.dnfReason + "”" : "", id: b.id });
    });
    return ev.filter((e) => e.t && !isNaN(new Date(e.t).getTime())).sort((a, b) => new Date(b.t).getTime() - new Date(a.t).getTime());
}
function ownedCardHTML(b) {
    const statusLabels = { want: "📌 Want to read", reading: "📖 Reading now", finished: "✓ Read", dnf: "✕ Set aside" };
    return `<article class="book-card lib-card" data-id="${b.id}">
      ${coverHTML(b)}
      <h3 class="book-title">${fmtIcon(b)}${esc(b.title)}</h3>
      <p class="book-author">${esc(b.author) || "Unknown author"}${seriesLabel(b)}</p>
      <p class="lib-date">${statusLabels[b.status] || ""} ${lentBadgeHTML(b)}</p>
      ${b.location ? `<p class="own-loc">📍 ${esc(b.location)}</p>` : ""}
    </article>`;
}
function renderOwned() {
    const owned = state.books.filter((b) => b.owned);
    const q = ownedQuery;
    // Personal library map: filter by where the book physically lives.
    const locs = allLocations();
    const locSel = $("#owned-location");
    if (locSel) {
        locSel.hidden = locs.length === 0;
        if (ownedLocation && !locs.some((l) => l.toLowerCase() === ownedLocation.toLowerCase()))
            ownedLocation = "";
        locSel.innerHTML = `<option value="">📍 Anywhere</option>` + locs.map((l) => `<option value="${esc(l)}">📍 ${esc(l)}</option>`).join("");
        locSel.value = ownedLocation;
    }
    // "Bought but haven't touched" — owned, not started, nothing logged.
    const isUnread = (b) => b.status !== "finished" && b.status !== "dnf" && pagesRead(b) === 0;
    const unreadCount = owned.filter(isUnread).length;
    const ub = $("#owned-unread-btn");
    if (ub) {
        ub.hidden = owned.length === 0;
        ub.setAttribute("aria-pressed", ownedUnreadOnly ? "true" : "false");
        ub.classList.toggle("active", ownedUnreadOnly);
        ub.textContent = ownedUnreadOnly ? "📖 Unread only ✓" : `📖 Unread (${unreadCount})`;
    }
    const list = owned
        .filter((b) => bookMatches(b, q))
        .filter((b) => !ownedLocation || (b.location || "").toLowerCase() === ownedLocation.toLowerCase())
        .filter((b) => !ownedUnreadOnly || isUnread(b))
        .sort((a, b) => a.title.localeCompare(b.title));
    // While searching, also surface books she KNOWS but doesn't own — read via
    // library, ebooks, wishlist — so "have I read this?" is answered in the shop too.
    const elsewhere = q ? state.books.filter((b) => !b.owned && bookMatches(b, q)).sort((a, b) => a.title.localeCompare(b.title)) : [];
    const fmtCounts = { physical: 0, ebook: 0, audio: 0 };
    owned.forEach((b) => { fmtCounts[b.format] = (fmtCounts[b.format] || 0) + 1; });
    const parts = [];
    if (fmtCounts.physical)
        parts.push(`${num(fmtCounts.physical)} physical`);
    if (fmtCounts.ebook)
        parts.push(`${num(fmtCounts.ebook)} e-book${fmtCounts.ebook === 1 ? "" : "s"}`);
    if (fmtCounts.audio)
        parts.push(`${num(fmtCounts.audio)} audiobook${fmtCounts.audio === 1 ? "" : "s"}`);
    if (unreadCount)
        parts.push(`${num(unreadCount)} unread`);
    $("#owned-count").textContent = owned.length
        ? `You own ${num(owned.length)} book${owned.length === 1 ? "" : "s"}${parts.length ? " · " + parts.join(" · ") : ""}`
        : "";
    const lent = state.books.filter((b) => b.lentTo).sort((a, b) => new Date(a.lentAt || 0).getTime() - new Date(b.lentAt || 0).getTime());
    $("#owned-lent-wrap").hidden = !(lent.length && !q);
    $("#owned-lent").innerHTML = lent.map(ownedCardHTML).join("");
    const filtering = q || ownedLocation || ownedUnreadOnly;
    $("#owned-results-h").hidden = !filtering;
    $("#owned-results-h").textContent = filtering ? `On your shelf (${list.length})` : "";
    $("#owned-list").innerHTML = list.map(ownedCardHTML).join("");
    $("#owned-elsewhere-wrap").hidden = elsewhere.length === 0;
    $("#owned-elsewhere").innerHTML = elsewhere.map(ownedCardHTML).join("");
    const empty = $("#owned-empty");
    if (owned.length === 0 && !q) {
        empty.hidden = false;
        empty.textContent = "Nothing marked as owned yet. Open any book and tap “🏠 I own this”, or tick the checkbox when adding a book — then this shelf travels with you to the bookshop.";
    }
    else if (list.length === 0 && elsewhere.length === 0) {
        empty.hidden = false;
        empty.textContent = q ? "No book like that on your shelves — looks safe to buy!" : "Nothing on your shelf matches those filters.";
    }
    else
        empty.hidden = true;
}
function renderJourney() {
    const el = $("#journey-feed");
    if (!el)
        return;
    const ev = journeyEvents();
    $("#journey-empty").hidden = ev.length > 0;
    const MAX = 200;
    let lastDay = "", lastMonth = "";
    el.innerHTML = ev.slice(0, MAX).map((e) => {
        const d = new Date(e.t);
        const month = isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
        const monthHead = month && month !== lastMonth ? `<div class="j-month">${month}</div>` : "";
        lastMonth = month;
        const day = fmtDate(e.t);
        const head = day !== lastDay ? `<div class="j-day">${day}</div>` : "";
        lastDay = day;
        return monthHead + head + `<button class="j-event" data-action="detail" data-id="${e.id}">

        <span class="j-icon">${e.icon}</span>
        <span class="j-body"><span class="j-title">${esc(e.title)}</span>${e.sub ? `<span class="j-sub">${esc(e.sub)}</span>` : ""}</span>
        <span class="j-time">${new Date(e.t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
      </button>`;
    }).join("") + (ev.length > MAX ? `<p class="muted j-more">Showing the latest ${MAX} of ${num(ev.length)} moments.</p>` : "");
}
function renderStorageStatus() {
    const el = $("#storage-status");
    if (!el)
        return;
    // A device that can't write locally is the most important thing to say, even
    // above sync state — cloud sync doesn't help if this device drops changes.
    if (storageFull) {
        el.textContent = "⚠️ Not saving on this device";
        el.title = "This browser refused to store your latest changes (out of space). Export a backup, then free some room. Tap for settings.";
        return;
    }
    if (syncEnabled() && auth && auth.user) {
        const last = relTimeShort(loadLastSync());
        let txt, note;
        if (syncStatus === "syncing") {
            txt = "☁️ Syncing…";
            note = "Saving your latest changes to your account.";
        }
        else if (syncStatus === "offline") {
            txt = "📴 Offline";
            note = "You're offline — changes are saved on this device and will sync when you're back.";
        }
        else if (syncStatus === "error") {
            txt = "⚠️ Sync paused";
            note = "Couldn't reach your account — changes are safe on this device and will retry.";
        }
        else {
            txt = "☁️ Synced" + (last ? " · " + last : "");
            note = "Your books sync privately to your account (" + auth.user.email + ").";
        }
        el.textContent = txt;
        el.title = note + " Tap for settings.";
        return;
    }
    if (syncEnabled() && (syncStatus === "needslogin" || loadSignedOut())) {
        el.textContent = "🔑 Sign in to sync";
        el.title = "Your session expired — sign in again to resume syncing. Tap for settings.";
        return;
    }
    if (fileHandle) {
        el.textContent = "💾 synced to file";
        el.title = "Changes are written to your connected JSON file. Tap for settings.";
        return;
    }
    const lock = storagePersisted ? " 🔒" : "";
    el.textContent = (supportsFS ? "💾 saved in this browser" : "💾 saved on this device") + lock;
    el.title = (storagePersisted ? "Your data is stored persistently and won't be auto-cleared by the browser."
        : "Saved locally in this browser. Tip: add to your home screen, and export a backup now and then.") + " Tap for settings.";
}
// ---------------------------------------------------------------------------
// Settings / Data Safety
// ---------------------------------------------------------------------------
function syncBadgeText() {
    if (!syncEnabled())
        return "💾 Saved on this device";
    if ((!auth || !auth.user) && loadSignedOut())
        return "🔑 Signed out — saved on this device only";
    if (!auth || !auth.user)
        return "💾 Saved on this device (not signed in)";
    if (syncStatus === "syncing")
        return "☁️ Syncing…";
    if (syncStatus === "offline")
        return "📴 Offline — saved on this device";
    if (syncStatus === "error")
        return "⚠️ Sync paused — saved on this device";
    if (syncStatus === "needslogin")
        return "🔑 Session expired";
    return "☁️ Synced to your account";
}
function renderSettings() {
    const acct = $("#settings-account");
    if (!acct)
        return;
    const actions = $("#settings-account-actions");
    if (syncEnabled() && auth && auth.user) {
        acct.textContent = "Signed in as " + auth.user.fullName + " (" + auth.user.email + ")";
        actions.innerHTML = '<button class="ghost" data-settings-action="syncnow">🔄 Sync now</button>'
            + '<button class="ghost" data-settings-action="password">🔑 Change password</button>'
            + '<button class="ghost danger" data-settings-action="signout">Sign out</button>';
    }
    else if (syncEnabled()) {
        // Behind the login screen; only reachable for the instant before it shows.
        acct.textContent = "Not signed in.";
        actions.innerHTML = '<button class="primary" data-settings-action="signin">👤 Log in</button>';
    }
    else {
        acct.textContent = "Your books are saved locally on this device.";
        actions.innerHTML = "";
    }
    $("#settings-sync-badge").textContent = syncBadgeText();
    const last = loadLastSync();
    $("#settings-last-sync").textContent = (syncEnabled() && auth && auth.user)
        ? (last ? "Last synced " + relTimeLong(last) : "Not synced yet")
        : "";
    $("#settings-version").textContent = "Enkela's Bookshelf · version " + APP_VERSION;
    renderBackupHealth();
}
// A tiny at-a-glance "is my data safe?" panel: what's here, when it was last
// backed up, whether the browser promised to keep it.
function renderBackupHealth() {
    const box = $("#backup-health");
    if (!box)
        return;
    const logs = state.books.reduce((n, b) => n + (b.logs || []).length, 0);
    const lastX = loadLastExport();
    const days = lastX ? Math.floor((Date.now() - new Date(lastX).getTime()) / DAY) : null;
    const stale = lastX === null || days > 30;
    const rows = [
        `<div class="bh-row"><span>📚</span><span>${state.books.length} book${state.books.length === 1 ? "" : "s"} · ${num(logs)} reading session${logs === 1 ? "" : "s"} on this device</span></div>`,
        `<div class="bh-row${stale ? " warn" : ""}"><span>🛟</span><span>Last backup export: <strong>${lastX ? relTimeLong(lastX) : "never"}</strong>${stale ? " — a fresh one wouldn't hurt" : ""}</span></div>`,
        `<div class="bh-row" id="bh-persist"><span>🔒</span><span>Checking storage protection…</span></div>`,
        `<div class="bh-row" id="bh-epubs" hidden><span>📕</span><span></span></div>`,
    ];
    const replaced = ownReplaced();
    if (replaced)
        rows.push(`<div class="bh-row warn"><span>↩️</span><span>${esc(replacedLabel(replaced))} ${esc(relTimeLong(replaced.at))}. <button class="linklike" data-settings-action="restore-replaced">Restore it</button> · <button class="linklike" data-settings-action="discard-replaced">Discard</button></span></div>`);
    box.innerHTML = rows.join("");
    if (navigator.storage && navigator.storage.persisted) {
        navigator.storage.persisted().then((p) => {
            const el = $("#bh-persist");
            if (el)
                el.innerHTML = `<span>${p ? "🔒" : "⚠️"}</span><span>${p ? "The browser granted persistent storage — it won't auto-clear your data." : "Storage isn't marked persistent yet — installing the app (Add to Home Screen) protects it."}</span>`;
        }).catch(() => { const el = $("#bh-persist"); if (el)
            el.hidden = true; });
    }
    else {
        const el = $("#bh-persist");
        if (el)
            el.hidden = true;
    }
    // usage() rather than exportAll(): this only needs a count and a total, and
    // exportAll pulls every ePub's ArrayBuffer out of IndexedDB — which this panel
    // was doing on every render while Settings sat open.
    // Opening Settings is a deliberate action, so pulling the reader module in
    // here costs nothing at startup.
    {
        loadReader().then((r) => r.EReader.usage()).then(({ count, bytes }) => {
            const el = $("#bh-epubs");
            if (!el || !count)
                return;
            const size = bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
            el.hidden = false;
            el.lastElementChild.textContent = count + " ePub" + (count === 1 ? "" : "s") + " in the eReader (" + size + ") — only “Export everything” includes these.";
        }).catch(() => { });
    }
}
function openConflicts() {
    const body = $("#conflicts-body");
    const log = loadConflictLog();
    body.innerHTML = log.length
        ? `<p class="muted">When two devices change the bookshelf at the same time, you pick a winner. Every time that happened is listed here.</p>`
            + log.map((c) => `<div class="conflict-row"><strong>${esc(relTimeLong(c.at))}</strong> · during ${esc(c.where)} → ${esc(c.choice)} <span class="muted">(${c.books} books after)</span></div>`).join("")
        : `<p class="empty">No sync conflicts so far — every change has merged cleanly. 🎉</p>`;
    showModal("conflicts-modal");
}
// A gentle, throttled nudge when the library has grown but no export exists
// (or the last one is getting old). Signed-in users get more slack — the
// account itself is a live backup.
function maybeBackupReminder() {
    try {
        if (state.books.length < 5)
            return;
        const now = Date.now();
        if (now - Number(localStorage.getItem(BACKUPNAG_KEY) || 0) < 13 * DAY)
            return;
        const lastX = loadLastExport();
        const ageDays = lastX ? (now - new Date(lastX).getTime()) / DAY : Infinity;
        if (ageDays < ((syncEnabled() && auth) ? 60 : 30))
            return;
        localStorage.setItem(BACKUPNAG_KEY, String(now));
        toast("🛟", "Backup reminder", lastX
            ? "It's been " + Math.round(ageDays) + " days since your last export — Settings → ⬇ Export backup."
            : "You've never exported a backup — Settings → ⬇ Export backup takes two taps.");
    }
    catch (e) { /* ignore */ }
}
function openSettings() { closeAccountMenu(); renderSettings(); showModal("settings-modal"); }
function clearLocalData() {
    const msg = (syncEnabled() && auth)
        ? "Clear this device's copy of your bookshelf?\n\nYour books stay safe in your account and download again on the next sign-in/sync. To erase everything, sign out or delete your account."
        : "Erase all bookshelf data on this device?\n\nThis cannot be undone. Export a backup first if you're not sure.";
    if (!confirm(msg))
        return;
    try {
        localStorage.removeItem(STORAGE_KEY);
    }
    catch (e) { /* ignore */ }
    state = defaultState();
    invalidateDerived();
    knownBadges = new Set();
    currentDetailId = null;
    coverBackfillRan = false;
    if (activeView === "book")
        switchView("reading");
    render();
    renderSettings();
    toast("🧹", "Device data cleared", (syncEnabled() && auth) ? "Your account copy is untouched." : "Your bookshelf on this device is empty now.");
}
async function refreshAppFiles() {
    if (!confirm("Refresh the app's files?\n\nThis clears the cached app and reloads the latest version. Your books are safe."))
        return;
    try {
        if (window.caches) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if (navigator.serviceWorker) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister()));
        }
    }
    catch (e) { /* ignore */ }
    location.reload();
}
// ---------------------------------------------------------------------------
// Shelf Doctor — data-quality dashboard (find & fix messy library entries)
// ---------------------------------------------------------------------------
function duplicateGroups() {
    return derived("duplicateGroups", () => {
        const by = {};
        state.books.forEach((b) => { const k = (b.title + "|" + (b.author || "")).toLowerCase(); (by[k] = by[k] || []).push(b); });
        return Object.keys(by).map((k) => ({ key: k, books: by[k] })).filter((g) => g.books.length > 1);
    });
}
function shelfDoctorIssues() {
    const bs = state.books;
    return [
        { key: "cover", icon: "🖼", label: "Missing cover", fix: "cover", books: bs.filter((b) => !b.coverUrl) },
        { key: "author", icon: "✍️", label: "Missing author", fix: "edit", books: bs.filter((b) => !(b.author || "").trim()) },
        { key: "pages", icon: "📄", label: "No page / length count", fix: "edit", books: bs.filter((b) => !b.totalPages) },
        { key: "genre", icon: "🏷️", label: "No genres yet", fix: "genres", books: bs.filter((b) => !(b.tags && b.tags.length)) },
        { key: "finish", icon: "📅", label: "Finished, but no date", fix: "edit", books: bs.filter((b) => b.status === "finished" && !b.finishedAt) },
        { key: "series", icon: "#️⃣", label: "In a series, no book number", fix: "edit", books: bs.filter((b) => (b.seriesName || "").trim() && b.seriesNumber == null) },
        { key: "dup", icon: "👯", label: "Possible duplicates", fix: "dup", groups: duplicateGroups() },
    ].filter((g) => (g.books ? g.books.length : g.groups.length) > 0);
}
function shelfDoctorCount() { return shelfDoctorIssues().reduce((s, g) => s + (g.books ? g.books.length : g.groups.length), 0); }
function fixLabel(fix) { return fix === "cover" ? "🔍 Find cover" : fix === "genres" ? "✨ Fetch genres" : "✎ Edit"; }
async function fetchGenresForBook(book) {
    let docs = await searchOpenLibrary(book.title, book.author, book.isbn);
    if (book.author && !book.isbn) {
        const m = docs.filter((d) => authorMatches(book.author, d.author_name));
        if (m.length)
            docs = m;
    }
    const doc = docs.find((d) => Array.isArray(d.subject) && d.subject.length) || docs[0];
    let picks = cleanSubjects((doc && doc.subject) || []);
    if (picks.length < 3 && doc && doc.key) {
        try {
            const w = await (await fetch("https://openlibrary.org" + doc.key + ".json")).json();
            picks = cleanSubjects((w.subjects || []).concat(doc.subject || []));
        }
        catch (e) { /* keep what we have */ }
    }
    return picks;
}
// Batch version of the per-book "✨ Fetch genres" fix: walk every book without
// genres and look them up one at a time (spaced out so we're gentle on
// OpenLibrary). Books that come back empty are just skipped.
let genreBackfillBusy = false;
async function backfillGenres() {
    if (genreBackfillBusy)
        return;
    if (navigator.onLine === false) {
        toast("📡", "You're offline", "Genre lookup needs a connection.");
        return;
    }
    genreBackfillBusy = true;
    const btn = $("#btn-doctor-genres");
    try {
        const todo = state.books.filter((b) => !(b.tags && b.tags.length));
        if (!todo.length) {
            toast("🎉", "Nothing to do", "Every book already has genres.");
            return;
        }
        let filled = 0;
        for (let i = 0; i < todo.length; i++) {
            const b = todo[i];
            if (!state.books.includes(b))
                continue; // a sync pull may have replaced the list
            if (btn)
                btn.textContent = `Fetching… ${i + 1}/${todo.length}`;
            try {
                const picks = await fetchGenresForBook(b);
                if (picks.length) {
                    const have = new Set((b.tags || []).map((x) => x.toLowerCase()));
                    picks.forEach((p) => { if (!have.has(p.toLowerCase())) {
                        have.add(p.toLowerCase());
                        b.tags.push(p);
                    } });
                    filled++;
                    renderShelfDoctor(); // keep the "No genres yet" list shrinking as we go
                }
            }
            catch (e) { /* skip this one, keep going */ }
            await sleep(350);
        }
        if (filled)
            commit();
        toast("🏷️", filled ? "Genres added" : "No genres found", filled ? `Filled in ${filled} book${filled === 1 ? "" : "s"}.` : "Try adding a few by hand.");
    }
    finally {
        genreBackfillBusy = false;
    }
}
function mergeDuplicateGroup(group) {
    if (!group || group.length < 2)
        return;
    const title = group[0].title;
    if (!confirm(`Merge ${group.length} copies of “${title}” into one?\n\nReading logs, quotes, journal, tags and shelves are combined; the extra copies are removed. This can't be undone.`))
        return;
    const primary = group.slice().sort((a, b) => (b.logs.length - a.logs.length) || (new Date(a.addedAt).getTime() - new Date(b.addedAt).getTime()))[0];
    const others = group.filter((b) => b !== primary);
    others.forEach((o) => {
        primary.logs = primary.logs.concat(o.logs || []);
        primary.quotes = (primary.quotes || []).concat(o.quotes || []);
        primary.journal = (primary.journal || []).concat(o.journal || []);
        primary.characters = (primary.characters || []).concat(o.characters || []);
        primary.vocab = (primary.vocab || []).concat(o.vocab || []);
        primary.finishHistory = (primary.finishHistory || []).concat(o.finishHistory || []);
        primary.tags = parseList(primary.tags.concat(o.tags || []).join(","));
        primary.collections = parseList((primary.collections || []).concat(o.collections || []).join(","));
        primary.owned = primary.owned || o.owned;
        primary.readCount = Math.max(primary.readCount || 1, o.readCount || 1);
        ["coverUrl", "author", "isbn", "description", "review", "seriesName", "dnfReason", "pickReason", "lentTo"].forEach((f) => { if (!primary[f] && o[f])
            primary[f] = o[f]; });
        if (!primary.totalPages && o.totalPages)
            primary.totalPages = o.totalPages;
        if (primary.seriesNumber == null && o.seriesNumber != null)
            primary.seriesNumber = o.seriesNumber;
        if (!primary.rating && o.rating)
            primary.rating = o.rating;
        if (!primary.finishedAt && o.finishedAt)
            primary.finishedAt = o.finishedAt;
        if (!primary.startedAt && o.startedAt)
            primary.startedAt = o.startedAt;
    });
    const removeIds = new Set(others.map((o) => o.id));
    state.books = state.books.filter((b) => !removeIds.has(b.id));
    commit();
    renderShelfDoctor();
    toast("🔗", "Merged", title);
}
function renderShelfDoctor() {
    const body = $("#doctor-body");
    if (!body)
        return;
    const issues = shelfDoctorIssues();
    if (!state.books.length) {
        body.innerHTML = `<p class="doctor-clean">Add some books first, then Shelf Doctor will help you tidy them up.</p>`;
        return;
    }
    if (!issues.length) {
        body.innerHTML = `<p class="doctor-clean">🎉 Your shelves look healthy — nothing needs attention.</p>`;
        return;
    }
    const total = issues.reduce((s, g) => s + (g.books ? g.books.length : g.groups.length), 0);
    body.innerHTML = `<p class="muted doctor-intro">${total} thing${total === 1 ? "" : "s"} could use attention. Fix what you like — none of it is required.</p>` +
        issues.map((g) => {
            const count = g.books ? g.books.length : g.groups.length;
            let rows;
            if (g.key === "dup") {
                rows = g.groups.map((grp) => `<div class="doctor-row"><div class="doctor-book"><span class="doctor-title">${esc(grp.books[0].title)}</span><span class="muted"> · ${grp.books.length} copies${grp.books[0].author ? " · " + esc(grp.books[0].author) : ""}</span></div><button class="mini" data-doctor-merge="${esc(grp.key)}">🔗 Merge</button></div>`).join("");
            }
            else {
                rows = g.books.map((b) => `<div class="doctor-row"><div class="doctor-book"><span class="doctor-title">${esc(b.title)}</span>${b.author ? `<span class="muted"> · ${esc(b.author)}</span>` : ""}</div><button class="mini" data-doctor-fix="${g.fix}" data-id="${esc(b.id)}">${fixLabel(g.fix)}</button></div>`).join("");
            }
            return `<details class="doctor-group"${count <= 6 ? " open" : ""}><summary>${g.icon} ${g.label} <span class="doctor-count">${count}</span></summary>${rows}</details>`;
        }).join("");
}
function openShelfDoctor() { closeAccountMenu(); renderShelfDoctor(); showModal("doctor-modal"); }
// ---------------------------------------------------------------------------
// Reading Clubs (spoiler-safe, account-backed; needs the sync worker + D1)
// ---------------------------------------------------------------------------
let currentClubId = null, clubPollTimer = null, clubSocket = null;
function clubApi(path, opts) { return apiFetch("/api/clubs" + path, opts || {}); }
function firstName(n) { return String(n || "?").trim().split(/\s+/)[0] || "?"; }
// Realtime: a WebSocket to the club's Durable Object. On any nudge we re-fetch
// from D1 (so the spoiler gate stays server-side). Polling remains a fallback.
function closeClubWs() { if (clubSocket) {
    try {
        clubSocket.onclose = null;
        clubSocket.close();
    }
    catch (e) { /* already closed */ }
    clubSocket = null;
} }
// A WebSocket handshake can't carry an Authorization header, so the credential
// has to go in the URL — where it lands in proxy logs and browser history. Trade
// the 30-day session token for a 60-second, single-club ticket first; the REST
// API rejects that ticket outright, so a leaked URL is worth almost nothing.
async function openClubWs(clubId) {
    closeClubWs();
    if (!("WebSocket" in window) || !SYNC_API || !auth)
        return;
    try {
        const { res, data } = await clubApi("/" + encodeURIComponent(clubId) + "/ws-ticket", { method: "POST" });
        if (!res.ok || !data || !data.ticket)
            return; // no realtime; polling covers it
        if (currentClubId !== clubId)
            return; // moved on while the ticket was in flight
        const base = SYNC_API.replace(/\/$/, "").replace(/^http/, "ws");
        const ws = new WebSocket(base + "/api/clubs/" + encodeURIComponent(clubId) + "/ws?ticket=" + encodeURIComponent(data.ticket));
        clubSocket = ws;
        ws.onmessage = () => { if (currentClubId === clubId && !$("#clubs-modal").hidden)
            refreshClub(true); };
        ws.onclose = () => { if (clubSocket === ws)
            clubSocket = null; };
        ws.onerror = () => { };
    }
    catch (e) { /* fall back to polling */ }
}
// Per-club "last seen" (unread dots), stored locally.
function loadClubSeen() { try {
    return JSON.parse(localStorage.getItem("enkelas-club-seen") || "null") || {};
}
catch (e) {
    return {};
} }
function markClubSeen(clubId) { try {
    const s = loadClubSeen();
    s[clubId] = new Date().toISOString();
    localStorage.setItem("enkelas-club-seen", JSON.stringify(s));
}
catch (e) { /* ignore */ } }
// Shows the clubs modal (auth-gated) without loading anything into it yet.
// Returns false when the user still needs to sign in first.
function openClubsShell() {
    closeAccountMenu();
    if (!syncEnabled()) {
        toast("ℹ️", "Clubs need an account", "This feature syncs with friends via your account.");
        return false;
    }
    if (!auth) {
        closeModals();
        openAuthGate("login");
        toast("👤", "Sign in first", "Reading clubs sync with friends through your account.");
        return false;
    }
    currentClubId = null;
    showModal("clubs-modal");
    return true;
}
function openClubs() {
    if (!openClubsShell())
        return;
    renderClubsListScreen();
}
function clubDisplayName() { return (auth && auth.user && auth.user.fullName) || "You"; }
async function joinClubByCode(code) {
    const body = $("#clubs-body");
    if (body)
        body.innerHTML = `<p class="muted">Joining club…</p>`;
    try {
        const { res, data } = await clubApi("/join", { method: "POST", body: JSON.stringify({ joinCode: code, displayName: clubDisplayName() }) });
        if (res.ok && data.clubId) {
            toast("👥", "Joined the club!", "");
            openClub(data.clubId);
            return;
        }
        toast("⚠️", "Couldn't join", (data && data.error) || "Check the code and try again.");
    }
    catch (e) {
        toast("📴", "Couldn't reach the club server", "Check your connection and try the code again.");
    }
    renderClubsListScreen();
}
// Invite links: <app URL>#join/CODE — opening one joins (or prompts sign-in first).
const PENDING_JOIN_KEY = "enkelas-club-pendingjoin";
function clubInviteUrl(code) {
    if (!/^https?:/.test(location.protocol))
        return ""; // file:// has no shareable origin
    return location.origin + location.pathname + "#join/" + encodeURIComponent(code);
}
async function shareClubInvite(code, bookTitle) {
    const url = clubInviteUrl(code);
    const text = `Join my reading club${bookTitle ? ` for “${bookTitle}”` : ""} — invite code ${code}`;
    if (navigator.share) {
        try {
            await navigator.share(url ? { title: "Reading club invite", text, url } : { title: "Reading club invite", text });
            return;
        }
        catch (e) {
            if (e && e.name === "AbortError")
                return; /* fall through to clipboard */
        }
    }
    try {
        await navigator.clipboard.writeText(url ? text + "\n" + url : text);
        toast("📋", "Invite copied", "Send it to a friend.");
    }
    catch (e) {
        toast("ℹ️", "Invite code " + code, url);
    }
}
function maybePendingClubJoin() {
    let code = null;
    try {
        code = localStorage.getItem(PENDING_JOIN_KEY);
    }
    catch (e) { /* ignore */ }
    if (!code || !auth || !syncEnabled())
        return;
    try {
        localStorage.removeItem(PENDING_JOIN_KEY);
    }
    catch (e) { /* ignore */ }
    closeModals();
    if (openClubsShell())
        joinClubByCode(code);
}
function stopClubPoll() { clearTimeout(clubPollTimer); clubPollTimer = null; closeClubWs(); }
async function renderClubsListScreen() {
    currentClubId = null;
    stopClubPoll();
    const body = $("#clubs-body");
    body.innerHTML = `<p class="muted">Loading your clubs…</p>`;
    const { res, data } = await clubApi("");
    if (res.status === 503) {
        body.innerHTML = `<p class="empty">Reading clubs aren't switched on yet — the sync worker needs its clubs database enabled.</p>`;
        return;
    }
    if (!res.ok) {
        body.innerHTML = `<p class="empty">Couldn't load your clubs — check your connection.</p>`;
        return;
    }
    const clubs = (data && data.clubs) || [];
    const seen = loadClubSeen();
    body.innerHTML =
        (clubs.length ? `<div class="club-list">${clubs.map((c) => clubRowHTML(c, seen)).join("")}</div>` : `<p class="empty">No clubs yet. Start one for a book you're reading, or join a friend's with their code.</p>`) +
            `<div class="club-forms">
        <form id="club-create-form" class="club-form">
          <h4>Start a club</h4>
          <input class="input" id="club-book-title" placeholder="Book title" required maxlength="140" />
          <input class="input" id="club-book-author" placeholder="Author (optional)" maxlength="140" />
          <button class="primary" type="submit">Create club</button>
        </form>
        <form id="club-join-form" class="club-form">
          <h4>Join with a code</h4>
          <input class="input" id="club-join-code" placeholder="8-letter code" maxlength="8" autocapitalize="characters" />
          <button class="ghost" type="submit">Join club</button>
        </form>
      </div>`;
}
function clubRowHTML(c, seen) {
    const members = c.members || [];
    const me = c.me || {};
    const unread = c.last_activity && (!(seen || {})[c.id] || c.last_activity > seen[c.id]);
    return `<button class="club-row" data-club-open="${esc(c.id)}">
      <span class="club-row-main"><strong>${esc(c.book_title)}</strong>${unread ? `<span class="club-dot" title="New activity"></span>` : ""}${c.book_author ? `<span class="muted"> · ${esc(c.book_author)}</span>` : ""}</span>
      <span class="club-row-meta">${members.length} member${members.length === 1 ? "" : "s"} · you're ${me.progress_pct || 0}%</span>
    </button>`;
}
async function openClub(clubId) {
    currentClubId = clubId;
    $("#clubs-body").innerHTML = `<p class="muted">Loading…</p>`;
    await refreshClub(false);
    stopClubPoll();
    markClubSeen(clubId); // opening it clears its unread dot
    openClubWs(clubId); // live updates
    // Polling stays as a backstop in case the socket can't connect.
    const loop = () => { clubPollTimer = setTimeout(async () => { if (currentClubId === clubId && !$("#clubs-modal").hidden) {
        if (!clubSocket)
            await refreshClub(true);
        loop();
    } }, 20000); };
    loop();
}
async function refreshClub(quiet) {
    const clubId = currentClubId;
    if (!clubId)
        return;
    const [detailR, commentsR] = await Promise.all([clubApi("/" + clubId), clubApi("/" + clubId + "/comments")]);
    if (!detailR.res.ok) {
        if (!quiet)
            $("#clubs-body").innerHTML = `<p class="empty">Couldn't open this club.</p><button class="mini" data-club-back>← All clubs</button>`;
        return;
    }
    // Don't clobber the box the user is typing in on a background poll.
    if (quiet && document.activeElement && document.activeElement.id === "club-comment-body")
        return;
    renderClubScreen(detailR.data, commentsR.data || {});
}
function renderClubScreen(d, cm) {
    const body = $("#clubs-body");
    if (!body || !d.club || currentClubId !== d.club.id)
        return;
    const me = d.me || {};
    const myPct = me.progress_pct || 0;
    const members = d.members || [];
    const comments = cm.comments || [];
    const locked = cm.lockedAhead || 0;
    body.innerHTML = `
      <button class="mini" data-club-back>← All clubs</button>
      <h3 class="club-title">${esc(d.club.book_title)}</h3>
      ${d.club.book_author ? `<p class="muted club-sub">${esc(d.club.book_author)}</p>` : ""}
      <div class="club-members">${members.map((m) => clubMemberHTML(m, me.uid)).join("")}</div>
      <div class="club-progress">
        <label for="club-progress-range">You're <strong id="club-my-pct">${myPct}</strong>% through</label>
        <input type="range" id="club-progress-range" min="0" max="100" value="${myPct}" />
      </div>
      <div class="club-comments">
        ${comments.length ? comments.map(clubCommentHTML).join("") : `<p class="muted">No comments you can see yet${myPct < 100 ? " — read on to unlock more" : ""}.</p>`}
        ${locked ? `<p class="club-locked">🔒 ${locked} comment${locked === 1 ? "" : "s"} ahead — keep reading to unlock ${locked === 1 ? "it" : "them"}.</p>` : ""}
      </div>
      <form id="club-comment-form" class="club-comment-form">
        <input class="input" id="club-comment-body" placeholder="Share a thought (up to where you are)…" maxlength="2000" autocomplete="off" />
        <button class="primary" type="submit">Post at ${myPct}%</button>
      </form>
      <div class="club-foot">
        <span class="muted">Invite code: <strong>${esc(d.joinCode || "—")}</strong></span>
        <button class="mini" data-club-copy="${esc(d.joinCode || "")}">Copy code</button>
        <button class="mini" data-club-share="${esc(d.joinCode || "")}" data-club-share-title="${esc(d.club.book_title || "")}">📤 Share invite</button>
        <button class="mini danger" data-club-leave="${esc(d.club.id)}">Leave</button>
      </div>`;
}
// One row per member: name (host gets a crown) + progress bar + %.
function clubMemberHTML(m, meUid) {
    const pct = Math.max(0, Math.min(100, Number(m.progress_pct) || 0));
    return `<div class="club-member${m.uid === meUid ? " me" : ""}" title="${esc(m.display_name || "")}${m.role === "host" ? " · host" : ""}">
      <span class="cm-name">${esc(firstName(m.display_name))}${m.role === "host" ? " 👑" : ""}</span>
      <span class="cm-bar"><span class="cm-fill" style="width:${pct}%"></span></span>
      <span class="cm-pct">${pct}%</span>
    </div>`;
}
const CLUB_REACTS = ["❤️", "🤯", "😂", "😢", "👀"];
function clubCommentHTML(c) {
    const rx = c.reactions || { counts: {}, mine: [] };
    const bar = CLUB_REACTS.map((e) => {
        const n = rx.counts[e] || 0;
        const mine = (rx.mine || []).indexOf(e) >= 0;
        return `<button type="button" class="cc-react${mine ? " on" : ""}" data-react="${e}" data-comment="${esc(c.id)}" title="React">${e}${n ? ` <span class="cc-n">${n}</span>` : ""}</button>`;
    }).join("");
    return `<div class="club-comment">
      <div class="cc-head"><strong>${esc(firstName(c.display_name))}</strong> <span class="muted">· ${c.pos_pct}%${c.label ? " · " + esc(c.label) : ""}</span></div>
      <p class="cc-body">${esc(c.body)}</p>
      <div class="cc-reacts">${bar}</div>
    </div>`;
}
async function toggleReaction(commentId, emoji) {
    if (!currentClubId || !commentId || !emoji)
        return;
    const { res } = await clubApi("/" + currentClubId + "/reactions", { method: "POST", body: JSON.stringify({ commentId, emoji }) });
    if (res.ok)
        await refreshClub(false);
}
async function setClubProgress(pct) {
    if (!currentClubId)
        return;
    await clubApi("/" + currentClubId + "/progress", { method: "PUT", body: JSON.stringify({ progressPct: pct }) });
    await refreshClub(false); // server is forward-only; re-read reveals newly-unlocked comments
}
async function postClubComment() {
    const el = $("#club-comment-body");
    const bodyText = el ? el.value.trim() : "";
    if (!bodyText || !currentClubId)
        return;
    const pct = Number($("#club-progress-range") ? $("#club-progress-range").value : 0) || 0;
    if (el)
        el.value = "";
    const { res } = await clubApi("/" + currentClubId + "/comments", { method: "POST", body: JSON.stringify({ body: bodyText, posPct: pct }) });
    if (!res.ok) {
        toast("⚠️", "Couldn't post", "Try again in a moment.");
        if (el)
            el.value = bodyText;
        return;
    }
    await refreshClub(false);
}
// ---------------------------------------------------------------------------
// Community recommendations — a shared, per-category board everyone votes on.
// Backed by the sync worker's D1 (public to read; sign-in required to vote or
// recommend). Books the current reader has already finished are hidden by
// default, filtered client-side against their own synced library.
// ---------------------------------------------------------------------------
let communityCategory = "", communitySort = "top", communityHideRead = true, lastRecs = null, recsSignedIn = false, recsCapped = false;
function recsApi(path, opts) { return apiFetch("/api/recs" + path, opts || {}); }
function normStr(s) { return String(s || "").toLowerCase().replace(/\s+/g, " ").trim(); }
// Compared, not displayed — so it goes through canonicalISBN. A board entry
// carrying an ISBN-13 must match a shelf book stored as an ISBN-10, or a book
// you have finished stays on the board with "hide read" on.
function isbnDigits(s) { return canonicalISBN(s); }
// Normalized keys of everything the reader has finished, for the "hide read" filter.
function readMatchers() {
    const titles = new Set(), pairs = new Set(), isbns = new Set();
    booksFinished().forEach((b) => {
        const t = normStr(b.title);
        if (t) {
            titles.add(t);
            pairs.add(t + "|" + normStr(b.author));
        }
        const i = isbnDigits(b.isbn);
        if (i.length >= 10)
            isbns.add(i);
    });
    return { titles, pairs, isbns };
}
function recIsRead(r, m) {
    const i = isbnDigits(r.book_isbn);
    if (i.length >= 10 && m.isbns.has(i))
        return true;
    const t = normStr(r.book_title);
    if (!t)
        return false;
    const a = normStr(r.book_author);
    return a ? m.pairs.has(t + "|" + a) : m.titles.has(t);
}
function openCommunity() { renderCommunity(); }
async function renderCommunity() {
    const body = $("#community-body");
    if (!body)
        return;
    if (!syncEnabled()) {
        body.innerHTML = `<p class="empty">Community recommendations sync through the app's account server, which isn't configured here.</p>`;
        return;
    }
    if (lastRecs === null)
        body.innerHTML = `<p class="muted">Loading recommendations…</p>`;
    const { res, data } = await recsApi("");
    if (res.status === 503) {
        body.innerHTML = `<p class="empty">Recommendations aren't switched on yet — the sync worker needs its database enabled.</p>`;
        return;
    }
    if (!res.ok || !data) {
        body.innerHTML = `<p class="empty">Couldn't load recommendations — check your connection.</p>`;
        return;
    }
    lastRecs = data.recs || [];
    recsSignedIn = !!data.signedIn;
    recsCapped = !!data.capped; // the server pages the board; say so rather than implying it's this small
    drawCommunity();
}
function drawCommunity() {
    const body = $("#community-body");
    if (!body)
        return;
    const all = lastRecs || [];
    populateCommunityCategoryFilter(all);
    const matchers = communityHideRead ? readMatchers() : null;
    let hiddenRead = 0;
    let recs = all.filter((r) => {
        if (matchers && recIsRead(r, matchers)) {
            hiddenRead++;
            return false;
        }
        if (communityCategory && normStr(r.category) !== normStr(communityCategory))
            return false;
        return true;
    });
    const sortFn = communitySort === "new"
        ? (a, b) => (b.created_at || "").localeCompare(a.created_at || "")
        : (a, b) => (b.score - a.score) || (b.up - a.up) || (b.created_at || "").localeCompare(a.created_at || "");
    recs.sort(sortFn);
    const signInBanner = !recsSignedIn
        ? `<div class="community-signin">👋 <button class="linklike" data-community-signin>Sign in</button> to vote and add your own recommendations.</div>`
        : "";
    const readNote = ((communityHideRead && hiddenRead)
        ? `<p class="community-readnote muted">${hiddenRead} book${hiddenRead === 1 ? "" : "s"} you've read ${hiddenRead === 1 ? "is" : "are"} hidden. <button class="linklike" data-community-showread>Show ${hiddenRead === 1 ? "it" : "them"}</button></p>`
        : "")
        + (recsCapped ? `<p class="community-readnote muted">Showing the most recent recommendations — the board has more.</p>` : "");
    if (!recs.length) {
        body.innerHTML = signInBanner + `<p class="empty">${all.length ? "Nothing here yet in this view." : "No recommendations yet — be the first to share a book you loved."}</p>` + readNote;
        return;
    }
    let html = signInBanner;
    if (communityCategory) {
        html += `<div class="rec-group">${recs.map(recCardHTML).join("")}</div>`;
    }
    else {
        // Group by category, categories ordered by how many picks they hold.
        const groups = {};
        recs.forEach((r) => { const k = r.category || "General"; (groups[k] = groups[k] || []).push(r); });
        const cats = Object.keys(groups).sort((a, b) => (groups[b].length - groups[a].length) || a.toLowerCase().localeCompare(b.toLowerCase()));
        html += cats.map((c) => `<div class="rec-cat"><h3 class="rec-cat-title">${esc(c)} <span class="muted">· ${groups[c].length}</span></h3><div class="rec-group">${groups[c].map(recCardHTML).join("")}</div></div>`).join("");
    }
    body.innerHTML = html + readNote;
}
// A recommendation's cover URL comes from whoever posted it, and every viewer's
// browser fetches it — so an arbitrary URL would let a recommender log the IP of
// everyone who opens the shared board (or point at something unrelated
// entirely). Only load covers from the image hosts this app itself uses.
const COVER_HOSTS = /^(covers\.openlibrary\.org|books\.google\.com|books\.googleusercontent\.com|lh\d+\.googleusercontent\.com)$/i;
function safeCoverUrl(url) {
    try {
        const u = new URL(String(url || ""));
        return u.protocol === "https:" && COVER_HOSTS.test(u.hostname) ? u.href : "";
    }
    catch (e) {
        return "";
    } // not a URL at all
}
function recCardHTML(r) {
    const up = r.up || 0, down = r.down || 0, mine = r.myVote || 0;
    const coverUrl = safeCoverUrl(r.cover_url);
    const cover = coverUrl
        ? `<img class="rec-cover" src="${esc(coverUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="rec" />`
        : `<div class="rec-cover rec-cover-ph">📖</div>`;
    const worth = (up + down) ? Math.round((up / (up + down)) * 100) : 0;
    const verdict = (up + down) >= 2 ? `<span class="rec-verdict ${worth >= 60 ? "good" : worth <= 40 ? "meh" : ""}">${worth}% say worth reading</span>` : "";
    return `<article class="rec-card" data-rec="${esc(r.id)}">
      ${cover}
      <div class="rec-main">
        <div class="rec-head">
          <strong class="rec-title">${esc(r.book_title)}</strong>
          ${r.book_author ? `<span class="muted rec-author"> · ${esc(r.book_author)}</span>` : ""}
        </div>
        ${r.note ? `<p class="rec-note">${esc(r.note)}</p>` : ""}
        <div class="rec-meta muted">Recommended by ${esc(firstName(r.created_name) || "a reader")}${r.mine ? " (you)" : ""} ${verdict}</div>
        <div class="rec-vote">
          <button type="button" class="rec-btn up${mine === 1 ? " on" : ""}" data-vote="1" title="Worth reading">👍 <span>${up}</span></button>
          <button type="button" class="rec-btn down${mine === -1 ? " on" : ""}" data-vote="-1" title="Not worth it">👎 <span>${down}</span></button>
          ${r.mine ? `<button type="button" class="rec-btn rec-del" data-rec-del title="Remove your recommendation">🗑</button>` : ""}
        </div>
      </div>
    </article>`;
}
function populateCommunityCategoryFilter(recs) {
    const sel = $("#community-category");
    if (!sel)
        return;
    const cur = communityCategory;
    const cats = Array.from(new Set((recs || []).map((r) => r.category || "General"))).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    sel.innerHTML = `<option value="">All categories</option>` + cats.map((c) => `<option value="${esc(c)}"${normStr(c) === normStr(cur) ? " selected" : ""}>${esc(c)}</option>`).join("");
    if (cur && !cats.some((c) => normStr(c) === normStr(cur))) {
        communityCategory = "";
        sel.value = "";
    }
}
async function voteRec(id, vote) {
    if (!id)
        return;
    if (!auth) {
        closeModals();
        openAuthGate("login");
        toast("👤", "Sign in to vote", "Voting is tied to your account so everyone votes once.");
        return;
    }
    // Optimistic: flip the local vote + tallies, redraw, then reconcile with the server.
    const r = (lastRecs || []).find((x) => x.id === id);
    if (r) {
        const prev = r.myVote || 0;
        if (prev === 1)
            r.up--;
        else if (prev === -1)
            r.down--;
        const next = prev === vote ? 0 : vote;
        if (next === 1)
            r.up++;
        else if (next === -1)
            r.down++;
        r.myVote = next;
        r.score = r.up - r.down;
        drawCommunity();
    }
    const { res, data } = await recsApi("/" + id + "/vote", { method: "POST", body: JSON.stringify({ vote }) });
    if (!res.ok) {
        toast("⚠️", "Couldn't record your vote", "Try again in a moment.");
        await renderCommunity();
        return;
    }
    if (r && data && typeof data.myVote === "number") {
        r.myVote = data.myVote;
        r.score = r.up - r.down;
    }
}
async function deleteRec(id) {
    if (!id || !confirm("Remove your recommendation from the community board?"))
        return;
    const { res } = await recsApi("/" + id + "/delete", { method: "POST", body: "{}" });
    if (!res.ok) {
        toast("⚠️", "Couldn't remove it", "Try again in a moment.");
        return;
    }
    lastRecs = (lastRecs || []).filter((r) => r.id !== id);
    drawCommunity();
    toast("🗑", "Recommendation removed", "");
}
function populateRecCategoryDatalist() {
    const dl = $("#rec-category-list");
    if (!dl)
        return;
    const fromLib = allTags();
    const fromBoard = (lastRecs || []).map((r) => r.category).filter(Boolean);
    const cats = Array.from(new Set([...fromLib, ...fromBoard])).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    dl.innerHTML = cats.map((c) => `<option value="${esc(c)}"></option>`).join("");
}
function openRecommendModal(prefill) {
    if (!syncEnabled()) {
        toast("ℹ️", "Needs an account", "Recommendations sync through your account.");
        return;
    }
    if (!auth) {
        closeModals();
        openAuthGate("login");
        toast("👤", "Sign in first", "Recommending a book is tied to your account.");
        return;
    }
    populateRecCategoryDatalist();
    $("#rec-title").value = (prefill && prefill.title) || "";
    $("#rec-author").value = (prefill && prefill.author) || "";
    $("#rec-category").value = (prefill && prefill.category) || "";
    $("#rec-note").value = "";
    $("#recommend-modal").dataset.isbn = (prefill && prefill.isbn) || "";
    $("#recommend-modal").dataset.cover = (prefill && prefill.cover) || "";
    showModal("recommend-modal");
    setTimeout(() => { const t = $("#rec-title"); if (t)
        t.focus(); }, 60);
}
async function submitRecommend() {
    const title = $("#rec-title").value.trim();
    const category = $("#rec-category").value.trim();
    if (!title) {
        toast("✍️", "Add a title", "Which book are you recommending?");
        return;
    }
    if (!category) {
        toast("🏷️", "Pick a category", "Which shelf does it belong on?");
        return;
    }
    let author = $("#rec-author").value.trim();
    let isbn = $("#recommend-modal").dataset.isbn || "";
    let cover = $("#recommend-modal").dataset.cover || "";
    // Borrow author/cover/ISBN from the reader's own copy if they have one.
    if (!cover || !author) {
        const match = state.books.find((b) => normStr(b.title) === normStr(title));
        if (match) {
            author = author || match.author || "";
            cover = cover || match.coverUrl || "";
            isbn = isbn || match.isbn || "";
        }
    }
    const body = { bookTitle: title, bookAuthor: author, category, note: $("#rec-note").value.trim(), bookIsbn: isbn, coverUrl: cover, displayName: (auth && auth.user && auth.user.fullName) || "" };
    const { res } = await recsApi("", { method: "POST", body: JSON.stringify(body) });
    if (!res.ok) {
        toast("⚠️", "Couldn't share it", "Try again in a moment.");
        return;
    }
    closeModals();
    // If the book is one the reader has finished, it's hidden from their own
    // board by default — say so, so a "successful but invisible" post isn't confusing.
    const hiddenFromMe = communityHideRead && recIsRead({ book_title: title, book_author: author, book_isbn: isbn }, readMatchers());
    toast("🌟", "Recommendation shared", hiddenFromMe ? title + " — hidden on your board since you've read it, but everyone else sees it" : title);
    // Stay put when recommending from a book page; refresh in place when on the board.
    if (activeView === "community")
        await renderCommunity();
}
// ---------------------------------------------------------------------------
// PWA install prompt + first-run onboarding
// ---------------------------------------------------------------------------
let deferredInstallPrompt = null;
function updateInstallUI() {
    const has = !!deferredInstallPrompt;
    const b1 = $("#btn-install-app");
    if (b1)
        b1.hidden = !has;
    const b2 = $("#onboard-install");
    if (b2)
        b2.hidden = !has;
}
async function promptInstall() {
    if (!deferredInstallPrompt) {
        toast("ℹ️", "Add to Home Screen", "Use your browser's Share menu → “Add to Home Screen.”");
        return;
    }
    deferredInstallPrompt.prompt();
    try {
        await deferredInstallPrompt.userChoice;
    }
    catch (e) { /* dismissed */ }
    deferredInstallPrompt = null;
    updateInstallUI();
}
const ONBOARD_KEY = "enkelas-onboarded";
function finishOnboarding() { try {
    localStorage.setItem(ONBOARD_KEY, "1");
}
catch (e) { /* ignore */ } }
function maybeShowOnboarding() {
    let done = false;
    try {
        done = localStorage.getItem(ONBOARD_KEY) === "1";
    }
    catch (e) { /* ignore */ }
    if (done)
        return;
    // Existing/returning users skip it: they already have books, or they're
    // signed in and their library may still be syncing down.
    if (state.books.length > 0 || (syncEnabled() && auth)) {
        finishOnboarding();
        return;
    }
    updateInstallUI();
    showModal("onboard-modal");
}
// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------
function toast(emoji, title, sub, isBadge) {
    const el = document.createElement("div");
    el.className = "toast" + (isBadge ? " badge-toast" : "");
    el.innerHTML = `<span class="t-emoji">${emoji}</span><div><div class="t-title">${esc(title)}</div>${sub ? `<div class="t-sub">${esc(sub)}</div>` : ""}</div>`;
    $("#toast-stack").appendChild(el);
    setTimeout(() => { el.style.opacity = "0"; el.style.transform = "translateX(20px)"; el.style.transition = "all .3s"; }, isBadge ? 4200 : 2600);
    setTimeout(() => el.remove(), isBadge ? 4600 : 3000);
}
// A toast with one action, held long enough to reach for it.
function toastAction(emoji, title, sub, label, fn) {
    const el = document.createElement("div");
    el.className = "toast toast-action";
    el.innerHTML = `<span class="t-emoji">${emoji}</span><div><div class="t-title">${esc(title)}</div><div class="t-sub">${esc(sub)}</div></div><button type="button" class="t-btn">${esc(label)}</button>`;
    const gone = () => { el.style.opacity = "0"; el.style.transition = "opacity .3s"; setTimeout(() => el.remove(), 300); };
    el.querySelector("button").addEventListener("click", () => { gone(); fn(); });
    $("#toast-stack").appendChild(el);
    setTimeout(gone, 12000);
}
// Put back the copy adoptServer set aside. It becomes the newest version, so the
// ordinary push that follows sends it to the account too. The toast's Undo skips
// the question: it's one tap after the replace, and a restore is itself undoable.
// What the kept copy is, in Settings' words; the time it was kept follows.
function replacedLabel(r) {
    const n = r.books + " book" + (r.books === 1 ? "" : "s");
    if (r.reason === "restore")
        return "The bookshelf you replaced by restoring an earlier one (" + n + ") was kept";
    if (r.reason === "account")
        return "The account's copy (" + n + ") was replaced by this device's";
    if (r.reason === "other-device")
        return "The other device's version (" + n + ") was replaced by this device's";
    if (r.reason === "unsynced")
        return "Changes from your last session here (" + n + ") that never reached your account were kept";
    return "This device's copy (" + n + ") was replaced by the account's";
}
function restoreReplaced(ask = true) {
    const r = ownReplaced();
    if (!r)
        return;
    if (ask && !confirm("Restore this earlier bookshelf (" + r.books + " book" + (r.books === 1 ? "" : "s") + ")?\n\nIt replaces what's here now and syncs to your account. The version it replaces is kept, so you can switch back."))
        return;
    const current = state;
    state = normalize(r.state);
    keepAside("restore", current, auth ? auth.user : null) || saveReplaced(null);
    logConflict("restore", "brought back this device's earlier copy");
    invalidateDerived();
    knownBadges = new Set(computeBadges().filter((b) => b.unlocked).map((b) => b.id));
    commit();
    const sm = $("#settings-modal");
    if (sm && !sm.hidden)
        renderSettings();
    toast("↩️", "Restored", "This device's earlier bookshelf is back.");
}
// ---------------------------------------------------------------------------
// Book modal (add / edit)
// ---------------------------------------------------------------------------
let modalRating = 0;
function openBookModal(opts) {
    const book = opts.book || null;
    const status = book ? book.status : (opts.status || "reading");
    $("#book-modal-title").textContent = book ? "Edit book" : (status === "finished" ? "Add a read book" : status === "want" ? "Add to your list" : "Add a book");
    $("#f-id").value = book ? book.id : "";
    $("#f-title").value = book ? book.title : "";
    $("#f-author").value = book ? book.author : "";
    $("#f-pages").value = book && book.totalPages ? String(book.totalPages) : "";
    $("#f-isbn").value = book ? book.isbn : "";
    $("#f-format").value = book ? book.format : "physical";
    $("#f-year").value = book && book.publishedYear ? String(book.publishedYear) : "";
    $("#f-series").value = book ? book.seriesName : "";
    $("#f-series-num").value = book && book.seriesNumber != null ? String(book.seriesNumber) : "";
    $("#f-cover").value = book ? book.coverUrl : "";
    $("#f-owned").checked = book ? !!book.owned : false;
    $("#f-location").value = book ? (book.location || "") : "";
    const locs = allLocations();
    $("#locations-datalist").innerHTML = locs.map((l) => `<option value="${esc(l)}"></option>`).join("");
    $("#f-desc").value = book ? (book.description || "") : "";
    $("#f-review").value = book ? (book.review || "") : "";
    $("#f-tags").value = book && book.tags ? book.tags.join(", ") : "";
    $("#f-collections").value = book && book.collections ? book.collections.join(", ") : "";
    $("#f-pick-reason").value = book ? (book.pickReason || "") : "";
    $("#f-expectation").value = book && book.expectation ? String(book.expectation) : "";
    $("#f-loan-due").value = book && book.loanDue ? book.loanDue : "";
    renderTagHelpers();
    $("#cover-candidates").innerHTML = "";
    setCoverPreview(book ? book.coverUrl : "");
    $$("input[name='f-status']").forEach((r) => (r.checked = r.value === status));
    toggleStatusFields(status);
    $("#f-started").value = (book && book.startedAt) ? book.startedAt.slice(0, 10) : todayISODate();
    $("#f-finished").value = (book && book.finishedAt) ? book.finishedAt.slice(0, 10) : todayISODate();
    modalRating = book && book.rating ? book.rating : 0;
    paintStars($("#f-stars"), modalRating);
    updatePagesLabel();
    showModal("book-modal");
    setTimeout(() => $("#f-title").focus(), 50);
    // Editing a book with no genres yet → quietly look them up and fill in.
    if (book && (!book.tags || !book.tags.length))
        fetchGenresForForm({ quiet: true, onlyIfEmpty: true, forId: book.id });
}
function toggleStatusFields(status) {
    $("#reading-fields").hidden = status !== "reading";
    $("#finished-fields").hidden = status !== "finished";
}
function updatePagesLabel() {
    const fmt = $("#f-format").value;
    $("#f-pages").previousElementSibling.childNodes[0].nodeValue = fmt === "audio" ? "Total minutes" : "Total pages";
}
function setCoverPreview(url) {
    const box = $("#f-cover-preview");
    box.innerHTML = url ? `<img src="${esc(url)}" alt="cover" data-fallback="ph" />` : `<span class="cover-ph">No cover</span>`;
}
function renderTagHelpers() {
    const tags = allTags();
    $("#tags-datalist").innerHTML = tags.map((t) => `<option value="${esc(t)}"></option>`).join("");
    const curT = parseList($("#f-tags").value).map((t) => t.toLowerCase());
    $("#tag-suggest").innerHTML = tags.filter((t) => curT.indexOf(t.toLowerCase()) < 0).slice(0, 12).map((t) => `<span class="tag" data-add-tag="${esc(t)}">+ ${esc(t)}</span>`).join("");
    const cols = allCollections();
    $("#collections-datalist").innerHTML = cols.map((t) => `<option value="${esc(t)}"></option>`).join("");
    const curC = parseList($("#f-collections").value).map((t) => t.toLowerCase());
    $("#collection-suggest").innerHTML = cols.filter((t) => curC.indexOf(t.toLowerCase()) < 0).slice(0, 12).map((t) => `<span class="tag" data-add-collection="${esc(t)}">+ 📁 ${esc(t)}</span>`).join("");
}
// Open Library "subjects" are noisy (bestseller lists, "large type", library
// housekeeping). Keep the ones that read like genres, title-cased and deduped.
function cleanSubjects(subjects) {
    if (!Array.isArray(subjects))
        return [];
    const BAD = /\d|fiction in|accessible|reading level|nyt|new york times|bestsell|large type|protected daisy|in library|overdrive|lending|open library|internet archive|braille|audiobook|ebook|collection|general/i;
    // Words that signal a genre rather than a plot element (OL mixes both, and
    // doesn't rank them, so "Arkenstone" and "Fantasy" sit side by side).
    const GENRE = /fiction|fantasy|romance|myster|thriller|horror|histor|biograph|memoir|science|sci-?fi|young adult|nonfiction|non-fiction|poetry|classic|adventure|literary|literature|contemporary|dystopia|paranormal|crime|detective|self-help|philosoph|humou?r|comic|graphic novel|children|juvenile|coming of age|mytholog|retelling|saga|epic|western|suspense|drama|essays|short stories|feminis|queer|lgbt|thriller|horror|western|magical realism/i;
    const seen = new Set(), hits = [], rest = [];
    for (let s of subjects) {
        s = String(s || "").trim();
        if (s.length < 3 || s.length > 26 || BAD.test(s))
            continue;
        const key = s.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        // Capitalise after a space or hyphen only: \b also fires after an apostrophe ("Children'S").
        const titled = s.toLowerCase().replace(/(^|[\s-])\w/g, (c) => c.toUpperCase());
        (GENRE.test(s) ? hits : rest).push(titled);
    }
    // Genre-looking terms first; only fall back to other subjects if we found
    // barely any real genres, so obscure books still get something.
    return (hits.length >= 3 ? hits : hits.concat(rest)).slice(0, 5);
}
// Look up genres for whatever's in the add/edit form and merge them into the
// tags field. Used by the "✨ Fetch genres" button and auto-run when editing a
// book that has none yet.
async function fetchGenresForForm(opts) {
    opts = opts || {};
    const title = $("#f-title").value.trim(), author = $("#f-author").value.trim(), isbn = $("#f-isbn").value.trim();
    if (!title && !isbn) {
        if (!opts.quiet)
            toast("ℹ️", "Add a title first", "Then I can look up its genres.");
        return;
    }
    const btn = $("#btn-fetch-genres");
    if (btn && !opts.quiet) {
        btn.disabled = true;
        btn.textContent = "Fetching…";
    }
    try {
        let docs = await searchOpenLibrary(title, author, isbn);
        if (author && !isbn) {
            const m = docs.filter((d) => authorMatches(author, d.author_name));
            if (m.length)
                docs = m;
        }
        const doc = docs.find((d) => Array.isArray(d.subject) && d.subject.length) || docs[0];
        let picks = cleanSubjects((doc && doc.subject) || []);
        // The work record usually carries a richer subject list than search docs.
        if (picks.length < 3 && doc && doc.key) {
            try {
                const w = await (await fetch("https://openlibrary.org" + doc.key + ".json")).json();
                picks = cleanSubjects((w.subjects || []).concat(doc.subject || []));
            }
            catch (e) { /* keep what we have */ }
        }
        if (opts.forId && $("#f-id").value !== opts.forId)
            return; // modal moved on to another book
        if (!picks.length) {
            if (!opts.quiet)
                toast("🔍", "No genres found", "Add a couple by hand below.");
            return;
        }
        const existing = parseList($("#f-tags").value);
        if (opts.onlyIfEmpty && existing.length)
            return;
        const have = new Set(existing.map((x) => x.toLowerCase()));
        const merged = existing.slice();
        picks.forEach((pk) => { if (!have.has(pk.toLowerCase())) {
            have.add(pk.toLowerCase());
            merged.push(pk);
        } });
        $("#f-tags").value = merged.join(", ");
        renderTagHelpers();
        if (!opts.quiet)
            toast("🏷️", "Genres added", picks.join(", "));
    }
    catch (e) {
        if (!opts.quiet)
            toast("⚠️", "Couldn't fetch genres", "Check your connection, or add them by hand.");
    }
    finally {
        if (btn && !opts.quiet) {
            btn.disabled = false;
            btn.textContent = "✨ Fetch genres";
        }
    }
}
async function handleFetch() {
    const title = $("#f-title").value.trim(), author = $("#f-author").value.trim(), isbn = $("#f-isbn").value.trim();
    if (!title && !isbn) {
        toast("ℹ️", "Type a title first", "Then I can look up the cover.");
        return;
    }
    const btn = $("#btn-fetch");
    btn.disabled = true;
    btn.textContent = "Searching…";
    try {
        let docs = await searchOpenLibrary(title, author, isbn);
        if (!docs.length && author && !isbn) {
            // Strict title+author search can miss a real book; retry on title alone.
            docs = await searchOpenLibrary(title, "", "");
        }
        if (!docs.length) {
            toast("🔍", "No matches found", author ? "Double-check the author's spelling, or paste a cover URL." : "Try adding the author, or paste a cover URL.");
            return;
        }
        // With an author given, only trust same-author results — a book with the
        // same title by someone else must not fill in the cover/pages/ISBN.
        if (author && !isbn) {
            const matched = docs.filter((d) => authorMatches(author, d.author_name));
            if (matched.length) {
                docs = matched;
            }
            else {
                renderCandidates(docs);
                toast("🔍", "Couldn't confirm that author", `No “${title}” by ${author} in the catalogue — pick the right book below to fill its details, or leave what you typed.`);
                return; // leave the user's fields untouched rather than fill wrong data
            }
        }
        // Show the matches as a pickable list and pre-fill from the best one,
        // leaving anything the user already typed untouched.
        renderCandidates(docs);
        applyDoc(docs[0], { overwrite: false });
        toast("✨", "Found it!", docs.length > 1 ? "Not the one? Pick another below." : "Wrong cover or genres? Tweak them below.");
    }
    catch (e) {
        console.warn(e);
        toast("⚠️", "Lookup failed", "Check your connection, or paste a cover URL.");
    }
    finally {
        btn.disabled = false;
        btn.textContent = "🔍 Auto-fetch details & cover";
    }
}
// The most recent search results, kept so the candidate click handler can look
// a pick up by index. A token guards the async description/genre fetch so a
// slow response from an earlier pick can't overwrite a newer one.
let lastSearchDocs = [];
let applyDocToken = 0;
// Fill the add/edit form from one Open Library result. overwrite=true means the
// user explicitly picked this book, so replace the catalogue fields;
// overwrite=false auto-fills from the top match but keeps whatever was typed.
async function applyDoc(doc, opts) {
    if (!doc)
        return;
    opts = opts || {};
    const overwrite = !!opts.overwrite;
    const myToken = ++applyDocToken;
    const put = (sel, val) => { if (val == null || val === "")
        return; if (overwrite || !$(sel).value)
        $(sel).value = String(val); };
    put("#f-title", doc.title);
    put("#f-author", doc.author_name && doc.author_name[0]);
    put("#f-pages", doc.number_of_pages_median);
    put("#f-isbn", doc.isbn && doc.isbn[0]);
    put("#f-year", doc.first_publish_year);
    const cover = doc.cover_i ? coverFromId(doc.cover_i) : (doc.isbn && doc.isbn[0] ? coverFromIsbn(doc.isbn[0]) : "");
    if (cover && (overwrite || !$("#f-cover").value)) {
        $("#f-cover").value = cover;
        setCoverPreview(cover);
    }
    const picks = cleanSubjects(doc.subject || []);
    if (picks.length && (overwrite || !$("#f-tags").value.trim())) {
        $("#f-tags").value = picks.join(", ");
        renderTagHelpers();
    }
    // The work record carries the description + a fuller subject list. Fetch it,
    // but drop the result if a newer pick has since superseded this one.
    if (doc.key && (overwrite || picks.length < 3 || !$("#f-desc").value.trim())) {
        try {
            const w = await (await fetch("https://openlibrary.org" + doc.key + ".json")).json();
            if (myToken !== applyDocToken || !w)
                return;
            let d = w.description;
            if (d && typeof d === "object")
                d = d.value;
            d = d ? String(d).split("\n")[0].slice(0, 600) : "";
            if (overwrite)
                $("#f-desc").value = d; // reflect the chosen book, even if blank
            else if (d && !$("#f-desc").value.trim())
                $("#f-desc").value = d;
            const richer = cleanSubjects((w.subjects || []).concat(doc.subject || []));
            if (richer.length > picks.length && (overwrite || !$("#f-tags").value.trim())) {
                $("#f-tags").value = richer.join(", ");
                renderTagHelpers();
            }
        }
        catch (e) { /* offline or no work record — keep what we have */ }
    }
}
// Render the search results as a list of pickable books (cover + title +
// author + year), so the user chooses the right edition instead of us guessing.
function renderCandidates(docs, selIdx) {
    lastSearchDocs = Array.isArray(docs) ? docs : [];
    const box = $("#cover-candidates");
    if (!lastSearchDocs.length) {
        box.innerHTML = "";
        return;
    }
    const cards = lastSearchDocs.slice(0, 8).map((d, i) => {
        const thumb = d.cover_i ? coverFromId(d.cover_i, "M") : (d.isbn && d.isbn[0] ? coverFromIsbn(d.isbn[0], "M") : "");
        const cov = thumb
            ? `<img src="${esc(thumb)}" alt="" loading="lazy" data-fallback="cand" />`
            : `<span class="cand-noimg">📕</span>`;
        const bits = [d.author_name && d.author_name[0] ? esc(d.author_name[0]) : "Unknown author"];
        if (d.first_publish_year)
            bits.push(String(d.first_publish_year));
        if (d.number_of_pages_median)
            bits.push(d.number_of_pages_median + "p");
        return `<button type="button" class="cand${i === selIdx ? " sel" : ""}" data-doc-idx="${i}" title="Use this book's details">
        <span class="cand-cover">${cov}</span>
        <span class="cand-meta"><span class="cand-title">${esc(d.title || "Untitled")}</span><span class="cand-sub">${bits.join(" · ")}</span></span>
      </button>`;
    }).join("");
    const hint = lastSearchDocs.length > 1 ? "Pick the right book to autofill its details:" : "Found this — pick it to fill the rest:";
    box.innerHTML = `<p class="cand-hint muted">${hint}</p><div class="cand-list">${cards}</div>`;
}
function saveBookFromForm(e) {
    e.preventDefault();
    const id = $("#f-id").value;
    const status = $$("input[name='f-status']").find((r) => r.checked).value;
    const existing = id ? state.books.find((b) => b.id === id) : null;
    const title = $("#f-title").value.trim();
    if (!title)
        return;
    const wasFinished = existing && existing.status === "finished";
    const book = existing || { id: uid(), addedAt: new Date().toISOString(), logs: [], quotes: [], readCount: 1, finishHistory: [] };
    book.title = title;
    book.author = $("#f-author").value.trim();
    book.totalPages = Number($("#f-pages").value) || 0;
    book.isbn = $("#f-isbn").value.trim();
    book.format = $("#f-format").value;
    book.publishedYear = Number($("#f-year").value) || null;
    book.seriesName = $("#f-series").value.trim();
    book.seriesNumber = $("#f-series-num").value !== "" ? Number($("#f-series-num").value) : null;
    book.coverUrl = $("#f-cover").value.trim();
    book.owned = $("#f-owned").checked;
    book.location = $("#f-location").value.trim();
    book.description = $("#f-desc").value.trim();
    book.review = $("#f-review").value.trim();
    book.tags = parseList($("#f-tags").value);
    book.collections = parseList($("#f-collections").value);
    book.pickReason = $("#f-pick-reason").value.trim();
    book.expectation = Number($("#f-expectation").value) || null;
    book.loanDue = $("#f-loan-due").value || "";
    book.quotes = book.quotes || [];
    book.status = status;
    if (status === "reading") {
        book.startedAt = $("#f-started").value ? new Date($("#f-started").value).toISOString() : new Date().toISOString();
    }
    else if (status === "want") {
        /* no dates */
    }
    else if (status === "finished") {
        book.finishedAt = $("#f-finished").value ? new Date($("#f-finished").value).toISOString() : new Date().toISOString();
        book.startedAt = book.startedAt || book.finishedAt;
        book.rating = modalRating || book.rating || null;
        if (book.logs.length === 0 && book.totalPages > 0) {
            book.logs.push({ id: uid(), date: book.finishedAt, pages: book.totalPages, minutes: 0, mood: "", note: "Added as already read" });
        }
        if (!wasFinished) {
            book.finishHistory = book.finishHistory || [];
            book.finishHistory.push({ date: book.finishedAt, rating: book.rating || null });
            book.bookmark = null;
        }
    }
    if (!existing) {
        const key = (title + "|" + book.author).toLowerCase();
        if (state.books.some((b) => (b.title + "|" + (b.author || "")).toLowerCase() === key)
            && !confirm(`You already have “${title}”${book.author ? " by " + book.author : ""} on your shelves.\n\nAdd it again anyway?`))
            return;
        state.books.push(book);
    }
    closeModals();
    commit();
    checkNewBadges();
    if (status === "finished" && !wasFinished)
        confetti();
    toast("✅", existing ? "Book updated" : "Book added", title);
}
// ---------------------------------------------------------------------------
// Log / finish / rate dialogs
// ---------------------------------------------------------------------------
function openLogModal(book, log) {
    restoreTimer(book.id); // resume a session left running before the app was closed
    const isAudio = book.format === "audio";
    const baseline = pagesBefore(book, log);
    $("#log-book-id").value = book.id;
    $("#log-id").value = log ? log.id : "";
    $("#log-baseline").value = String(baseline);
    $("#log-book-name").textContent = book.title;
    $("#log-modal-title").textContent = log ? "Edit reading session" : "Log a reading session";
    // Audio books track minutes as a running total per session; page-based books
    // ask for the page you've reached and we work out the delta ourselves.
    $("#log-pages-label").textContent = isAudio ? "Minutes read this session *" : "Current page *";
    $("#log-pages").min = String(isAudio ? 1 : baseline + 1);
    $("#log-pages").value = log ? String(isAudio ? log.pages : baseline + log.pages) : "";
    $("#log-minutes").value = log && log.minutes ? String(log.minutes) : "";
    $("#log-note").value = log ? log.note : "";
    $("#log-when").value = log ? toLocalInput(log.date) : nowLocalInput();
    paintMood(log ? log.mood : "");
    updateLogPageHint();
    showModal("log-modal");
    setTimeout(() => $("#log-pages").focus(), 50);
}
// Live helper under the page field: shows where you left off and the pages
// this session works out to. Hidden entirely for audio books.
function updateLogPageHint() {
    const hint = $("#log-page-hint");
    if (!hint)
        return;
    const book = state.books.find((b) => b.id === $("#log-book-id").value);
    if (!book || book.format === "audio") {
        hint.hidden = true;
        return;
    }
    hint.hidden = false;
    const baseline = Number($("#log-baseline").value) || 0;
    const total = book.totalPages || 0;
    const cur = Number($("#log-pages").value);
    let msg = (baseline > 0 ? `You were on page ${num(baseline)}` : "Starting from the beginning");
    if (total)
        msg += ` of ${num(total)}`;
    msg += ".";
    let warn = false;
    if ($("#log-pages").value !== "") {
        const delta = cur - baseline;
        if (delta > 0)
            msg += ` That's +${num(delta)} ${unitLabel(book)} this session.`;
        else {
            msg += " ⚠️ Enter a page beyond where you left off.";
            warn = true;
        }
    }
    hint.textContent = msg;
    hint.classList.toggle("warn", warn);
}
function paintMood(mood) {
    $("#log-mood").value = mood || "";
    $$("#mood-row button").forEach((b) => b.classList.toggle("sel", b.dataset.mood === mood));
}
function saveLog(e) {
    e.preventDefault();
    const book = state.books.find((b) => b.id === $("#log-book-id").value);
    if (!book)
        return;
    const isAudio = book.format === "audio";
    const entered = Number($("#log-pages").value);
    if (!entered || entered < 1)
        return;
    // For page-based books the field holds the page reached; the session's page
    // count is that minus where we left off. Audio still logs raw minutes.
    const baseline = Number($("#log-baseline").value) || 0;
    const pages = isAudio ? entered : entered - baseline;
    if (!isAudio && pages < 1) {
        toast("⚠️", "Check the page number", `You were already on page ${num(baseline)} — enter a higher page.`);
        return;
    }
    const when = $("#log-when").value ? new Date($("#log-when").value).toISOString() : new Date().toISOString();
    const note = $("#log-note").value.trim();
    const minutes = Number($("#log-minutes").value) || 0;
    const mood = $("#log-mood").value || "";
    const editId = $("#log-id").value;
    if (editId) {
        const lg = book.logs.find((x) => x.id === editId);
        if (lg) {
            lg.pages = pages;
            lg.date = when;
            lg.note = note;
            lg.minutes = minutes;
            lg.mood = mood;
        }
    }
    else {
        book.logs.push({ id: uid(), date: when, pages, minutes, mood, note });
    }
    resetTimer();
    closeModals();
    commit(); // already re-renders the open book page
    checkNewBadges();
    toast(editId ? "✎" : "📖", editId ? "Log updated" : "Logged " + pages + " " + unitLabel(book), book.title);
}
let finishRating = 0;
function openFinishModal(book) {
    $("#finish-mode").value = "finish";
    $("#finish-book-id").value = book.id;
    $("#finish-book-name").textContent = book.title;
    $("#finish-date").value = todayISODate();
    finishRating = book.rating || 0;
    paintStars($("#finish-stars"), finishRating);
    showModal("finish-modal");
}
function openRereadModal(book) {
    openFinishModal(book);
    $("#finish-mode").value = "reread";
    $("#finish-modal-title").textContent = "Finished a re-read";
    finishRating = 0; // rate THIS read on its own
    paintStars($("#finish-stars"), 0);
}
function saveFinish(e) {
    e.preventDefault();
    const book = state.books.find((b) => b.id === $("#finish-book-id").value);
    if (!book)
        return;
    const mode = $("#finish-mode").value || "finish";
    const when = $("#finish-date").value ? new Date($("#finish-date").value).toISOString() : new Date().toISOString();
    if (mode === "reread") {
        book.readCount = (book.readCount || 1) + 1;
        book.finishedAt = when;
        book.finishHistory = book.finishHistory || [];
        book.finishHistory.push({ date: when, rating: finishRating || null });
        if (finishRating)
            book.rating = finishRating;
        closeModals();
        commit();
        checkNewBadges();
        confetti();
        toast("🔁", "Re-read finished!", book.title + " · " + book.readCount + "× read");
        return;
    }
    const wasFinished = book.status === "finished";
    book.status = "finished";
    book.finishedAt = when;
    book.rating = finishRating || book.rating || null;
    const read = pagesRead(book);
    if (book.totalPages && read < book.totalPages) {
        book.logs.push({ id: uid(), date: book.finishedAt, pages: book.totalPages - read, minutes: 0, mood: "", note: "Finished the book" });
    }
    if (!wasFinished) {
        book.finishHistory = book.finishHistory || [];
        book.finishHistory.push({ date: book.finishedAt, rating: book.rating || null });
        book.bookmark = null; // journey's over — no need to keep your place
    }
    closeModals();
    commit();
    checkNewBadges();
    if (!wasFinished)
        confetti();
    toast("🏁", "Finished!", book.title);
}
function rateBook(book) {
    $("#finish-mode").value = "finish";
    $("#finish-modal-title").textContent = "Rate this book";
    $("#finish-book-id").value = book.id;
    $("#finish-book-name").textContent = book.title;
    $("#finish-date").value = (book.finishedAt || new Date().toISOString()).slice(0, 10);
    finishRating = book.rating || 0;
    paintStars($("#finish-stars"), finishRating);
    showModal("finish-modal");
}
// ---------------------------------------------------------------------------
// Bookmark ("where I left off") + DNF-reason dialogs
// ---------------------------------------------------------------------------
function openBookmarkModal(book) {
    $("#bm-book-id").value = book.id;
    $("#bm-book-name").textContent = book.title;
    $("#bm-page").value = book.bookmark && book.bookmark.page ? String(book.bookmark.page) : "";
    $("#bm-note").value = book.bookmark ? book.bookmark.note : "";
    $("#bm-clear").hidden = !book.bookmark;
    showModal("bookmark-modal");
    setTimeout(() => $("#bm-note").focus(), 50);
}
function openLendModal(book) {
    $("#lend-book-id").value = book.id;
    $("#lend-book-name").textContent = book.title;
    $("#lend-name").value = book.lentTo || "";
    $("#lend-date").value = new Date().toISOString().slice(0, 10);
    showModal("lend-modal");
    setTimeout(() => $("#lend-name").focus(), 50);
}
function saveLend(e) {
    e.preventDefault();
    const book = state.books.find((b) => b.id === $("#lend-book-id").value);
    if (!book)
        return;
    const name = $("#lend-name").value.trim();
    if (!name)
        return;
    book.lentTo = name;
    book.lentAt = $("#lend-date").value ? new Date($("#lend-date").value + "T12:00:00").toISOString() : new Date().toISOString();
    closeModals();
    commit();
    toast("📤", "Lent out", `“${book.title}” is with ${name} now`);
}
function saveBookmark(e) {
    e.preventDefault();
    const book = state.books.find((b) => b.id === $("#bm-book-id").value);
    if (!book)
        return;
    const page = $("#bm-page").value ? Number($("#bm-page").value) : null;
    const note = $("#bm-note").value.trim();
    if (!page && !note) {
        closeModals();
        return;
    }
    book.bookmark = { page, note, date: new Date().toISOString() };
    closeModals();
    commit();
    toast("🔖", "Bookmark saved", (page ? "p." + page + " · " : "") + book.title);
}
function clearBookmark() {
    const book = state.books.find((b) => b.id === $("#bm-book-id").value);
    if (!book)
        return;
    book.bookmark = null;
    closeModals();
    commit();
    toast("🔖", "Bookmark cleared", book.title);
}
function openDnfModal(book) {
    $("#dnf-book-id").value = book.id;
    $("#dnf-book-name").textContent = book.title;
    $("#dnf-reason").value = book.dnfReason || "";
    showModal("dnf-modal");
    setTimeout(() => $("#dnf-reason").focus(), 50);
}
function saveDnf(e) {
    e.preventDefault();
    const book = state.books.find((b) => b.id === $("#dnf-book-id").value);
    if (!book)
        return;
    book.status = "dnf";
    book.finishedAt = book.finishedAt || new Date().toISOString();
    book.dnfReason = $("#dnf-reason").value.trim();
    book.bookmark = null;
    closeModals();
    commit();
    toast("🚧", "Did not finish", book.title);
}
// ---------------------------------------------------------------------------
// Reading-session timer
// ---------------------------------------------------------------------------
// The timer runs off an absolute start timestamp mirrored to localStorage, so a
// session survives the app being backgrounded and killed by the OS (mobile does
// this after a while). Reopening the same book's log resumes where we left off;
// sessions older than TIMER_MAX_MS are treated as abandoned.
const TIMER_KEY = "enkelas-bookshelf-timer";
const TIMER_MAX_MS = 12 * 3600 * 1000;
let timerStart = null, timerInterval = null;
function savedTimer() {
    try {
        const v = JSON.parse(localStorage.getItem(TIMER_KEY) || "null");
        return v && typeof v.start === "number" ? v : null;
    }
    catch (e) {
        return null;
    }
}
function paintTimer() {
    const read = $("#timer-read");
    if (!read || timerStart == null)
        return;
    const s = Math.max(0, Math.floor((Date.now() - timerStart) / 1000));
    read.textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}
function runTimer(startAt) {
    if (timerInterval)
        clearInterval(timerInterval);
    timerStart = startAt;
    $("#timer-btn").textContent = "⏹ Stop timer";
    $("#timer-read").hidden = false;
    paintTimer(); // show the right value at once — matters when resuming a session
    timerInterval = setInterval(paintTimer, 1000);
}
// clearSaved=false stops the visible ticker but keeps the persisted session, so
// closing the modal (or any incidental closeModals()) doesn't discard a running
// timer — only an explicit Stop or a saved log clears it.
function resetTimer(clearSaved = true) {
    if (timerInterval)
        clearInterval(timerInterval);
    timerInterval = null;
    timerStart = null;
    if (clearSaved) {
        try {
            localStorage.removeItem(TIMER_KEY);
        }
        catch (e) { /* ignore */ }
    }
    const btn = $("#timer-btn"), read = $("#timer-read");
    if (btn)
        btn.textContent = "⏱ Start timer";
    if (read) {
        read.hidden = true;
        read.textContent = "00:00";
    }
}
// Resume a still-fresh persisted session for this book when its log opens;
// otherwise start from a clean slate (leaving any other book's session intact).
function restoreTimer(bookId) {
    const saved = savedTimer();
    if (saved && saved.bookId === bookId && Date.now() - saved.start < TIMER_MAX_MS)
        runTimer(saved.start);
    else
        resetTimer(false);
}
function toggleTimer() {
    if (timerStart) {
        const mins = Math.max(0, Math.round((Date.now() - timerStart) / 60000));
        $("#log-minutes").value = String((Number($("#log-minutes").value) || 0) + mins);
        resetTimer();
    }
    else {
        const start = Date.now();
        try {
            localStorage.setItem(TIMER_KEY, JSON.stringify({ start, bookId: $("#log-book-id").value }));
        }
        catch (e) { /* ignore */ }
        runTimer(start);
    }
}
// ---------------------------------------------------------------------------
// Barcode scanner
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// EAN-13 fallback decoder — iOS Safari has no BarcodeDetector, so on Apple
// devices we decode ISBN barcodes ourselves from camera frames. EAN-13 is a
// 1D code: 95 modules = guard(3) + 6 digits(7 each, L/G parity encodes the
// 13th digit) + guard(5) + 6 digits(7 each) + guard(3). We scan several
// horizontal lines, run-length encode them, and pattern-match run widths.
// Checksum + 978/979 prefix keep false positives out.
// ---------------------------------------------------------------------------
const EAN_SIG = [
    [3, 2, 1, 1], [2, 2, 2, 1], [2, 1, 2, 2], [1, 4, 1, 1], [1, 1, 3, 2],
    [1, 2, 3, 1], [1, 1, 1, 4], [1, 3, 1, 2], [1, 2, 1, 3], [3, 1, 1, 2],
]; // G-encoding signature = the same reversed; R-encoding = same as L
const EAN_PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
function eanMatchDigit(runs, i, rightSide) {
    const total = runs[i] + runs[i + 1] + runs[i + 2] + runs[i + 3];
    if (!total)
        return null;
    let best = null, bestD = Infinity, secondD = Infinity;
    for (let d = 0; d < 10; d++) {
        const sig = EAN_SIG[d];
        let dl = 0, dg = 0;
        for (let k = 0; k < 4; k++) {
            const w = (runs[i + k] * 7) / total;
            dl += Math.abs(w - sig[k]);
            dg += Math.abs(w - sig[3 - k]);
        }
        const cand = rightSide ? [[dl, "L"]] : [[dl, "L"], [dg, "G"]];
        for (const [dist, par] of cand) {
            if (dist < bestD) {
                secondD = bestD;
                bestD = dist;
                best = { d, par };
            }
            else if (dist < secondD)
                secondD = dist;
        }
    }
    if (!best || bestD > 1.5 || secondD - bestD < 0.25)
        return null; // too blurry/ambiguous
    return best;
}
function eanGuardOk(runs, i, count, m) {
    let total = 0;
    for (let k = 0; k < count; k++) {
        if (runs[i + k] == null)
            return false;
        total += runs[i + k];
    }
    if (Math.abs(total / count - m) > m * 0.55)
        return false;
    for (let k = 0; k < count; k++)
        if (Math.abs(runs[i + k] - m) > m * 0.7)
            return false;
    return true;
}
function eanDecodeRuns(runs, startsDark) {
    // runs = widths of alternating dark/light stretches; runs[0] darkness = startsDark
    for (let i = startsDark ? 0 : 1; i + 58 < runs.length; i += 2) {
        const m = (runs[i] + runs[i + 1] + runs[i + 2]) / 3; // start guard 1-1-1
        if (m < 1 || !eanGuardOk(runs, i, 3, m))
            continue;
        let ok = true, parity = "", digits = "";
        for (let d = 0; d < 6 && ok; d++) {
            const g = i + 3 + d * 4;
            const tot = runs[g] + runs[g + 1] + runs[g + 2] + runs[g + 3];
            if (Math.abs(tot - 7 * m) > 3 * m) {
                ok = false;
                break;
            }
            const hit = eanMatchDigit(runs, g, false);
            if (!hit) {
                ok = false;
                break;
            }
            digits += hit.d;
            parity += hit.par;
        }
        if (!ok || !eanGuardOk(runs, i + 27, 5, m))
            continue;
        for (let d = 0; d < 6 && ok; d++) {
            const g = i + 32 + d * 4;
            const tot = runs[g] + runs[g + 1] + runs[g + 2] + runs[g + 3];
            if (Math.abs(tot - 7 * m) > 3 * m) {
                ok = false;
                break;
            }
            const hit = eanMatchDigit(runs, g, true);
            if (!hit) {
                ok = false;
                break;
            }
            digits += hit.d;
        }
        if (!ok || !eanGuardOk(runs, i + 56, 3, m))
            continue;
        const first = EAN_PARITY.indexOf(parity);
        if (first < 0)
            continue;
        const code = first + digits;
        let sum = 0;
        for (let k = 0; k < 12; k++)
            sum += Number(code[k]) * (k % 2 ? 3 : 1);
        if ((10 - (sum % 10)) % 10 !== Number(code[12]))
            continue;
        if (!/^97[89]/.test(code))
            continue; // books only — ignores price add-on codes
        return code;
    }
    return null;
}
function eanRowRuns(data, w, y) {
    const off = y * w * 4;
    let min = 255, max = 0;
    const lum = new Array(w);
    for (let x = 0; x < w; x++) {
        const j = off + x * 4;
        const v = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
        lum[x] = v;
        if (v < min)
            min = v;
        else if (v > max)
            max = v;
    }
    if (max - min < 48)
        return null; // no barcode contrast on this line
    const thr = (min + max) / 2;
    const runs = [];
    let dark = lum[0] < thr, len = 1;
    for (let x = 1; x < w; x++) {
        const d = lum[x] < thr;
        if (d === dark)
            len++;
        else {
            runs.push(len);
            dark = d;
            len = 1;
        }
    }
    runs.push(len);
    return { runs, startsDark: lum[0] < thr };
}
function decodeEAN13FromCanvas(canvas) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const w = canvas.width, h = canvas.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let f = 0.30; f <= 0.70; f += 0.05) {
        const row = eanRowRuns(data, w, Math.round(h * f));
        if (!row)
            continue;
        const fwd = eanDecodeRuns(row.runs, row.startsDark);
        if (fwd)
            return fwd;
        const rev = row.runs.slice().reverse();
        const revStartsDark = row.startsDark === (row.runs.length % 2 === 1);
        const back = eanDecodeRuns(rev, revStartsDark);
        if (back)
            return back;
    }
    return null;
}
window.__decodeEAN13Canvas = decodeEAN13FromCanvas; // debug/test hook (no camera needed)
function decodeEAN13FromVideo(video, canvas) {
    if (!video.videoWidth)
        return null;
    const w = Math.min(900, video.videoWidth);
    const h = Math.round(video.videoHeight * (w / video.videoWidth));
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d", { willReadFrequently: true }).drawImage(video, 0, 0, w, h);
    return decodeEAN13FromCanvas(canvas);
}
let scanStream = null, scanLoop = null, scanDetector = null;
async function openScan(onDetect) {
    const onCode = typeof onDetect === "function" ? onDetect : null; // called via addEventListener too
    // Native BarcodeDetector where available (Android/Chrome); otherwise the
    // built-in EAN-13 decoder above (iOS Safari has no BarcodeDetector).
    scanDetector = null;
    if ("BarcodeDetector" in window) {
        try {
            scanDetector = new window.BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a"] });
        }
        catch (e) {
            try {
                scanDetector = new window.BarcodeDetector();
            }
            catch (e2) {
                scanDetector = null;
            }
        }
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        toast("⚠️", "No camera access", "Type the ISBN instead.");
        return;
    }
    try {
        scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } } });
    }
    catch (e) {
        toast("⚠️", "Camera blocked", "Allow camera access, or type the ISBN.");
        return;
    }
    const v = $("#scan-video");
    v.srcObject = scanStream;
    try {
        await v.play();
    }
    catch (e) { /* ignore */ }
    showModal("scan-modal");
    const grabCanvas = document.createElement("canvas");
    // Decoding a frame can take longer than the interval on a slow phone; without
    // this guard the callbacks pile up and compete for the CPU, making the scanner
    // progressively worse exactly when it's already struggling.
    let scanning = false;
    scanLoop = setInterval(async () => {
        if (!scanStream || scanning)
            return;
        scanning = true;
        try {
            let raw = "";
            if (scanDetector) {
                const codes = await scanDetector.detect(v);
                if (codes && codes.length)
                    raw = String(codes[0].rawValue || "").replace(/[^0-9Xx]/g, "");
            }
            else {
                raw = decodeEAN13FromVideo(v, grabCanvas) || "";
            }
            if (raw.length >= 10) {
                stopScan();
                $("#scan-modal").hidden = true;
                if (onCode)
                    onCode(raw);
                else {
                    $("#f-isbn").value = raw;
                    handleFetch();
                }
            }
        }
        catch (e) { /* keep scanning */ }
        finally {
            scanning = false;
        }
    }, scanDetector ? 500 : 350);
}
function stopScan() {
    if (scanLoop)
        clearInterval(scanLoop);
    scanLoop = null;
    if (scanStream) {
        scanStream.getTracks().forEach((t) => t.stop());
        scanStream = null;
    }
    const v = $("#scan-video");
    if (v)
        v.srcObject = null;
}
/** Diacritic- and case-insensitive, for comparing what two catalogues call the
 *  same thing. */
function foldText(s) {
    return String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}
function bareTitleOf(raw) {
    return String(raw || "").replace(/\s*\[.*?\]\s*$/, "").replace(/\s*\(.*?\)\s*$/, "").trim();
}
/** Drop a trailing parenthetical and anything after a colon, so
 *  "Dune (Dune, #1): 50th Anniversary" and "Dune" are the same book. */
function compareTitle(raw) {
    const bare = bareTitleOf(raw);
    const colon = bare.indexOf(":");
    return foldText(colon > -1 ? bare.slice(0, colon) : bare);
}
/** An ISBN-13 in the form printed on the back of the book. */
function isbnFormatted(raw) {
    const d = String(raw || "");
    if (d.length !== 13)
        return d;
    return `${d.slice(0, 3)}-${d[3]}-${d.slice(4, 7)}-${d.slice(7, 12)}-${d[12]}`;
}
/** "The Well of Ascension (Mistborn, #2)" → { name: "Mistborn", number: 2 }.
 *  Tail-anchored, so a parenthetical of its own ("(Illustrated Edition)") isn't
 *  read as a series. */
function parseSeriesFromTitle(title) {
    const m = String(title || "").match(/\(([^,(#]+?)[,]?\s*#\s*(\d+(?:\.\d+)?)\)\s*$/);
    return m ? { name: m[1].trim(), number: Number(m[2]) } : null;
}
/** "The Mistborn Saga #3" → { name: "The Mistborn Saga", number: 3 }, and a bare
 *  "The Kingkiller Chronicle" → that, with no number.
 *
 *  Deliberately NOT used on titles: a series string is already declared to be
 *  one, so a trailing number can be read as an instalment. A title can't, or
 *  "Fahrenheit 451" becomes book 451 of Fahrenheit. */
function parseSeriesString(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed)
        return null;
    const bracketed = parseSeriesFromTitle(trimmed);
    if (bracketed)
        return bracketed;
    const hash = trimmed.lastIndexOf("#");
    if (hash > -1) {
        const name = trimmed.slice(0, hash).trim().replace(/[,;]+$/, "").trim();
        const n = Number(trimmed.slice(hash + 1).trim());
        if (name)
            return { name, number: Number.isFinite(n) ? n : null };
    }
    return { name: trimmed, number: null };
}
// The words publishers add and readers drop.
const SERIES_NOISE = [" saga", " series", " sequence", " cycle", " trilogy", " chronicles", " chronicle", " novels", " books"];
function normalizeSeries(raw) {
    let s = foldText(raw);
    if (s.startsWith("the "))
        s = s.slice(4);
    for (const suffix of SERIES_NOISE) {
        if (s.endsWith(suffix)) {
            s = s.slice(0, -suffix.length);
            break;
        }
    }
    return s.trim();
}
/** Whether two series names are the same series. Not string equality:
 *  catalogues and readers disagree about what a series is called — "The
 *  Mistborn Saga" on the edition, "Mistborn" on the shelf — and an exact match
 *  would mean the note almost never appears on the books it matters most for. */
function seriesMatches(a, b) {
    const x = normalizeSeries(a), y = normalizeSeries(b);
    if (!x || !y)
        return false;
    return x === y || x.includes(y) || y.includes(x);
}
const FORMAT_ARTICLED = { physical: "a physical copy", ebook: "an e-book", audio: "an audiobook" };
function shelfVerdict(isbn, doc, series, books) {
    const digits = String(isbn || "").replace(/[^0-9Xx]/g, "").toUpperCase();
    const scanned = canonicalISBN(digits);
    const docTitle = (doc && doc.title) || "";
    const docAuthor = (doc && (doc.author_name || [])[0]) || "";
    // ISBN first — it's exact. Only then by title, because a shelf imported from
    // Goodreads is mostly ISBN-less and would otherwise never match.
    let hit = scanned ? books.find((b) => canonicalISBN(b.isbn) === scanned) : undefined;
    if (!hit && docTitle) {
        const wanted = compareTitle(docTitle);
        hit = books.find((b) => {
            const mine = compareTitle(b.title);
            return !!mine && !!wanted && (mine === wanted || mine.includes(wanted) || wanted.includes(mine));
        });
    }
    const title = (hit && hit.title) || (docTitle || "ISBN " + isbnFormatted(digits));
    const author = (hit && hit.author) || docAuthor;
    // Series identity, best source first: your own record, then the "(Series, #3)"
    // tail Goodreads-style titles carry, then the edition's own series string. All
    // three exist because none is reliably present — and without one of them the
    // most useful thing this screen says never gets said.
    const parsed = parseSeriesFromTitle(docTitle) || parseSeriesString(series);
    const seriesName = (hit && hit.seriesName) || (parsed && parsed.name) || "";
    const seriesNumber = hit && hit.seriesNumber != null ? hit.seriesNumber
        : (parsed && parsed.number != null ? parsed.number : null);
    const notes = [];
    let outcome, headline, detail;
    if (hit && hit.owned) {
        outcome = "owned";
        headline = "You own this";
        detail = hit.location
            ? `“${hit.title}” is at home — ${hit.location}.`
            : `“${hit.title}” is already on your shelf at home.`;
        if (hit.location)
            notes.push({ id: "location", emoji: "📍", text: hit.location, tone: "neutral" });
        // A copy in another format is a real reason to buy the paper one, so say
        // which format you have rather than a flat "you own this".
        if (hit.format && hit.format !== "physical") {
            notes.push({
                id: "format", emoji: hit.format === "audio" ? "🎧" : "📱",
                text: `Your copy is ${FORMAT_ARTICLED[hit.format]} — this one isn't a duplicate if you want it on paper.`,
                tone: "neutral",
            });
        }
        if (hit.lentTo) {
            notes.push({ id: "lent", emoji: "📤", text: `It's with ${hit.lentTo} right now.`, tone: "warning" });
        }
    }
    else if (hit) {
        outcome = "shelf";
        headline = shelfHeadline(hit.status);
        detail = shelfDetail(hit);
        notes.push({ id: "not-owned", emoji: "🏠", text: "You don't have a copy at home.", tone: "neutral" });
    }
    else {
        outcome = "new";
        headline = "Not on your shelves";
        detail = docTitle
            ? `“${docTitle}”${docAuthor ? " by " + docAuthor : ""} isn't in your library.`
            : `Nothing in your library matches ${isbnFormatted(digits)}.`;
    }
    notes.push(...verdictSeriesNotes(seriesName, seriesNumber, hit, books));
    notes.push(...verdictAuthorNotes(author, hit, books));
    if (outcome === "new")
        notes.push(...verdictPileNotes(books));
    return {
        outcome,
        status: outcome === "shelf" && hit ? hit.status : null,
        matchedBookId: hit ? hit.id : null,
        title, author, isbn: digits, seriesName, seriesNumber, headline, detail, notes,
    };
}
function shelfHeadline(status) {
    return { want: "Already on your want list", reading: "You're reading this right now",
        finished: "You've already read this", dnf: "You set this one aside" }[status]
        || "It's on your shelves";
}
function shelfDetail(book) {
    const pct = book.totalPages > 0
        ? Math.round(Math.min(1, Math.max(0, pagesRead(book) / book.totalPages)) * 100) : null;
    switch (book.status) {
        case "want": return `“${book.title}” is on your list — you just don't have a copy.`;
        case "reading": return pct != null
            ? `You're ${pct}% through “${book.title}” already.`
            : `“${book.title}” is on the go.`;
        case "finished": return book.rating
            ? `You finished “${book.title}” and gave it ${book.rating}★.`
            : `You've finished “${book.title}”.`;
        default: return book.dnfReason
            ? `You stopped reading “${book.title}” — you noted: “${book.dnfReason}”.`
            : `You stopped reading “${book.title}”.`;
    }
}
/** Where this book sits in a series you're already collecting — the answer no
 *  backward-looking tracker gives you, and the one that stops you buying book
 *  three when book two is still unread. */
function verdictSeriesNotes(seriesName, number, matched, books) {
    if (!seriesName)
        return [];
    const inSeries = books.filter((b) => seriesMatches(b.seriesName, seriesName));
    if (!inSeries.length)
        return [];
    // Your name for it, not the catalogue's — you filed these under "Mistborn",
    // and being told about "The Mistborn Saga" reads like a different shelf.
    const mine = inSeries.find((b) => b.seriesName);
    const shown = (mine && mine.seriesName) || seriesName;
    const notes = [];
    const ownedNumbers = inSeries.filter((b) => b.owned && b.seriesNumber != null)
        .map((b) => b.seriesNumber).sort((a, b) => a - b);
    const haveList = ownedNumbers.length ? ` — you own ${ownedNumbers.map((n) => "#" + n).join(", ")}` : "";
    notes.push({ id: "series", emoji: "📚", text: `You have ${inSeries.length} from ${shown}${haveList}.`, tone: "neutral" });
    if (number == null)
        return notes;
    // Already own this exact instalment — the single most useful thing to be told
    // while holding it.
    if (!(matched && matched.owned) && inSeries.some((b) => b.seriesNumber === number && b.owned)) {
        notes.push({ id: "series-duplicate", emoji: "⚠️", text: `You already own #${number} of this series.`, tone: "warning" });
    }
    // The out-of-order warning. Only fires when the previous instalment is
    // actually on your shelves and unfinished — a series started in the middle
    // deliberately shouldn't nag.
    const previous = number - 1;
    const before = previous >= 1 ? inSeries.find((b) => b.seriesNumber === previous) : undefined;
    if (before && before.status !== "finished") {
        notes.push({ id: "series-gap", emoji: "↩️", text: `This is #${number} and you haven't read #${previous} yet.`, tone: "warning" });
    }
    else if (!inSeries.some((b) => b.seriesNumber === number)) {
        notes.push({ id: "series-next", emoji: "🔢", text: `This is #${number}, which you don't have.`, tone: "good" });
    }
    return notes;
}
/** Your history with whoever wrote it. Two of their books abandoned is worth
 *  knowing before the third goes in the basket. */
function verdictAuthorNotes(author, matched, books) {
    const name = String(author || "").trim();
    if (!name)
        return [];
    // Surname matching, because Open Library and Goodreads rarely spell an author
    // the same way. The book itself is excluded — "you've read this author once"
    // about the very book in your hand is not a fact.
    const theirs = books.filter((b) => b.id !== (matched && matched.id) && b.author && authorMatches(name, [b.author]));
    if (!theirs.length)
        return [];
    const notes = [];
    const abandoned = theirs.filter((b) => b.status === "dnf");
    const finished = theirs.filter((b) => b.status === "finished");
    if (abandoned.length >= 2) {
        notes.push({ id: "author-dnf", emoji: "✋", text: `You've set aside ${abandoned.length} of their books unfinished.`, tone: "warning" });
    }
    else if (abandoned.length === 1) {
        notes.push({ id: "author-dnf", emoji: "✋", text: `You gave up on their “${abandoned[0].title}”.`, tone: "warning" });
    }
    if (finished.length) {
        const ratings = finished.map((b) => b.rating).filter((r) => r != null);
        let text = `You've finished ${finished.length} by them`;
        if (ratings.length) {
            const average = Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10;
            text += `, ${average}★ on average`;
        }
        notes.push({ id: "author-read", emoji: "✅", text: text + ".", tone: "good" });
    }
    const waiting = theirs.filter((b) => b.status === "want");
    if (waiting.length) {
        notes.push({ id: "author-want", emoji: "🔖", text: `${waiting.length} more by them ${waiting.length === 1 ? "is" : "are"} already on your want list.`, tone: "neutral" });
    }
    return notes;
}
/** Said only about a book you don't have: how much unread paper is already at
 *  home. Left off every other outcome, where it would be scolding rather than
 *  useful. */
function verdictPileNotes(books) {
    const unread = books.filter((b) => b.owned && (b.status === "want" || b.status === "reading"));
    if (unread.length < 5)
        return [];
    return [{ id: "pile", emoji: "📥", text: `${unread.length} books you own are still unread.`, tone: "neutral" }];
}
// (exposed as window.__checkScannedBook so it can be tested without a camera)
// The verdict itself is shelfVerdict() above — pure, and shared in spirit with
// the iOS core. This half is the lookup and the card.
const VERDICT_CLASS = { owned: "have", shelf: "partial", new: "new" };
const VERDICT_MARK = { owned: "✓", shelf: "📚", new: "🆕" };
const VERDICT_TAIL = { owned: " — no need to buy", shelf: " — but you don't own a copy", new: " — safe to buy" };
function verdictHTML(v) {
    const notes = v.notes.map((n) => `<li class="vn ${n.tone}"><span class="vn-emoji">${n.emoji}</span>${esc(n.text)}</li>`).join("");
    const actions = [];
    if (v.matchedBookId)
        actions.push(`<button class="mini" data-action="detail" data-id="${esc(v.matchedBookId)}">Open book</button>`);
    if (v.outcome === "shelf")
        actions.push(`<button class="mini" data-action="toggle-owned" data-id="${esc(v.matchedBookId)}">🏠 I own it now</button>`);
    // The series the verdict worked out travels with the button. It's what makes
    // the *next* scan in this series able to warn about reading order — worked out
    // once, from two lookups, and thrown away if it isn't carried here.
    if (v.outcome === "new") {
        actions.push(`<button class="mini" data-action="scan-add" data-isbn="${esc(v.isbn)}"`
            + ` data-title="${esc(v.title)}" data-series="${esc(v.seriesName)}"`
            + ` data-series-num="${v.seriesNumber != null ? v.seriesNumber : ""}">＋ Add to Want to Read</button>`);
    }
    actions.push(`<button class="mini" data-action="dismiss-check">Done</button>`);
    return `<div class="own-verdict ${VERDICT_CLASS[v.outcome]}">
      <strong>${VERDICT_MARK[v.outcome]} ${esc(v.headline)}${VERDICT_TAIL[v.outcome]}</strong>
      <p>${esc(v.detail)}</p>
      ${notes ? `<ul class="verdict-notes">${notes}</ul>` : ""}
      <div class="own-verdict-actions">${actions.join("")}</div>
    </div>`;
}
/** Which series an edition belongs to — "The Mistborn Saga #3".
 *
 *  A second request, because no one endpoint has both halves: the search index
 *  carries the title and author but has no `series` field at all, and only the
 *  *edition* record knows the series. Without this the reading-order warning —
 *  the most useful thing the whole screen says — never fires on a real book,
 *  because titles rarely carry the "(Series, #3)" tail.
 *
 *  Resolves to "" rather than throwing: most editions have no series, and a
 *  shop with no signal must still get a verdict. */
async function fetchEditionSeries(isbn) {
    const digits = String(isbn || "").replace(/[^0-9Xx]/g, "");
    if (!digits)
        return "";
    try {
        // /isbn/… redirects to the edition record; fetch follows it.
        const res = await fetch(`https://openlibrary.org/isbn/${encodeURIComponent(digits)}.json`);
        if (!res.ok)
            return "";
        const data = await res.json();
        const first = Array.isArray(data.series) ? data.series[0] : "";
        return String(first || "").trim();
    }
    catch (e) {
        return "";
    }
}
async function checkScannedBook(isbn) {
    const digits = String(isbn || "").replace(/[^0-9Xx]/g, "");
    switchView("owned");
    const box = $("#owned-check-result");
    box.hidden = false;
    box.innerHTML = `<div class="own-verdict"><p class="muted">Looking up ${esc(digits)}…</p></div>`;
    // Both lookups at once, and both allowed to fail. Bookshops have terrible
    // signal, and an ISBN alone still answers "do I own this" — the question that
    // matters most. Asking for them in turn would double the wait for no reason.
    const [doc, series] = await Promise.all([
        searchOpenLibrary("", "", digits).then((docs) => docs[0] || null).catch(() => null),
        fetchEditionSeries(digits),
    ]);
    box.innerHTML = verdictHTML(shelfVerdict(digits, doc, series, state.books));
}
// ---------------------------------------------------------------------------
// Spine photos
// ---------------------------------------------------------------------------
// Photograph a book's spine so the shelf shows the real thing, ported from the
// iOS SpinePhotoView. Two ways in — the camera, or a picture already in the
// library — because the camera isn't always available and the book isn't always
// to hand. Both arrive at the same crop step, and both can have their corners
// dragged from there, so neither is the second-class path.
//
// All the geometry lives in spines.ts, transcribed from BookshelfCore: it's the
// part that fails quietly, and the core has tests pinning every case down.
let spineBookId = "";
let spineSource = null;
let spineQuad = null;
let spineStream = null;
/** Which corner is under the pointer, "move" while the whole crop is being
 *  dragged, or null. */
let spineDrag = null;
let spineDragFrom = { x: 0, y: 0 };
let spineDragQuad = null;
function spineStage(name) {
    $("#spine-stage-pick").hidden = name !== "pick";
    $("#spine-stage-camera").hidden = name !== "camera";
    $("#spine-stage-crop").hidden = name !== "crop";
}
async function openSpineModal(book) {
    spineBookId = book.id;
    spineSource = null;
    spineQuad = null;
    $("#spine-book-name").textContent = book.title + (book.author ? " · " + book.author : "");
    spineStage("pick");
    showModal("spine-modal");
    // Show what's already saved, so "remove" is reachable and it's obvious
    // whether this book has one at all.
    const existing = await Spines.spinePhotoURL(book.id);
    $("#spine-saved").hidden = !existing;
    if (existing)
        $("#spine-saved-img").src = existing;
}
function stopSpineCamera() {
    if (spineStream) {
        spineStream.getTracks().forEach((t) => t.stop());
        spineStream = null;
    }
    const v = $("#spine-video");
    if (v)
        v.srcObject = null;
}
async function startSpineCamera() {
    spineStage("camera");
    try {
        spineStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1440 } },
            audio: false,
        });
    }
    catch (e) {
        spineStage("pick");
        toast("📷", "No camera here", "Choose a photo from your library instead.");
        return;
    }
    const v = $("#spine-video");
    v.srcObject = spineStream;
    await v.play().catch(() => { });
    layoutSpineGuide();
}
/** The guide, in the viewfinder's own coordinates. Same constant the crop uses,
 *  so the two can't drift into disagreeing about what's being captured. */
function layoutSpineGuide() {
    const frame = $("#spine-frame");
    const g = Spines.guideRect({ w: frame.clientWidth, h: frame.clientHeight });
    const el = $("#spine-guide");
    el.style.left = g.x + "px";
    el.style.top = g.y + "px";
    el.style.width = g.w + "px";
    el.style.height = g.h + "px";
}
function shootSpine() {
    const v = $("#spine-video");
    const frame = $("#spine-frame");
    const image = { w: v.videoWidth, h: v.videoHeight };
    if (!image.w || !image.h) {
        toast("📷", "Camera isn't ready", "Give it a second and try again.");
        return;
    }
    const shot = document.createElement("canvas");
    shot.width = image.w;
    shot.height = image.h;
    shot.getContext("2d").drawImage(v, 0, 0);
    stopSpineCamera();
    // What was inside the guide, in the photo's pixels — not the guide's screen
    // rectangle, which is a window onto a centred crop of the frame.
    const guide = Spines.guideRect({ w: frame.clientWidth, h: frame.clientHeight });
    const crop = Spines.cropRect(guide, { w: frame.clientWidth, h: frame.clientHeight }, image);
    spineSource = shot;
    spineQuad = crop
        ? Spines.quadFromRect({ x: crop.x / image.w, y: crop.y / image.h, w: crop.w / image.w, h: crop.h / image.h })
        : Spines.centredQuad(image.w / image.h);
    spineStage("crop");
    drawSpineCrop();
}
/** Decode a picked image file into a canvas.
 *
 *  `createImageBitmap` rather than `new Image()` + `decode()`: Chromium defers
 *  image decoding for a hidden document, so `decode()` on a backgrounded tab
 *  never resolves — switch away mid-import and the modal sits there forever with
 *  no error. Decoding a blob has no such dependency, and it happens off the main
 *  thread. The old path stays as a fallback for anything that lacks it. */
async function decodeToCanvas(file) {
    const canvas = document.createElement("canvas");
    if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(file);
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext("2d").drawImage(bitmap, 0, 0);
        bitmap.close();
        return canvas;
    }
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        img.src = url;
        await img.decode();
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext("2d").drawImage(img, 0, 0);
        return canvas;
    }
    finally {
        URL.revokeObjectURL(url);
    }
}
async function loadSpineFile(file) {
    try {
        const shot = await decodeToCanvas(file);
        spineSource = shot;
        // A library photo has no guide to honour, so the middle is the only
        // defensible guess — and now it's one that can be dragged into place.
        spineQuad = Spines.centredQuad(shot.width / shot.height);
    }
    catch (e) {
        toast("🖼", "Couldn't open that picture", "Try a JPEG or PNG.");
        return;
    }
    spineStage("crop");
    drawSpineCrop();
}
/** Where the photo sits inside the canvas. Aspect-*fit*, so every part of the
 *  picture can be reached — a missed spine is usually near an edge. */
function spineFitted() {
    const c = $("#spine-canvas");
    return Spines.fittedRect(spineSource.width / spineSource.height, { w: c.width, h: c.height });
}
function drawSpineCrop() {
    if (!spineSource || !spineQuad)
        return;
    const c = $("#spine-canvas");
    // Backing store in CSS pixels × dpr, so the handles aren't blurred.
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = c.clientWidth || 320;
    const cssH = Math.min(Math.round(window.innerHeight * 0.58), Math.round(cssW * 1.25));
    c.style.height = cssH + "px";
    c.width = Math.round(cssW * dpr);
    c.height = Math.round(cssH * dpr);
    const ctx = c.getContext("2d");
    const fitted = spineFitted();
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(spineSource, fitted.x, fitted.y, fitted.w, fitted.h);
    const q = Spines.placeQuad(spineQuad, fitted);
    // Everything outside the crop dimmed, so the eye goes to the spine.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, c.width, c.height);
    ctx.moveTo(q.tl.x, q.tl.y);
    ctx.lineTo(q.bl.x, q.bl.y);
    ctx.lineTo(q.br.x, q.br.y);
    ctx.lineTo(q.tr.x, q.tr.y);
    ctx.closePath();
    ctx.fillStyle = "rgba(0,0,0,.5)";
    ctx.fill("evenodd");
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(q.tl.x, q.tl.y);
    ctx.lineTo(q.tr.x, q.tr.y);
    ctx.lineTo(q.br.x, q.br.y);
    ctx.lineTo(q.bl.x, q.bl.y);
    ctx.closePath();
    ctx.strokeStyle = "rgba(255,255,255,.95)";
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
    for (const name of Spines.CORNERS) {
        const p = q[name];
        ctx.beginPath();
        ctx.arc(p.x, p.y, 9 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = "#fff";
        ctx.fill();
        ctx.strokeStyle = "rgba(0,0,0,.45)";
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
    }
}
/** A pointer event in the canvas's backing-store coordinates, which is the
 *  space the quad is drawn in. */
function spinePointer(e) {
    const c = $("#spine-canvas");
    const r = c.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) };
}
function spineDragStart(e) {
    if (!spineQuad)
        return;
    const p = spinePointer(e);
    const fitted = spineFitted();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // A finger-sized grab area rather than the small circle that's drawn.
    const grabbed = Spines.cornerNear(p, spineQuad, fitted, 26 * dpr);
    const n = Spines.normalise(p, fitted);
    if (grabbed)
        spineDrag = grabbed;
    else if (n.x >= 0 && n.x <= 1 && n.y >= 0 && n.y <= 1)
        spineDrag = "move";
    else
        return;
    spineDragFrom = n;
    spineDragQuad = spineQuad;
    $("#spine-canvas").setPointerCapture(e.pointerId);
}
function spineDragMove(e) {
    if (!spineDrag || !spineDragQuad)
        return;
    e.preventDefault();
    const n = Spines.normalise(spinePointer(e), spineFitted());
    spineQuad = spineDrag === "move"
        ? Spines.offsetQuad(spineDragQuad, n.x - spineDragFrom.x, n.y - spineDragFrom.y)
        : Spines.movingCorner(spineDragQuad, spineDrag, n);
    drawSpineCrop();
}
function spineDragEnd() { spineDrag = null; spineDragQuad = null; }
async function saveSpine() {
    if (!spineSource || !spineQuad)
        return;
    const image = { w: spineSource.width, h: spineSource.height };
    const out = Spines.storedSizeFor(Spines.quadPixelSize(spineQuad, image));
    const canvas = Spines.rectify(spineSource, spineQuad, out);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob) {
        toast("⚠️", "Couldn't save that", "Try capturing it again.");
        return;
    }
    try {
        await Spines.saveSpinePhoto(spineBookId, blob);
    }
    catch (e) {
        toast("⚠️", "Couldn't store the photo", "This browser may be out of space for images.");
        return;
    }
    closeModals();
    render();
    toast("📚", "Spine saved", "Your shelf now shows the real book.");
}
async function removeSpine() {
    await Spines.deleteSpinePhoto(spineBookId);
    $("#spine-saved").hidden = true;
    closeModals();
    render();
}
/** Paint the photographed spines in, once they're read back out of storage.
 *
 *  The shelf is drawn synchronously from state; a spine photo is a blob behind
 *  an async read, and awaiting one per book before drawing anything would make
 *  the whole shelf wait on storage. So it draws immediately and the pictures
 *  land a tick later. */
function paintSpinePhotos(root) {
    $$(".spine", root).forEach(async (el) => {
        const id = el.dataset.id;
        if (!id || !Spines.hasSpinePhoto(id))
            return;
        const url = await Spines.spinePhotoURL(id);
        if (!url || !el.isConnected)
            return;
        el.style.setProperty("--spine-photo", `url("${url}")`);
        el.classList.add("photo");
    });
}
function wireSpineModal() {
    $("#spine-use-camera").addEventListener("click", startSpineCamera);
    $("#spine-use-file").addEventListener("click", () => $("#spine-file").click());
    $("#spine-file").addEventListener("change", (e) => {
        const f = e.target.files?.[0];
        // Cleared, so picking the same file twice fires a change event both times.
        e.target.value = "";
        if (f)
            loadSpineFile(f);
    });
    $("#spine-camera-back").addEventListener("click", () => { stopSpineCamera(); spineStage("pick"); });
    $("#spine-shoot").addEventListener("click", shootSpine);
    $("#spine-crop-back").addEventListener("click", () => { spineSource = null; spineQuad = null; spineStage("pick"); });
    $("#spine-save").addEventListener("click", saveSpine);
    $("#spine-remove").addEventListener("click", removeSpine);
    const c = $("#spine-canvas");
    c.addEventListener("pointerdown", spineDragStart);
    c.addEventListener("pointermove", spineDragMove);
    c.addEventListener("pointerup", spineDragEnd);
    c.addEventListener("pointercancel", spineDragEnd);
    window.addEventListener("resize", () => {
        if (!$("#spine-modal").hidden) {
            layoutSpineGuide();
            drawSpineCrop();
        }
    });
}
// ---------------------------------------------------------------------------
// Shelfie
// ---------------------------------------------------------------------------
// Photograph a shelf, get your library. The detection, the text rules and the
// duplicate check live in shelfie.ts; this is the photo, the crops and the
// review list.
//
// **Nothing is added until it's confirmed.** Every row shows the crop it came
// from, so a wrong guess is obvious at a glance rather than something you'd have
// to take on faith — which is the difference between a bulk import that helps
// and one that quietly corrupts a library built over years.
let shelfieSource = null;
let shelfieRows = [];
async function openShelfieModal() {
    try {
        await loadShelfie();
    }
    catch (e) {
        toast("⚠️", "Shelf scanner unavailable", "Check your connection and try again.");
        return;
    }
    shelfieSource = null;
    shelfieRows = [];
    $("#shelfie-stage-pick").hidden = false;
    $("#shelfie-stage-review").hidden = true;
    showModal("shelfie-modal");
}
async function loadShelfiePhoto(file) {
    try {
        shelfieSource = await decodeToCanvas(file);
    }
    catch (e) {
        toast("🖼", "Couldn't open that picture", "Try a JPEG or PNG.");
        return;
    }
    $("#shelfie-stage-pick").hidden = true;
    $("#shelfie-stage-review").hidden = false;
    $("#shelfie-count").textContent = "Looking for spines…";
    $("#shelfie-rows").innerHTML = "";
    drawShelfiePhoto([]);
    // Let the stage paint before the detector runs — it walks every pixel, and a
    // frozen modal with no explanation reads as a hang.
    await new Promise((r) => setTimeout(r, 30));
    const quads = Shelfie.findSpines(shelfieSource);
    drawShelfiePhoto(quads);
    const pixels = Spines.readPixels(shelfieSource);
    shelfieRows = quads.map((quad, i) => ({
        id: "s" + i,
        quad,
        // No OCR in the browser — see the note in shelfie.ts. The rows start from
        // the crop and what you type, and the catalogue does the rest.
        text: Shelfie.parseSpineText([]),
        match: null,
        decision: "undecided",
        duplicateOfId: null,
        cropUrl: cropDataURL(pixels, quad),
    }));
    renderShelfieRows();
}
/** The spine's own slice of the photo, as a data URL for the row to show.
 *  Rectified, so a leaning book comes out straight and readable.
 *
 *  `pixels` is passed in rather than read here: a shelf holds thirty spines, and
 *  reading the whole photograph back per crop is what turns a review list into
 *  a hung tab. */
function cropDataURL(pixels, quad) {
    const out = Spines.storedSizeFor(Spines.quadPixelSize(quad, { w: pixels.w, h: pixels.h }));
    return Spines.rectifyFrom(pixels, quad, out).toDataURL("image/jpeg", 0.8);
}
/** The photo with what was found drawn over it, so the list and the shelf can
 *  be compared by eye. */
function drawShelfiePhoto(quads) {
    if (!shelfieSource)
        return;
    const c = $("#shelfie-canvas");
    const scale = Math.min(1, 900 / shelfieSource.width);
    c.width = Math.round(shelfieSource.width * scale);
    c.height = Math.round(shelfieSource.height * scale);
    const ctx = c.getContext("2d");
    ctx.drawImage(shelfieSource, 0, 0, c.width, c.height);
    ctx.lineWidth = Math.max(2, c.width / 400);
    ctx.strokeStyle = "rgba(255,214,138,.95)";
    ctx.fillStyle = "rgba(255,214,138,.14)";
    for (const q of quads) {
        ctx.beginPath();
        ctx.moveTo(q.tl.x * c.width, q.tl.y * c.height);
        ctx.lineTo(q.tr.x * c.width, q.tr.y * c.height);
        ctx.lineTo(q.br.x * c.width, q.br.y * c.height);
        ctx.lineTo(q.bl.x * c.width, q.bl.y * c.height);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
    }
}
function renderShelfieRows() {
    const kept = shelfieRows.filter((r) => r.decision === "keep").length;
    $("#shelfie-count").textContent = shelfieRows.length
        ? `${shelfieRows.length} spine${shelfieRows.length === 1 ? "" : "s"} found · ${kept} to add. Name the ones you want and throw the rest away.`
        : "No spines found. A straight-on photo of a single shelf, filling the frame, works best.";
    $("#shelfie-rows").innerHTML = shelfieRows.map((r, i) => {
        const dupe = r.duplicateOfId ? state.books.find((b) => b.id === r.duplicateOfId) : null;
        const read = r.text.usefulLines.length ? `Read off the spine: “${esc(r.text.usefulLines.join(" / "))}”` : "";
        return `<div class="shelfie-row ${r.decision === "skip" ? "skipped" : ""} ${dupe ? "dupe" : ""}" data-row="${i}">
        <img class="shelfie-crop" src="${r.cropUrl}" alt="Spine ${i + 1} from the photo" />
        <div class="shelfie-fields">
          <input type="text" class="input" data-field="title" placeholder="Title on this spine" value="${esc((r.match && r.match.title) || r.text.title)}" />
          <input type="text" class="input" data-field="author" placeholder="Author (optional)" value="${esc((r.match && (r.match.author_name || [])[0]) || r.text.author)}" />
          ${read ? `<p class="shelfie-read">${read}</p>` : ""}
          ${dupe ? `<p class="shelfie-note">You already have “${esc(dupe.title)}” — skip this one.</p>` : ""}
          ${r.match ? `<p class="shelfie-read">Catalogue: ${esc(r.match.title || "")}${r.match.first_publish_year ? " · " + r.match.first_publish_year : ""}${r.match.number_of_pages_median ? " · " + r.match.number_of_pages_median + " pages" : ""}</p>` : ""}
        </div>
        <div class="shelfie-row-actions">
          <button type="button" class="mini" data-row-action="lookup">🔍 Find</button>
          <button type="button" class="mini" data-row-action="keep">${r.decision === "keep" ? "✓ Keeping" : "Keep"}</button>
          <button type="button" class="mini" data-row-action="skip">${r.decision === "skip" ? "Thrown away" : "🗑 Throw away"}</button>
        </div>
      </div>`;
    }).join("");
}
/** Read the typed fields back before anything that re-renders, so a half-typed
 *  title isn't lost when a row is kept.
 *
 *  Also where the "you already have this" flag comes from. It used to be set
 *  only after a catalogue lookup, which meant a row named by hand and added
 *  straight away was never checked against the shelf at all — the one case a
 *  bulk import must not get wrong. What she typed *is* the text read off the
 *  spine here, so it feeds the duplicate check like OCR would. */
function harvestShelfieFields() {
    $$(".shelfie-row").forEach((row) => {
        const r = shelfieRows[Number(row.dataset.row)];
        if (!r)
            return;
        const title = $('[data-field="title"]', row).value.trim();
        const author = $('[data-field="author"]', row).value.trim();
        const typed = [title, author].filter(Boolean);
        r.text = {
            lines: r.text.lines,
            // Whatever OCR read, plus whatever she typed — the duplicate check wants
            // every name this spine might go by.
            usefulLines: Array.from(new Set([...r.text.usefulLines, ...typed])),
            title, author,
        };
        const existing = Shelfie.existingBookMatching(r, state.books);
        r.duplicateOfId = existing ? existing.id : null;
    });
}
async function lookupShelfieRow(index) {
    const r = shelfieRows[index];
    if (!r)
        return;
    const query = Shelfie.spineQuery(r.text);
    if (!query) {
        toast("🔍", "Nothing to look up", "Type what's printed on the spine first.");
        return;
    }
    try {
        const docs = await searchOpenLibrary(r.text.title, r.text.author, "");
        r.match = docs[0] || null;
        if (!r.match) {
            toast("🔍", "No match", "Check the spelling, or keep it as you typed it.");
        }
    }
    catch (e) {
        toast("⚠️", "Lookup failed", "Check your connection — you can still add it as typed.");
        return;
    }
    // Now the catalogue has named it, ask again — it may know the book by a title
    // she didn't type. A duplicate is thrown away by default; she can still keep
    // it if she genuinely has two copies.
    const existing = Shelfie.existingBookMatching(r, state.books);
    r.duplicateOfId = existing ? existing.id : null;
    if (r.duplicateOfId && r.decision === "undecided")
        r.decision = "skip";
    renderShelfieRows();
}
function importShelfie() {
    harvestShelfieFields();
    const keeping = shelfieRows.filter((r) => r.decision === "keep" && r.text.title);
    const dupes = keeping.filter((r) => r.duplicateOfId).length;
    if (dupes && !confirm(`${dupes} of these ${dupes === 1 ? "is" : "are"} already on your shelf. Add ${dupes === 1 ? "it" : "them"} anyway?`))
        return;
    if (!keeping.length) {
        toast("ℹ️", "Nothing kept yet", "Name a spine and press Keep, then add them.");
        return;
    }
    const now = new Date().toISOString();
    for (const r of keeping) {
        const doc = r.match;
        const isbn = doc && doc.isbn ? doc.isbn[0] : "";
        state.books.push({
            id: uid(),
            title: (doc && doc.title) || r.text.title,
            author: (doc && (doc.author_name || [])[0]) || r.text.author,
            totalPages: (doc && doc.number_of_pages_median) || 0,
            coverUrl: doc && doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg` : (isbn ? coverFromIsbn(isbn) : ""),
            isbn, review: "", description: "",
            tags: doc ? cleanSubjects(doc.subject || []) : [],
            collections: [], format: "physical", seriesName: "", seriesNumber: null,
            publishedYear: (doc && doc.first_publish_year) || null,
            quotes: [], readCount: 1, finishHistory: [], journal: [], characters: [], vocab: [], bookmark: null,
            dnfReason: "", pickReason: "", expectation: null, loanDue: "",
            // Photographed off a shelf at home, so it's owned and unread until she
            // says otherwise — the two things a shelfie can honestly claim.
            owned: true, location: "", coverTriedAt: null, lentTo: "", lentAt: null,
            status: "want", rating: null, startedAt: null, finishedAt: null,
            addedAt: now, logs: [],
        });
    }
    knownBadges = new Set();
    commit();
    knownBadges = new Set(computeBadges().filter((b) => b.unlocked).map((b) => b.id));
    closeModals();
    toast("📚", "Shelf added", `${keeping.length} book${keeping.length === 1 ? "" : "s"} from the photo`);
    backfillCovers(true);
}
function wireShelfieModal() {
    $("#btn-shelfie").addEventListener("click", openShelfieModal);
    $("#shelfie-use-file").addEventListener("click", () => $("#shelfie-file").click());
    $("#shelfie-use-camera").addEventListener("click", () => $("#shelfie-camera").click());
    // One handler for both: the only difference is that one input asks the phone
    // for the camera rather than the library.
    ["#shelfie-file", "#shelfie-camera"].forEach((sel) => {
        $(sel).addEventListener("change", (e) => {
            const input = e.target;
            const f = input.files?.[0];
            input.value = ""; // so picking the same file twice fires both times
            if (f)
                loadShelfiePhoto(f);
        });
    });
    $("#shelfie-restart").addEventListener("click", () => {
        shelfieSource = null;
        shelfieRows = [];
        $("#shelfie-stage-pick").hidden = false;
        $("#shelfie-stage-review").hidden = true;
    });
    $("#shelfie-import").addEventListener("click", importShelfie);
    $("#shelfie-rows").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-row-action]");
        if (!btn)
            return;
        const index = Number(btn.closest(".shelfie-row").dataset.row);
        harvestShelfieFields();
        const act = btn.dataset.rowAction;
        if (act === "lookup") {
            lookupShelfieRow(index);
            return;
        }
        const r = shelfieRows[index];
        if (!r)
            return;
        if (act === "keep")
            r.decision = r.decision === "keep" ? "undecided" : "keep";
        else if (act === "skip")
            r.decision = r.decision === "skip" ? "undecided" : "skip";
        renderShelfieRows();
    });
}
// ---------------------------------------------------------------------------
// Star inputs
// ---------------------------------------------------------------------------
function paintStarSpans(container, v) {
    $$("span", container).forEach((x) => {
        const n = Number(x.dataset.star);
        x.classList.toggle("on", n <= v);
        x.classList.toggle("half-on", n - 0.5 === v);
    });
}
function paintStars(container, rating) {
    container.dataset.rating = String(rating);
    paintStarSpans(container, Number(rating));
}
// Click the left half of a star for a half-star rating (e.g. 3.5★).
function starValueFromEvent(e, s) {
    const rect = s.getBoundingClientRect();
    const half = (e.clientX - rect.left) < rect.width / 2;
    return Number(s.dataset.star) - (half ? 0.5 : 0);
}
function wireStars(container, onSet) {
    container.addEventListener("click", (e) => { const s = e.target.closest("[data-star]"); if (!s)
        return; const v = starValueFromEvent(e, s); onSet(v); paintStars(container, v); });
    container.addEventListener("mousemove", (e) => { const s = e.target.closest("[data-star]"); if (!s)
        return; paintStarSpans(container, starValueFromEvent(e, s)); });
    container.addEventListener("mouseleave", () => paintStars(container, Number(container.dataset.rating)));
}
// ---------------------------------------------------------------------------
// Modal plumbing
// ---------------------------------------------------------------------------
function showModal(id) { $("#" + id).hidden = false; }
let choiceQueue = Promise.resolve();
/**
 * Ask with explicit, labelled answers — for anything that overwrites a shelf.
 * Not confirm(): its OK/Cancel says nothing about which side gets replaced, and
 * Cancel reads as "do nothing" when it meant "upload over the account". The
 * modal can't be dismissed, so every way out is one of the stated answers.
 */
function askChoice(title, body, choices) {
    const ask = () => new Promise((resolve) => {
        const modal = $("#choice-modal");
        $("#choice-title").textContent = title;
        $("#choice-body").textContent = body;
        const list = $("#choice-list");
        list.innerHTML = choices.map((c) => `<button type="button" class="choice-opt${c.primary ? " primary" : ""}" data-choice="${esc(c.id)}"><strong>${esc(c.label)}</strong>${c.detail ? `<span>${esc(c.detail)}</span>` : ""}</button>`).join("");
        const onClick = (e) => {
            const b = e.target.closest("[data-choice]");
            if (!b)
                return;
            list.removeEventListener("click", onClick);
            modal.hidden = true;
            resolve(b.dataset.choice);
        };
        list.addEventListener("click", onClick);
        modal.hidden = false;
        setTimeout(() => list.querySelector(".choice-opt")?.focus(), 50);
    });
    // One question at a time: a second would replace the first one's buttons.
    const run = choiceQueue.then(ask);
    choiceQueue = run.catch(() => "");
    return run;
}
function closeModals() {
    stopScan();
    stopSpineCamera();
    resetTimer(false); // keep a running session alive so it can resume on reopen
    stopClubPoll(); // also closes any open club WebSocket
    // A locked modal is a question the app is waiting on (askChoice); closing it
    // from under the await would leave that sync hanging. Only an answer closes it.
    $$(".modal-backdrop:not([data-locked])").forEach((m) => (m.hidden = true));
    $("#finish-modal-title").textContent = "Finish this book";
    // Don't leave a typed password (or a revealed one) behind in a hidden modal.
    ["#auth-form", "#reset-set-form", "#password-form"].forEach(clearPasswordFields);
}
// ---------------------------------------------------------------------------
// Data import / export / file connect / Goodreads
// ---------------------------------------------------------------------------
// NB: argument order is (text, filename) here but (name, blob) in
// downloadFileBlob — the two were once confused for each other and broke the
// share-card and markdown downloads. One implementation now does the work.
function downloadBlob(text, filename) {
    downloadFileBlob(filename, new Blob([text], { type: "application/json" }));
}
function exportJSON() {
    downloadBlob(JSON.stringify(state, null, 2), "enkelas-bookshelf.json");
    markExported();
    toast("⬇️", "Exported", "enkelas-bookshelf.json downloaded");
}
// Base64 helpers for bundling ePub bytes into the "export everything" file.
function bufToB64(buf) {
    const u8 = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000)
        s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
}
function b64ToBuf(s) {
    const bin = atob(s);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
        u8[i] = bin.charCodeAt(i);
    return u8.buffer;
}
// One file with EVERYTHING: books, preferences, and the eReader's ePubs
// (bookmarks, highlights and reading stats included) — a whole-life backup.
async function exportEverything() {
    const btn = $("#btn-export-full");
    if (btn) {
        btn.disabled = true;
        btn.textContent = "Packing…";
    }
    try {
        const bundle = {
            kind: "enkelas-full-backup", version: 1,
            exportedAt: new Date().toISOString(),
            appVersion: APP_VERSION,
            state,
            prefs: { theme: loadTheme() },
            epubs: [],
        };
        // Deliberately NOT guarded: if the reader module can't load, this bundle
        // would be a "full backup" that silently omits every ePub. Let it throw and
        // say so — the catch below points at the plain backup instead.
        const recs = await (await loadReader()).EReader.exportAll();
        bundle.epubs = recs.map((r) => Object.assign({}, r, { data: bufToB64(r.data) }));
        downloadBlob(JSON.stringify(bundle), "enkelas-bookshelf-full.json");
        markExported();
        toast("📦", "Everything exported", state.books.length + " books" + (bundle.epubs.length ? " + " + bundle.epubs.length + " ePub" + (bundle.epubs.length === 1 ? "" : "s") : ""));
    }
    catch (e) {
        console.warn(e);
        toast("⚠️", "Export failed", "Try the plain backup instead.");
    }
    if (btn) {
        btn.disabled = false;
        btn.textContent = "📦 Export everything";
    }
}
function importJSON(file) {
    const reader = new FileReader();
    reader.onload = async () => {
        try {
            const data = JSON.parse(reader.result);
            const isFull = data && data.kind === "enkelas-full-backup";
            state = normalize(isFull ? data.state : data);
            invalidateDerived();
            knownBadges = new Set();
            commit();
            knownBadges = new Set(computeBadges().filter((b) => b.unlocked).map((b) => b.id));
            let epubNote = "";
            if (isFull && Array.isArray(data.epubs) && data.epubs.length) {
                try {
                    const { EReader } = await loadReader();
                    await EReader.importAll(data.epubs.map((r) => Object.assign({}, r, { data: b64ToBuf(r.data) })));
                    epubNote = " · " + data.epubs.length + " ePub" + (data.epubs.length === 1 ? "" : "s") + " restored";
                }
                catch (e2) {
                    epubNote = " · ePubs couldn't be restored";
                }
            }
            if (isFull && data.prefs && data.prefs.theme) {
                const th = data.prefs.theme === "dark" ? "dark" : "light";
                try {
                    localStorage.setItem(THEME_KEY, th);
                }
                catch (e2) { /* ignore */ }
                applyTheme(th);
            }
            toast("⬆️", "Imported", state.books.length + " books loaded" + epubNote);
        }
        catch (e) {
            toast("⚠️", "Import failed", "That file isn't valid bookshelf JSON.");
        }
    };
    reader.readAsText(file);
}
async function connectFile() {
    if (!supportsFS) {
        toast("ℹ️", "Use Export / Import", "This browser can't link a file directly. Your data is saved in-browser.");
        return;
    }
    try {
        const [handle] = await window.showOpenFilePicker({ types: [{ description: "JSON", accept: { "application/json": [".json"] } }], multiple: false })
            .catch(async () => { const h = await window.showSaveFilePicker({ suggestedName: "bookshelf.json", types: [{ description: "JSON", accept: { "application/json": [".json"] } }] }); return [h]; });
        fileHandle = handle;
        const text = await (await handle.getFile()).text();
        if (text.trim()) {
            try {
                state = normalize(JSON.parse(text));
                invalidateDerived();
                knownBadges = new Set();
            }
            catch (e) { /* keep */ }
        }
        await persist();
        render();
        knownBadges = new Set(computeBadges().filter((b) => b.unlocked).map((b) => b.id));
        toast("🔗", "File connected", "Changes now save to your JSON file.");
    }
    catch (e) {
        if (e && e.name !== "AbortError") {
            console.warn(e);
            toast("⚠️", "Couldn't connect file", "");
        }
    }
}
// Minimal RFC-4180-ish CSV parser (handles quotes and embedded commas/newlines).
function parseCSV(text) {
    const rows = [];
    let row = [], field = "", inQ = false, i = 0;
    text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    while (i < text.length) {
        const c = text[i];
        if (inQ) {
            if (c === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i += 2;
                    continue;
                }
                inQ = false;
                i++;
                continue;
            }
            field += c;
            i++;
            continue;
        }
        if (c === '"') {
            inQ = true;
            i++;
            continue;
        }
        if (c === ",") {
            row.push(field);
            field = "";
            i++;
            continue;
        }
        if (c === "\n") {
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
            i++;
            continue;
        }
        field += c;
        i++;
    }
    if (field.length || row.length) {
        row.push(field);
        rows.push(row);
    }
    return rows;
}
function importGoodreads(file) {
    const reader = new FileReader();
    reader.onload = () => {
        try {
            const text = String(reader.result || "");
            if (text.slice(0, 2) === "PK" && text.indexOf("\u0000") >= 0) {
                toast("⚠️", "That's not a CSV", "Looks like a Numbers/Excel file. In Numbers: File → Export To → CSV, then import that.");
                return;
            }
            const rows = parseCSV(text);
            if (rows.length < 2)
                throw 0;
            const header = rows[0].map((h) => h.trim());
            const idx = (name) => header.indexOf(name);
            const cTitle = idx("Title"), cAuthor = idx("Author"), cRating = idx("My Rating"), cPages = idx("Number of Pages"), cShelf = idx("Exclusive Shelf"), cShelves = idx("Bookshelves"), cReview = idx("My Review"), cDateRead = idx("Date Read"), cISBN = idx("ISBN"), cISBN13 = idx("ISBN13"), cYear = idx("Original Publication Year"), cOwned = idx("Owned Copies");
            if (cTitle < 0)
                throw 0;
            const clean = (s) => {
                let v = String(s == null ? "" : s).trim().replace(/^=/, "");
                if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'")))
                    v = v.slice(1, -1);
                return v.trim();
            };
            const existing = new Set(state.books.map((b) => (b.title + "|" + b.author).toLowerCase()));
            let added = 0;
            for (let r = 1; r < rows.length; r++) {
                const row = rows[r];
                if (!row || row[cTitle] == null)
                    continue;
                const title = clean(row[cTitle]);
                if (!title)
                    continue;
                const author = cAuthor >= 0 ? clean(row[cAuthor]) : "";
                const key = (title + "|" + author).toLowerCase();
                if (existing.has(key))
                    continue;
                existing.add(key);
                const shelf = cShelf >= 0 ? clean(row[cShelf]) : "read";
                const status = shelf === "currently-reading" ? "reading"
                    : shelf === "to-read" ? "want"
                        : (shelf === "did-not-finish" || shelf === "dnf" || shelf === "abandoned") ? "dnf"
                            : "finished";
                const rating = cRating >= 0 ? Number(clean(row[cRating])) || 0 : 0;
                const pages = cPages >= 0 ? Number(clean(row[cPages])) || 0 : 0;
                const isbn = (cISBN13 >= 0 && clean(row[cISBN13])) || (cISBN >= 0 && clean(row[cISBN])) || "";
                const dateRead = cDateRead >= 0 ? clean(row[cDateRead]) : "";
                const review = cReview >= 0 ? clean(row[cReview]).replace(/<br\s*\/?>/gi, "\n") : "";
                const year = cYear >= 0 ? Number(clean(row[cYear])) || null : null;
                const rawShelves = cShelves >= 0 ? parseList(clean(row[cShelves])) : [];
                const tags = rawShelves.filter((s) => !isJunkTag(s));
                const seriesShelf = rawShelves.map((s) => (s.match(SERIES_TAG) || [])[1]).find(Boolean);
                const seriesName = seriesShelf ? seriesShelf.replace(/[-_]+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase()) : "";
                // No "Date Read" in Goodreads means we genuinely don't know WHEN it
                // was read: leave finishedAt empty rather than stamping today, which
                // would count an old book toward this year's goals.
                const finishedAt = status === "finished" && dateRead ? new Date(dateRead).toISOString() : null;
                const book = {
                    id: uid(), title, author, totalPages: pages, coverUrl: isbn ? coverFromIsbn(isbn) : "", isbn,
                    review, description: "", tags, collections: [], format: "physical",
                    seriesName, seriesNumber: null, publishedYear: year, quotes: [], readCount: 1, finishHistory: [],
                    status, rating: rating || null, startedAt: null, finishedAt, addedAt: new Date().toISOString(), logs: [],
                    owned: cOwned >= 0 ? (parseFloat(clean(row[cOwned]) || "0") || 0) > 0 : false,
                };
                if (status === "finished" && pages > 0 && finishedAt)
                    book.logs.push({ id: uid(), date: finishedAt, pages, minutes: 0, mood: "", note: "Imported from Goodreads" });
                state.books.push(book);
                added++;
            }
            knownBadges = new Set();
            commit();
            knownBadges = new Set(computeBadges().filter((b) => b.unlocked).map((b) => b.id));
            toast("📥", "Goodreads import", added + " book" + (added === 1 ? "" : "s") + " added");
            if (added)
                backfillCovers(true);
        }
        catch (e) {
            console.warn(e);
            toast("⚠️", "Import failed", "That doesn't look like a Goodreads CSV export.");
        }
    };
    reader.readAsText(file);
}
// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------
function switchView(view) {
    activeView = view;
    $$(".view").forEach((v) => (v.hidden = v.id !== "view-" + view));
    if (staleViews.has(view))
        renderActiveView(); // it missed the changes while hidden
    const group = groupForView(view);
    if (group)
        lastViewPerGroup[group.group] = view;
    renderBottomNav(group?.group);
    renderSubnav(group, view);
    // The book page is a real page: hide the app chrome (header/stats/nav)
    // so it starts at the top with just the Back bar.
    document.body.classList.toggle("book-open", view === "book");
    if (view === "community")
        openCommunity();
}
// Fixed bottom bar of main tabs. `activeGroup` is highlighted; undefined (e.g.
// the standalone book page) leaves every tab inactive.
function renderBottomNav(activeGroup) {
    const nav = $("#bottom-nav");
    nav.innerHTML = NAV_GROUPS.map((g) => `
    <button class="bn-item${g.group === activeGroup ? " active" : ""}" data-group="${g.group}" aria-current="${g.group === activeGroup ? "page" : "false"}">
      <span class="bn-ico" aria-hidden="true">${g.icon}</span>
      <span class="bn-label">${g.label}</span>
    </button>`).join("");
}
// Secondary sub-tabs for the active group. Hidden when the group has one view.
function renderSubnav(group, view) {
    const nav = $("#subnav");
    if (!group || group.views.length < 2) {
        nav.hidden = true;
        nav.innerHTML = "";
        return;
    }
    nav.hidden = false;
    nav.innerHTML = group.views.map((v) => `
    <button class="sub-tab${v.view === view ? " active" : ""}" data-view="${v.view}" aria-current="${v.view === view ? "page" : "false"}">
      <span aria-hidden="true">${v.icon}</span> ${v.label}
    </button>`).join("");
}
function onMainClick(e) {
    const actBtn = e.target.closest("[data-action]");
    if (actBtn) {
        const action = actBtn.dataset.action;
        if (action === "dismiss-check") {
            $("#owned-check-result").hidden = true;
            return;
        }
        if (action === "scan-add") {
            openBookModal({ status: "want" });
            $("#f-isbn").value = actBtn.dataset.isbn || "";
            // Prefilled from the verdict, then the lookup fills the rest in. handleFetch
            // leaves a field alone once it has a value, so these survive it.
            $("#f-series").value = actBtn.dataset.series || "";
            $("#f-series-num").value = actBtn.dataset.seriesNum || "";
            if ($("#f-isbn").value)
                handleFetch();
            return;
        }
        const book = state.books.find((b) => b.id === actBtn.dataset.id);
        if (!book)
            return;
        if (action === "log")
            openLogModal(book);
        else if (action === "detail")
            openBookPage(book);
        else if (action === "finish")
            openFinishModal(book);
        else if (action === "edit")
            openBookModal({ book });
        else if (action === "cover") {
            openBookModal({ book });
            setTimeout(() => $("#btn-fetch").focus(), 80);
        }
        else if (action === "rate")
            rateBook(book);
        else if (action === "start") {
            book.status = "reading";
            book.startedAt = new Date().toISOString();
            commit();
            toast("📖", "Started reading", book.title);
        }
        else if (action === "bookmark")
            openBookmarkModal(book);
        else if (action === "toggle-owned") {
            book.owned = !book.owned;
            commit();
            toast("🏠", book.owned ? "Added to your home shelf" : "Removed from your home shelf", book.title);
        }
        else if (action === "dnf")
            openDnfModal(book);
        else if (action === "edit-log") {
            const lg = book.logs.find((x) => x.id === actBtn.dataset.log);
            if (lg)
                openLogModal(book, lg);
        }
        else if (action === "del-log") {
            const lg = book.logs.find((x) => x.id === actBtn.dataset.log);
            if (lg && confirm(`Delete this log of ${num(lg.pages)} pages?`)) {
                book.logs = book.logs.filter((x) => x.id !== lg.id);
                commit();
                toast("🗑", "Log removed", book.title);
            }
        }
        else if (action === "delete") {
            if (confirm(`Remove “${book.title}” from your bookshelf? This can't be undone.`)) {
                state.books = state.books.filter((b) => b.id !== book.id);
                commit();
                toast("🗑", "Removed", book.title);
            }
        }
        return;
    }
    const tagChip = e.target.closest("[data-tag]");
    if (tagChip) {
        const tag = tagChip.dataset.tag;
        leaveBookPage();
        if (activeView === "library") {
            libraryTag = tag;
            $("#library-tag").value = tag;
            renderLibrary();
        }
        else if (activeView === "want") {
            wantQuery = tag;
            $("#want-search").value = tag;
            renderWant();
        }
        else {
            readingQuery = tag;
            $("#reading-search").value = tag;
            renderReading();
        }
        return;
    }
    const colChip = e.target.closest("[data-collection]");
    if (colChip) {
        const col = colChip.dataset.collection;
        leaveBookPage();
        if (activeView === "library") {
            libraryCollection = col;
            $("#library-collection").value = col;
            renderLibrary();
        }
        else {
            switchView("library");
            libraryCollection = col;
            $("#library-collection").value = col;
            renderLibrary();
        }
        return;
    }
    const addBtn = e.target.closest("[data-add]");
    if (addBtn) {
        openBookModal({ status: addBtn.dataset.add });
        return;
    }
    const dcAdd = e.target.closest("[data-discover-add]");
    if (dcAdd) {
        addDiscovered(dcAdd.dataset.discoverAdd);
        return;
    }
    const dcHide = e.target.closest("[data-discover-hide]");
    if (dcHide) {
        dismissDiscovered(dcHide.dataset.discoverHide);
        return;
    }
    // Tapping anywhere else on a book card (or a Read-next pick) opens its detail page.
    const card = e.target.closest(".book-card[data-id], .sugg-card[data-id]");
    if (card && !e.target.closest("button, a, input, select, textarea, details, summary, label")) {
        const book = state.books.find((b) => b.id === card.dataset.id);
        if (book)
            openBookPage(book);
    }
}
function init() {
    // Spine photos live in IndexedDB, not the shelf blob. Read the index up front
    // so a shelf draw can ask "does this book have one" without awaiting, then
    // drop the photos of books that are no longer here — an import that rebuilds
    // the library would otherwise leave its old pictures behind for good.
    Spines.loadSpineIndex().then(() => {
        paintShelfPhotos($("#library-wrap"));
        return Spines.pruneSpinePhotos(state.books.map((b) => b.id));
    }).catch(() => { });
    // Loaded by tests.html (which has no app shell) — expose helpers, skip UI wiring.
    if (!document.getElementById("main"))
        return;
    wireSpineModal();
    wireShelfieModal();
    // Bottom nav (main tabs) — event-delegated so re-rendering the bar is fine.
    $("#bottom-nav").addEventListener("click", (e) => {
        const item = e.target.closest(".bn-item");
        if (!item)
            return;
        const g = item.dataset.group;
        const group = NAV_GROUPS.find((x) => x.group === g);
        if (!group)
            return;
        if (activeView === "book")
            histCleanHash();
        // Return to the last view opened in this group, else its first view.
        switchView(lastViewPerGroup[g] || group.views[0].view);
    });
    // Sub-nav (views within the active group).
    $("#subnav").addEventListener("click", (e) => {
        const tab = e.target.closest(".sub-tab");
        if (!tab)
            return;
        if (activeView === "book")
            histCleanHash();
        switchView(tab.dataset.view);
    });
    $("#main").addEventListener("click", onMainClick);
    // Search + filters
    $("#reading-search").addEventListener("input", (e) => { readingQuery = e.target.value.trim(); renderReading(); });
    $("#want-search").addEventListener("input", (e) => { wantQuery = e.target.value.trim(); renderWant(); });
    $("#library-search").addEventListener("input", (e) => { libraryQuery = e.target.value.trim(); renderLibrary(); });
    $("#owned-search").addEventListener("input", (e) => { ownedQuery = e.target.value.trim(); renderOwned(); });
    $("#owned-location").addEventListener("change", (e) => { ownedLocation = e.target.value; renderOwned(); });
    $("#owned-unread-btn").addEventListener("click", () => { ownedUnreadOnly = !ownedUnreadOnly; renderOwned(); });
    $("#btn-scan-check").addEventListener("click", () => openScan(checkScannedBook));
    window.__checkScannedBook = checkScannedBook;
    $("#library-tag").addEventListener("change", (e) => { libraryTag = e.target.value; renderLibrary(); });
    $("#library-collection").addEventListener("change", (e) => { libraryCollection = e.target.value; renderLibrary(); });
    $("#library-sort").addEventListener("change", renderLibrary);
    $("#library-format").addEventListener("change", (e) => { libraryFormat = e.target.value; renderLibrary(); });
    $("#library-rating").addEventListener("change", (e) => { libraryRating = Number(e.target.value) || 0; renderLibrary(); });
    $("#library-view-toggle").addEventListener("click", (e) => { const b = e.target.closest("[data-libview]"); if (b) {
        libraryView = b.dataset.libview;
        renderLibrary();
    } });
    // Genre + collection quick-add chips
    $("#tag-suggest").addEventListener("click", (e) => { const chip = e.target.closest("[data-add-tag]"); if (!chip)
        return; const t = parseList($("#f-tags").value); t.push(chip.dataset.addTag); $("#f-tags").value = parseList(t.join(",")).join(", "); renderTagHelpers(); });
    $("#collection-suggest").addEventListener("click", (e) => { const chip = e.target.closest("[data-add-collection]"); if (!chip)
        return; const t = parseList($("#f-collections").value); t.push(chip.dataset.addCollection); $("#f-collections").value = parseList(t.join(",")).join(", "); renderTagHelpers(); });
    $("#f-tags").addEventListener("input", renderTagHelpers);
    $("#btn-fetch-genres").addEventListener("click", () => fetchGenresForForm());
    $("#f-collections").addEventListener("input", renderTagHelpers);
    $("#f-format").addEventListener("change", updatePagesLabel);
    // Detail modal actions
    $("#detail-body").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-detail-action]");
        if (!btn)
            return;
        const book = state.books.find((x) => x.id === currentDetailId);
        if (!book)
            return;
        const act = btn.dataset.detailAction;
        if (act === "log")
            openLogModal(book);
        else if (act === "edit")
            openBookModal({ book });
        else if (act === "bookmark")
            openBookmarkModal(book);
        else if (act === "reread")
            openRereadModal(book);
        else if (act === "finish")
            openFinishModal(book);
        else if (act === "dnf")
            openDnfModal(book);
        else if (act === "rate")
            rateBook(book);
        else if (act === "recommend")
            openRecommendModal({ title: book.title, author: book.author, category: (book.tags || [])[0] || "", isbn: book.isbn, cover: book.coverUrl });
        else if (act === "toggle-owned") {
            book.owned = !book.owned;
            commit();
            toast("🏠", book.owned ? "Added to your home shelf" : "Removed from your home shelf", book.title);
        }
        else if (act === "lend")
            openLendModal(book);
        else if (act === "lend-return") {
            const who = book.lentTo;
            book.lentTo = "";
            book.lentAt = null;
            commit();
            toast("↩", "Welcome back!", `“${book.title}” returned from ${who}`);
        }
        else if (act === "start") {
            book.status = "reading";
            book.startedAt = new Date().toISOString();
            commit();
            toast("📖", "Started reading", book.title);
        }
        else if (act === "delete") {
            if (confirm(`Remove “${book.title}” from your bookshelf? This can't be undone.`)) {
                state.books = state.books.filter((x) => x.id !== book.id);
                currentDetailId = null;
                goBackFromBook();
                commit();
                toast("🗑", "Removed", book.title);
            }
        }
        else if (act === "spine") {
            openSpineModal(book);
        }
        else if (act === "share-card") {
            shareBookCard(book);
        }
        else if (act === "export-md") {
            downloadText(slugify(book.title) + "-journal.md", bookMarkdown(book));
            toast("⬇️", "Journal exported", book.title + " as Markdown");
        }
        else if (act === "edit-log") {
            const lg = book.logs.find((x) => x.id === btn.dataset.log);
            if (lg)
                openLogModal(book, lg);
        }
        else if (act === "del-log") {
            const lg = book.logs.find((x) => x.id === btn.dataset.log);
            if (lg && confirm(`Delete this log of ${num(lg.pages)} pages?`)) {
                book.logs = book.logs.filter((x) => x.id !== lg.id);
                commit();
                toast("🗑", "Log removed", book.title);
            }
        }
        else if (act === "del-quote") {
            book.quotes = (book.quotes || []).filter((q) => q.id !== btn.dataset.quote);
            commit();
        }
        else if (act === "del-journal") {
            book.journal = (book.journal || []).filter((j) => j.id !== btn.dataset.journal);
            commit();
        }
        else if (act === "del-char") {
            book.characters = (book.characters || []).filter((c) => c.id !== btn.dataset.char);
            commit();
        }
        else if (act === "del-vocab") {
            book.vocab = (book.vocab || []).filter((v) => v.id !== btn.dataset.vocab);
            commit();
        }
    });
    $("#detail-body").addEventListener("submit", (e) => {
        const book = state.books.find((x) => x.id === currentDetailId);
        if (!book)
            return;
        if (e.target.id === "quote-form") {
            e.preventDefault();
            const text = $("#q-text").value.trim();
            if (!text)
                return;
            book.quotes = book.quotes || [];
            book.quotes.push({ id: uid(), text, page: $("#q-page").value ? Number($("#q-page").value) : null, at: new Date().toISOString() });
            commit();
            refreshDetail(true); // the field still has focus; force past the guard
            toast("❝", "Quote saved", book.title);
        }
        else if (e.target.id === "journal-form") {
            e.preventDefault();
            const text = $("#j-text").value.trim();
            if (!text)
                return;
            book.journal = book.journal || [];
            book.journal.push({ id: uid(), date: new Date().toISOString(), page: $("#j-page").value ? Number($("#j-page").value) : null, text });
            commit();
            refreshDetail(true);
            toast("📓", "Journal entry added", book.title);
        }
        else if (e.target.id === "char-form") {
            e.preventDefault();
            const name = $("#char-name").value.trim();
            if (!name)
                return;
            book.characters = book.characters || [];
            book.characters.push({ id: uid(), name, desc: $("#char-desc").value.trim() });
            commit();
            refreshDetail(true);
        }
        else if (e.target.id === "vocab-form") {
            e.preventDefault();
            const word = $("#vocab-word").value.trim();
            if (!word)
                return;
            book.vocab = book.vocab || [];
            book.vocab.push({ id: uid(), word, def: $("#vocab-def").value.trim(), page: $("#vocab-page").value ? Number($("#vocab-page").value) : null });
            commit();
            refreshDetail(true);
        }
    });
    // Book modal
    $("#book-form").addEventListener("submit", saveBookFromForm);
    $("#btn-fetch").addEventListener("click", handleFetch);
    $("#btn-scan").addEventListener("click", openScan);
    $("#f-cover").addEventListener("input", (e) => setCoverPreview(e.target.value.trim()));
    $("#cover-candidates").addEventListener("click", (e) => {
        const card = e.target.closest("[data-doc-idx]");
        if (!card)
            return;
        const doc = lastSearchDocs[Number(card.dataset.docIdx)];
        if (!doc)
            return;
        $$("#cover-candidates .cand").forEach((c) => c.classList.remove("sel"));
        card.classList.add("sel");
        applyDoc(doc, { overwrite: true });
        toast("✨", "Details filled in", doc.title || "Book selected");
    });
    $$("input[name='f-status']").forEach((r) => r.addEventListener("change", () => toggleStatusFields(r.value)));
    wireStars($("#f-stars"), (v) => (modalRating = v));
    // Log + finish
    $("#log-form").addEventListener("submit", saveLog);
    $("#log-pages").addEventListener("input", updateLogPageHint);
    $("#finish-form").addEventListener("submit", saveFinish);
    $("#timer-btn").addEventListener("click", toggleTimer);
    wireStars($("#finish-stars"), (v) => (finishRating = v));
    // Goals
    $("#goal-save").addEventListener("click", () => {
        state.settings.goal = {
            year: Number($("#goal-year").value) || new Date().getFullYear(),
            target: Number($("#goal-target").value) || 0,
            pagesTarget: Number($("#goal-pages").value) || 0,
            dailyPages: Number($("#goal-daily").value) || 0,
        };
        commit();
        checkNewBadges();
        toast("🎯", "Goals saved", state.settings.goal.target + " books in " + state.settings.goal.year);
    });
    // Wrapped + monthly recap
    $("#btn-wrapped").addEventListener("click", () => openWrapped());
    $("#wrapped-banner").addEventListener("click", (e) => {
        const open = e.target.closest("[data-wrapped-open]");
        if (open)
            openWrapped(Number(open.dataset.wrappedOpen));
    });
    $("#btn-month-recap").addEventListener("click", () => { const n = new Date(); openMonthlyRecap(n.getFullYear(), n.getMonth()); });
    $("#btn-snapshot").addEventListener("click", shareSnapshotCard);
    $("#btn-giftlist").addEventListener("click", openGiftList);
    $("#btn-giftlist-image").addEventListener("click", shareGiftListImage);
    $("#btn-giftlist-link").addEventListener("click", shareGiftListLink);
    $("#month-body").addEventListener("click", (e) => {
        const b = e.target.closest("[data-month-nav]");
        if (b && !b.disabled) {
            const [y, m] = b.dataset.monthNav.split("-").map(Number);
            openMonthlyRecap(y, m);
        }
    });
    // Mood picker in the log dialog
    $("#mood-row").addEventListener("click", (e) => {
        const b = e.target.closest("[data-mood]");
        if (!b)
            return;
        paintMood($("#log-mood").value === b.dataset.mood ? "" : b.dataset.mood);
    });
    // Bookmark + DNF dialogs
    $("#bookmark-form").addEventListener("submit", saveBookmark);
    $("#lend-form").addEventListener("submit", saveLend);
    $("#bm-clear").addEventListener("click", clearBookmark);
    $("#dnf-form").addEventListener("submit", saveDnf);
    // Bookshelf drag & drop
    setupShelfDnD($("#library-list"));
    // Built-in eReader
    $("#btn-ereader").addEventListener("click", () => {
        loadReader()
            .then((r) => r.EReader.openLibrary())
            .catch(() => toast("⚠️", "eReader unavailable", "The reader didn't load — check your connection."));
    });
    // Data menu
    $("#btn-export").addEventListener("click", exportJSON);
    $("#btn-import").addEventListener("click", () => $("#import-input").click());
    $("#import-input").addEventListener("change", (e) => { if (e.target.files[0])
        importJSON(e.target.files[0]); e.target.value = ""; });
    $("#btn-goodreads").addEventListener("click", () => $("#goodreads-input").click());
    $("#goodreads-input").addEventListener("change", (e) => { if (e.target.files[0])
        importGoodreads(e.target.files[0]); e.target.value = ""; });
    $("#btn-connect-file").addEventListener("click", connectFile);
    $("#btn-theme").addEventListener("click", toggleTheme);
    // Settings / data safety
    $("#btn-settings").addEventListener("click", openSettings);
    $("#storage-status").addEventListener("click", openSettings);
    $("#storage-status").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openSettings();
    } });
    $("#btn-clear-data").addEventListener("click", clearLocalData);
    $("#btn-refresh-app").addEventListener("click", refreshAppFiles);
    $("#btn-export-full").addEventListener("click", exportEverything);
    $("#btn-conflicts").addEventListener("click", () => { closeModals(); openConflicts(); });
    $("#btn-shelf-doctor").addEventListener("click", () => { closeModals(); openShelfDoctor(); });
    // Reading clubs
    $("#btn-clubs").addEventListener("click", () => { closeModals(); openClubs(); });
    $("#clubs-body").addEventListener("click", (e) => {
        const react = e.target.closest("[data-react]");
        if (react) {
            toggleReaction(react.dataset.comment, react.dataset.react);
            return;
        }
        const open = e.target.closest("[data-club-open]");
        if (open) {
            openClub(open.dataset.clubOpen);
            return;
        }
        if (e.target.closest("[data-club-back]")) {
            renderClubsListScreen();
            return;
        }
        const leave = e.target.closest("[data-club-leave]");
        if (leave) {
            if (confirm("Leave this club? You can rejoin later with the code."))
                clubApi("/" + leave.dataset.clubLeave + "/leave", { method: "POST" }).then(() => { toast("👋", "Left the club", ""); renderClubsListScreen(); });
            return;
        }
        const share = e.target.closest("[data-club-share]");
        if (share && share.dataset.clubShare) {
            shareClubInvite(share.dataset.clubShare, share.dataset.clubShareTitle || "");
            return;
        }
        const copy = e.target.closest("[data-club-copy]");
        if (copy && copy.dataset.clubCopy) {
            try {
                navigator.clipboard.writeText(copy.dataset.clubCopy);
            }
            catch (e2) { /* ignore */ }
            toast("📋", "Invite code copied", copy.dataset.clubCopy);
            return;
        }
    });
    $("#clubs-body").addEventListener("submit", (e) => {
        e.preventDefault();
        if (e.target.id === "club-create-form") {
            const title = $("#club-book-title").value.trim();
            if (!title)
                return;
            clubApi("", { method: "POST", body: JSON.stringify({ bookTitle: title, bookAuthor: $("#club-book-author").value.trim(), displayName: clubDisplayName() }) })
                .then(({ res, data }) => { if (res.ok && data.clubId) {
                toast("👥", "Club created", "Invite code " + data.joinCode);
                openClub(data.clubId);
            }
            else
                toast("⚠️", "Couldn't create the club", (data && data.error) || ""); });
        }
        else if (e.target.id === "club-join-form") {
            const code = $("#club-join-code").value.trim().toUpperCase();
            if (!code)
                return;
            joinClubByCode(code);
        }
        else if (e.target.id === "club-comment-form") {
            postClubComment();
        }
    });
    $("#clubs-body").addEventListener("input", (e) => { if (e.target.id === "club-progress-range") {
        const v = $("#club-my-pct");
        if (v)
            v.textContent = e.target.value;
    } });
    $("#clubs-body").addEventListener("change", (e) => { if (e.target.id === "club-progress-range")
        setClubProgress(Number(e.target.value) || 0); });
    // Community recommendations
    $("#btn-recommend").addEventListener("click", () => openRecommendModal());
    $("#recommend-form").addEventListener("submit", (e) => { e.preventDefault(); submitRecommend(); });
    $("#community-category").addEventListener("change", (e) => { communityCategory = e.target.value; drawCommunity(); });
    $("#community-sort").addEventListener("change", (e) => { communitySort = e.target.value; drawCommunity(); });
    $("#community-hide-read").addEventListener("change", (e) => { communityHideRead = e.target.checked; drawCommunity(); });
    $("#community-body").addEventListener("click", (e) => {
        if (e.target.closest("[data-community-signin]")) {
            closeModals();
            openAuthGate("login");
            return;
        }
        if (e.target.closest("[data-community-showread]")) {
            communityHideRead = false;
            const cb = $("#community-hide-read");
            if (cb)
                cb.checked = false;
            drawCommunity();
            return;
        }
        const card = e.target.closest("[data-rec]");
        if (!card)
            return;
        const id = card.dataset.rec;
        if (e.target.closest("[data-rec-del]")) {
            deleteRec(id);
            return;
        }
        const vote = e.target.closest("[data-vote]");
        if (vote)
            voteRec(id, Number(vote.dataset.vote));
    });
    $("#btn-doctor-covers").addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "Searching…";
        await backfillCovers(true);
        btn.disabled = false;
        btn.textContent = "🔍 Find all missing covers";
        renderShelfDoctor();
    });
    $("#btn-doctor-genres").addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "Fetching…";
        await backfillGenres();
        btn.disabled = false;
        btn.textContent = "🏷️ Fetch all missing genres";
        renderShelfDoctor();
    });
    $("#doctor-body").addEventListener("click", async (e) => {
        const mg = e.target.closest("[data-doctor-merge]");
        if (mg) {
            const g = duplicateGroups().find((x) => x.key === mg.dataset.doctorMerge);
            if (g)
                mergeDuplicateGroup(g.books);
            return;
        }
        const fx = e.target.closest("[data-doctor-fix]");
        if (!fx)
            return;
        const book = state.books.find((b) => b.id === fx.dataset.id);
        if (!book)
            return;
        const fix = fx.dataset.doctorFix;
        if (fix === "edit") {
            closeModals();
            openBookModal({ book });
            return;
        }
        if (fix === "cover") {
            fx.disabled = true;
            fx.textContent = "Finding…";
            try {
                const url = await findCoverFor(book);
                if (url) {
                    book.coverUrl = url;
                    commit();
                    toast("🖼", "Cover found", book.title);
                    renderShelfDoctor();
                }
                else {
                    toast("🔍", "No cover found", "Try editing and pasting one.");
                    fx.disabled = false;
                    fx.textContent = "🔍 Find cover";
                }
            }
            catch (err) {
                toast("⚠️", "Lookup failed", "Check your connection.");
                fx.disabled = false;
                fx.textContent = "🔍 Find cover";
            }
            return;
        }
        if (fix === "genres") {
            fx.disabled = true;
            fx.textContent = "Fetching…";
            try {
                const picks = await fetchGenresForBook(book);
                if (picks.length) {
                    const have = new Set((book.tags || []).map((x) => x.toLowerCase()));
                    picks.forEach((p) => { if (!have.has(p.toLowerCase())) {
                        have.add(p.toLowerCase());
                        book.tags.push(p);
                    } });
                    commit();
                    toast("🏷️", "Genres added", picks.join(", "));
                    renderShelfDoctor();
                }
                else {
                    toast("🔍", "No genres found", "Add a couple by hand.");
                    fx.disabled = false;
                    fx.textContent = "✨ Fetch genres";
                }
            }
            catch (err) {
                toast("⚠️", "Couldn't fetch genres", "Check your connection.");
                fx.disabled = false;
                fx.textContent = "✨ Fetch genres";
            }
            return;
        }
    });
    $("#settings-modal").addEventListener("click", (e) => {
        const b = e.target.closest("[data-settings-action]");
        if (!b)
            return;
        const act = b.dataset.settingsAction;
        if (act === "signin") {
            closeModals();
            openAuthGate("login");
        }
        else if (act === "password")
            openPasswordModal();
        else if (act === "signout")
            logout();
        else if (act === "syncnow") {
            toast("🔄", "Syncing…", "");
            pullData();
        }
        else if (act === "restore-replaced")
            restoreReplaced();
        else if (act === "discard-replaced") {
            if (confirm("Discard the saved copy of this device's old bookshelf? This can't be undone.")) {
                saveReplaced(null);
                renderSettings();
            }
        }
    });
    // PWA install + first-run onboarding
    window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstallPrompt = e; updateInstallUI(); });
    window.addEventListener("appinstalled", () => { deferredInstallPrompt = null; updateInstallUI(); toast("📲", "Installed!", "Enkela's Bookshelf is on your home screen now."); });
    $("#btn-install-app").addEventListener("click", promptInstall);
    $("#onboard-modal").addEventListener("click", (e) => {
        const b = e.target.closest("[data-onboard]");
        if (!b)
            return;
        const act = b.dataset.onboard;
        finishOnboarding();
        closeModals();
        if (act === "goodreads")
            $("#goodreads-input").click();
        else if (act === "add")
            openBookModal({ status: "reading" });
        else if (act === "goal")
            switchView("goals");
        else if (act === "install")
            promptInstall();
    });
    // Accounts + sync
    if (syncEnabled()) {
        $("#btn-account").addEventListener("click", () => {
            if (auth) {
                const m = $("#account-menu");
                m.hidden = !m.hidden;
            }
            else
                openAuthGate("login");
        });
        $("#am-sync").addEventListener("click", () => { closeAccountMenu(); toast("🔄", "Syncing…", ""); pullData(); });
        $("#am-settings").addEventListener("click", openSettings);
        $("#am-password").addEventListener("click", openPasswordModal);
        $("#am-signout").addEventListener("click", logout);
        $("#tab-login").addEventListener("click", () => setAuthMode("login"));
        $("#tab-register").addEventListener("click", () => setAuthMode("register"));
        $("#auth-form").addEventListener("submit", onAuthSubmit);
        $("#auth-forgot").addEventListener("click", () => openForgotModal($("#auth-email").value.trim()));
        $("#reset-ask-form").addEventListener("submit", onForgotSubmit);
        $("#reset-set-form").addEventListener("submit", onResetSubmit);
        $("#password-form").addEventListener("submit", onPasswordSubmit);
        // Live strength read-out on every field that takes a NEW password.
        [["#auth-password", "auth"], ["#reset-password", "reset"], ["#pw-new", "pw"]].forEach(([sel, prefix]) => {
            $(sel).addEventListener("input", (e) => renderStrength(prefix, e.target.value));
        });
        // Reveal toggles. Seeing what you typed is the cheapest way to stop a typo
        // becoming a lockout, and on a phone keyboard it's the difference between
        // a strong password and a short one.
        document.addEventListener("click", (e) => {
            const b = e.target.closest(".pw-reveal");
            if (!b || !b.dataset.reveal)
                return;
            const input = document.getElementById(b.dataset.reveal);
            if (!input)
                return;
            const show = input.type === "password";
            input.type = show ? "text" : "password";
            b.classList.toggle("on", show);
            b.textContent = show ? "🙈" : "👁️";
            b.setAttribute("aria-label", show ? "Hide password" : "Show password");
        });
        document.addEventListener("click", (e) => { if (!e.target.closest("#account-wrap"))
            closeAccountMenu(); });
    }
    // Modal close
    $$(".modal-backdrop").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m && !m.hasAttribute("data-locked"))
        closeModals(); }));
    document.addEventListener("click", (e) => { if (e.target.closest("[data-close-modal]"))
        closeModals(); });
    document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape")
            return;
        if ($$(".modal-backdrop[data-locked]").some((m) => !m.hidden))
            return;
        const hadOpenModal = $$(".modal-backdrop").some((m) => !m.hidden);
        closeModals();
        if (!hadOpenModal && activeView === "book")
            goBackFromBook();
    });
    // Book page navigation
    $("#btn-book-back").addEventListener("click", goBackFromBook);
    window.addEventListener("popstate", () => {
        const m = (location.hash || "").match(/^#book\/(.+)$/);
        const b = m && state.books.find((x) => x.id === decodeURIComponent(m[1]));
        if (b)
            openBookPage(b, { push: false });
        else
            closeBookPage();
    });
    if (!supportsFS)
        $("#btn-connect-file").style.display = "none";
    // We restore list scroll positions ourselves when leaving a book page —
    // stop the browser fighting us on popstate.
    try {
        history.scrollRestoration = "manual";
    }
    catch (e) { /* ignore */ }
    applyTheme(loadTheme());
    render();
    knownBadges = new Set(computeBadges().filter((b) => b.unlocked).map((b) => b.id));
    switchView("reading");
    // Deep link: reopening the app on a #book/<id> URL lands on that book's page.
    const deepLink = (location.hash || "").match(/^#book\/(.+)$/);
    const deepBook = deepLink && state.books.find((x) => x.id === decodeURIComponent(deepLink[1]));
    if (deepBook)
        openBookPage(deepBook, { push: false });
    else if (deepLink)
        histCleanHash();
    // Deep link: a #gift/<payload> URL opens a friend's read-only wishlist.
    maybeOpenGiftLink();
    // Deep link: a #reset/<token> URL from a password-reset email. Read the token,
    // then scrub it out of the address bar immediately — it's a live credential and
    // it has no business surviving in browser history or a shared screenshot.
    const resetLink = (location.hash || "").match(/^#reset\/([A-Za-z0-9_-]{20,200})$/);
    if (resetLink) {
        const token = resetLink[1];
        histCleanHash();
        openResetModal(token);
    }
    // Deep link: a #join/CODE invite URL joins that club (after sign-in if needed).
    const joinLink = (location.hash || "").match(/^#join\/([A-Za-z0-9]{4,12})$/i);
    if (joinLink) {
        histCleanHash();
        const code = joinLink[1].toUpperCase();
        if (syncEnabled() && auth) {
            if (openClubsShell())
                joinClubByCode(code);
        }
        else if (syncEnabled()) {
            try {
                localStorage.setItem(PENDING_JOIN_KEY, code);
            }
            catch (e) { /* ignore */ }
            openAuthGate("login");
            toast("👥", "You've been invited to a club", "Sign in and you'll join automatically.");
        }
    }
    // An expired token is known locally — no need to wait for a 401 that, offline,
    // never comes while the shelf keeps collecting changes that won't sync.
    if (syncEnabled() && auth && tokenExpired(auth.token))
        handleAuthExpired();
    if (syncEnabled() && looksLikeLapsedSession(!!auth, !!loadSignedOut(), loadLastSync(), state.books.length))
        saveSignedOut({ email: "", fullName: "" });
    renderAccount();
    if (syncEnabled() && auth)
        pullData();
    setupAutoSync();
    setupOfflineAndPersistence();
    // Behind the login screen there's nothing to recap, onboard or back up, and a
    // cover backfill would be a change made while signed out.
    const usable = () => !syncEnabled() || !!auth;
    if (usable()) {
        maybeShowMonthlyRecap();
        maybeShowOnboarding();
    }
    // After the app settles (and any sync pull has a head start), quietly
    // fill in covers that the Goodreads import / ISBN lookup couldn't find.
    setTimeout(() => { if (usable())
        backfillCovers(); }, 3000);
    setTimeout(() => { if (usable())
        maybeBackupReminder(); }, 8000);
}
// Small bridge so the eReader (reader.js) can list books and save sessions.
export const BookshelfAPI = {
    getBooks() {
        return state.books
            .filter((b) => b.status === "reading" || b.status === "want")
            .concat(state.books.filter((b) => b.status === "finished" || b.status === "dnf"))
            .map((b) => ({ id: b.id, title: b.title, author: b.author, totalPages: b.totalPages, status: b.status }));
    },
    addReadingLog(bookId, entry) {
        const b = state.books.find((x) => x.id === bookId);
        if (!b)
            return false;
        if (b.status === "want") {
            b.status = "reading";
            b.startedAt = b.startedAt || new Date().toISOString();
        }
        b.logs.push({
            id: uid(), date: new Date().toISOString(),
            pages: Math.max(0, Math.round(entry.pages || 0)),
            minutes: Math.max(0, Math.round(entry.minutes || 0)),
            mood: "", note: entry.note || "📖 eReader session",
        });
        commit();
        checkNewBadges();
        toast("📖", "Session saved", Math.round(entry.minutes || 0) + " min added to “" + b.title + "”");
        return true;
    },
    // Live session logging: the reader calls this every minute while reading,
    // updating ONE log in place (no toast — the reader announces the session
    // itself when it ends). Returns the log id to pass back on the next call.
    upsertReadingLog(bookId, logId, entry) {
        const b = state.books.find((x) => x.id === bookId);
        if (!b)
            return null;
        if (b.status === "want") {
            b.status = "reading";
            b.startedAt = b.startedAt || new Date().toISOString();
        }
        let lg = logId ? b.logs.find((x) => x.id === logId) : null;
        if (!lg) {
            lg = { id: uid(), date: new Date().toISOString(), pages: 0, minutes: 0, mood: "", note: "" };
            b.logs.push(lg);
        }
        lg.date = new Date().toISOString();
        lg.pages = Math.max(0, Math.round(entry.pages || 0));
        lg.minutes = Math.max(0, Math.round(entry.minutes || 0));
        lg.note = entry.note || lg.note || "📖 eReader session";
        commit();
        checkNewBadges();
        return lg.id;
    },
    // The reader's "save quote" lands the selection straight on the linked book.
    addQuote(bookId, text) {
        const b = state.books.find((x) => x.id === bookId);
        const t = String(text || "").trim();
        if (!b || !t)
            return false;
        b.quotes = b.quotes || [];
        b.quotes.push({ id: uid(), text: t.slice(0, 2000), page: null, at: null });
        commit();
        return true;
    },
    // Reading streak for the reader's session summary.
    streak() { return readingStreak(); },
};
window.BookshelfAPI = BookshelfAPI; // kept on window for console + backwards-compat
// Pure(ish) helpers exposed for the no-build test harness (tests.html).
window.__test = { normalize, parseCSV, bookMatches, isJunkTag, authorMatches, cleanSubjects, parseList, readingStreak, readNextPicks, discoverQueries, discoverPicks, discoverTitleKey, bufToB64, b64ToBuf, startOfDay, shiftDay, dayspan, streakFromDays, dailyItems, badgeFactsFrom, shelfVerdict, seriesMatches, parseSeriesString, derived, Spines, loadShelfie, invalidateDerived, mergeShelfOrder, safeCoverUrl, passwordProblem, passwordStrength, canonicalISBN, holdMovedTooFar, sameAccount, tokenExpired, looksLikeLapsedSession, signInAction, droppedBooks, sameShelf, loadWrapped, wrappedDefaultYear, wrappedBannerYear, coverHTML, recCardHTML };
document.addEventListener("DOMContentLoaded", init);
// The reader used to wire up here too; it now loads on first use (see loadReader).
