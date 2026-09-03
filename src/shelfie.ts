/* Photograph a shelf, get your library.
 *
 * The reason people abandon reading trackers is that nobody types in two
 * hundred books. Goodreads has no answer to this, and the cataloguing apps do
 * one barcode at a time — which a spine doesn't have.
 *
 * **The review list is the feature.** OCR on a worn spine is wrong often enough
 * that adding what it guessed would quietly corrupt a library that took years
 * to build, so nothing is added until it's confirmed, every row shows the crop
 * it came from and the text read off it, and books already on the shelf are
 * flagged before the import rather than after.
 *
 * Ported from `ShelfieDetection`, `SpineTextParser`, `ShelfieCandidate` and
 * `ShelfieMatching` in BookshelfCore. One part is deliberately *not* a port:
 * finding the spines. iOS uses `VNDetectRectanglesRequest`, which has no browser
 * equivalent, so `findSpines` below reads the vertical seams between books off a
 * column profile instead. Everything downstream of it — the plausibility
 * thresholds, the overlap rule, reading order, the text rules, the matching —
 * is the core's, transcribed.
 */

import type { Quad, Pt } from "./spines.js";
import { quadFromRect, quadBounds } from "./spines.js";

export type { Quad } from "./spines.js";

// ---------------------------------------------------------------------------
// A spine's shape
// ---------------------------------------------------------------------------

function dist(a: Pt, b: Pt) { return Math.hypot(a.x - b.x, a.y - b.y); }
/** Average of the two vertical edges — the spine's height, ignoring tilt. */
export function longSide(q: Quad) { return (dist(q.tl, q.bl) + dist(q.tr, q.br)) / 2; }
/** Average of the two horizontal edges — the spine's width. */
export function shortSide(q: Quad) { return (dist(q.tl, q.tr) + dist(q.bl, q.br)) / 2; }
/** Width over height. A spine is a small number; a paperback face is near 0.7. */
export function aspectOf(q: Quad) { const l = longSide(q); return l > 0 ? shortSide(q) / l : Infinity; }
/** Degrees off vertical, signed. A book standing straight is near zero. */
export function tiltOf(q: Quad) {
  const dx = ((q.bl.x + q.br.x) - (q.tl.x + q.tr.x)) / 2;
  const dy = ((q.bl.y + q.br.y) - (q.tl.y + q.tr.y)) / 2;
  return Math.atan2(dx, dy) * 180 / Math.PI;
}

// Deliberately looser than the single-book detector, which is tuned for one
// spine held up to the lens. A shelf photographed from a metre away puts thirty
// spines in frame, each a fraction of the height a single held book fills — the
// single-book thresholds reject essentially all of them.
export const MIN_LONG_SIDE = 0.12;
export const MAX_ASPECT = 0.55;
export const MIN_ASPECT = 0.015;
/** Books lean. A shelf that isn't full has spines at a real angle, and they are
 *  still books. */
export const MAX_TILT = 38;
/** Two detections of the same spine overlap almost entirely; two neighbouring
 *  books barely touch. Above this they're treated as one. */
export const MAX_OVERLAP = 0.45;

export function isPlausibleSpine(q: Quad) {
  const a = aspectOf(q);
  if (!Number.isFinite(a)) return false;
  return a <= MAX_ASPECT && a >= MIN_ASPECT && longSide(q) >= MIN_LONG_SIDE && Math.abs(tiltOf(q)) <= MAX_TILT;
}

/** Intersection over the *smaller* box, not over the union.
 *
 *  A half-detection sitting entirely inside a full one scores ~1 here and only
 *  ~0.5 by IoU — and it's exactly the case that has to be caught, or every book
 *  on the shelf is offered twice. */
export function spineOverlap(a: Quad, b: Quad) {
  const ra = quadBounds(a), rb = quadBounds(b);
  const w = Math.min(ra.x + ra.w, rb.x + rb.w) - Math.max(ra.x, rb.x);
  const h = Math.min(ra.y + ra.h, rb.y + rb.h) - Math.max(ra.y, rb.y);
  if (!(w > 0) || !(h > 0)) return 0;
  const smaller = Math.min(ra.w * ra.h, rb.w * rb.h);
  return smaller > 0 ? (w * h) / smaller : 0;
}

