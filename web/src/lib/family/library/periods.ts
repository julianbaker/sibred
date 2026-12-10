// family fork: the Library's Months, Years and Decades views, as the mobile app's (immich-app src/lib/library-data.ts):
// one card per month, per year and per decade, each with a count and a photo from close to this time of year.
import type { AssetResponseDto } from '@immich/sdk';

export type PeriodView = 'months' | 'years' | 'decades';

export type Period = {
  /** "2019-03", "2019" or "2010". */
  key: string;
  title: string;
  count: number;
  /** The month whose photos supply the card's picture ("2019-03"). */
  coverMonth: string;
  /** A photo of the card, when the photos are already in hand; otherwise the page asks for coverMonth's first. */
  assetId?: string;
};

/** One month of photos: how many, and a photo of it if the photos are in hand. */
export type MonthEntry = { month: string; count: number; assetId?: string };

const monthKey = (text: string) => text.slice(0, 7);

/** From the timeline's buckets: a month each, with its count and no photo yet. */
export const monthsFromBuckets = (buckets: Array<{ timeBucket: string; count: number }>): MonthEntry[] => {
  const byMonth = new Map<string, number>();
  for (const bucket of buckets) {
    const month = monthKey(bucket.timeBucket);
    byMonth.set(month, (byMonth.get(month) ?? 0) + bucket.count);
  }
  return [...byMonth].map(([month, count]) => ({ month, count }));
};

/** From search results: the photos grouped by the month they were taken (their local date), the first photo kept. */
export const monthsFromAssets = (assets: Array<Pick<AssetResponseDto, 'id' | 'localDateTime'>>): MonthEntry[] => {
  const byMonth = new Map<string, MonthEntry>();
  for (const asset of assets) {
    const month = monthKey(asset.localDateTime);
    const entry = byMonth.get(month);
    if (entry) {
      entry.count++;
    } else {
      byMonth.set(month, { month, count: 1, assetId: asset.id });
    }
  }
  return [...byMonth.values()];
};

/** Months of the year apart, going the short way round (December and January are one apart). */
const monthDistance = (month: string, today: Date) => {
  const apart = Math.abs(Number(month.slice(5, 7)) - 1 - today.getMonth());
  return Math.min(apart, 12 - apart);
};

const formatTitle = (month: string) =>
  new Date(`${month}-15T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
The cards of a view, in the order chosen. A year's or decade's picture comes from its month nearest this time of year
(the newest such month), as Photos shows "this day in 1987"; a month's is its own first photo.
*/
export const buildPeriods = (
  entries: MonthEntry[],
  view: PeriodView,
  order: 'asc' | 'desc',
  today = new Date(),
): Period[] => {
  const keyOf = (month: string) =>
    view === 'months' ? month : view === 'years' ? month.slice(0, 4) : `${month.slice(0, 3)}0`;
  const groups = new Map<string, MonthEntry[]>();
  for (const entry of entries) {
    const key = keyOf(entry.month);
    const group = groups.get(key);
    if (group) {
      group.push(entry);
    } else {
      groups.set(key, [entry]);
    }
  }
  const periods: Period[] = [...groups].map(([key, group]) => {
    let cover = group[0];
    if (view !== 'months') {
      for (const entry of group) {
        const a = monthDistance(entry.month, today);
        const b = monthDistance(cover.month, today);
        if (a < b || (a === b && entry.month > cover.month)) {
          cover = entry;
        }
      }
    }
    return {
      key,
      title: view === 'months' ? formatTitle(key) : view === 'years' ? key : `${key}s`,
      count: group.reduce((sum, entry) => sum + entry.count, 0),
      coverMonth: cover.month,
      assetId: cover.assetId,
    };
  });
  periods.sort((a, b) => (order === 'asc' ? 1 : -1) * a.key.localeCompare(b.key));
  return periods;
};

/** "1 photo", "1,200 photos"; "videos" when the Library shows only videos. */
export const countLabel = (count: number, kind: 'all' | 'photos' | 'videos' = 'all') => {
  const noun = kind === 'videos' ? 'video' : 'photo';
  return `${count.toLocaleString()} ${count === 1 ? noun : `${noun}s`}`;
};
