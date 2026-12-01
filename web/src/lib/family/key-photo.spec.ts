import { faceCrop } from '#lib/family/key-photo.ts';

describe('faceCrop', () => {
  it('centers the face with room round it', () => {
    // a 100-wide face in the middle of a 1000 x 800 photo, shown in a 90 square
    const crop = faceCrop({ x1: 450, y1: 350, x2: 550, y2: 450, imageWidth: 1000, imageHeight: 800 }, 90);
    // the square shows 180 photo pixels, so the photo is drawn at half size
    expect(crop.width).toBe(500);
    expect(crop.height).toBe(400);
    expect(crop.left).toBe(-(500 - 90) * 0.5);
    expect(crop.top).toBe(-(400 - 90) * 0.5);
  });

  it('stays inside the photo for a face in a corner', () => {
    const crop = faceCrop({ x1: 0, y1: 0, x2: 100, y2: 100, imageWidth: 1000, imageHeight: 800 }, 90);
    expect(crop.left).toBe(0);
    expect(crop.top).toBe(0);
  });

  it('never shows more than the photo holds for a face that fills it', () => {
    const crop = faceCrop({ x1: 100, y1: 50, x2: 700, y2: 750, imageWidth: 800, imageHeight: 800 }, 80);
    expect(crop.width).toBe(80);
    expect(crop.height).toBe(80);
  });
});