/** Every spine in the frame, left to right.
 *
 *  Reading order matters more than it looks: the review list is compared against
 *  the actual shelf by eye, and a list in detector order — which is confidence
 *  order — makes that impossible. */
export function shelfieSpines(candidates: Quad[], limit = 60): Quad[] {
  // Tallest first, so when two detections of one book overlap, the survivor is
  // the one that found the whole spine rather than half of it.
  const ranked = candidates.filter(isPlausibleSpine).sort((a, b) => longSide(b) - longSide(a));
  const kept: Quad[] = [];
  for (const q of ranked) {
    if (kept.length >= limit) break;
    if (kept.some((k) => spineOverlap(k, q) > MAX_OVERLAP)) continue;
    kept.push(q);
  }
  return kept.sort((a, b) => (quadBounds(a).x + quadBounds(a).w / 2) - (quadBounds(b).x + quadBounds(b).w / 2));
}

// ---------------------------------------------------------------------------
// Reading a spine
// ---------------------------------------------------------------------------

/** Imprints that appear on spines and are never part of a title. Matched as
 *  whole lines only — "Penguin" alone is a publisher, but *The Penguin Book of
 *  English Verse* is a book. */
const PUBLISHERS = new Set([
  "penguin", "penguin books", "penguin classics", "puffin", "vintage", "vintage classics",
  "faber", "faber & faber", "faber and faber", "picador", "bloomsbury", "harper", "harpercollins",
  "harper perennial", "harper voyager", "fourth estate", "4th estate", "jonathan cape", "chatto & windus",
  "secker & warburg", "granta", "verso", "virago", "serpent's tail", "canongate", "profile",
  "oxford", "oxford university press", "oup", "cambridge university press", "everyman", "everyman's library",
  "norton", "w w norton", "knopf", "doubleday", "bantam", "corgi", "arrow", "pan", "pan books",
  "macmillan", "simon & schuster", "scribner", "little brown", "hodder", "hodder & stoughton",
  "headline", "orbit", "gollancz", "tor", "del rey", "voyager", "anchor", "riverhead", "picador usa",
  "vintage international", "modern library", "black swan", "sceptre", "abacus", "phoenix", "orion",
  "harvill secker", "fitzcarraldo", "pushkin press", "peirene", "and other stories", "dover",
]);
/** Blurb and award furniture. Substring-matched, since these arrive glued to
 *  whatever was next to them. */
const NOISE_PHRASES = [
  "a novel", "bestseller", "best seller", "bestselling", "winner of", "shortlisted",
  "longlisted", "as seen on", "now a major", "international", "million copies",
  "prize", "award", "book club", "unabridged", "illustrated edition", "new edition",
];
const TITLE_STOPWORDS = new Set(["the", "of", "and", "a", "an", "in", "on", "to", "for", "with", "at", "from"]);

export interface SpineText {
  /** Everything OCR read, in order. Kept so a person can see what the guess was
   *  made from. */
  lines: string[];
  /** The lines left after imprints, prices and blurb were dropped. */
  usefulLines: string[];
  title: string;
  /** Empty when nothing was clearly a name — see `spineAuthor`. */
  author: string;
}

/** Normalise one OCR line. ALL CAPS is left alone — a great many spines are set
 *  in caps, and title-casing them would guess wrong on names like McEwan. */
