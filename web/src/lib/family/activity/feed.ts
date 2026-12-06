// family fork: Activity, the mobile app's Feed (P152, renamed P160) in the web app (P147 part 2). The logic here is
// the app's (src/lib/feed.ts, src/components/feed-post.tsx), so a post looks the same in both.
import type { AssetFaceResponseDto, FamilyCommentResponseDto, FamilyFeedItemDto } from '@immich/sdk';

export const PAGE_SIZE = 20;
/** Photos per mosaic page. */
export const PER_PAGE = 6;

/** The browser's time zone: the server decides "today" (and so how uploads group) in it. */
export const timeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
When something happened, as a list in Messages or Mail words it: the time today, "Yesterday", the weekday within a
week, then the date (with the year once it isn't this year).
*/
export const feedTime = (iso: string, now = new Date()) => {
  const date = new Date(iso);
  const startOfDay = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days <= 0) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  if (days === 1) {
    return 'Yesterday';
  }
  if (days < 7) {
    return date.toLocaleDateString(undefined, { weekday: 'long' });
  }
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
};

const counted = (count: number, noun: string) => (count === 1 ? `a ${noun}` : `${count.toLocaleString()} ${noun}s`);

/** "added 12 photos", "added a video", "added 3 photos and a video" (P163): `count` is photos and videos together. */
export const addedLabel = (count: number, videos = 0) => {
  const photos = count - videos;
  if (videos <= 0) {
    return `added ${counted(count, 'photo')}`;
  }
  return photos > 0
    ? `added ${counted(photos, 'photo')} and ${counted(videos, 'video')}`
    : `added ${counted(videos, 'video')}`;
};

