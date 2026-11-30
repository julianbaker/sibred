// family fork: where the name labels go on a photo. Each face gets its name just under it (or just above, when
// there's no room below). Faces too close for their names to sit apart are gathered into one "crowd" with a count,
// as the mobile app does, so names never pile on top of each other.

export type LabelFace = { id: string; name: string; left: number; top: number; width: number; height: number };
export type Rect = { left: number; top: number; width: number; height: number };
export type PlacedLabel = { faceId: string; rect: Rect };
export type Crowd = { faceIds: string[]; rect: Rect };

export const LABEL_HEIGHT = 28;
const GAP = 4;
const CHARACTER = 7.6;
const PADDING = 22;
const MAX_WIDTH = 160;
/** A crowd's count badge. */
const BADGE = 32;

/** About how wide a label is: the name at the label's text size, or the round "+" of an unnamed face. */
export const labelWidth = (name: string) =>
  name ? Math.min(MAX_WIDTH, Math.round(name.length * CHARACTER + PADDING)) : LABEL_HEIGHT;

/** Labels closer than this count as touching. */
const MARGIN = 2;
const overlaps = (a: Rect, b: Rect) =>
  a.left < b.left + b.width + MARGIN &&
  b.left < a.left + a.width + MARGIN &&
  a.top < b.top + b.height + MARGIN &&
  b.top < a.top + a.height + MARGIN;

/** Keeps a position between 0 and `max` (0 when there is no room at all). */
const within = (value: number, max: number) => Math.max(0, Math.min(value, Math.max(0, max)));

/**
Places a label for every face inside an image of `size`. Named faces are placed first (they get the best spots),
then left to right. A label that fits neither below nor above its face joins whatever it collided with.
*/
export const placeLabels = (
  faces: LabelFace[],
  size: { width: number; height: number },
): { labels: PlacedLabel[]; crowds: Crowd[] } => {
  const order = [...faces].sort((a, b) =>
    !!a.name === !!b.name ? a.left + a.width / 2 - (b.left + b.width / 2) : a.name ? -1 : 1,
  );
  const placed = new Map<string, Rect>();
  // union-find over faces that could not be kept apart
  const parent = new Map(faces.map((face) => [face.id, face.id]));
  const root = (id: string): string => {
    let current = id;
    while (parent.get(current) !== current) {
      current = parent.get(current)!;
    }
    return current;
  };

  for (const face of order) {
    const width = labelWidth(face.name);
    const left = within(face.left + face.width / 2 - width / 2, size.width - width);
    const below: Rect = { left, top: face.top + face.height + GAP, width, height: LABEL_HEIGHT };
    const above: Rect = { left, top: face.top - GAP - LABEL_HEIGHT, width, height: LABEL_HEIGHT };
    const fits = (rect: Rect) => rect.top >= 0 && rect.top + rect.height <= size.height;
    const options = [below, above].filter((rect) => fits(rect));
    const isFree = (rect: Rect) => {
      for (const other of placed.values()) {
        if (overlaps(rect, other)) {
          return false;
        }
      }
      return true;
    };
    const free = options.find((rect) => isFree(rect));
    if (free) {
      placed.set(face.id, free);
      continue;
    }
    // no free spot: join the label in the way (or simply sit below, clipped, when nothing is in the way)
    const wanted = options[0] ?? below;
    const blocker = [...placed].find(([, other]) => overlaps(wanted, other))?.[0];
    if (blocker) {
      parent.set(root(face.id), root(blocker));
    } else {
      placed.set(face.id, wanted);
    }
  }

  const groups = new Map<string, string[]>();
  for (const face of faces) {
    const key = root(face.id);
    groups.set(key, [...(groups.get(key) ?? []), face.id]);
  }
  const byId = new Map(faces.map((face) => [face.id, face]));
  const labels: PlacedLabel[] = [];
  const crowds: Crowd[] = [];
  for (const ids of groups.values()) {
    if (ids.length === 1) {
      const rect = placed.get(ids[0]);
      if (rect) {
        labels.push({ faceId: ids[0], rect });
      }
      continue;
    }
    // one badge under the middle of the crowd's faces
    const members = ids.map((id) => byId.get(id)!);
    const minLeft = Math.min(...members.map((face) => face.left));
    const maxRight = Math.max(...members.map((face) => face.left + face.width));
    const bottom = Math.max(...members.map((face) => face.top + face.height));
    crowds.push({
      faceIds: members.sort((a, b) => a.left - b.left).map((face) => face.id),
      rect: {
        left: within((minLeft + maxRight) / 2 - BADGE / 2, size.width - BADGE),
        top: within(bottom + GAP, size.height - BADGE),
        width: BADGE,
        height: BADGE,
      },
    });
  }
  return { labels, crowds };
};
