// family fork: where the name labels go on a photo. A port of the mobile app's placement (FaceTagsView in
// immich-app modules/sibred-photos/ios/PhotoViewerView.swift), so both draw the same thing:
// a name goes under its face, else above it, each centred or lined up with either side of the face; it takes the
// first place that touches no other name and covers no other face. Where the two differ is a name with no place:
// see placeLabels.

export type LabelFace = { id: string; name: string; left: number; top: number; width: number; height: number };
export type Rect = { left: number; top: number; width: number; height: number };
export type PlacedLabel = { faceId: string; rect: Rect };

// the mobile app's numbers
const LABEL_GAP = 4;
const EDGE = 8;
const MAX_LABEL_WIDTH = 200;
/** Names closer than this count as touching. */
const SPACING = 2;

// a capsule holding 15px semibold text with 10px either side and 5px above and below
export const LABEL_HEIGHT = 30;
const CHARACTER = 8.2;
const PADDING = 20;
/** The round "+" of a face nobody has named: a 16px symbol with 6px round it. */
export const PLUS_SIZE = 28;

/** About how wide a name's label is. */
export const labelWidth = (name: string) =>
  name ? Math.min(MAX_LABEL_WIDTH, Math.round(name.length * CHARACTER + PADDING)) : PLUS_SIZE;

const labelSize = (name: string) => ({ width: labelWidth(name), height: name ? LABEL_HEIGHT : PLUS_SIZE });

const intersects = (a: Rect, b: Rect) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

/** A placed name with the gap that must stay clear round it. */
const withSpacing = (rect: Rect): Rect => ({
  left: rect.left - SPACING,
  top: rect.top - SPACING,
  width: rect.width + SPACING * 2,
  height: rect.height + SPACING * 2,
});

/**
Where a label of `size` could go for `face`: under it, then above it, each centred, then lined up with the
face's left side, then its right. Kept inside the picture's sides.
*/
const candidates = (face: Rect, size: { width: number; height: number }, bounds: { width: number }): Rect[] => {
  const below = face.top + face.height + LABEL_GAP;
  const above = face.top - LABEL_GAP - size.height;
  const xs = [face.left + face.width / 2 - size.width / 2, face.left, face.left + face.width - size.width];
  const result: Rect[] = [];
  for (const top of [below, above]) {
    for (const x of xs) {
      const left = Math.min(Math.max(x, EDGE), Math.max(bounds.width - size.width - EDGE, EDGE));
      result.push({ left, top, width: size.width, height: size.height });
    }
  }
  return result;
};

/** The first place that touches no name already placed and covers no face; else the first that touches no name. */
const place = (options: Rect[], taken: Rect[], covered: Rect[]) => {
  const clear = (rect: Rect) => taken.every((other) => !intersects(withSpacing(other), rect));
  const best = options.findIndex((rect) => clear(rect) && covered.every((face) => !intersects(face, rect)));
  return best === -1 ? options.findIndex((rect) => clear(rect)) : best;
};

/**
Places a name for every face that has room for one. A face whose name would touch another name gets none
(`unplaced`): its box is still drawn, and pointing at or tapping it brings its name up, at `spotFor`.
The web app does not gather such faces under a count as the mobile app does: that leans on zooming the photo
in to read them, which the web viewer doesn't do the same way (owner 2026-11-30).
*/
export const placeLabels = (
  faces: LabelFace[],
  size: { width: number },
): { labels: PlacedLabel[]; unplaced: string[] } => {
  // named people first, so they get the best spots; then left to right
  const order = [...faces].sort((a, b) =>
    !!a.name === !!b.name ? a.left + a.width / 2 - (b.left + b.width / 2) : a.name ? -1 : 1,
  );
  const taken: Rect[] = [];
  const labels: PlacedLabel[] = [];
  const unplaced: string[] = [];
  for (const face of order) {
    const options = candidates(face, labelSize(face.name), size);
    const others = order.filter((other) => other.id !== face.id);
    const spot = place(options, taken, others);
    if (spot === -1) {
      unplaced.push(face.id);
      continue;
    }
    labels.push({ faceId: face.id, rect: options[spot] });
    taken.push(options[spot]);
  }
  return { labels, unplaced };
};

/** Where a face's name goes when it is brought up on its own: centred under the face. */
export const spotFor = (face: LabelFace, size: { width: number }): Rect =>
  candidates(face, labelSize(face.name), size)[0];
