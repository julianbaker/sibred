// family fork: where the name labels go on a photo. A port of the mobile app's placement (FaceTagsView in
// immich-app modules/sibred-photos/ios/PhotoViewerView.swift), so both draw the same thing:
// a name goes under its face, else above it, each centred or lined up with either side of the face, and takes the
// first place that touches no other name. Where the web app differs: names stay inside the picture (candidates),
// boxes overlapping never hide a name (place), and a name with no place waits to be asked for (placeLabels).

export type LabelFace = { id: string; name: string; left: number; top: number; width: number; height: number };
export type Rect = { left: number; top: number; width: number; height: number };
export type PlacedLabel = { faceId: string; rect: Rect };

// the mobile app's numbers
const LABEL_GAP = 4;
const EDGE = 8;
const MAX_LABEL_WIDTH = 200;
/** Names closer than this count as touching. */
const SPACING = 2;
/** A box this many names tall can carry its name inside it. */
const ROOMY = 5;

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
Where a label of `size` could go for `face`, best first: under it, then above it (each centred, then lined up
with the face's left side, then its right), then inside the box along its bottom edge, then along its top.
Only places wholly inside the picture: the web viewer cuts off anything outside it (the mobile app can let a
name sit on the black space round the photo; here the inside of the box takes that role, which matters for a
box that fills the picture, such as a pet's or one drawn by hand).
*/
const candidates = (
  face: Rect,
  size: { width: number; height: number },
  bounds: { width: number; height: number },
): Rect[] => {
  const below = face.top + face.height + LABEL_GAP;
  const above = face.top - LABEL_GAP - size.height;
  const centre = face.left + face.width / 2 - size.width / 2;
  const xs = [centre, face.left, face.left + face.width - size.width];
  // inside the box only when it is big enough that a name doesn't hide what's in it (never a face-sized box)
  const roomy = face.height >= size.height * ROOMY && face.width >= size.width + EDGE * 2;
  const spots: Array<[number, number]> = [
    ...xs.map((x): [number, number] => [x, below]),
    ...xs.map((x): [number, number] => [x, above]),
    ...(roomy
      ? ([
          [centre, face.top + face.height - LABEL_GAP - size.height],
          [centre, face.top + LABEL_GAP],
        ] as Array<[number, number]>)
      : []),
  ];
  const result: Rect[] = [];
  for (const [x, top] of spots) {
    if (top < 0 || top + size.height > bounds.height) {
      continue;
    }
    const left = Math.min(Math.max(x, EDGE), Math.max(bounds.width - size.width - EDGE, EDGE));
    result.push({ left, top, width: size.width, height: size.height });
  }
  return result;
};

/**
The first place that touches no name already placed. Among those, one that keeps off every smaller box is
preferred (a smaller box is someone's face; a bigger one, such as a pet's whole body or a box drawn by hand, is
only background to this name), then one that at least keeps off the middle of another box. Boxes overlapping
each other never leave a name without a place: only names crowding each other can do that (owner 2026-11-30).
*/
const place = (face: Rect, options: Rect[], taken: Rect[], others: Rect[]) => {
  const clear = (rect: Rect) => taken.every((other) => !intersects(withSpacing(other), rect));
  const smaller = others.filter((other) => other.width * other.height <= face.width * face.height);
  const offSmaller = (rect: Rect) => smaller.every((other) => !intersects(other, rect));
  const offMiddles = (rect: Rect) =>
    !others.some((other) => {
      const x = other.left + other.width / 2;
      const y = other.top + other.height / 2;
      return x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height;
    });
  for (const test of [offSmaller, offMiddles, () => true]) {
    const spot = options.findIndex((rect) => clear(rect) && test(rect));
    if (spot !== -1) {
      return spot;
    }
  }
  return -1;
};

/**
Places a name for every face that has room for one. A face whose name would touch another name gets none
(`unplaced`): its box is still drawn, and pointing at or tapping it brings its name up, at `spotFor`.
The web app does not gather such faces under a count as the mobile app does: that leans on zooming the photo
in to read them, which the web viewer doesn't do the same way (owner 2026-11-30).
*/
export const placeLabels = (
  faces: LabelFace[],
  size: { width: number; height: number },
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
    const spot = place(face, options, taken, others);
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
export const spotFor = (face: LabelFace, size: { width: number; height: number }): Rect =>
  candidates(face, labelSize(face.name), size)[0];
