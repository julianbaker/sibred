import { PER_PAGE, TEMPLATES, addedLabel, facePosition, feedTime, mosaic, toPages } from '#lib/family/activity/feed.ts';
import type { AssetFaceResponseDto } from '@immich/sdk';

describe('Activity feed', () => {
  it('fills the 6 × 6 grid exactly once in every layout', () => {
    for (const [count, layouts] of Object.entries(TEMPLATES)) {
      for (const cells of layouts) {
        expect(cells).toHaveLength(Number(count));
        const covered = new Set<string>();
        for (const [column, row, width, height] of cells) {
          for (let x = column; x < column + width; x++) {
            for (let y = row; y < row + height; y++) {
              expect(covered.has(`${x},${y}`)).toBe(false);
              covered.add(`${x},${y}`);
            }
          }
        }
        expect(covered.size).toBe(36);
      }
    }
  });

  it('lays a page out the same way every time, inside the grid', () => {
    for (let count = 1; count <= PER_PAGE; count++) {
      const seed = `post:${count}`;
      const tiles = mosaic(count, seed);
      expect(tiles).toEqual(mosaic(count, seed));
      for (const tile of tiles) {
        expect(tile.column).toBeGreaterThanOrEqual(0);
        expect(tile.row).toBeGreaterThanOrEqual(0);
        expect(tile.column + tile.width).toBeLessThanOrEqual(6);
        expect(tile.row + tile.height).toBeLessThanOrEqual(6);
      }
    }
  });

  it('splits photos into pages of six', () => {
    const ids = Array.from({ length: 14 }, (_, index) => String(index));
    expect(toPages(ids).map((page) => page.length)).toEqual([6, 6, 2]);
    expect(toPages([])).toEqual([]);
  });

  it('words what was added', () => {
    expect(addedLabel(1)).toBe('added a photo');
    expect(addedLabel(12)).toBe('added 12 photos');
  });

  it('says Yesterday for yesterday', () => {
    const now = new Date(2026, 11, 5, 12);
    expect(feedTime(new Date(2026, 11, 4, 9).toISOString(), now)).toBe('Yesterday');
  });

  it('crops toward the faces, and to the middle without them', () => {
    const face = {
      imageWidth: 2000,
      imageHeight: 1000,
      boundingBoxX1: 1700,
      boundingBoxX2: 1900,
      boundingBoxY1: 400,
      boundingBoxY2: 600,
    } as AssetFaceResponseDto;
    // a square tile on a wide photo: the faces are near the right edge
    expect(facePosition([face], 100, 100)).toBe('100% 50%');
    expect(facePosition([], 100, 100)).toBeUndefined();
    expect(facePosition([face], 0, 0)).toBeUndefined();
  });
});
