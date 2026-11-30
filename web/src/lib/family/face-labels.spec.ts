import { LABEL_HEIGHT, PLUS_SIZE, labelWidth, placeLabels, spotFor, type LabelFace } from '#lib/family/face-labels.ts';

const face = (id: string, left: number, top: number): LabelFace => ({ id, name: id, left, top, width: 60, height: 60 });
const image = { width: 800, height: 600 };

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

  it('keeps every name inside the picture: above a face at the bottom, below one at the top', () => {
    const { labels, unplaced } = placeLabels([face('Low', 300, 540), face('High', 500, 0)], image);
    expect(unplaced).toEqual([]);
    for (const { rect } of labels) {
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.top + rect.height).toBeLessThanOrEqual(image.height);
    }
    expect(labels.find((label) => label.faceId === 'Low')!.rect.top).toBeLessThan(540);
    expect(labels.find((label) => label.faceId === 'High')!.rect.top).toBeGreaterThan(60);
  });

  it('names both a face and a big box that overlaps it and fills the picture (a person holding a dog)', () => {
    // the owner's photo, 2026-11-30: a face at the top edge, a dog's box from under it to the bottom edge
    const person: LabelFace = { id: 'Julian', name: 'Julian', left: 340, top: 10, width: 140, height: 190 };
    const dog: LabelFace = { id: 'Bindi', name: 'Bindi', left: 200, top: 180, width: 470, height: 415 };
    const { labels, unplaced } = placeLabels([person, dog], image);
    expect(unplaced).toEqual([]);
    expect(labels).toHaveLength(2);
    for (const { rect } of labels) {
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.top + rect.height).toBeLessThanOrEqual(image.height);
    }
    // the person's name goes under the face (over the dog's box, which is fine), never on the face itself
    const julian = labels.find((label) => label.faceId === 'Julian')!.rect;
    expect(julian.top).toBe(person.top + person.height + 4);
    // the dog's name keeps off the person's face
    const bindi = labels.find((label) => label.faceId === 'Bindi')!.rect;
    const onTheFace =
      bindi.left < person.left + person.width &&
      person.left < bindi.left + bindi.width &&
      bindi.top < person.top + person.height &&
      person.top < bindi.top + bindi.height;
    expect(onTheFace).toBe(false);
  });

  it('puts a name inside a box that fills the picture, along its bottom edge', () => {
    const whole: LabelFace = { id: 'Rex', name: 'Rex', left: 10, top: 10, width: 780, height: 585 };
    const { labels } = placeLabels([whole], image);
    expect(labels[0].rect.top).toBe(10 + 585 - 4 - LABEL_HEIGHT);
  });

  it('sizes an unnamed face as a small round plus and caps a long name at 200', () => {
    expect(labelWidth('')).toBe(PLUS_SIZE);
    expect(labelWidth('Al')).toBeGreaterThan(PLUS_SIZE);
    expect(labelWidth('x'.repeat(80))).toBe(200);
  });
});
