/* Bookshelf Wrapped — a reading year told as a tap-through story.
 *
 * Two halves, kept apart on purpose:
 *
 *  - wrappedYear() is PURE over its arguments (books, goal, year, now). Every
 *    claim the story makes comes from it, and tests.html runs it against
 *    fixtures/wrapped-2026.json. The iOS port (Wrapped.swift in BookshelfCore)
 *    has to produce the same answers from the same fixture, so the tie-break
 *    rules written next to each stat are part of that contract, not incidental
 *    detail.
 *
 *  - showWrapped() draws those facts as slides, plus a 1080×1920 image for each
 *    one. Screen and image are built from the same CardSpec, so a shared picture
 *    can't claim something the screen didn't.
 *
 * Loaded on demand from app.ts (like shelfie.js): most sessions never open it.
 */
import type { Book, GoalSettings } from "./types.js";
import { drawIcon, ico } from "./icons.js";
import type { IconName } from "./icons.js";

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

export interface WrappedBook {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  totalPages: number;
  rating: number | null;
  format: string;
}

export type TimeOfDay = "morning" | "afternoon" | "evening" | "night";

export interface Persona { id: string; icon: IconName; title: string; blurb: string }

export interface WrappedFacts {
  year: number;
  /** The year isn't over yet, so every number is "so far". */
  partial: boolean;
  /** Days of the year the numbers cover: to today while partial. */
  daysElapsed: number;
  hasData: boolean;

  /** Distinct books with a finish dated this year. */
  booksFinished: number;
  /** Every finish this year, re-reads included. */
  reads: number;
  rereads: number;
  dnf: number;

  /** Pages from page-counted books. Audiobook logs hold minutes, so they are
   *  never added in here: they go to minutesListened instead. */
  pagesRead: number;
  minutesListened: number;
  /** Timer minutes on page-counted books, and how many sessions carried them. */
  minutesRead: number;
  timedSessions: number;
  /** Logged sessions that stand for real reading, not a whole book entered in
   *  one go (see LUMP_NOTES). */
  sessions: number;

  daysReading: number;
  longestStreak: number;
  bestDay: { date: string; pages: number } | null;
  monthPages: number[];
  monthBooks: number[];
  busiestMonth: number | null;
  timeOfDay: TimeOfDay | null;
  weekday: number | null;

  lastYear: { booksFinished: number; pagesRead: number };
  goal: { target: number; done: number } | null;

  topGenres: { name: string; count: number }[];
  genreCount: number;
  /** Genres on this year's books and on no book finished in an earlier year.
   *  Empty when there's no earlier year to compare with. */
  newGenres: string[];
  topAuthor: { name: string; books: number; pages: number } | null;
  authorCount: number;
  /** Null when there's no earlier year to compare with. */
  newAuthors: number | null;

  topBooks: WrappedBook[];
  favourite: WrappedBook | null;
  longest: WrappedBook | null;
  shortest: WrappedBook | null;
  fastest: { book: WrappedBook; days: number } | null;
  slowest: { book: WrappedBook; days: number } | null;
  formats: { physical: number; ebook: number; audio: number };
  topMood: { mood: string; count: number } | null;
  quote: { text: string; page: number | null; book: WrappedBook } | null;
  oldest: { book: WrappedBook; year: number } | null;

  persona: Persona;
}

/* Logs the app writes to stand for a whole book at once: adding a book you'd
 * already read, a Goodreads import, and the remainder pages logged when you tap
 * Finish. They count towards pages and reading days (the rest of the app counts
 * them too), but they are not sessions: left in, every import becomes
 * "your biggest day: 400 pages, at midnight". */
const LUMP_NOTES = new Set(["Added as already read", "Imported from Goodreads", "Finished the book"]);
function isLump(note: unknown) { return LUMP_NOTES.has(String(note || "").trim()); }

const DAY = 86400000;
function toDate(iso: unknown): Date | null {
  if (!iso) return null;
  const d = new Date(String(iso));
  return isNaN(d.getTime()) ? null : d;
}
function dayKey(d: Date) { const c = new Date(d.getTime()); c.setHours(0, 0, 0, 0); return c.getTime(); }
// Same rule as app.ts: step local days through the calendar, never with ±DAY,
// or a daylight-saving change breaks every streak that crosses it.
function shiftDay(ts: number, n: number) { const d = new Date(ts); d.setDate(d.getDate() + n); d.setHours(0, 0, 0, 0); return d.getTime(); }
function dayspan(from: number, to: number) { return Math.round((to - from) / DAY); }
function pad2(n: number) { return (n < 10 ? "0" : "") + n; }
function ymd(ts: number) { const d = new Date(ts); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }

/** Comparable author name in any script (matches authorKey in app.ts). */
function authorKey(name: unknown) {
  return String(name || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function tagKey(tag: unknown) { return String(tag || "").trim().toLowerCase(); }
function titleKey(b: Book) { return String(b.title || "").toLowerCase(); }
/* Plain code-point comparison. localeCompare would be nicer, but it orders
 * differently between engines and the iOS port has to agree with this one. */
function cmp(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }
/** 32-bit string hash, stable across runs and platforms. */
function hash32(s: string) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }

function ref(b: Book): WrappedBook {
  return {
    id: b.id, title: b.title || "Untitled", author: b.author || "", coverUrl: b.coverUrl || "",
    totalPages: Number(b.totalPages) || 0, rating: b.rating || null, format: b.format || "physical",
  };
}

/** Every finished read of a book, oldest first.
 *
 * finishHistory has one entry per read. finishedAt is the current read's date,
 * and it's what the edit form changes, without touching the history. So for a
 * finished book the read recorded last takes finishedAt's date: someone who fixes
 * a finish date expects the fix to count. Goodreads imports have no history at
 * all, which leaves finishedAt as the only read. */
export function finishDates(b: Book): Date[] {
  // In the order they were recorded, which isn't always by date: a read from years
  // ago can be added after a recent one.
  const dates = (b.finishHistory || []).map((f) => toDate(f && f.date));
  if (b.status === "finished") {
    // finishedAt dates its own entry, or the last one if the edit form has changed
    // or cleared the date since. That form never touches the history.
    const current = toDate(b.finishedAt);
    const own = current ? dates.findIndex((d) => !!d && d.getTime() === current.getTime()) : -1;
    dates.splice(own < 0 ? Math.max(0, dates.length - 1) : own, 1);
    dates.push(current);
  } else {
    // Not finished now: it was only finished before if this read began later.
    // Otherwise the entry is left over from a finish that was undone.
    const started = toDate(b.startedAt);
    if (!started || started.getTime() <= Math.max(0, ...dates.map((d) => d ? d.getTime() : 0))) return [];
  }
  // One per read: a finish undone and then done again leaves an extra entry in front.
  return dates.slice(-Math.max(1, b.readCount || 1)).filter((d): d is Date => !!d).sort((x, y) => x.getTime() - y.getTime());
}

/** Years with any finish or logged session, newest first. */
export function yearsWithReading(books: Book[]): number[] {
  const years = new Set<number>();
  for (const b of books) {
    finishDates(b).forEach((d) => years.add(d.getFullYear()));
    for (const l of b.logs || []) { const d = toDate(l.date); if (d) years.add(d.getFullYear()); }
  }
  return Array.from(years).sort((a, b) => b - a);
}

const BUCKETS: TimeOfDay[] = ["morning", "afternoon", "evening", "night"];
// Same hours as sessionInsights() in app.ts, so the Stats card and Wrapped agree.
function bucketOf(h: number): TimeOfDay { return h < 5 ? "night" : h < 12 ? "morning" : h < 17 ? "afternoon" : h < 22 ? "evening" : "night"; }

export function wrappedYear(books: Book[], goal: Partial<GoalSettings> | null | undefined, year: number, now: Date = new Date()): WrappedFacts {
  // --- Finishes -------------------------------------------------------------
  const reads: { book: Book; date: Date; reread: boolean }[] = [];
  const firstReadDate = new Map<string, number>();
  let earlier = false;
  const earlierGenres = new Set<string>();
  const earlierAuthors = new Set<string>();
  const lastYearBooks = new Set<string>();
  for (const b of books) {
    const dates = finishDates(b);
    if (dates.length) firstReadDate.set(b.id, dates[0].getTime());
    dates.forEach((d, i) => {
      const y = d.getFullYear();
      if (y === year) reads.push({ book: b, date: d, reread: i > 0 });
      else if (y < year) {
        earlier = true;
        (b.tags || []).forEach((t) => { const k = tagKey(t); if (k) earlierGenres.add(k); });
        const ak = authorKey(b.author);
        if (ak) earlierAuthors.add(ak);
        if (y === year - 1) lastYearBooks.add(b.id);
      }
    });
  }
  // One entry per book, carrying its latest finish this year. Map keeps the
  // shelf's order, which the tie-breaks below fall back on.
  const byBook = new Map<string, { book: Book; date: Date }>();
  for (const r of reads) {
    const cur = byBook.get(r.book.id);
    if (!cur || r.date.getTime() > cur.date.getTime()) byBook.set(r.book.id, { book: r.book, date: r.date });
  }
  const finished = Array.from(byBook.values());
  const monthBooks = new Array<number>(12).fill(0);
  reads.forEach((r) => monthBooks[r.date.getMonth()]++);

  const dnf = books.filter((b) => { const d = b.status === "dnf" ? toDate(b.finishedAt) : null; return !!d && d.getFullYear() === year; }).length;

  // --- Sessions -------------------------------------------------------------
  let pagesRead = 0, minutesListened = 0, minutesRead = 0, timedSessions = 0, sessions = 0, lastYearPages = 0, rhythm = 0;
  const days = new Set<number>();
  const realPerDay = new Map<number, number>();
  const monthPages = new Array<number>(12).fill(0);
  const tod: Record<TimeOfDay, number> = { morning: 0, afternoon: 0, evening: 0, night: 0 };
  const dow = new Array<number>(7).fill(0);
  const moods = new Map<string, number>();
  const realSessionBooks = new Set<string>();
  for (const b of books) {
    const audio = b.format === "audio";
    for (const l of b.logs || []) {
      const d = toDate(l.date);
      if (!d) continue;
      const y = d.getFullYear();
      const pages = Number(l.pages) || 0;
      if (y === year - 1 && !audio) lastYearPages += pages;
      if (y !== year) continue;
      const lump = isLump(l.note);
      const k = dayKey(d);
      days.add(k);
      if (audio) minutesListened += pages;
      else {
        pagesRead += pages;
        monthPages[d.getMonth()] += pages;
        const mins = Number(l.minutes) || 0;
        if (mins > 0) { minutesRead += mins; timedSessions++; }
        if (!lump && pages > 0) realPerDay.set(k, (realPerDay.get(k) || 0) + pages);
      }
      if (lump) continue;
      sessions++;
      realSessionBooks.add(b.id);
      // A timestamp of exactly local midnight is a date someone typed without
      // a time, not a session at 00:00, so it says nothing about *when* you read.
      if (d.getHours() || d.getMinutes() || d.getSeconds()) {
        rhythm++;
        tod[bucketOf(d.getHours())]++;
        dow[d.getDay()]++;
      }
      const mood = String(l.mood || "").trim();
      if (mood) moods.set(mood, (moods.get(mood) || 0) + 1);
    }
  }

  // Longest run of consecutive reading days inside the year.
  let longestStreak = 0, run = 0, prev: number | null = null;
  for (const k of Array.from(days).sort((a, b) => a - b)) {
    run = prev !== null && shiftDay(prev, 1) === k ? run + 1 : 1;
    if (run > longestStreak) longestStreak = run;
    prev = k;
  }
  // Biggest day: most real pages; the earlier day wins a tie.
  let bestDay: WrappedFacts["bestDay"] = null;
  for (const [k, p] of Array.from(realPerDay.entries()).sort((a, b) => a[0] - b[0])) {
    if (!bestDay || p > bestDay.pages) bestDay = { date: ymd(k), pages: p };
  }
  // Busiest month by pages, else by finishes; the earlier month wins a tie.
  const argmax = (xs: number[]) => { let best = -1; xs.forEach((v, i) => { if (v > 0 && (best < 0 || v > xs[best])) best = i; }); return best < 0 ? null : best; };
  const busiestMonth = argmax(monthPages) ?? argmax(monthBooks);
  // When you read: needs five timed sessions before it claims anything.
  // A tie goes to the earlier bucket (morning first) and the earlier weekday.
  let timeOfDay: TimeOfDay | null = null, weekday: number | null = null;
  if (rhythm >= 5) {
    timeOfDay = BUCKETS.reduce((best, b) => (tod[b] > tod[best] ? b : best), BUCKETS[0]);
    weekday = argmax(dow);
  }

  // --- Taste ----------------------------------------------------------------
  // A genre keeps the spelling it first appears with, walking the shelf in order.
  const genres = new Map<string, { name: string; count: number }>();
  for (const f of finished) {
    const seen = new Set<string>();
    for (const t of f.book.tags || []) {
      const k = tagKey(t);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const g = genres.get(k);
      if (g) g.count++; else genres.set(k, { name: String(t).trim(), count: 1 });
    }
  }
  const genreRank = Array.from(genres.entries()).sort((a, b) => b[1].count - a[1].count || cmp(a[0], b[0]));
  const topGenres = genreRank.slice(0, 5).map(([, g]) => ({ name: g.name, count: g.count }));
  const newGenres = earlier ? genreRank.filter(([k]) => !earlierGenres.has(k)).map(([, g]) => g.name) : [];

  const authors = new Map<string, { name: string; books: number; pages: number }>();
  for (const f of finished) {
    const k = authorKey(f.book.author);
    if (!k) continue;
    const pages = f.book.format === "audio" ? 0 : Number(f.book.totalPages) || 0;
    const a = authors.get(k);
    if (a) { a.books++; a.pages += pages; } else authors.set(k, { name: String(f.book.author).trim(), books: 1, pages });
  }
  const authorRank = Array.from(authors.entries()).sort((a, b) => b[1].books - a[1].books || b[1].pages - a[1].pages || cmp(a[0], b[0]));
  const topAuthor = authorRank.length ? { ...authorRank[0][1] } : null;
  const newAuthors = earlier ? authorRank.filter(([k]) => !earlierAuthors.has(k)).length : null;

  // Highest rating; then the most recent finish; then title.
  const rated = finished.filter((f) => (f.book.rating || 0) > 0)
    .sort((a, b) => (b.book.rating! - a.book.rating!) || (b.date.getTime() - a.date.getTime()) || cmp(titleKey(a.book), titleKey(b.book)));
  const topBooks = rated.slice(0, 5).map((f) => ref(f.book));

  // Length only means pages for page-counted books.
  const paged = finished.filter((f) => f.book.format !== "audio" && (Number(f.book.totalPages) || 0) > 0)
    .sort((a, b) => (b.book.totalPages - a.book.totalPages) || cmp(titleKey(a.book), titleKey(b.book)));
  const longest = paged.length ? ref(paged[0].book) : null;
  const shortest = paged.length >= 2 ? ref(paged[paged.length - 1].book) : null;

  // Start to finish, for first reads with at least one real session: a book
  // added as already read gets startedAt = finishedAt, which would make every
  // import the "fastest finish" at zero days.
  const timed = finished
    .filter((f) => firstReadDate.get(f.book.id) === f.date.getTime() && realSessionBooks.has(f.book.id) && toDate(f.book.startedAt))
    // Reading a book again moves startedAt past this finish, which would clamp to
    // zero days and win "fastest".
    .filter((f) => !((f.book.finishHistory || []).length && f.book.status === "reading") && !(f.book.readCount > 1 && toDate(f.book.startedAt)! > f.date))
    .map((f) => ({ f, days: Math.max(0, dayspan(dayKey(toDate(f.book.startedAt)!), dayKey(f.date))) }));
  let fastest: WrappedFacts["fastest"] = null, slowest: WrappedFacts["slowest"] = null;
  if (timed.length >= 2) {
    // Quickest: fewest days, then more pages, then title. Slowest: most days, then title.
    const quick = timed.slice().sort((a, b) => a.days - b.days || (b.f.book.totalPages - a.f.book.totalPages) || cmp(titleKey(a.f.book), titleKey(b.f.book)))[0];
    const slow = timed.slice().sort((a, b) => b.days - a.days || cmp(titleKey(a.f.book), titleKey(b.f.book)))[0];
    fastest = { book: ref(quick.f.book), days: quick.days };
    if (slow.days > quick.days) slowest = { book: ref(slow.f.book), days: slow.days };
  }

  const formats = { physical: 0, ebook: 0, audio: 0 };
  finished.forEach((f) => { const k = f.book.format === "audio" || f.book.format === "ebook" ? f.book.format : "physical"; formats[k]++; });

  // Most-logged mood, once it's been logged three times; a tie goes by code point.
  const moodRank = Array.from(moods.entries()).sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
  const topMood = moodRank.length && moodRank[0][1] >= 3 ? { mood: moodRank[0][0], count: moodRank[0][1] } : null;

  // A quote saved this year (or, undated, from a book finished this year).
  // Best-rated book first, then a stable hash so the pick doesn't change
  // between openings but isn't simply the first quote ever saved.
  const quotes: { text: string; page: number | null; book: Book; rank: number; h: number }[] = [];
  for (const b of books) {
    for (const q of b.quotes || []) {
      const text = String(q.text || "").trim();
      if (text.length < 12 || text.length > 280) continue;
      const at = toDate(q.at);
      if (at ? at.getFullYear() !== year : !byBook.has(b.id)) continue;
      quotes.push({ text, page: q.page || null, book: b, rank: b.rating || 0, h: hash32(String(q.id) + ":" + year) });
    }
  }
  quotes.sort((a, b) => b.rank - a.rank || a.h - b.h || cmp(a.text, b.text));
  const quote = quotes.length ? { text: quotes[0].text, page: quotes[0].page, book: ref(quotes[0].book) } : null;

  const old = finished.filter((f) => (f.book.publishedYear || 0) > 0 && f.book.publishedYear! <= year)
    .sort((a, b) => a.book.publishedYear! - b.book.publishedYear! || cmp(titleKey(a.book), titleKey(b.book)));
  const oldest = old.length ? { book: ref(old[0].book), year: old[0].book.publishedYear! } : null;

  // --- Frame ----------------------------------------------------------------
  const jan1 = new Date(year, 0, 1).getTime(), nextJan1 = new Date(year + 1, 0, 1).getTime();
  const partial = now.getTime() < nextJan1;
  const daysElapsed = partial ? Math.max(1, dayspan(jan1, dayKey(now)) + 1) : dayspan(jan1, nextJan1);
  const target = goal && Number(goal.year) === year ? Number(goal.target) || 0 : 0;

  const facts: WrappedFacts = {
    year, partial, daysElapsed,
    hasData: finished.length > 0 || pagesRead > 0 || minutesListened > 0,
    booksFinished: finished.length, reads: reads.length, rereads: reads.filter((r) => r.reread).length, dnf,
    pagesRead, minutesListened, minutesRead, timedSessions, sessions,
    daysReading: days.size, longestStreak, bestDay, monthPages, monthBooks, busiestMonth, timeOfDay, weekday,
    lastYear: { booksFinished: lastYearBooks.size, pagesRead: lastYearPages },
    goal: target > 0 ? { target, done: finished.length } : null,
    topGenres, genreCount: genres.size, newGenres, topAuthor, authorCount: authors.size, newAuthors,
    topBooks, favourite: topBooks[0] || null, longest, shortest, fastest, slowest, formats, topMood, quote, oldest,
    persona: PERSONAS.steady,
  };
  facts.persona = personaFor(facts, paged.map((f) => f.book.totalPages));
  return facts;
}

const PERSONAS: Record<string, Persona> = {
  devourer: { id: "devourer", icon: "flame", title: "The Devourer", blurb: "More than a book a week. Your to-read pile never stood a chance." },
  marathoner: { id: "marathoner", icon: "mountain", title: "The Marathoner", blurb: "Doorstoppers don't scare you. The longer the book, the better." },
  audiophile: { id: "audiophile", icon: "headphones", title: "The Audiophile", blurb: "Stories went everywhere with you — half your books came in through your ears." },
  devotee: { id: "devotee", icon: "calendar", title: "The Daily Devotee", blurb: "A month or more without missing a day. Reading isn't a hobby for you, it's a habit." },
  nightowl: { id: "nightowl", icon: "moon-stars", title: "The Night Owl", blurb: "Your best chapters happen after dark." },
  earlybird: { id: "earlybird", icon: "sunrise", title: "The Early Bird", blurb: "Pages before the world wakes up — the best part of your day." },
  explorer: { id: "explorer", icon: "compass", title: "The Explorer", blurb: "Eight genres or more. You read wherever the story leads." },
  loyalist: { id: "loyalist", icon: "mail-heart", title: "The Loyalist", blurb: "When you find an author you love, you stay." },
  rereader: { id: "rereader", icon: "repeat", title: "The Comfort Rereader", blurb: "Some books are worth more than one visit." },
  steady: { id: "steady", icon: "book", title: "The Steady Page-Turner", blurb: "Book by book, page by page — a year well read." },
};
/** First rule that matches wins, so the order below is the contract. */
function personaFor(f: WrappedFacts, pageCounts: number[]): Persona {
  const avgPages = pageCounts.length ? pageCounts.reduce((s, n) => s + n, 0) / pageCounts.length : 0;
  if (f.booksFinished >= 52) return PERSONAS.devourer;
  if (pageCounts.length >= 3 && avgPages >= 450) return PERSONAS.marathoner;
  if (f.formats.audio >= 3 && f.formats.audio * 2 >= f.booksFinished) return PERSONAS.audiophile;
  if (f.longestStreak >= 30) return PERSONAS.devotee;
  if (f.timeOfDay === "night" && f.sessions >= 10) return PERSONAS.nightowl;
  if (f.timeOfDay === "morning" && f.sessions >= 10) return PERSONAS.earlybird;
  if (f.genreCount >= 8) return PERSONAS.explorer;
  if (f.topAuthor && f.topAuthor.books >= 3) return PERSONAS.loyalist;
  if (f.rereads >= 2) return PERSONAS.rereader;
  return PERSONAS.steady;
}

// ---------------------------------------------------------------------------
// Slides
// ---------------------------------------------------------------------------

/* Each palette is a dark base gradient (a → b), the text colours, and three
 * saturated "pop" colours the background shapes are painted in. */
interface Theme { a: string; b: string; ink: string; accent: string; pop: [string, string, string]; light?: boolean }
const THEMES: Record<string, Theme> = {
  leather: { a: "#2a120c", b: "#7a3a22", ink: "#fff6ec", accent: "#ffc685", pop: ["#ff8a3d", "#ffd166", "#ff4f81"] },
  gold: { a: "#4a2106", b: "#b8691a", ink: "#fffaf0", accent: "#ffe9a8", pop: ["#ffe066", "#ff9f1c", "#ff5d73"] },
  forest: { a: "#08241d", b: "#1d5e46", ink: "#f1fbf4", accent: "#c9f77a", pop: ["#b8f35a", "#3ddc97", "#ffe066"] },
  ocean: { a: "#061630", b: "#1b4a87", ink: "#eef6ff", accent: "#9fe3ff", pop: ["#4cc9f0", "#7b61ff", "#a8ffeb"] },
  plum: { a: "#1a0826", b: "#561f72", ink: "#fbf1ff", accent: "#ffb3fb", pop: ["#ff5ef7", "#b388ff", "#ffb86b"] },
  rose: { a: "#33081a", b: "#9a2b49", ink: "#fff1f4", accent: "#ffd0dc", pop: ["#ff7aa2", "#ffd36e", "#ff4d4d"] },
  night: { a: "#060818", b: "#232963", ink: "#eef0ff", accent: "#c9ccff", pop: ["#7c83ff", "#ff6ec7", "#5ef2ff"] },
  sand: { a: "#f3e4c6", b: "#fffaf0", ink: "#2c2722", accent: "#9c5b3a", pop: ["#ffb4a2", "#9bd4c4", "#f6c453"], light: true },
};

/** Background shapes, painted under every slide and every shared image. */
type Motif = "orbs" | "rays" | "stripes" | "dots" | "rings" | "spines";
const LOOKS: Record<string, Motif[]> = {
  intro: ["rays", "orbs"], books: ["orbs", "spines"], pages: ["stripes", "orbs"], days: ["dots", "orbs"],
  months: ["orbs", "rings"], rhythm: ["orbs", "dots"], genres: ["stripes"], author: ["rings", "orbs"],
  favourite: ["rays", "orbs"], top: ["orbs", "spines"], longest: ["spines", "orbs"], formats: ["dots"],
  mood: ["orbs"], quote: ["orbs"], oldest: ["rings"], friends: ["orbs", "dots"], persona: ["rays", "orbs"],
  outro: ["orbs", "rings"], stories: ["orbs", "rays"],
};

/** Everything one slide says, in a form both the DOM and the canvas can draw. */
interface CardSpec {
  kicker: string;
  /** Drawn large above the words. */
  icon?: IconName;
  /** The one big thing. Numbers count up on screen; words don't. */
  big?: string;
  bigCount?: number;
  bigWord?: boolean;
  label?: string;
  lines?: string[];
  books?: WrappedBook[];
  list?: { lead: string; icon?: IconName; text: string; sub?: string }[];
  tiles?: { num: string; label: string }[];
  quote?: { text: string; cite: string };
}
interface Slide {
  kind: string;
  theme: Theme;
  card: CardSpec;
  motifs: Motif[];
  /** Huge outlined word behind the content ("2026", "JAN"). */
  ghost?: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TOD_WORD: Record<TimeOfDay, [IconName, string, string]> = {
  morning: ["sunrise", "Mornings", "the morning"],
  afternoon: ["sun", "Afternoons", "the afternoon"],
  evening: ["sunset-2", "Evenings", "the evening"],
  night: ["moon", "Late nights", "the small hours"],
};
function num(n: number) { return Math.round(n).toLocaleString(); }
function plural(n: number, one: string, many?: string) { return num(n) + " " + (n === 1 ? one : many || one + "s"); }
function hoursText(min: number) { return min < 60 ? plural(min, "minute") : plural(Math.round(min / 60), "hour"); }
function stars(r: number | null) { const n = Math.round((r || 0) * 2) / 2; return "★".repeat(Math.floor(n)) + (n % 1 ? "½" : ""); }
function fmtDay(iso: string) { const [, m, d] = iso.split("-").map(Number); return d + " " + MONTHS[m - 1]; }
function byline(b: WrappedBook) { return b.author ? b.title + " — " + b.author : b.title; }

export function buildSlides(f: WrappedFacts, name: string): Slide[] {
  const S: Slide[] = [];
  const add = (kind: string, theme: string, card: CardSpec, ghost?: string) =>
    S.push({ kind, theme: THEMES[theme], card, motifs: LOOKS[kind] || ["orbs"], ghost });
  const yr = String(f.year);

  add("intro", "leather", {
    kicker: name + "'s", big: yr, bigWord: true, label: "Wrapped",
    lines: ["Your year in books" + (f.partial ? ", so far." : "."), "Tap to begin"],
  }, yr);

  {
    const lines: string[] = [];
    if (f.goal) {
      const { target, done } = f.goal;
      lines.push(done >= target
        ? "Goal of " + target + ": done" + (done > target ? " — and " + (done - target) + " more" : "!")
        : (target - done) + " short of your goal of " + target + (f.partial ? " — there's still time" : ""));
    }
    if (f.lastYear.booksFinished > 0) {
      const d = f.booksFinished - f.lastYear.booksFinished;
      lines.push(d > 0 ? plural(d, "more book") + " than " + (f.year - 1)
        : d < 0 ? plural(-d, "fewer book") + " than " + (f.year - 1) + " — quality over quantity"
        : "The same as " + (f.year - 1) + ". Consistent!");
    }
    if (f.rereads) lines.push("Including " + plural(f.rereads, "re-read"));
    add("books", "gold", { kicker: "This year you finished", big: num(f.booksFinished), bigCount: f.booksFinished, label: f.booksFinished === 1 ? "book" : "books", lines });
  }

  if (f.pagesRead > 0) {
    const lines: string[] = [];
    const perDay = f.pagesRead / f.daysElapsed;
    if (perDay >= 1) lines.push("About " + num(perDay) + " a day");
    if (f.lastYear.pagesRead > 0) {
      // "Up 530%" is true and reads like a typo; past double, say it as a multiple.
      const ratio = f.pagesRead / f.lastYear.pagesRead;
      const pct = Math.round((ratio - 1) * 100);
      if (ratio >= 2) lines.push(Math.floor(ratio) + "× your " + (f.year - 1) + " total");
      else if (pct) lines.push((pct > 0 ? "Up " : "Down ") + Math.abs(pct) + "% on " + (f.year - 1));
    }
    if (f.minutesListened > 0) lines.push("Plus " + hoursText(f.minutesListened) + " of audiobooks");
    add("pages", "forest", { kicker: "You turned", big: num(f.pagesRead), bigCount: f.pagesRead, label: "pages", lines });
  } else if (f.minutesListened > 0) {
    const hours = Math.round(f.minutesListened / 60);
    add("pages", "forest", hours >= 1
      ? { kicker: "You listened to", big: num(hours), bigCount: hours, label: hours === 1 ? "hour of audiobooks" : "hours of audiobooks" }
      : { kicker: "You listened to", big: num(f.minutesListened), bigCount: f.minutesListened, label: "minutes of audiobooks" });
  }

  if (f.daysReading > 0) {
    const lines: string[] = [];
    if (f.longestStreak >= 2) lines.push("Longest streak: " + f.longestStreak + " days in a row");
    if (f.timedSessions >= 3 && f.minutesRead > 0) lines.push(hoursText(f.minutesRead) + " on the timer");
    if (f.bestDay) lines.push("Biggest day: " + plural(f.bestDay.pages, "page") + " on " + fmtDay(f.bestDay.date));
    add("days", "ocean", { kicker: "You picked up a book on", big: num(f.daysReading), bigCount: f.daysReading, label: f.daysReading === 1 ? "day" : "days", lines });
  }

  const activeMonths = f.monthPages.filter((p, i) => p > 0 || f.monthBooks[i] > 0).length;
  if (activeMonths >= 2 && f.busiestMonth !== null) {
    // Just the month: a twelve-bar chart that's mostly empty months says
    // "you barely read" louder than it says "January was huge".
    const m = f.busiestMonth;
    const bits = [];
    if (f.monthPages[m]) bits.push(plural(f.monthPages[m], "page"));
    if (f.monthBooks[m]) bits.push(plural(f.monthBooks[m], "book"));
    add("months", "plum", { kicker: "Your biggest month was", big: MONTHS[m], bigWord: true, lines: [bits.join(" · ")] },
      MONTHS[m].slice(0, 3).toUpperCase());
  }

  if (f.timeOfDay) {
    const [icon, word, phrase] = TOD_WORD[f.timeOfDay];
    const lines = ["Most of your sessions started in " + phrase];
    if (f.weekday !== null) lines.push("Favourite day to read: " + WEEKDAYS[f.weekday]);
    add("rhythm", "night", { kicker: "You read best in", icon, big: word, bigWord: true, lines });
  }

  if (f.topGenres.length) {
    const lines: string[] = [];
    if (f.genreCount > f.topGenres.length) lines.push(plural(f.genreCount, "genre") + " in all");
    if (f.newGenres.length) lines.push("New to you: " + f.newGenres.slice(0, 3).join(", "));
    add("genres", "rose", {
      kicker: f.topGenres.length === 1 ? "Your genre of the year" : "Your top genres",
      list: f.topGenres.map((g, i) => ({ lead: String(i + 1), text: g.name, sub: plural(g.count, "book") })), lines,
    });
  }

  if (f.topAuthor && f.topAuthor.books >= 2) {
    const a = f.topAuthor;
    const lines: string[] = [];
    if (f.newAuthors) lines.push("…and " + plural(f.newAuthors, "author") + " you'd never read before");
    add("author", "leather", {
      kicker: "Your most-read author", big: a.name, bigWord: true,
      label: plural(a.books, "book") + (a.pages ? " · " + plural(a.pages, "page") : ""), lines,
    });
  }

  if (f.favourite) {
    const b = f.favourite;
    add("favourite", "gold", { kicker: "Your favourite read", books: [b], label: b.title, lines: [b.author ? "by " + b.author : "", stars(b.rating)].filter(Boolean) });
    if (f.topBooks.length >= 3) {
      add("top", "plum", {
        kicker: "Rounding out your top " + f.topBooks.length,
        list: f.topBooks.slice(1).map((t, i) => ({ lead: String(i + 2), text: t.title, sub: (t.author ? t.author + " · " : "") + stars(t.rating) })),
      });
    }
  }

  if (f.longest && f.booksFinished >= 2) {
    const b = f.longest;
    const lines: string[] = [];
    if (f.shortest && f.shortest.id !== b.id) lines.push("Shortest: " + f.shortest.title + " (" + num(f.shortest.totalPages) + ")");
    if (f.fastest) lines.push("Quickest finish: " + f.fastest.book.title + (f.fastest.days === 0 ? ", in a single day" : ", in " + plural(f.fastest.days, "day")));
    if (f.slowest) lines.push("Slow burn: " + f.slowest.book.title + ", " + plural(f.slowest.days, "day"));
    add("longest", "forest", { kicker: "The heavyweight", books: [b], label: b.title + " · " + num(b.totalPages) + " pages", lines });
  }

  const fm = f.formats;
  if ([fm.physical, fm.ebook, fm.audio].filter((n) => n > 0).length >= 2) {
    add("formats", "ocean", {
      kicker: "How you read",
      list: ([["book", "Paper", fm.physical], ["device-mobile", "Ebook", fm.ebook], ["headphones", "Audio", fm.audio]] as [IconName, string, number][])
        .filter(([, , n]) => n > 0)
        .sort((a, b) => b[2] - a[2])
        .map(([icon, label, n]) => ({ lead: "", icon, text: label, sub: plural(n, "book") })),
    });
  }

  if (f.topMood) add("mood", "rose", { kicker: "Your reading mood", big: f.topMood.mood, bigWord: true, label: "logged " + plural(f.topMood.count, "time") });

  if (f.quote) {
    add("quote", "sand", {
      kicker: "A line you kept",
      quote: { text: f.quote.text, cite: "— " + f.quote.book.title + (f.quote.page ? ", p." + f.quote.page : "") },
    });
  }

  if (f.oldest && f.year - f.oldest.year >= 30) {
    add("oldest", "night", {
      kicker: "Time travel", big: String(f.oldest.year), bigWord: true,
      label: f.oldest.book.title, lines: ["The oldest book you read — " + num(f.year - f.oldest.year) + " years old"],
    });
  }

  if (f.rereads || f.dnf) {
    const lines: string[] = [];
    if (f.rereads) lines.push("You went back to " + plural(f.rereads, "old favourite"));
    if (f.dnf) lines.push("You set " + num(f.dnf) + " aside. Life's too short for books you don't love.");
    add("friends", "sand", { kicker: "Old friends & fresh starts", lines });
  }

  add("persona", "night", { kicker: "Your reader type", icon: f.persona.icon, label: f.persona.title, lines: [f.persona.blurb] });

  const listened = f.minutesListened >= 60
    ? { num: num(f.minutesListened / 60), label: "hours listened" }
    : { num: num(f.minutesListened), label: "minutes listened" };
  const tiles = [
    { num: num(f.booksFinished), label: f.booksFinished === 1 ? "book" : "books" },
    f.pagesRead ? { num: num(f.pagesRead), label: "pages" } : listened,
    { num: num(f.daysReading), label: "reading days" },
    { num: num(f.longestStreak), label: "day streak" },
  ];
  if (f.topGenres.length) tiles.push({ num: f.topGenres[0].name, label: "top genre" });
  if (f.favourite) tiles.push({ num: f.favourite.title, label: "favourite" });
  else if (f.topAuthor) tiles.push({ num: f.topAuthor.name, label: "top author" });
  add("outro", "leather", { kicker: name + "'s " + yr + (f.partial ? " so far" : ""), label: f.persona.title, tiles });
  // The last stop: the story as a set of Instagram-story images (built by the
  // overlay once the summary is on screen, so they're ready by the time you arrive).
  add("stories", "plum", { kicker: "Made for your stories", lines: ["Tap one to share it, or share the whole set."] });
  return S;
}

// ---------------------------------------------------------------------------
// Drawing a slide: DOM
// ---------------------------------------------------------------------------

function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
function hue(s: string) { return hash32(s) % 360; }
function coverEl(b: WrappedBook, cls: string) {
  const fallback = `<div class="wr-cover wr-cover-blank ${cls}" style="--h:${hue(b.title)}"><span>${esc(b.title)}</span></div>`;
  if (!b.coverUrl) return fallback;
  // No inline onerror: the page's CSP blocks inline handlers. A captured error
  // listener on the overlay swaps in the fallback instead.
  return `<img class="wr-cover ${cls}" src="${esc(b.coverUrl)}" alt="Cover of ${esc(b.title)}" data-fallback="${esc(fallback)}" />`;
}

function slideHTML(s: Slide): string {
  const c = s.card;
  let i = 0;
  const at = () => `style="--i:${i++}"`;
  const parts: string[] = [`<p class="wr-kicker" ${at()}>${esc(c.kicker)}</p>`];
  if (c.books && c.books.length) parts.push(`<div class="wr-covers" ${at()}>${c.books.map((b) => coverEl(b, c.books!.length === 1 ? "solo" : "")).join("")}</div>`);
  if (c.icon) parts.push(`<div class="wr-bigicon" ${at()}>${ico(c.icon)}</div>`);
  if (c.big !== undefined) {
    const inner = c.bigCount !== undefined ? `<span data-count="${c.bigCount}">${esc(c.big)}</span>` : esc(c.big);
    parts.push(`<div class="wr-big${c.bigWord ? " word" : ""}${c.big.length > 14 ? " long" : ""}" ${at()}>${inner}</div>`);
  }
  if (c.label) parts.push(`<p class="wr-label" ${at()}>${esc(c.label)}</p>`);
  if (c.list) {
    parts.push(`<ol class="wr-list">${c.list.map((r) => `<li ${at()}><span class="wr-lead">${r.icon ? ico(r.icon) : esc(r.lead)}</span><span class="wr-item"><strong>${esc(r.text)}</strong>${r.sub ? `<small>${esc(r.sub)}</small>` : ""}</span></li>`).join("")}</ol>`);
  }
  if (c.quote) parts.push(`<blockquote class="wr-quote" ${at()}><p>${esc(c.quote.text)}</p><cite>${esc(c.quote.cite)}</cite></blockquote>`);
  if (c.tiles) parts.push(`<div class="wr-tiles" ${at()}>${c.tiles.map((t) => `<div class="wr-tile"><b${t.num.length > 9 ? ' class="sm"' : ""}>${esc(t.num)}</b><span>${esc(t.label)}</span></div>`).join("")}</div>`);
  if (c.lines && c.lines.length) parts.push(`<div class="wr-lines">${c.lines.map((l) => `<p ${at()}>${esc(l)}</p>`).join("")}</div>`);
  return parts.join("");
}

// ---------------------------------------------------------------------------
// Drawing a slide: 1080×1920 image (story-sized, for sharing)
// ---------------------------------------------------------------------------

const W = 1080, H = 1920, PAD = 96;
const SERIF = `"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`;
const SANS = `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;

/* Covers for the share image, fetched when a slide is SHOWN rather than when
 * Share is tapped. navigator.share only works within the tap's short user
 * activation window, and a cover fetched over a slow connection inside share()
 * could outlast it: Safari then rejects the share and the image downloads
 * instead. A failed or timed-out fetch isn't kept, so a later share retries. */
const coverCache = new Map<string, Promise<HTMLImageElement | null>>();
function loadCover(url: string): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  let p = coverCache.get(url);
  if (!p) {
    p = new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      // Anonymous CORS: a cover served without the header fails to load rather
      // than tainting the canvas, and falls back to a coloured block.
      img.crossOrigin = "anonymous";
      const timer = setTimeout(() => resolve(null), 4000);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); resolve(null); };
      img.src = url;
    });
    coverCache.set(url, p);
    p.then((img) => { if (!img) coverCache.delete(url); });
  }
  return p;
}
function warmCovers(s: Slide | undefined) { (s?.card.books || []).forEach((b) => { loadCover(b.coverUrl); }); }
function lines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = String(text).split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxW && line) { out.push(line); line = w; } else line = test;
  }
  if (line) out.push(line);
  if (out.length > maxLines) {
    const kept = out.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && ctx.measureText(last + "…").width > maxW) last = last.slice(0, -1);
    kept[maxLines - 1] = last.replace(/\s+$/, "") + "…";
    return kept;
  }
  return out;
}
function fit(ctx: CanvasRenderingContext2D, text: string, font: (px: number) => string, max: number, min: number, maxW: number) {
  let px = max;
  ctx.font = font(px);
  while (px > min && ctx.measureText(text).width > maxW) { px -= 4; ctx.font = font(px); }
  return px;
}
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2); // a radius bigger than the box draws a squiggle, not a corner
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function drawCover(ctx: CanvasRenderingContext2D, b: WrappedBook, img: HTMLImageElement | null, x: number, y: number, w: number, h: number) {
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,.35)"; ctx.shadowBlur = 40; ctx.shadowOffsetY = 18;
  roundRect(ctx, x, y, w, h, 14);
  ctx.fillStyle = `hsl(${hue(b.title)} 38% 42%)`;
  ctx.fill();
  ctx.restore();
  ctx.save();
  roundRect(ctx, x, y, w, h, 14);
  ctx.clip();
  if (img) {
    const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  } else {
    ctx.fillStyle = "#fff"; ctx.textAlign = "center";
    ctx.font = `600 ${Math.round(w / 8)}px ${SERIF}`;
    const ls = lines(ctx, b.title, w - 40, 5);
    ls.forEach((l, i) => ctx.fillText(l, x + w / 2, y + h / 2 - ((ls.length - 1) * w) / 16 + (i * w) / 8));
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Backgrounds: one painter for the screen and the shared image
// ---------------------------------------------------------------------------
// The slide's canvas and the 1080×1920 image are painted by the same function
// from the same seed, so what you share looks like what you saw. Everything is
// sized from w/h, never in pixels, which is what lets one painter serve both.

function rgba(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
/** Small seeded PRNG (mulberry32): the same slide always gets the same shapes. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let noise: HTMLCanvasElement | null = null;
/** A 128px tile of film grain, made once and repeated: it's what stops the
 *  colour fields looking flat and digital. */
function grainTile() {
  if (noise) return noise;
  noise = document.createElement("canvas");
  noise.width = noise.height = 128;
  const nctx = noise.getContext("2d")!;
  const img = nctx.createImageData(128, 128);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() < 0.5 ? 0 : 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = Math.random() * 46;
  }
  nctx.putImageData(img, 0, 0);
  return noise;
}

type Painter = (ctx: CanvasRenderingContext2D, w: number, h: number, t: Theme, rnd: () => number) => void;
const MOTIFS: Record<Motif, Painter> = {
  /** Big soft glowing colour fields, like stage lights. */
  orbs(ctx, w, h, t, rnd) {
    ctx.save();
    ctx.globalCompositeOperation = t.light ? "source-over" : "screen";
    const big = Math.max(w, h);
    for (let i = 0; i < 4; i++) {
      const x = rnd() * w, y = rnd() * h, r = big * (0.28 + rnd() * 0.3), c = t.pop[i % 3];
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(c, t.light ? 0.55 : 0.62));
      g.addColorStop(1, rgba(c, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  },
  /** A sunburst behind the big reveal. */
  rays(ctx, w, h, t, rnd) {
    ctx.save();
    ctx.globalCompositeOperation = t.light ? "source-over" : "screen";
    const cx = w / 2, cy = h * 0.42, R = Math.hypot(w, h), n = 18, off = rnd() * Math.PI;
    for (let i = 0; i < n; i += 2) {
      const c = t.pop[(i / 2) % 3];
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R, off + (i / n) * Math.PI * 2, off + ((i + 1) / n) * Math.PI * 2);
      ctx.closePath();
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.62);
      g.addColorStop(0, rgba(c, 0.34));
      g.addColorStop(1, rgba(c, 0));
      ctx.fillStyle = g;
      ctx.fill();
    }
    ctx.restore();
  },
  /** Bold diagonal bands. */
  stripes(ctx, w, h, t, rnd) {
    ctx.save();
    const L = Math.hypot(w, h);
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-0.38 + rnd() * 0.2);
    let y = -L / 2, i = 0;
    while (y < L / 2) {
      const band = L * (0.035 + rnd() * 0.07);
      ctx.fillStyle = rgba(t.pop[i % 3], 0.32);
      ctx.fillRect(-L / 2, y, L, band);
      y += band + L * (0.05 + rnd() * 0.08);
      i++;
    }
    ctx.restore();
  },
  /** A halftone field that swells towards one corner. */
  dots(ctx, w, h, t, rnd) {
    ctx.save();
    const step = Math.min(w, h) / 11, fx = rnd() * w, fy = rnd() * h, R = Math.hypot(w, h) * 0.6;
    ctx.fillStyle = rgba(t.pop[0], t.light ? 0.45 : 0.5);
    for (let y = step / 2; y < h; y += step) {
      for (let x = step / 2; x < w; x += step) {
        const r = step * 0.38 * Math.max(0, 1 - Math.hypot(x - fx, y - fy) / R);
        if (r > 0.6) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
      }
    }
    ctx.restore();
  },
  /** Two clusters of thick concentric rings, top and bottom. */
  rings(ctx, w, h, t, rnd) {
    ctx.save();
    const u = Math.min(w, h);
    ctx.lineWidth = u * 0.022;
    for (let c = 0; c < 2; c++) {
      const cx = rnd() * w, cy = c ? h * (0.72 + rnd() * 0.28) : h * rnd() * 0.28;
      for (let k = 1; k <= 6; k++) {
        ctx.beginPath();
        ctx.arc(cx, cy, u * 0.12 * k, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(t.pop[(k + c) % 3], t.light ? 0.4 : 0.35);
        ctx.stroke();
      }
    }
    ctx.restore();
  },
  /** A shelf of brightly coloured spines along the bottom. */
  spines(ctx, w, h, t, rnd) {
    ctx.save();
    const shelf = h * 0.9;
    let x = -w * 0.02;
    while (x < w) {
      const sw = w * (0.05 + rnd() * 0.05), sh = h * (0.09 + rnd() * 0.11);
      const lean = rnd() < 0.15 ? (rnd() < 0.5 ? -1 : 1) * 0.12 : 0;
      ctx.save();
      ctx.translate(x + sw / 2, shelf);
      ctx.rotate(lean);
      ctx.fillStyle = rgba(t.pop[Math.floor(rnd() * 3)], t.light ? 0.7 : 0.85);
      roundRect(ctx, -sw / 2, -sh, sw, sh, sw * 0.12);
      ctx.fill();
      ctx.fillStyle = rgba(t.ink, 0.25);
      ctx.fillRect(-sw / 2, -sh * 0.78, sw, sh * 0.05);
      ctx.fillRect(-sw / 2, -sh * 0.3, sw, sh * 0.03);
      ctx.restore();
      x += sw + w * 0.006 + (lean ? sw * 0.3 : 0);
    }
    ctx.fillStyle = rgba(t.ink, 0.35);
    ctx.fillRect(0, shelf, w, h * 0.012);
    ctx.restore();
  },
};

export function paintBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, s: Slide, seed: number) {
  const t = s.theme, rnd = seeded(seed);
  ctx.save();
  const base = ctx.createLinearGradient(0, 0, w * 0.35, h);
  base.addColorStop(0, t.a);
  base.addColorStop(1, t.b);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  for (const m of s.motifs) MOTIFS[m](ctx, w, h, t, rnd);
  if (s.ghost) {
    // A huge outlined word, tilted and cropped by the edges.
    ctx.save();
    ctx.translate(w / 2, h * 0.3);
    ctx.rotate(-0.14);
    let px = w * 0.6;
    ctx.font = `800 ${px}px ${SERIF}`;
    const mw = ctx.measureText(s.ghost).width;
    if (mw > w * 1.25) { px *= (w * 1.25) / mw; ctx.font = `800 ${px}px ${SERIF}`; }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = Math.max(2, w * 0.004);
    ctx.strokeStyle = rgba(t.ink, 0.2);
    ctx.strokeText(s.ghost, 0, 0);
    ctx.restore();
  }
  ctx.globalAlpha = t.light ? 0.5 : 0.9;
  ctx.fillStyle = ctx.createPattern(grainTile(), "repeat")!;
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 1;
  if (!t.light) {
    // Darker edges keep white text readable over the brightest shapes.
    const v = ctx.createRadialGradient(w / 2, h * 0.45, Math.min(w, h) * 0.3, w / 2, h * 0.45, Math.max(w, h) * 0.75);
    v.addColorStop(0, "rgba(0,0,0,0)");
    v.addColorStop(1, "rgba(0,0,0,.45)");
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}
/** The seed both the screen and the image paint from. */
export function backdropSeed(s: Slide, brand: string) { return hash32(s.kind + "|" + brand); }

interface Block { h: number; draw: (y: number) => void }

export async function drawCard(s: Slide, footer: string, brand: string): Promise<HTMLCanvasElement> {
  const c = s.card, t = s.theme;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d")!;
  const covers = await Promise.all((c.books || []).map((b) => loadCover(b.coverUrl)));

  paintBackdrop(ctx, W, H, s, backdropSeed(s, brand));
  if (!t.light) { ctx.shadowColor = "rgba(0,0,0,.35)"; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4; }

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "center";
  ctx.fillStyle = t.ink; ctx.globalAlpha = 0.8;
  ctx.font = `700 34px ${SANS}`;
  ctx.fillText(Array.from(brand.toUpperCase()).join(String.fromCharCode(8202)), W / 2, 150);
  ctx.globalAlpha = 1;

  const maxW = W - PAD * 2;
  const blocks: Block[] = [];
  ctx.font = `600 50px ${SANS}`;
  const kick = lines(ctx, c.kicker, maxW, 2);
  blocks.push({ h: kick.length * 64 + 30, draw: (y) => { ctx.fillStyle = t.accent; ctx.font = `600 50px ${SANS}`; kick.forEach((l, i) => ctx.fillText(l, W / 2, y + 50 + i * 64)); } });

  if (c.books && c.books.length) {
    const n = c.books.length, cw = n === 1 ? 460 : 190, ch = n === 1 ? 690 : 285, gap = 30;
    const total = n * cw + (n - 1) * gap;
    blocks.push({ h: ch + 70, draw: (y) => c.books!.forEach((b, i) => drawCover(ctx, b, covers[i], (W - total) / 2 + i * (cw + gap), y + 20, cw, ch)) });
  }
  if (c.icon) blocks.push({ h: 270, draw: (y) => drawIcon(ctx, c.icon!, W / 2, y + 130, 210, t.ink) });
  if (c.big !== undefined) {
    const big = c.big;
    const font = (px: number) => `700 ${px}px ${SERIF}`;
    const px = fit(ctx, big, font, c.bigWord ? 200 : 320, 70, maxW);
    blocks.push({ h: px * 1.1, draw: (y) => { ctx.fillStyle = t.ink; ctx.font = font(px); ctx.fillText(big, W / 2, y + px * 0.88); } });
  }
  if (c.label) {
    ctx.font = `600 64px ${SERIF}`;
    const ls = lines(ctx, c.label, maxW, 3);
    blocks.push({ h: ls.length * 78 + 20, draw: (y) => { ctx.fillStyle = t.ink; ctx.font = `600 64px ${SERIF}`; ls.forEach((l, i) => ctx.fillText(l, W / 2, y + 60 + i * 78)); } });
  }
  if (c.list) {
    const rows = c.list, rowH = 128;
    blocks.push({ h: rows.length * rowH + 20, draw: (y) => {
      rows.forEach((r, i) => {
        const ry = y + i * rowH;
        ctx.textAlign = "left";
        ctx.fillStyle = t.accent; ctx.font = `700 60px ${SERIF}`;
        if (r.icon) drawIcon(ctx, r.icon, PAD + 36, ry + 52, 72, t.accent); else ctx.fillText(r.lead, PAD, ry + 70);
        ctx.fillStyle = t.ink; ctx.font = `600 52px ${SERIF}`;
        ctx.fillText(lines(ctx, r.text, maxW - 130, 1)[0] || "", PAD + 130, ry + 62);
        if (r.sub) { ctx.globalAlpha = 0.8; ctx.font = `400 34px ${SANS}`; ctx.fillText(lines(ctx, r.sub, maxW - 130, 1)[0] || "", PAD + 130, ry + 108); ctx.globalAlpha = 1; }
        ctx.textAlign = "center";
      });
    } });
  }
  if (c.quote) {
    const q = c.quote;
    ctx.font = `italic 400 62px ${SERIF}`;
    const ls = lines(ctx, "“" + q.text + "”", maxW, 9);
    blocks.push({ h: ls.length * 84 + 120, draw: (y) => {
      ctx.fillStyle = t.ink; ctx.font = `italic 400 62px ${SERIF}`;
      ls.forEach((l, i) => ctx.fillText(l, W / 2, y + 70 + i * 84));
      ctx.fillStyle = t.accent; ctx.font = `600 38px ${SANS}`;
      ctx.fillText(lines(ctx, q.cite, maxW, 1)[0], W / 2, y + 70 + ls.length * 84 + 40);
    } });
  }
  if (c.tiles) {
    const tiles = c.tiles, cols = 2, tw = (maxW - 30) / cols, th = 220, rows = Math.ceil(tiles.length / cols);
    blocks.push({ h: rows * (th + 30) + 10, draw: (y) => {
      tiles.forEach((tile, i) => {
        const x = PAD + (i % cols) * (tw + 30), ty = y + Math.floor(i / cols) * (th + 30);
        ctx.fillStyle = t.ink; ctx.globalAlpha = 0.12; roundRect(ctx, x, ty, tw, th, 28); ctx.fill(); ctx.globalAlpha = 1;
        const px = fit(ctx, tile.num, (p) => `700 ${p}px ${SERIF}`, 92, 34, tw - 40);
        ctx.fillStyle = t.ink; ctx.font = `700 ${px}px ${SERIF}`;
        ctx.fillText(tile.num, x + tw / 2, ty + 110);
        ctx.globalAlpha = 0.8; ctx.font = `600 30px ${SANS}`;
        ctx.fillText(tile.label.toUpperCase(), x + tw / 2, ty + 170);
        ctx.globalAlpha = 1;
      });
    } });
  }
  if (c.lines && c.lines.length) {
    ctx.font = `400 42px ${SANS}`;
    const ls = c.lines.flatMap((l) => lines(ctx, l, maxW, 2)).slice(0, 7);
    blocks.push({ h: ls.length * 62 + 30, draw: (y) => { ctx.fillStyle = t.ink; ctx.globalAlpha = 0.92; ctx.font = `400 42px ${SANS}`; ls.forEach((l, i) => ctx.fillText(l, W / 2, y + 56 + i * 62)); ctx.globalAlpha = 1; } });
  }

  // Centre the whole stack between the brand line and the footer.
  const top = 230, bottom = H - 210;
  const total = blocks.reduce((s2, b) => s2 + b.h, 0);
  let y = Math.max(top, top + (bottom - top - total) / 2);
  for (const b of blocks) { b.draw(y); y += b.h; }

  ctx.fillStyle = t.ink; ctx.globalAlpha = 0.75; ctx.font = `600 32px ${SANS}`;
  ctx.fillText(footer, W / 2, H - 110);
  ctx.globalAlpha = 1;
  return cv;
}

// ---------------------------------------------------------------------------
// The story overlay
// ---------------------------------------------------------------------------

export interface WrappedHost {
  /** First name, for "Enkela's 2026". */
  name: string;
  appTitle: string;
  /** Every year with something in it, newest first. */
  years: number[];
  /** The year a "Set a goal" button may offer, or null for none. The host
   *  passes the new year only in January: the app keeps ONE goal, so offering
   *  next year's in December would replace the current goal while there are
   *  still weeks of it left. Shown only on the year just before it. */
  goalYear: number | null;
  toast: (icon: IconName, title: string, sub?: string) => void;
  download: (name: string, blob: Blob) => void;
  exportMarkdown: (year: number) => void;
  openYear: (year: number) => void;
  setGoal: () => void;
  onClose: () => void;
}

const SLIDE_MS = 6500;
let teardown: (() => void) | null = null;

export function closeWrapped() { if (teardown) teardown(); }

export function showWrapped(root: HTMLElement, facts: WrappedFacts, host: WrappedHost) {
  closeWrapped();
  const slides = buildSlides(facts, host.name);
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const brand = facts.year + " Wrapped";
  let index = 0, paused = false, sharing = false, downAt = 0, downX = 0, downY = 0, suppressUntil = 0, holdTimer = 0;
  const opener = document.activeElement as HTMLElement | null;

  root.innerHTML = `
    <div class="wr-stage" tabindex="-1">
      <canvas class="wr-bg" aria-hidden="true"></canvas>
      <div class="wr-progress">${slides.map(() => `<span class="wr-seg"><i></i></span>`).join("")}</div>
      <div class="wr-top">
        <span class="wr-brand">${esc(brand)}</span>
        <button class="wr-icon" data-wr="share" aria-label="Share this slide" title="Share this slide">${ico("share")}</button>
        <button class="wr-icon" data-wr="close" aria-label="Close Wrapped" title="Close">${ico("x")}</button>
      </div>
      <button class="wr-zone wr-prev" data-wr="prev" aria-label="Previous slide"></button>
      <button class="wr-zone wr-next" data-wr="next" aria-label="Next slide"></button>
      <div class="wr-slide" aria-live="polite"></div>
    </div>`;
  const stage = root.querySelector<HTMLElement>(".wr-stage")!;
  const slideEl = root.querySelector<HTMLElement>(".wr-slide")!;
  const segs = Array.from(root.querySelectorAll<HTMLElement>(".wr-seg"));
  const bg = root.querySelector<HTMLCanvasElement>(".wr-bg")!;
  const footer = host.appTitle;
  let resizeRaf = 0;

  // --- Story images ------------------------------------------------------
  // The last slide offers the year as a set of 1080×1920 images. They're drawn
  // once the summary slide is on screen, one by one, so they're ready (and the
  // share sheet can open straight from the tap) by the time you arrive.
  const STORY_ORDER = ["outro", "books", "favourite", "pages", "genres", "persona", "months", "days", "author", "top", "longest"];
  const STORY_NAMES: Record<string, string> = {
    outro: "summary", books: "books", favourite: "favourite book", pages: "pages", genres: "genres", persona: "reader type",
    months: "biggest month", days: "reading days", author: "author", top: "top books", longest: "longest book",
  };
  const storyKinds = STORY_ORDER.filter((k) => slides.some((x) => x.kind === k)).slice(0, 6);
  const stories: { kind: string; blob: Blob; url: string }[] = [];
  let storiesJob: Promise<void> | null = null, storiesBusy = false;
  const canShareFiles = (() => {
    try { return !!(navigator.canShare && navigator.canShare({ files: [new File([new Blob()], "t.jpg", { type: "image/jpeg" })] })); }
    catch { return false; }
  })();
  const cards = new Map<string, Promise<Blob | null>>();
  /** One JPEG per slide, made at most once. JPEG, not PNG: film grain makes
   *  a PNG of a 1080×1920 card several megabytes. */
  function cardBlob(sl: Slide): Promise<Blob | null> {
    let p = cards.get(sl.kind);
    if (!p) {
      p = drawCard(sl, footer, brand)
        .then((cv) => new Promise<Blob | null>((r) => { try { cv.toBlob(r, "image/jpeg", 0.92); } catch { r(null); } }))
        .catch(() => null);
      cards.set(sl.kind, p);
      p.then((b) => { if (!b) cards.delete(sl.kind); });
    }
    return p;
  }
  function makeStories() {
    if (!storiesJob) {
      storiesBusy = true;
      storiesJob = (async () => {
        for (const k of storyKinds) {
          const blob = await cardBlob(slides.find((x) => x.kind === k)!);
          if (teardown !== close) return; // closed while drawing
          if (blob) { stories.push({ kind: k, blob, url: URL.createObjectURL(blob) }); paintStories(); }
        }
        storiesBusy = false;
        paintStories();
      })();
    }
    return storiesJob;
  }
  function paintStories() {
    const grid = slideEl.querySelector<HTMLElement>(".wr-stories");
    if (!grid) return;
    grid.innerHTML = storyKinds.map((k) => {
      const st = stories.find((x) => x.kind === k);
      return st
        ? `<button class="wr-story" data-story="${k}" aria-label="Share the ${esc(STORY_NAMES[k])} image"><img src="${st.url}" alt="" /></button>`
        : `<span class="wr-story wait" aria-hidden="true"></span>`;
    }).join("");
    const all = slideEl.querySelector<HTMLButtonElement>('[data-wr="share-all"]');
    if (all) {
      all.disabled = storiesBusy || !stories.length;
      if (storiesBusy) all.textContent = "Preparing your images…";
      else all.innerHTML = (canShareFiles ? ico("share") + " Share all " : ico("download") + " Download all ") + stories.length;
    }
  }
  async function shareFiles(items: { kind: string; blob: Blob }[]) {
    const fname = (k: string) => "wrapped-" + facts.year + "-" + k + ".jpg";
    const files = items.map((it) => new File([it.blob], fname(it.kind), { type: "image/jpeg" }));
    if (navigator.canShare && navigator.canShare({ files })) {
      try { await navigator.share({ files, title: host.name + "'s " + facts.year + " in books" }); return; }
      catch (e: any) { if (e && e.name === "AbortError") return; /* fall through to downloads */ }
    }
    items.forEach((it) => host.download(fname(it.kind), it.blob));
    host.toast("photo", items.length > 1 ? items.length + " images saved" : "Image saved", "Story-sized (1080×1920), ready for Instagram.");
  }
  /** Paint the slide's background onto the stage, at up to 2× for sharpness. */
  function paintStage(sl: Slide) {
    const r = stage.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (bg.width !== w || bg.height !== h) { bg.width = w; bg.height = h; }
    paintBackdrop(bg.getContext("2d")!, w, h, sl, backdropSeed(sl, brand));
    bg.classList.remove("in");
    void bg.offsetWidth;
    bg.classList.add("in");
  }
  function onResize() { cancelAnimationFrame(resizeRaf); resizeRaf = requestAnimationFrame(() => paintStage(slides[index])); }
  root.hidden = false;
  document.body.classList.add("wrapped-open");
  root.classList.toggle("reduced", reduced);

  function countUp() {
    slideEl.querySelectorAll<HTMLElement>("[data-count]").forEach((el) => {
      const target = Number(el.dataset.count) || 0;
      if (reduced || target < 2) { el.textContent = num(target); return; }
      const t0 = performance.now(), dur = 1100;
      const step = (t: number) => {
        if (!el.isConnected) return;
        const p = Math.min(1, (t - t0) / dur), eased = 1 - Math.pow(1 - p, 3);
        el.textContent = num(target * eased);
        if (p < 1) requestAnimationFrame(step);
      };
      el.textContent = "0";
      requestAnimationFrame(step);
    });
  }
  function storiesExtras() {
    const others = host.years.filter((y) => y !== facts.year).slice(0, 6);
    return `<div class="wr-stories"></div>
      <div class="wr-actions">
        <button class="wr-btn primary" data-wr="share-all" disabled>Preparing your images…</button>
        <button class="wr-btn" data-wr="restart">${ico("rotate")} Watch again</button>
        <button class="wr-btn" data-wr="markdown">${ico("download")} ${facts.year} journal (.md)</button>
        ${host.goalYear !== null && facts.year === host.goalYear - 1 ? `<button class="wr-btn" data-wr="goal">${ico("target")} Set a ${host.goalYear} goal</button>` : ""}
      </div>
      ${others.length ? `<div class="wr-years"><span>Other years</span>${others.map((y) => `<button class="wr-chip" data-wr-year="${y}">${y}</button>`).join("")}</div>` : ""}`;
  }
  function show(i: number) {
    index = Math.max(0, Math.min(slides.length - 1, i));
    const s = slides[index];
    stage.style.setProperty("--wr-a", s.theme.a);
    stage.style.setProperty("--wr-b", s.theme.b);
    stage.style.setProperty("--wr-ink", s.theme.ink);
    stage.style.setProperty("--wr-accent", s.theme.accent);
    stage.dataset.kind = s.kind;
    stage.dataset.light = s.theme.light ? "1" : "";
    paintStage(s);
    slideEl.innerHTML = slideHTML(s) + (s.kind === "stories" ? storiesExtras() : "");
    if (s.kind === "outro" || s.kind === "stories") makeStories();
    if (s.kind === "stories") paintStories();
    segs.forEach((seg, k) => {
      seg.classList.toggle("done", k < index);
      seg.classList.toggle("active", k === index);
      // Restart the fill animation on the segment that's now current.
      const bar = seg.firstElementChild as HTMLElement;
      bar.style.animation = "none";
      void bar.offsetWidth;
      bar.style.animation = "";
    });
    stage.style.setProperty("--wr-ms", SLIDE_MS + "ms");
    setPaused(false);
    countUp();
    warmCovers(s);
    warmCovers(slides[index + 1]);
  }
  function setPaused(p: boolean) { paused = p; stage.classList.toggle("paused", p); }
  const next = () => { if (index < slides.length - 1) show(index + 1); };
  const prev = () => show(index - 1);

  async function share() {
    const s = slides[index];
    if (s.kind === "stories") { shareAll(); return; }
    sharing = true;
    try {
      setPaused(true);
      const blob = await cardBlob(s);
      if (!blob) { host.toast("alert-triangle", "Couldn't create the image"); return; }
      await shareFiles([{ kind: s.kind, blob }]);
    } finally {
      sharing = false;
      if (slides[index] === s && index < slides.length - 1) setPaused(false);
    }
  }
  async function shareAll() {
    if (storiesBusy || !stories.length) return; // the button stays disabled until the set is ready
    sharing = true;
    try { await shareFiles(stories); } finally { sharing = false; }
  }
  async function shareStory(kind: string) {
    const st = stories.find((x) => x.kind === kind);
    if (!st) return;
    sharing = true;
    try { await shareFiles([st]); } finally { sharing = false; }
  }

  function onClick(e: MouseEvent) {
    if (Date.now() < suppressUntil) { suppressUntil = 0; e.preventDefault(); return; }
    const t = e.target as HTMLElement;
    const yearBtn = t.closest<HTMLElement>("[data-wr-year]");
    if (yearBtn) { host.openYear(Number(yearBtn.dataset.wrYear)); return; }
    const storyBtn = t.closest<HTMLElement>("[data-story]");
    if (storyBtn) { shareStory(storyBtn.dataset.story!); return; }
    const act = t.closest<HTMLElement>("[data-wr]")?.dataset.wr;
    if (act === "next") next();
    else if (act === "prev") prev();
    else if (act === "close") close();
    else if (act === "share") share();
    else if (act === "share-all") shareAll();
    else if (act === "restart") show(0);
    else if (act === "markdown") host.exportMarkdown(facts.year);
    else if (act === "goal") { close(); host.setGoal(); }
  }
  // Hold anywhere to pause; swipe sideways to move, down to close.
  function onDown(e: PointerEvent) {
    if ((e.target as HTMLElement).closest(".wr-btn, .wr-chip, .wr-icon, .wr-story")) return;
    downAt = Date.now(); downX = e.clientX; downY = e.clientY;
    holdTimer = window.setTimeout(() => setPaused(true), 220);
  }
  function onUp(e: PointerEvent) {
    if (!downAt) return;
    clearTimeout(holdTimer);
    const held = Date.now() - downAt, dx = e.clientX - downX, dy = e.clientY - downY;
    downAt = 0;
    // A mouse sends a click straight after a drag or a hold; a touch screen
    // usually sends none at all. So the click is ignored for a short window
    // rather than until it arrives, which on a phone meant swallowing the
    // next real tap.
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { suppressUntil = Date.now() + 400; dx < 0 ? next() : prev(); return; }
    if (dy > 90 && dy > Math.abs(dx)) { suppressUntil = Date.now() + 400; close(); return; }
    if (held > 220) { suppressUntil = Date.now() + 400; setPaused(false); }
  }
  // A vertical pan on the scrollable last slide cancels the pointer instead of
  // lifting it, so there's no pointerup: undo the hold here or it stays paused.
  function onCancel() { clearTimeout(holdTimer); if (downAt) { downAt = 0; setPaused(false); } }
  function onKey(e: KeyboardEvent) {
    // Capture phase on window, so the app's own Escape handling (close modals,
    // leave the book page) never sees a key meant for this overlay.
    if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); }
    else if (e.key === "ArrowRight" || (e.key === " " && !(e.target as HTMLElement).closest("button"))) { e.stopPropagation(); e.preventDefault(); next(); }
    else if (e.key === "ArrowLeft") { e.stopPropagation(); e.preventDefault(); prev(); }
  }
  function onAnimEnd(e: AnimationEvent) {
    if (e.animationName !== "wr-fill") return;
    if ((e.target as HTMLElement).parentElement === segs[index] && index < slides.length - 1) next();
  }
  // Pause while the app is in the background, and pick up again on return —
  // unless a finger is still down or the share sheet is what took focus.
  function onVisibility() {
    if (document.hidden) setPaused(true);
    else if (!downAt && !sharing) setPaused(false);
  }
  function onImgError(e: Event) {
    const img = e.target as HTMLElement;
    if (img instanceof HTMLImageElement && img.dataset.fallback) img.outerHTML = img.dataset.fallback;
  }

  function close() {
    if (teardown !== close) return;
    teardown = null;
    root.removeEventListener("click", onClick);
    root.removeEventListener("pointerdown", onDown);
    root.removeEventListener("pointerup", onUp);
    root.removeEventListener("pointercancel", onCancel);
    root.removeEventListener("animationend", onAnimEnd);
    root.removeEventListener("error", onImgError, true);
    window.removeEventListener("keydown", onKey, true);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("resize", onResize);
    cancelAnimationFrame(resizeRaf);
    clearTimeout(holdTimer);
    stories.forEach((st) => URL.revokeObjectURL(st.url));
    root.hidden = true;
    root.innerHTML = "";
    document.body.classList.remove("wrapped-open");
    if (opener && opener.isConnected) { try { opener.focus(); } catch { /* ignore */ } }
    host.onClose();
  }
  teardown = close;

  root.addEventListener("click", onClick);
  root.addEventListener("pointerdown", onDown);
  root.addEventListener("pointerup", onUp);
  root.addEventListener("pointercancel", onCancel);
  root.addEventListener("animationend", onAnimEnd);
  root.addEventListener("error", onImgError, true);
  window.addEventListener("keydown", onKey, true);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("resize", onResize);
  show(0);
  stage.focus();
}
