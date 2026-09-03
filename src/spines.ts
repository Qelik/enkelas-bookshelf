/* Photographs of real book spines, for the shelf.
 *
 * Ported from `SpineCrop`, `SpineManualCrop` and `SpinePhotos` in BookshelfCore.
 * The geometry is transcribed rather than reinvented: it is the part that goes
 * wrong quietly — a crop rotated by 90°, a landscape sliver where a spine should
 * be — and the iOS core has tests pinning every case down. Reimplementing it by
 * eye would mean rediscovering those bugs here.
 *
 * **Photos are stored per browser, not in the shelf blob.** The blob syncs and
 * the Worker rejects it over 8 MB; a couple of hundred spines as base64 would
 * blow that ceiling and take the whole shelf offline with it. Same call the iOS
 * app made, and it has the same consequence, which the UI has to say out loud:
 * a spine photo does not follow you to another device.
 */

export interface Pt { x: number; y: number }
export interface Sz { w: number; h: number }
export interface Rect { x: number; y: number; w: number; h: number }
/** Four corners, in order. Normalised 0…1 with the origin top-left, everywhere
 *  — the one convention, so nothing downstream has to think about it. */
export interface Quad { tl: Pt; tr: Pt; br: Pt; bl: Pt }
export type CornerName = "tl" | "tr" | "br" | "bl";

export const CORNERS: CornerName[] = ["tl", "tr", "br", "bl"];

/** A book spine seen edge-on: tall and narrow. Drives the guide's shape *and*
 *  the stored image, so what's framed is what's kept. */
export const SPINE_ASPECT = 0.22;
/** How large a stored spine is, in pixels. Small on purpose — a shelf shows a
 *  spine about 40px wide, so there is nothing to gain past a few hundred, and a
 *  few hundred full-resolution photographs would be hundreds of megabytes for
 *  no visible difference. */
export const STORED_HEIGHT = 640;
/** How short a side of the crop may get, normalised. Below this the crop is a
 *  line and the handles sit on top of each other. */
export const MIN_SIDE = 0.03;

// ---------------------------------------------------------------------------
// Quads
// ---------------------------------------------------------------------------

export function quadFromRect(r: Rect): Quad {
  return {
    tl: { x: r.x, y: r.y },
    tr: { x: r.x + r.w, y: r.y },
    br: { x: r.x + r.w, y: r.y + r.h },
    bl: { x: r.x, y: r.y + r.h },
  };
}
export function quadCorners(q: Quad): Pt[] { return [q.tl, q.tr, q.br, q.bl]; }
export function quadBounds(q: Quad): Rect {
  const xs = quadCorners(q).map((p) => p.x), ys = quadCorners(q).map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
/** The shortest of the four edges. An average hides a collapsed side — a quad
 *  with one edge of zero and one long one still averages to something
 *  respectable — and a collapsed side is a triangle, not a crop. */
export function shortestSide(q: Quad) {
  const c = quadCorners(q);
  let min = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4];
    min = Math.min(min, Math.hypot(a.x - b.x, a.y - b.y));
  }
  return min;
}
/** True when the corners still make a simple, non-degenerate quadrilateral.
 *
 *  Dragging one corner past its neighbours makes a bow-tie, which a perspective
 *  warp renders as a smear. The test is that every turn goes the same way
 *  round; a zero turn means two corners have met, or three are in a line, and
 *  that isn't a shape either. */
export function isConvex(q: Quad) {
  const c = quadCorners(q);
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4], d = c[(i + 2) % 4];
    const cross = (b.x - a.x) * (d.y - b.y) - (b.y - a.y) * (d.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    if (sign === 0) sign = cross;
    else if (cross * sign < 0) return false;
  }
  return true;
}
/** Whether a quad is something a crop can actually be made from: inside the
 *  photo, not folded over itself, not squashed to a line. */
export function isUsable(q: Quad) {
  const slack = 0.0005;
  const inside = quadCorners(q).every((p) => p.x >= -slack && p.x <= 1 + slack && p.y >= -slack && p.y <= 1 + slack);
  return inside && isConvex(q) && shortestSide(q) >= MIN_SIDE;
}

