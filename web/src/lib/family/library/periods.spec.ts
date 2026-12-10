import { buildPeriods, countLabel, monthsFromAssets, monthsFromBuckets } from '#lib/family/library/periods.ts';

const today = new Date(2026, 6, 10); // July

describe('monthsFromBuckets', () => {
  it('turns the timeline buckets into months with their counts', () => {
    expect(
      monthsFromBuckets([
        { timeBucket: '2024-03-01T00:00:00.000Z', count: 4 },
        { timeBucket: '2024-02-01', count: 2 },
      ]),
    ).toEqual([
      { month: '2024-03', count: 4 },
      { month: '2024-02', count: 2 },
    ]);
  });
});

describe('monthsFromAssets', () => {
  it('groups photos by the month they were taken and keeps the first of each', () => {
    expect(
      monthsFromAssets([
        { id: 'a', localDateTime: '2024-03-20T10:00:00.000Z' },
        { id: 'b', localDateTime: '2024-03-02T10:00:00.000Z' },
        { id: 'c', localDateTime: '2024-01-02T10:00:00.000Z' },
      ]),
    ).toEqual([
      { month: '2024-03', count: 2, assetId: 'a' },
      { month: '2024-01', count: 1, assetId: 'c' },
    ]);
  });
});

describe('buildPeriods', () => {
  const entries = [
    { month: '2021-02', count: 3 },
    { month: '2021-07', count: 1 },
    { month: '2019-12', count: 2 },
    { month: '2008-05', count: 5 },
  ];

  it('makes one card per month, newest first by default', () => {
    const months = buildPeriods(entries, 'months', 'desc', today);
    expect(months.map((period) => period.key)).toEqual(['2021-07', '2021-02', '2019-12', '2008-05']);
    expect(months[0]).toMatchObject({ title: expect.stringContaining('2021'), count: 1, coverMonth: '2021-07' });
  });

  it('makes one card per year, summing the months, with the photo nearest this time of year', () => {
    const years = buildPeriods(entries, 'years', 'desc', today);
    expect(years.map((period) => [period.key, period.count])).toEqual([
      ['2021', 4],
      ['2019', 2],
      ['2008', 5],
    ]);
    // July is nearest to today's month
    expect(years[0].coverMonth).toBe('2021-07');
  });

  it('makes one card per decade', () => {
    const decades = buildPeriods(entries, 'decades', 'desc', today);
    expect(decades.map((period) => [period.key, period.title, period.count])).toEqual([
      ['2020', '2020s', 4],
      ['2010', '2010s', 2],
      ['2000', '2000s', 5],
    ]);
  });

  it('can run oldest first', () => {
    expect(buildPeriods(entries, 'years', 'asc', today).map((period) => period.key)).toEqual(['2008', '2019', '2021']);
  });

  it('counts December and January as one month apart', () => {
    const cards = buildPeriods(
      [
        { month: '2020-09', count: 1 },
        { month: '2020-12', count: 1 },
      ],
      'years',
      'desc',
      new Date(2026, 0, 5),
    );
    expect(cards[0].coverMonth).toBe('2020-12');
  });
});

describe('countLabel', () => {
  it('says photo or photos', () => {
    expect(countLabel(1)).toBe('1 photo');
    expect(countLabel(1200)).toBe(`${(1200).toLocaleString()} photos`);
    expect(countLabel(1, 'videos')).toBe('1 video');
    expect(countLabel(2, 'videos')).toBe('2 videos');
  });
});
