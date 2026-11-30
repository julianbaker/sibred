import { LABEL_HEIGHT, PLUS_SIZE, labelWidth, placeLabels, spotFor, type LabelFace } from '#lib/family/face-labels.ts';

const face = (id: string, left: number, top: number): LabelFace => ({ id, name: id, left, top, width: 60, height: 60 });
const image = { width: 800 };

describe("face labels (the mobile app's placement)", () => {
  it('puts a name centred under its face, 4 below it', () => {
    const { labels, unplaced } = placeLabels([face('Ann', 100, 100)], image);
    expect(unplaced).toEqual([]);
    const { rect } = labels[0];
    expect(rect.top).toBe(164);
    expect(rect.left + rect.width / 2).toBeCloseTo(130, 0);
    expect(rect.height).toBe(LABEL_HEIGHT);
  });

  it("keeps 8 from the picture's sides", () => {
    const { labels } = placeLabels([face('A very long name indeed', 0, 100)], image);
    expect(labels[0].rect.left).toBe(8);
  });

  it('lines a name up with the side of its face before going above, when the centre is taken', () => {
    // two faces side by side: the names can't both sit centred below
    const { labels, unplaced } = placeLabels([face('Margaret', 100, 200), face('Benedict', 170, 200)], image);
    expect(unplaced).toEqual([]);
    const second = labels.find((label) => label.faceId === 'Margaret')!;
    const firstPlaced = labels.find((label) => label.faceId === 'Benedict')!;
    // neither covers the other's face, and they don't touch
    expect(
      second.rect.top === firstPlaced.rect.top ? Math.abs(second.rect.left - firstPlaced.rect.left) : 1,
    ).toBeGreaterThan(0);
    for (const label of labels) {
      for (const other of [face('Margaret', 100, 200), face('Benedict', 170, 200)]) {
        if (other.id === label.faceId) {
          continue;
        }

        const apart =
          label.rect.left >= other.left + other.width ||
          other.left >= label.rect.left + label.rect.width ||
          label.rect.top >= other.top + other.height ||
          other.top >= label.rect.top + label.rect.height;
        expect(apart).toBe(true);
      }
    }
  });

  it('leaves a face without a name when there is no room, and says where its name goes when asked for', () => {
    const faces = [
      face('Cy', 120, 200),
      face('Al', 100, 200),
      face('Bo', 110, 200),
      face('Di', 130, 200),
      face('Ed', 105, 205),
      face('Flo', 125, 195),
      face('Gil', 115, 200),
    ];
    const { labels, unplaced } = placeLabels(faces, image);
    expect(unplaced.length).toBeGreaterThanOrEqual(1);
    expect(labels.length + unplaced.length).toBe(faces.length);
    // no two placed names touch
    for (const [index, a] of labels.entries()) {
      for (const b of labels.slice(index + 1)) {
        const apart =
          a.rect.left >= b.rect.left + b.rect.width ||
          b.rect.left >= a.rect.left + a.rect.width ||
          a.rect.top >= b.rect.top + b.rect.height ||
          b.rect.top >= a.rect.top + a.rect.height;
        expect(apart).toBe(true);
      }
    }
    const hidden = faces.find((f) => f.id === unplaced[0])!;
    const spot = spotFor(hidden, image);
    expect(spot.top).toBe(hidden.top + hidden.height + 4);
    expect(spot.left + spot.width / 2).toBeCloseTo(hidden.left + hidden.width / 2, 0);
  });

  it('sizes an unnamed face as a small round plus and caps a long name at 200', () => {
    expect(labelWidth('')).toBe(PLUS_SIZE);
    expect(labelWidth('Al')).toBeGreaterThan(PLUS_SIZE);
    expect(labelWidth('x'.repeat(80))).toBe(200);
  });
});