/** The largest spine-shaped quad that fits, centred.
 *
 *  The starting point for a photo out of the library, which has no guide to
 *  honour, and the honest answer for a capture where nothing was detected: the
 *  middle is the only defensible guess, and now it's one that can be dragged
 *  into place. `imageAspect` is width over height — normalised space is square,
 *  so the photo's own aspect is what turns a spine's shape into coordinates. */
export function centredQuad(imageAspect: number, heightFraction = 0.8): Quad {
  if (!(imageAspect > 0)) return quadFromRect({ x: 0.4, y: 0.1, w: 0.2, h: 0.8 });
  let h = Math.min(0.98, Math.max(MIN_SIDE, heightFraction));
  let w = SPINE_ASPECT * h / imageAspect;
  // A photo narrower than a spine is unlikely but not impossible — a crop out
  // of a panorama, say. Width becomes the binding limit there.
  if (w > 0.9) {
    w = 0.9;
    h = Math.min(0.98, w * imageAspect / SPINE_ASPECT);
  }
  return quadFromRect({ x: (1 - w) / 2, y: (1 - h) / 2, w, h });
}

/** `quad` with one corner moved, or `quad` unchanged when the move would break
 *  it. Refusing outright rather than clamping to the nearest legal spot is
 *  deliberate: a handle that stops dead reads as a limit, while one that slides
 *  off to somewhere the finger isn't reads as a bug. */
export function movingCorner(q: Quad, corner: CornerName, to: Pt): Quad {
  const clamped = { x: Math.min(Math.max(to.x, 0), 1), y: Math.min(Math.max(to.y, 0), 1) };
  const candidate: Quad = { ...q, [corner]: clamped } as Quad;
  return isUsable(candidate) ? candidate : q;
}
/** The whole crop moved, held inside the photo. Clamped rather than refused,
 *  unlike a corner: dragging a thing until it stops against the edge is what
 *  dragging anything does, and the shape is preserved so there's nothing to
 *  break. */
export function offsetQuad(q: Quad, dx: number, dy: number): Quad {
  const box = quadBounds(q);
  const ox = Math.min(Math.max(dx, -box.x), Math.max(0, 1 - (box.x + box.w)));
  const oy = Math.min(Math.max(dy, -box.y), Math.max(0, 1 - (box.y + box.h)));
  const shift = (p: Pt) => ({ x: p.x + ox, y: p.y + oy });
  return { tl: shift(q.tl), tr: shift(q.tr), br: shift(q.br), bl: shift(q.bl) };
}

// ---------------------------------------------------------------------------
// Photo space ↔ screen space
// ---------------------------------------------------------------------------

/** The rectangle an aspect-*fit* photo occupies inside `container`.
 *
 *  Fit rather than fill: adjusting corners against a photo whose edges are
 *  off-screen would mean the crop can't reach the part of the picture that's
 *  hidden, which is precisely where a missed spine tends to be. */
export function fittedRect(imageAspect: number, container: Sz): Rect {
  if (!(imageAspect > 0) || !(container.w > 0) || !(container.h > 0)) return { x: 0, y: 0, w: 0, h: 0 };
  let w = container.w, h = w / imageAspect;
  if (h > container.h) { h = container.h; w = h * imageAspect; }
  return { x: (container.w - w) / 2, y: (container.h - h) / 2, w, h };
}
export function place(p: Pt, fitted: Rect): Pt {
  return { x: fitted.x + p.x * fitted.w, y: fitted.y + p.y * fitted.h };
}
export function normalise(p: Pt, fitted: Rect): Pt {
  if (!(fitted.w > 0) || !(fitted.h > 0)) return { x: 0, y: 0 };
  return { x: (p.x - fitted.x) / fitted.w, y: (p.y - fitted.y) / fitted.h };
}
export function placeQuad(q: Quad, fitted: Rect): Quad {
  return { tl: place(q.tl, fitted), tr: place(q.tr, fitted), br: place(q.br, fitted), bl: place(q.bl, fitted) };
}
/** Which corner a pointer grabbed, or null when it landed on none.
 *
 *  `radius` is in the laid-out photo's coordinates, so the grab area can be a
 *  finger-sized target rather than the small circle that's drawn. Nearest wins,
 *  which matters on a thin spine where two handles are close enough that both
 *  are under the thumb. */