export function tidyLine(raw: string) {
  const trimmed = String(raw || "").trim();
  // OCR leaves stray marks at the ends of a narrow crop.
  return trimmed.replace(/^[|/\\_\-–—·•.,:;"'`~^*\s]+/, "").replace(/[|/\\_\-–—·•.,:;"'`~^*\s]+$/, "").trim();
}

export function isUsefulLine(line: string) {
  const lower = line.toLowerCase();
  // Two characters can't identify a book, and is what a colophon or a series
  // number reads as.
  if (line.length < 3) return false;
  if (PUBLISHERS.has(lower)) return false;
  if (NOISE_PHRASES.some((p) => lower.includes(p))) return false;
  // Needs real letters. Prices, ISBNs and "978" fragments read as lines.
  const letters = (line.match(/\p{L}/gu) || []).length;
  return letters >= 3 && letters / line.length > 0.5;
}

/** No lowercase letters at all — how a great many spines set the author. */
export function isAllCaps(line: string) {
  return /\p{Lu}/u.test(line) && !/\p{Ll}/u.test(line);
}

/** Two to four capitalised words, no connective tissue — how a name looks and
 *  how a title mostly doesn't. */
export function looksLikeName(line: string) {
  const words = line.split(" ").filter(Boolean);
  if (words.length < 2 || words.length > 4) return false;
  // A title's giveaway is the small words a name never has.
  if (words.some((w) => TITLE_STOPWORDS.has(w.toLowerCase()))) return false;
  return words.every((w) => w.length >= 2 && /\p{Lu}/u.test(w[0]));
}

/** Something only a title does. Guards the author pick, which would otherwise
 *  claim "Wolf Hall" or "Dark Matter". */
export function looksLikeTitle(line: string) {
  const lower = line.toLowerCase();
  if (lower.startsWith("the ") || lower.startsWith("a ") || lower.startsWith("an ")) return true;
  return line.includes(":") || line.includes("?") || line.includes("!");
}

/** Longer is more likely to be the title, but not without limit — a whole blurb
 *  read as one line shouldn't beat the actual title. */
export function titleScore(line: string) {
  const n = line.length;
  return n <= 45 ? n : Math.max(0, 90 - n);
}

/** The line that is the author's name, when one can be told apart.
 *
 *  Taken before the title so the title picker can't claim it: on a spine the
 *  author is very often the longest line, which is exactly the wrong tiebreak.
 *
 *  The hard case is a title shaped like a name — *Wolf Hall*, *Dark Matter*.
 *  Where two lines both read as names, the caps-set one is taken as the author,
 *  since a title-case line beside it is nearly always the title; and where that
 *  doesn't separate them, **no author is claimed at all**. An empty author
 *  costs a slightly worse row label; a confidently wrong one sends the
 *  catalogue looking for a book by nobody. */
export function spineAuthor(useful: string[]): string | null {
  if (useful.length <= 1) return null;
  const nameish = useful.filter((l) => looksLikeName(l) && !looksLikeTitle(l));
  if (nameish.length === 1) return nameish[0];
  if (nameish.length < 2) return null;
  const caps = nameish.filter(isAllCaps);
  const mixed = nameish.filter((l) => !isAllCaps(l));
  return caps.length === 1 && mixed.length > 0 ? caps[0] : null;
}

export function parseSpineText(rawLines: string[]): SpineText {
  const cleaned = rawLines.map(tidyLine).filter(Boolean);
  const useful = cleaned.filter(isUsefulLine);
  if (!useful.length) return { lines: cleaned, usefulLines: [], title: "", author: "" };

  const authorLine = spineAuthor(useful);
  const candidates = useful.filter((l) => l !== authorLine);
  // The longest remaining line. Not the first: spines are printed with the
  // author above the title as often as below, and there is no reliable order —
  // but a title is nearly always the longest thing on the spine.
  let title = "";
  for (const l of candidates) if (!title || titleScore(l) > titleScore(title)) title = l;

  return { lines: cleaned, usefulLines: useful, title, author: title ? (authorLine || "") : "" };
}

/** What to send to the catalogue.
 *
 *  When the title/author split is confident, both go. When it isn't, the useful
 *  lines go as they were read — Open Library's free-text search copes with
 *  either order, and a *wrong* split ("author: Wolf Hall") searches for
 *  something that doesn't exist. Getting the split exactly right matters for the
 *  label on a row, not for finding the book. */
export function spineQuery(t: SpineText) {
  if (t.author && t.title) return `${t.title} ${t.author}`;
  return t.usefulLines.slice(0, 3).join(" ");
}
/** Nothing usable was read — a blank spine, a shadow, or a crop that missed. */
export function spineTextIsEmpty(t: SpineText) { return t.usefulLines.length === 0; }

// ---------------------------------------------------------------------------
// Matching what was read against a catalogue and against your own shelf
// ---------------------------------------------------------------------------

/** Titles compared the way a person would: ignoring case, accents, articles and
 *  punctuation, so "The Hobbit" and "HOBBIT," are one book. */
export function titleKey(raw: string) {
  let s = String(raw || "")
    .replace(/\s*\[.*?\]\s*$/, "").replace(/\s*\(.*?\)\s*$/, "").trim()
    .normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const colon = s.indexOf(":");
  if (colon > -1) s = s.slice(0, colon);
  s = s.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const words = s.split(" ").filter(Boolean);
  if (words.length && ["the", "a", "an"].includes(words[0])) words.shift();
  return words.join(" ");
}

/** One book the shelfie thinks it found, with everything needed to judge it.
 *
 *  Carries its evidence deliberately: a row offering "Wolf Hall — Hilary Mantel"
 *  with no way to see what it read off the spine is a row you can only accept
 *  on faith, and faith is what makes a bulk import destroy a library. */
export interface ShelfieCandidate {
  id: string;
  /** Where on the photo it came from, for showing the crop. */
  quad: Quad;
  text: SpineText;
  /** What the catalogue matched, if anything did. */
  match: { title?: string; author_name?: string[]; cover_i?: number; isbn?: string[];
    number_of_pages_median?: number; first_publish_year?: number; subject?: string[] } | null;
  decision: "undecided" | "keep" | "skip";
  /** Set when this spine turned out to be a book already on the shelf. */
  duplicateOfId: string | null;
  /** A data URL of the crop, so the row can show what it read. */
  cropUrl: string;
}

/** What to show as the book's name — the catalogue's title once matched, and the
 *  raw OCR before that, so a row is never blank while it resolves. */
export function candidateTitle(c: ShelfieCandidate) {
  return (c.match && c.match.title) || (c.text.title || "Couldn't read this one");
}
export function candidateAuthor(c: ShelfieCandidate) {
  return (c.match && (c.match.author_name || [])[0]) || c.text.author;
}
/** Whether this is worth offering at all. */
export function candidateIsUsable(c: ShelfieCandidate) { return !spineTextIsEmpty(c.text); }

/** A book already on the shelf that this candidate is probably the same as.
 *
 *  Checked before the import, not after: a shelfie of a bookcase you've already
 *  catalogued should offer to skip the ones you have rather than silently double
 *  every title. */
export function existingBookMatching<B extends { id: string; title: string }>(
  candidate: ShelfieCandidate, books: B[]
): B | null {
  // The catalogue's title where there is one, and otherwise *any* line read off
  // the spine — before a match resolves, the title/author split is a guess, and
  // checking only the guessed title misses the duplicate whenever the guess
  // landed on the author.
  const attempts: string[] = [];
  if (candidate.match && candidate.match.title) attempts.push(candidate.match.title);
  attempts.push(...candidate.text.usefulLines);

  for (const attempt of attempts) {
    const key = titleKey(attempt);
    // Under four characters a key matches half the shelf by accident.
    if (key.length < 4) continue;
    const exact = books.find((b) => titleKey(b.title) === key);
    if (exact) return exact;
    // A spine reading "HOBBIT" against a shelf holding "The Hobbit": one is a
    // word inside the other, which a whole-key comparison misses.
    const partial = books.find((b) => {
      const mine = titleKey(b.title);
      return mine.length >= 4 && (mine === key || mine.startsWith(key + " ") || key.startsWith(mine + " "));
    });
    if (partial) return partial;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Finding the spines in a photograph
// ---------------------------------------------------------------------------
// **This part is not a port.** iOS asks Vision for every rectangle in frame and
// filters them; the browser has no rectangle detector, and the ones that exist
// in JS mean shipping several megabytes of WebAssembly to a PWA that is meant to
// work offline.
//
// A shelf is a more constrained picture than "find rectangles" assumes, though:
// books stand side by side, so the seams between them are near-vertical lines of
// strong horizontal contrast running most of the shelf's height. Summing the
// horizontal gradient down each column turns the whole photo into a 1-D signal
// whose peaks are those seams — which is cheap, needs nothing loaded, and is
// testable on a picture whose seams are known.
//
// The result then goes through shelfieSpines() above, so the plausibility
// thresholds, the overlap rule and reading order are still the core's.

/** Luminance per pixel, at a working width. Downscaled first: a 12MP shelf photo
 *  is 48MB of RGBA and the seams are just as visible at a thousand pixels
 *  across. */
export function luminanceProfile(source: CanvasImageSource & { width: number; height: number }, workingWidth = 1000) {
  const scale = Math.min(1, workingWidth / source.width);
  const w = Math.max(8, Math.round(source.width * scale));
  const h = Math.max(8, Math.round(source.height * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(source, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    lum[i] = 0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2];
  }
  return { lum, w, h };
}

/** How *continuous* each column's vertical edge is, 0…1.
 *
 *  Summing gradient magnitude down the column is the obvious thing and it does
 *  not work: the title printed down a spine is a stack of letter strokes, and
 *  their edges out-total the seam between two books. Every book then gets split
 *  at its lettering — measured, six spines came back as fifteen.
 *
 *  What separates a seam from a letter is *length*. The join between two books
 *  runs the whole height of the shelf; the stem of a T runs forty pixels. So
 *  score a column by the fraction of rows where it has a strong edge, not by
 *  how strong those edges are.
 *
 *  Only the middle band of rows is used: the top and bottom of a shelf
 *  photograph are the plank and the shadow under it, both strong *horizontal*
 *  edges that add the same amount to every column and only flatten the signal. */
export function columnSeamProfile(lum: Float32Array, w: number, h: number, smooth = 2) {
  const top = Math.floor(h * 0.15), bottom = Math.ceil(h * 0.85);
  const rows = Math.max(1, bottom - top);

  // A threshold from the picture itself, so a dim photo isn't all seam and a
  // contrasty one isn't all flat.
  let total = 0, count = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = 1; x < w - 1; x++) { total += Math.abs(lum[y * w + x + 1] - lum[y * w + x - 1]); count++; }
  }
  const mean = total / Math.max(1, count);
  if (!(mean > 0)) return new Float32Array(w);
  const strong = mean * 2.5;

  const raw = new Float32Array(w);
  for (let y = top; y < bottom; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (Math.abs(lum[y * w + x + 1] - lum[y * w + x - 1]) >= strong) raw[x] += 1;
    }
  }
  // Lightly blurred, so a seam that wanders a pixel or two down the frame — a
  // book leaning, a photo taken slightly off square — still reads as one line
  // rather than two half-height ones.
  const out = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let best = 0;
    for (let k = -smooth; k <= smooth; k++) {
      const i = x + k;
      if (i >= 0 && i < w) best = Math.max(best, raw[i]);
    }
    out[x] = best / rows;
  }
  return out;
}

/** The columns where one book ends and the next begins.
 *
 *  A seam has to be a line down most of the shelf, not merely the strongest
 *  thing nearby — `minContinuity` is that bar, and it's what keeps a row of
 *  lettering from being read as a row of books. Peaks are then kept `minGap`
 *  apart, so the two sides of one printed band aren't two books. */
export function seamColumns(profile: Float32Array, minGap: number, minContinuity = 0.55) {
  const w = profile.length;
  let peak = 0;
  for (let x = 0; x < w; x++) peak = Math.max(peak, profile[x]);
  // Relative to the best line in the photograph as well as absolute: a shelf
  // shot at an angle has no column running the full height, and holding out for
  // one would find nothing at all.
  const bar = Math.max(minContinuity, peak * 0.6);
  if (!(peak > 0)) return [];

  const peaks: { x: number; v: number }[] = [];
  for (let x = 1; x < w - 1; x++) {
    if (profile[x] < bar) continue;
    if (profile[x] < profile[x - 1] || profile[x] < profile[x + 1]) continue;
    peaks.push({ x, v: profile[x] });
  }
  // Strongest first, so a weak peak beside a strong one is the one dropped.
  peaks.sort((a, b) => b.v - a.v);
  const kept: number[] = [];
  for (const p of peaks) {
    if (kept.some((k) => Math.abs(k - p.x) < minGap)) continue;
    kept.push(p.x);
  }
  return kept.sort((a, b) => a - b);
}

/** Where the books actually are vertically, as a fraction of the photo.
 *
 *  A shelfie usually has empty wall above the books and shelf below them.
 *  Cropping the full height would put a stripe of plank in every spine, which
 *  OCR reads as a line of noise. */
export function shelfBand(lum: Float32Array, w: number, h: number) {
  const energy = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = 1; x < w - 1; x++) sum += Math.abs(lum[y * w + x + 1] - lum[y * w + x - 1]);
    energy[y] = sum;
  }
  let peak = 0;
  for (let y = 0; y < h; y++) peak = Math.max(peak, energy[y]);
  if (!(peak > 0)) return { top: 0, bottom: 1 };
  const floor = peak * 0.25;
  let top = 0, bottom = h - 1;
  while (top < h - 1 && energy[top] < floor) top++;
  while (bottom > top && energy[bottom] < floor) bottom--;
  // A band that collapsed to nothing means the guess failed; the whole photo is
  // a worse crop but an honest one.
  if (bottom - top < h * 0.2) return { top: 0, bottom: 1 };
  return { top: top / h, bottom: (bottom + 1) / h };
}

