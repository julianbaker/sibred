import {
  PER_PAGE,
  TEMPLATES,
  addedLabel,
  commentPost,
  commentedBy,
  facePosition,
  feedTime,
  mergeRefresh,
  mosaic,
  pageDots,
  toPages,
  videoLength,
} from '#lib/family/activity/feed.ts';
import { FamilyFeedItemType, type AssetFaceResponseDto, type FamilyCommentResponseDto } from '@immich/sdk';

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
    expect(addedLabel(1, 1)).toBe('added a video');
    expect(addedLabel(2, 2)).toBe('added 2 videos');
    expect(addedLabel(4, 1)).toBe('added 3 photos and a video');
    expect(addedLabel(3, 2)).toBe('added a photo and 2 videos');
    expect(addedLabel(1200, 0)).toBe('added 1,200 photos');
  });

  it('gives a video its length as the grid does', () => {
    expect(videoLength(0)).toBe('0:00');
    expect(videoLength(42_400)).toBe('0:42');
    expect(videoLength(342_000)).toBe('05:42');
    expect(videoLength(3_942_000)).toBe('1:05:42');
  });

  it('names who commented: one, two, or the first and how many others', () => {
    const ann = { userId: 'a', userName: 'Ann' };
    const bob = { userId: 'b', userName: 'Bob' };
    const cat = { userId: 'c', userName: 'Cat' };
    expect(commentedBy([ann])).toEqual({});
    expect(commentedBy([ann, bob])).toEqual({ second: 'Bob' });
    expect(commentedBy([ann, bob, cat])).toEqual({ others: 2 });
    expect(commentedBy([ann, { userId: null, userName: null }])).toEqual({ second: 'Someone' });
  });

  it('keeps a comment post to its day’s comments, the latest first, and lets it go when they are gone', () => {
    const item = {
      type: FamilyFeedItemType.Comment,
      id: 'c3',
      userId: 'b',
      userName: 'Bob',
      assetId: 'p',
      startedAt: '2026-12-01T18:00:00.000Z',
      createdAt: '2026-12-01T20:00:00.000Z',
    };
    const comment = (id: string, userId: string, createdAt: string): FamilyCommentResponseDto => ({
      id,
      userId,
      userName: userId.toUpperCase(),
      assetId: 'p',
      text: id,
      createdAt,
      canDelete: false,
    });
    const day = [
      comment('c1', 'b', '2026-12-01T18:00:00.000Z'),
      comment('c2', 'a', '2026-12-01T19:00:00.000Z'),
      comment('c3', 'b', '2026-12-01T20:00:00.000Z'),
    ];
    const other = [comment('c0', 'c', '2026-11-30T10:00:00.000Z'), comment('c4', 'c', '2026-12-02T10:00:00.000Z')];

    expect(commentPost(item, undefined)).toBeUndefined();
    const post = commentPost(item, [...other, ...day]);
    expect(post?.latest?.id).toBe('c3');
    expect(post?.commenters.map((commenter) => commenter.userId)).toEqual(['b', 'a']);
    // the latest deleted: the one before it takes the post
    expect(commentPost(item, [...other, day[0], day[1]])?.latest?.id).toBe('c2');
    // all of the day's gone: nothing left, whatever other days hold
    expect(commentPost(item, other)?.latest).toBeUndefined();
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

describe('pageDots', () => {
  it('shows every page up to seven', () => {
    expect(pageDots(3, 1)).toEqual([0, 1, 2].map((index) => ({ index, small: false })));
  });

  it('keeps seven dots around the current page, small at an edge with more beyond', () => {
    const atStart = pageDots(67, 0);
    expect(atStart.map((dot) => dot.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(atStart.map((dot) => dot.small)).toEqual([false, false, false, false, false, false, true]);
    const middle = pageDots(67, 30);
    expect(middle.map((dot) => dot.index)).toEqual([27, 28, 29, 30, 31, 32, 33]);
    expect(middle[0].small && middle[6].small).toBe(true);
    const atEnd = pageDots(67, 66);
    expect(atEnd.map((dot) => dot.index)).toEqual([60, 61, 62, 63, 64, 65, 66]);
    expect(atEnd.at(-1)!.small).toBe(false);
  });
});

describe('mergeRefresh', () => {
  const post = (id: string, createdAt: string) =>
    ({ id, createdAt, type: 'photos', userId: null, userName: null }) as never;
  const a = post('a', '2026-12-05T10:00:00.000Z');
  const b = post('b', '2026-12-04T10:00:00.000Z');
  const c = post('c', '2026-12-03T10:00:00.000Z');
  const d = post('d', '2026-12-02T10:00:00.000Z');
  const e = post('e', '2026-12-01T10:00:00.000Z');
  const n = post('n', '2026-12-06T10:00:00.000Z');

  it('puts what is new on top and keeps the posts already scrolled to', () => {
    const merged = mergeRefresh(
      { items: [a, b, c, d, e], nextCursor: 'after-e' },
      { items: [n, a, b], nextCursor: 'after-b' },
    );
    expect(merged.items.map((item: { id: string }) => item.id)).toEqual(['n', 'a', 'b', 'c', 'd', 'e']);
    expect(merged.nextCursor).toBe('after-e');
  });

  it('drops a post gone from the top', () => {
    const merged = mergeRefresh(
      { items: [a, b, c, d], nextCursor: 'after-d' },
      { items: [a, c], nextCursor: 'after-c' },
    );
    expect(merged.items.map((item: { id: string }) => item.id)).toEqual(['a', 'c', 'd']);
  });

  it('starts again with more new posts than a page', () => {
    const first = { items: [n], nextCursor: 'after-n' };
    expect(mergeRefresh({ items: [a, b], nextCursor: 'after-b' }, first)).toBe(first);
  });

  it('takes the whole feed when it fits in one page', () => {
    const first = { items: [n, a], nextCursor: null };
    expect(mergeRefresh({ items: [a, b, c], nextCursor: null }, first)).toBe(first);
  });
});