export function cornerNear(p: Pt, q: Quad, fitted: Rect, radius: number): CornerName | null {
  let best: CornerName | null = null, bestDist = Infinity;
  for (const c of CORNERS) {
    const at = place(q[c], fitted);
    const d = Math.hypot(at.x - p.x, at.y - p.y);
    if (d <= radius && d < bestDist) { best = c; bestDist = d; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// The guide, and what was inside it
// ---------------------------------------------------------------------------

/** The largest spine-shaped rectangle that fits inside `bounds`, centred.
 *  Driven from the same constant the crop uses, so the two can't drift into
 *  disagreeing about what's being captured. */
export function guideRect(bounds: Sz, heightFraction = 0.72): Rect {
  if (!(bounds.w > 0) || !(bounds.h > 0)) return { x: 0, y: 0, w: 0, h: 0 };
  let h = bounds.h * heightFraction, w = h * SPINE_ASPECT;
  if (w > bounds.w * 0.9) { w = bounds.w * 0.9; h = w / SPINE_ASPECT; }
  return { x: (bounds.w - w) / 2, y: (bounds.h - h) / 2, w, h };
}

/** Which part of the photo an aspect-*fill* preview is actually showing.
 *
 *  A `cover` video scales the image until it covers the preview and clips the
 *  overflow, so the preview is a centred window onto the frame. Cropping has to
 *  start from that window — the guide's coordinates mean nothing against the
 *  full frame, and using them directly is what produces a crop of the wrong
 *  region. */
export function visibleRect(image: Sz, preview: Sz): Rect {
  if (!(image.w > 0) || !(image.h > 0) || !(preview.w > 0) || !(preview.h > 0)) {
    return { x: 0, y: 0, w: image.w, h: image.h };
  }
  // Image pixels per preview point. `min` because aspect-fill is limited by
  // whichever axis needs the least of the image to cover the preview.
  const pixelsPerPoint = Math.min(image.w / preview.w, image.h / preview.h);
  const w = preview.w * pixelsPerPoint, h = preview.h * pixelsPerPoint;
  return { x: (image.w - w) / 2, y: (image.h - h) / 2, w, h };
}

/** A normalised rect (0…1 in the image's own space, origin top-left) in pixels,
 *  clamped to the image.
 *
 *  Clamping matters: a guide touching the edge can round to fractionally
 *  outside 0…1, and a crop of a rect that isn't fully inside is a capture that
 *  silently does nothing. */
export function pixelRect(normalised: Rect, image: Sz): Rect | null {
  if (!(image.w > 0) || !(image.h > 0)) return null;
  const x0 = Math.max(0, normalised.x * image.w);
  const y0 = Math.max(0, normalised.y * image.h);
  const x1 = Math.min(image.w, (normalised.x + normalised.w) * image.w);
  const y1 = Math.min(image.h, (normalised.y + normalised.h) * image.h);
  const w = x1 - x0, h = y1 - y0;
  // An empty or inverted rect means the guide didn't overlap the image at all;
  // better to refuse than to hand back a 0×0 crop.
  if (!(w >= 1) || !(h >= 1)) return null;
  return { x: Math.floor(x0), y: Math.floor(y0), w: Math.floor(w), h: Math.floor(h) };
}

/** The guide, in the photo's pixels. The photo must already be in display
 *  orientation, so its pixel space and the preview's agree about which way is
 *  up. */
export function cropRect(guide: Rect, preview: Sz, image: Sz): Rect | null {
  if (!(preview.w > 0) || !(preview.h > 0)) return null;
  const visible = visibleRect(image, preview);
  const scale = visible.w / preview.w;
  return pixelRect({
    x: (visible.x + guide.x * scale) / image.w,
    y: (visible.y + guide.y * scale) / image.h,
    w: guide.w * scale / image.w,
    h: guide.h * scale / image.h,
  }, image);
}

/** Scale a crop down to the stored size, keeping its aspect. Never scales *up* —
 *  enlarging a small crop wastes bytes on interpolation. */
export function storedSizeFor(cropped: Sz): Sz {
  const fallback = { w: Math.round(STORED_HEIGHT * SPINE_ASPECT), h: STORED_HEIGHT };
  if (!(cropped.w > 0) || !(cropped.h > 0)) return fallback;
  const scale = Math.min(1, STORED_HEIGHT / cropped.h);
  return { w: Math.max(1, Math.round(cropped.w * scale)), h: Math.max(1, Math.round(cropped.h * scale)) };
}

// ---------------------------------------------------------------------------
// Rectifying
// ---------------------------------------------------------------------------

/** Maps the destination unit square onto the four source corners.
 *
 *  A spine is photographed at an angle far more often than square-on, so the
 *  crop is a quadrilateral rather than a rectangle and taking its bounding box
 *  would keep the background wedges either side of the book. This is the same
 *  job `CIPerspectiveCorrection` does on iOS: the projective map (Heckbert's
 *  unit-square form) from which each destination pixel's source is read. */
function unitSquareToQuad(q: Quad) {
  const [x0, x1, x2, x3] = [q.tl.x, q.tr.x, q.br.x, q.bl.x];
  const [y0, y1, y2, y3] = [q.tl.y, q.tr.y, q.br.y, q.bl.y];
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  // A crop held square-on is affine, and the projective terms are then a
  // division by zero rather than a refinement.
  if (Math.abs(sx) < 1e-12 && Math.abs(sy) < 1e-12) {
    return { a: x1 - x0, b: x2 - x1, c: x0, d: y1 - y0, e: y2 - y1, f: y0, g: 0, h: 0 };
  }
  const dx1 = x1 - x2, dy1 = y1 - y2;
  const dx2 = x3 - x2, dy2 = y3 - y2;
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) < 1e-12) {
    return { a: x1 - x0, b: x2 - x1, c: x0, d: y1 - y0, e: y2 - y1, f: y0, g: 0, h: 0 };
  }
  const g = (sx * dy2 - dx2 * sy) / den;
  const h = (dx1 * sy - sx * dy1) / den;
  return {
    a: x1 - x0 + g * x1, b: x3 - x0 + h * x3, c: x0,
    d: y1 - y0 + g * y1, e: y3 - y0 + h * y3, f: y0,
    g, h,
  };
}

export interface Pixels { data: Uint8ClampedArray; w: number; h: number }

/** The source image's pixels, read once.
 *
 *  Separate from `rectifyFrom` because a shelfie cuts thirty spines out of *one*
 *  photograph: reading the whole image back per crop meant thirty
 *  `getImageData` calls over a 12MP frame — about 1.4 GB of copying, which is a
 *  hung tab on a laptop and a killed one on a phone.
 *
 *  `maxEdge` caps the working size. A stored spine is 640px tall, so sampling a
 *  4032px original buys nothing. */
export function readPixels(source: CanvasImageSource & { width: number; height: number }, maxEdge = 2400): Pixels {
  const scale = Math.min(1, maxEdge / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(source, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h).data, w, h };
}

/** The quad, rectified into a canvas of `out` pixels.
 *
 *  Bilinear rather than nearest: a spine's lettering is the whole point of the
 *  photograph, and nearest-neighbour on downscaled text is a mess of aliasing.
 *  `quad` is normalised, so the same one works at any working size. */
export function rectifyFrom(src: Pixels, quad: Quad, out: Sz): HTMLCanvasElement {
  const sw = src.w, sh = src.h;
  const dest = document.createElement("canvas");
  dest.width = Math.max(1, Math.round(out.w));
  dest.height = Math.max(1, Math.round(out.h));
  const dctx = dest.getContext("2d")!;
  const target = dctx.createImageData(dest.width, dest.height);

  // In source *pixels*, so the map lands on samples rather than fractions of
  // the whole image.
  const m = unitSquareToQuad({
    tl: { x: quad.tl.x * sw, y: quad.tl.y * sh },
    tr: { x: quad.tr.x * sw, y: quad.tr.y * sh },
    br: { x: quad.br.x * sw, y: quad.br.y * sh },
    bl: { x: quad.bl.x * sw, y: quad.bl.y * sh },
  });

  const data = src.data;
  for (let dy = 0; dy < dest.height; dy++) {
    const v = (dy + 0.5) / dest.height;
    for (let dx = 0; dx < dest.width; dx++) {
      const u = (dx + 0.5) / dest.width;
      const wgt = m.g * u + m.h * v + 1;
      const sx = (m.a * u + m.b * v + m.c) / wgt;
      const sy = (m.d * u + m.e * v + m.f) / wgt;
      const o = (dy * dest.width + dx) * 4;

      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const fx = sx - x0, fy = sy - y0;
      for (let c = 0; c < 4; c++) {
        let acc = 0;
        for (let ky = 0; ky <= 1; ky++) {
          for (let kx = 0; kx <= 1; kx++) {
            const px = Math.min(sw - 1, Math.max(0, x0 + kx));
            const py = Math.min(sh - 1, Math.max(0, y0 + ky));
            const weight = (kx ? fx : 1 - fx) * (ky ? fy : 1 - fy);
            acc += data[(py * sw + px) * 4 + c] * weight;
          }
        }
        target.data[o + c] = acc;
      }
      target.data[o + 3] = 255;
    }
  }
  dctx.putImageData(target, 0, 0);
  return dest;
}

/** One crop out of one photo — reads the pixels and rectifies in one go. For
 *  many crops out of the same photo, read once with `readPixels` and call
 *  `rectifyFrom` per spine. */
export function rectify(source: CanvasImageSource & { width: number; height: number }, quad: Quad, out: Sz): HTMLCanvasElement {
  return rectifyFrom(readPixels(source), quad, out);
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------
// IndexedDB, not localStorage: a stored spine is ~15 KB of JPEG, a shelf of two
// hundred is a few megabytes, and localStorage is a ~5 MB quota shared with the
// shelf itself. Losing the ability to save the library in order to keep some
// pictures of it would be the wrong trade.

const DB_NAME = "enkelas-bookshelf-spines";
const STORE = "spines";
let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

/** Which books have a photo. Held in memory so the shelf doesn't await a
 *  transaction per spine on every redraw — the same reason the iOS store keeps
 *  its filename set. */
let known = new Set<string>();
const urls = new Map<string, string>();

export function hasSpinePhoto(bookId: string) { return known.has(bookId); }
export function spinePhotoIds() { return Array.from(known); }

/** Loads the index. Resolves even when storage is unavailable (a private
 *  window, or a browser with IndexedDB switched off): a shelf with no spine
 *  photos is the app working, not an error worth showing. */
export async function loadSpineIndex(): Promise<Set<string>> {
  try {
    const keys = await tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys());
    known = new Set(keys.map(String));
  } catch (e) { known = new Set(); }
  return known;
}

export async function getSpinePhoto(bookId: string): Promise<Blob | null> {
  try { return (await tx<Blob | undefined>("readonly", (s) => s.get(bookId))) || null; }
  catch (e) { return null; }
}

/** A URL for the shelf to draw, cached per book so a redraw doesn't leak a new
 *  object URL every time. */
export async function spinePhotoURL(bookId: string): Promise<string | null> {
  const cached = urls.get(bookId);
  if (cached) return cached;
  const blob = await getSpinePhoto(bookId);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  urls.set(bookId, url);
  return url;
}

function forget(bookId: string) {
  const url = urls.get(bookId);
  if (url) { URL.revokeObjectURL(url); urls.delete(bookId); }
}

export async function saveSpinePhoto(bookId: string, blob: Blob) {
  await tx("readwrite", (s) => s.put(blob, bookId));
  known.add(bookId);
  forget(bookId);   // the cached URL is the old picture
}

export async function deleteSpinePhoto(bookId: string) {
  try { await tx("readwrite", (s) => s.delete(bookId)); } catch (e) { /* already gone */ }
  known.delete(bookId);
  forget(bookId);
}

/** Drop photos for books that are no longer on the shelf. Without this, a
 *  library rebuilt from an import leaves its old pictures behind for good —
 *  invisible, and counting against the origin's quota. */
export async function pruneSpinePhotos(keep: Iterable<string>) {
  const keeping = new Set(keep);
  for (const id of Array.from(known)) {
    if (!keeping.has(id)) await deleteSpinePhoto(id);
  }
}

/** The quad's own width and height in source pixels, averaged across each pair
 *  of opposite edges.
 *
 *  What "the size of the crop" means for a shape that isn't a rectangle. Taking
 *  the bounding box instead would stretch a tilted spine, because the box of a
 *  rotated rectangle is fatter than the rectangle. */
export function quadPixelSize(q: Quad, image: Sz): Sz {
  const len = (a: Pt, b: Pt) => Math.hypot((a.x - b.x) * image.w, (a.y - b.y) * image.h);
  return {
    w: (len(q.tl, q.tr) + len(q.bl, q.br)) / 2,
    h: (len(q.tl, q.bl) + len(q.tr, q.br)) / 2,
  };
}