/** A video's length as Immich's grid shows it: 0:42, 05:42, 1:05:42. */
export const videoLength = (milliseconds: number) => {
  const total = Math.floor(milliseconds / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`;
  }
  return total < 60 ? `0:${seconds}` : `${String(minutes).padStart(2, '0')}:${seconds}`;
};

export type Commenter = { userId: string | null; userName: string | null };

/**
A comment post's header after the first name (P162, owner 2026-12-05): "commented", "and Mom commented", "and 2 others
commented". `commenters` are the post's writers, latest first; the first is the one named.
*/
export const commentedBy = (commenters: Commenter[]): { second?: string; others?: number } => {
  if (commenters.length === 2) {
    return { second: commenters[1].userName ?? 'Someone' };
  }
  return commenters.length > 2 ? { others: commenters.length - 1 } : {};
};

/**
A comment post as it stands with the photo's comments loaded (P162): the comments of its day still there, so a deleted
latest comment hands the post to the one before it, and a post whose comments are all gone goes (B231). The day is
the post's first comment to its latest, as the server grouped them. Undefined while the photo's comments aren't loaded.
*/
export const commentPost = (item: FamilyFeedItemDto, loaded: FamilyCommentResponseDto[] | undefined) => {
  if (!loaded || !item.startedAt) {
    return;
  }
  const from = Date.parse(item.startedAt);
  const to = Date.parse(item.createdAt);
  const comments = loaded
    .filter((comment) => {
      const at = Date.parse(comment.createdAt);
      return at >= from && at <= to;
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const commenters: Commenter[] = [];
  for (const { userId, userName } of comments) {
    if (commenters.every((commenter) => commenter.userId !== userId)) {
      commenters.push({ userId, userName });
    }
  }
  return { latest: comments.at(0), commenters };
};

/** Splits a post's photos into pages of up to six. */
export const toPages = (ids: string[]) => {
  const pages: string[][] = [];
  for (let index = 0; index < ids.length; index += PER_PAGE) {
    pages.push(ids.slice(index, index + PER_PAGE));
  }
  return pages;
};

/** A tile on a 6 × 6 grid: column, row, columns wide, rows tall. */
type Cell = [number, number, number, number];

/**
Bento layouts for a page of 1 to 6 photos (owner 2026-12-04: tiles of different sizes and places, not a plain
grid). Each fills the 6 × 6 grid exactly once.
*/
export const TEMPLATES: Record<number, Cell[][]> = {
  1: [[[0, 0, 6, 6]]],
  2: [
    [
      [0, 0, 3, 6],
      [3, 0, 3, 6],
    ],
    [
      [0, 0, 4, 6],
      [4, 0, 2, 6],
    ],
    [
      [0, 0, 6, 4],
      [0, 4, 6, 2],
    ],
    [
      [0, 0, 6, 3],
      [0, 3, 6, 3],
    ],
  ],
  3: [
    [
      [0, 0, 4, 6],
      [4, 0, 2, 3],
      [4, 3, 2, 3],
    ],
    [
      [0, 0, 6, 4],
      [0, 4, 3, 2],
      [3, 4, 3, 2],
    ],
    [
      [0, 0, 3, 6],
      [3, 0, 3, 4],
      [3, 4, 3, 2],
    ],
  ],
  4: [
    [
      [0, 0, 4, 4],
      [4, 0, 2, 2],
      [4, 2, 2, 2],
      [0, 4, 6, 2],
    ],
    [
      [0, 0, 6, 3],
      [0, 3, 2, 3],
      [2, 3, 2, 3],
      [4, 3, 2, 3],
    ],
    [
      [0, 0, 4, 6],
      [4, 0, 2, 2],
      [4, 2, 2, 2],
      [4, 4, 2, 2],
    ],
    [
      [0, 0, 4, 3],
      [4, 0, 2, 3],
      [0, 3, 2, 3],
      [2, 3, 4, 3],
    ],
  ],
  5: [
    [
      [0, 0, 4, 4],
      [4, 0, 2, 2],
      [4, 2, 2, 2],
      [0, 4, 3, 2],
      [3, 4, 3, 2],
    ],
    [
      [0, 0, 3, 3],
      [3, 0, 3, 3],
      [0, 3, 2, 3],
      [2, 3, 2, 3],
      [4, 3, 2, 3],
    ],
    [
      [0, 0, 4, 3],
      [4, 0, 2, 3],
      [0, 3, 2, 3],
      [2, 3, 2, 3],
      [4, 3, 2, 3],
    ],
  ],
  6: [
    [
      [0, 0, 4, 4],
      [4, 0, 2, 2],
      [4, 2, 2, 2],
      [0, 4, 2, 2],
      [2, 4, 2, 2],
      [4, 4, 2, 2],
    ],
    [
      [0, 0, 3, 4],
      [3, 0, 3, 2],
      [3, 2, 3, 2],
      [0, 4, 2, 2],
      [2, 4, 2, 2],
      [4, 4, 2, 2],
    ],
    [
      [0, 0, 6, 2],
      [0, 2, 3, 2],
      [3, 2, 3, 2],
      [0, 4, 2, 2],
      [2, 4, 2, 2],
      [4, 4, 2, 2],
    ],
    [
      [0, 0, 2, 2],
      [2, 0, 4, 4],
      [0, 2, 2, 2],
      [0, 4, 2, 2],
      [2, 4, 2, 2],
      [4, 4, 2, 2],
    ],
  ],
};

/** A number from 0 to 1 that is always the same for the same text (FNV-1a, then one round of mixing). */
export const stableRandom = (text: string) => {
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ (text.codePointAt(index) ?? 0), 16_777_619);
  }
  hash = Math.imul(hash ^ (hash >>> 15), 2_246_822_507);
  hash = Math.imul(hash ^ (hash >>> 13), 3_266_489_909);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4_294_967_296;
};

export type Tile = { column: number; row: number; width: number; height: number; big: boolean };

/**
Where each of a page's photos sits on the 6 × 6 grid, and whether its tile is big. The layout is chosen at random,
then flipped sideways and upside down at random, but from the post and the page, so a page looks the same every
time it shows (and the same as in the app).
*/
export const mosaic = (count: number, seed: string): Tile[] => {
  const options = TEMPLATES[Math.min(Math.max(count, 1), PER_PAGE)];
  const cells = options[Math.floor(stableRandom(seed) * options.length)];
  const flipX = stableRandom(`${seed}:x`) < 0.5;
  const flipY = stableRandom(`${seed}:y`) < 0.5;
  return cells.map(([column, row, width, height]) => ({
    column: flipX ? 6 - column - width : column,
    row: flipY ? 6 - row - height : row,
    width,
    height,
    big: width * height >= 12,
  }));
};

/**
Where a photo sits in a tile it fills, so its faces show rather than the middle of it (P158): the middle of all its
faces, as near the tile's middle as the photo allows. A position along each axis, as CSS's object-position takes
it. No faces, or no size yet: undefined (the middle).
*/
export const facePosition = (faces: AssetFaceResponseDto[] | undefined, tileWidth: number, tileHeight: number) => {
  const face = faces?.[0];
  if (!faces || !face || face.imageWidth <= 0 || face.imageHeight <= 0 || tileWidth <= 0 || tileHeight <= 0) {
    return;
  }
  const { imageWidth, imageHeight } = face;
  const scale = Math.max(tileWidth / imageWidth, tileHeight / imageHeight);
  const axis = (from: number, to: number, image: number, tile: number) => {
    const overflow = image * scale - tile;
    if (overflow <= 0.5) {
      return '50%';
    }
    const middle = ((from + to) / 2) * scale;
    const offset = Math.min(Math.max(middle - tile / 2, 0), overflow);
    return `${Math.round((offset / overflow) * 100)}%`;
  };
  const left = axis(
    Math.min(...faces.map((f) => f.boundingBoxX1)),
    Math.max(...faces.map((f) => f.boundingBoxX2)),
    imageWidth,
    tileWidth,
  );
  const top = axis(
    Math.min(...faces.map((f) => f.boundingBoxY1)),
    Math.max(...faces.map((f) => f.boundingBoxY2)),
    imageHeight,
    tileHeight,
  );
  return `${left} ${top}`;
};

export const MAX_DOTS = 7;

/**
The page dots to show: every page up to MAX_DOTS; past that, a window of MAX_DOTS around the current page whose end
dots are small when more pages lie beyond them, as iOS's page control does with many pages.
*/
export const pageDots = (count: number, current: number) => {
  if (count <= MAX_DOTS) {
    return Array.from({ length: count }, (_, index) => ({ index, small: false }));
  }
  const start = Math.min(Math.max(current - Math.floor(MAX_DOTS / 2), 0), count - MAX_DOTS);
  return Array.from({ length: MAX_DOTS }, (_, offset) => {
    const index = start + offset;
    const small = (offset === 0 && index > 0) || (offset === MAX_DOTS - 1 && index < count - 1);
    return { index, small };
  });
};

type FeedPage = { items: FamilyFeedItemDto[]; nextCursor: string | null };

const isOlder = (item: FamilyFeedItemDto, than: FamilyFeedItemDto) =>
  item.createdAt < than.createdAt || (item.createdAt === than.createdAt && item.id < than.id);

/**
Activity after a refresh (B229): the first page as it is now, then the posts already shown below it, so the reader
keeps their place. Posts gone from the top are gone. With more new posts than a page holds, it starts again from the
top, as there'd be a gap.
*/
export const mergeRefresh = (shown: FeedPage, first: FeedPage): FeedPage => {
  const last = first.items.at(-1);
  if (!last || !first.nextCursor) {
    return first;
  }
  const fresh = new Set(first.items.map((item) => item.id));
  if (shown.items.every((item) => !fresh.has(item.id))) {
    return first;
  }
  return {
    items: [...first.items, ...shown.items.filter((item) => !fresh.has(item.id) && isOlder(item, last))],
    nextCursor: shown.nextCursor,
  };
};
