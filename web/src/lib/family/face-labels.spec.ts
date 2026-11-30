import { LABEL_HEIGHT, labelWidth, placeLabels, type LabelFace } from '#lib/family/face-labels.ts';

const face = (id: string, left: number, top: number, name = id, size = 60): LabelFace => ({
  id,
  name,
  left,
  top,
  width: size,
  height: size,
});
const image = { width: 800, height: 600 };

describe('face labels', () => {
  it('puts a name centred under its face', () => {
    const { labels, crowds } = placeLabels([face('Ann', 100, 100)], image);
    expect(crowds).toEqual([]);
    const { rect } = labels[0];
    expect(rect.top).toBe(164);
    expect(rect.left + rect.width / 2).toBeCloseTo(130, 0);
  });

  it('goes above a face at the bottom edge, and stays inside the picture at the sides', () => {
    const { labels } = placeLabels(
      [face('Bottom', 300, 560, 'Bottom', 36), face('A very long name indeed', 0, 100)],
      image,
    );
    const bottom = labels.find((label) => label.faceId === 'Bottom')!;
    expect(bottom.rect.top).toBe(560 - 4 - LABEL_HEIGHT);
    const edge = labels.find((label) => label.faceId === 'A very long name indeed')!;
    expect(edge.rect.left).toBe(0);
  });

  it('keeps neighbours apart by using the space above one of them', () => {
    // side by side, close enough that both names can't sit below
    const { labels, crowds } = placeLabels([face('Margaret', 100, 200), face('Benedict', 150, 200)], image);
    expect(crowds).toEqual([]);
    const tops = labels.map((label) => label.rect.top).sort((a, b) => a - b);
    expect(tops).toEqual([200 - 4 - LABEL_HEIGHT, 264]);
  });

  it('gathers faces with no room for separate names into one crowd, left to right', () => {
    const faces = [face('Cy', 120, 200), face('Al', 100, 200), face('Bo', 110, 200), face('', 130, 200, '')];
    const { labels, crowds } = placeLabels(faces, image);
    expect(crowds).toHaveLength(1);
    expect(crowds[0].faceIds.length + labels.length).toBe(4);
    expect(crowds[0].faceIds.length).toBeGreaterThanOrEqual(2);
    const lefts = crowds[0].faceIds.map((id) => faces.find((f) => f.id === id)!.left);
    expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
  });

  it('sizes an unnamed face as a round plus', () => {
    expect(labelWidth('')).toBe(LABEL_HEIGHT);
    expect(labelWidth('Al')).toBeGreaterThan(LABEL_HEIGHT);
    expect(labelWidth('x'.repeat(80))).toBe(160);
  });
});