/** Every spine the photograph seems to hold, normalised, left to right.
 *
 *  `minSpineFraction` is the thinnest thing that can be a book, as a fraction of
 *  the frame's width. It does double duty: below it, the two sides of a single
 *  gap between books get read as two seams and the gap itself is offered as a
 *  book. Measured on shelves of 6 to 12 books, 2.2% did exactly that and 3.5%
 *  did not. */
export function findSpines(
  source: CanvasImageSource & { width: number; height: number },
  minSpineFraction = 0.035
): Quad[] {
  const { lum, w, h } = luminanceProfile(source);
  const band = shelfBand(lum, w, h);
  const minGap = Math.max(4, Math.round(w * minSpineFraction));
  const profile = columnSeamProfile(lum, w, h);
  const seams = seamColumns(profile, minGap);
  if (seams.length < 2) return [];

  // A book is the region between two *detected* seams. The frame's own edges
  // are not seams, and treating them as such adds the strip of wall beside the
  // first book as a book of its own — every shelf came back with one more book
  // on it than it had.
  const spans: { x0: number; x1: number }[] = [];
  for (let i = 0; i < seams.length - 1; i++) spans.push({ x0: seams[i], x1: seams[i + 1] });

  // Unless the shelf runs off the edge of the photograph, which it often does.
  // Then the outermost book has only one seam of its own, and the frame supplies
  // the other — but only when what's out there is as wide as the books beside
  // it, so a sliver of wall still doesn't qualify.
  const widths = spans.map((s) => s.x1 - s.x0).sort((a, b) => a - b);
  const typical = widths.length ? widths[Math.floor(widths.length / 2)] : minGap;
  if (seams[0] >= typical * 0.6) spans.unshift({ x0: 0, x1: seams[0] });
  const last = seams[seams.length - 1];
  if ((w - 1) - last >= typical * 0.6) spans.push({ x0: last, x1: w - 1 });

  const quads: Quad[] = [];
  for (const span of spans) {
    if (span.x1 - span.x0 < minGap) continue;
    quads.push(quadFromRect({
      x: span.x0 / w, y: band.top,
      w: (span.x1 - span.x0) / w, h: band.bottom - band.top,
    }));
  }
  return shelfieSpines(quads);
}
