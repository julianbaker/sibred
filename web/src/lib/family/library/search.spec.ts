import {
  addTerm,
  buildRequest,
  cityPlaces,
  combineRanges,
  inRange,
  isNarrowed,
  isSearching,
  matchScore,
  orderAssets,
  parseDate,
  placeTarget,
  removeTerm,
  runSearch,
  sortedTerms,
  suggest,
  type SearchTarget,
} from '#lib/family/library/search.ts';
import { AssetTypeEnum, AssetVisibility, searchAssets, type AssetResponseDto } from '@immich/sdk';

vi.mock('@immich/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@immich/sdk')>()),
  searchAssets: vi.fn(),
  searchSmart: vi.fn(),
}));

const person = (id: string): SearchTarget => ({ kind: 'person', value: id, title: id });
const country = (name: string): SearchTarget => ({ kind: 'country', value: name, title: name });
const city = (name: string): SearchTarget => ({ kind: 'city', value: name, title: name });

describe('tags', () => {
  it('people add up, and the same one twice is one', () => {
    const terms = addTerm(addTerm([], person('a')), person('b'));
    expect(terms.map((term) => term.value)).toEqual(['a', 'b']);
    expect(addTerm(terms, person('a'))).toBe(terms);
  });

  it('a new country replaces the country and any city', () => {
    const terms = addTerm(addTerm(addTerm([], person('a')), country('France')), city('Paris'));
    expect(terms.map((term) => term.value)).toEqual(['a', 'France', 'Paris']);
    expect(addTerm(terms, country('Spain')).map((term) => term.value)).toEqual(['a', 'Spain']);
  });

  it('a new city replaces the city only', () => {
    const terms = addTerm(addTerm([], country('France')), city('Paris'));
    expect(addTerm(terms, city('Lyon')).map((term) => term.value)).toEqual(['France', 'Lyon']);
  });

  it('taking the country off takes its city too', () => {
    const terms = [person('a'), country('France'), city('Paris')];
    expect(removeTerm(terms, country('France')).map((term) => term.value)).toEqual(['a']);
    expect(removeTerm(terms, city('Paris')).map((term) => term.value)).toEqual(['a', 'France']);
  });

  it('shows people first, then places, then the rest', () => {
    const words: SearchTarget = { kind: 'smart', value: 'beach', title: 'beach' };
    expect(sortedTerms([words, city('Paris'), person('a')]).map((term) => term.kind)).toEqual([
      'person',
      'city',
      'smart',
    ]);
  });
});

describe('parseDate', () => {
  it('reads a year and a month with a year', () => {
    expect(parseDate('2019')).toEqual({ kind: 'year', value: '2019', title: '2019' });
    expect(parseDate('jul 2019')).toEqual({ kind: 'month', value: '2019-07', title: 'July 2019' });
    expect(parseDate('March 2021')).toEqual({ kind: 'month', value: '2021-03', title: 'March 2021' });
  });

  it('leaves anything else as words', () => {
    expect(parseDate('beach')).toBeNull();
    expect(parseDate('ju 2019')).toBeNull();
    expect(parseDate('12345')).toBeNull();
  });
});

describe('matchScore', () => {
  it('finds a name by any word, in any order, ignoring accents', () => {
    expect(matchScore('John Smith', 'smith')).toBeGreaterThan(0);
    expect(matchScore('John Smith', 'jon smi')).toBeGreaterThan(0);
    expect(matchScore('José Núñez', 'jose nunez')).toBeGreaterThan(0);
    expect(matchScore('John Smith', 'mrs smith')).toBe(0);
  });

  it('allows one typo in a word of three letters or more', () => {
    expect(matchScore('Katherine', 'katharine')).toBeGreaterThan(0);
    expect(matchScore('Ana', 'xyz')).toBe(0);
  });

  it('ranks the name starting with the words first', () => {
    expect(matchScore('Ann Lee', 'ann')).toBeGreaterThan(matchScore('Joanna Ann', 'ann'));
  });
});

describe('suggest', () => {
  const sources = {
    people: [
      { id: 'p1', name: 'Ivy Stone', faceCount: 40, isPet: false },
      { id: 'p2', name: 'Ivor Hale', faceCount: 5, isPet: false },
    ],
    places: [
      { name: 'France', kind: 'country' as const },
      ...cityPlaces([
        { city: 'Paris', state: 'Île-de-France', country: 'France' },
        { city: 'Parma', state: 'Emilia-Romagna', country: 'Italy' },
      ]),
    ],
    tags: [{ id: 't1', value: 'Holidays/Cornwall' }],
  };

  it('suggests people, places, tags and a date as typed', () => {
    expect(suggest('iv', [], sources).map((item) => item.target.value)).toEqual(['p1', 'p2']);
    expect(suggest('par', [], sources).map((item) => item.target.title)).toEqual(['Paris', 'Parma']);
    expect(suggest('corn', [], sources).map((item) => item.target.title)).toEqual(['Holidays/Cornwall']);
    expect(suggest('2019', [], sources).map((item) => item.target.kind)).toEqual(['year']);
  });

  it('leaves out what is already a tag', () => {
    expect(suggest('ivy stone', [person('p1')], sources)).toEqual([]);
  });

  it('suggests cities only within the country chosen', () => {
    expect(suggest('par', [country('France')], sources).map((item) => item.target.title)).toEqual(['Paris']);
  });

  it('labels cities within the chosen country against that country only', () => {
    const places = [
      { name: 'Iceland', kind: 'country' as const },
      ...cityPlaces([
        { city: 'Laugar', state: 'Northeast', country: 'Iceland' },
        { city: 'Laugar', state: 'Texas', country: 'United States' },
      ]),
    ];
    expect(suggest('laugar', [], { people: [], places, tags: [] }).map((item) => item.target.title)).toEqual([
      'Laugar, Iceland',
      'Laugar, United States',
    ]);
    expect(
      suggest('laugar', [country('United States')], { people: [], places, tags: [] }).map((item) => item.target.title),
    ).toEqual(['Laugar']);
  });

  it('tells cities of one name apart by country, then by state', () => {
    const labels = cityPlaces([
      { city: 'Paris', state: 'Île-de-France', country: 'France' },
      { city: 'Paris', state: 'Texas', country: 'United States of America' },
      { city: 'Paris', state: 'Arkansas', country: 'United States of America' },
      { city: 'Springfield', state: null, country: 'Australia' },
      { city: 'Springfield', state: 'Illinois', country: 'United States of America' },
      { city: 'Springfield', state: 'Missouri', country: 'United States of America' },
      { city: 'Lyon', state: 'Auvergne-Rhône-Alpes', country: 'France' },
    ]).map((place) => place.name);
    expect(labels).toEqual([
      'Paris, France',
      'Paris, Texas',
      'Paris, Arkansas',
      'Springfield, Australia',
      'Springfield, Illinois',
      'Springfield, Missouri',
      'Lyon',
    ]);
  });

  it('keeps two cities of one name as two suggestions that filter to their own place', () => {
    const paris = cityPlaces([
      { city: 'Paris', state: 'Île-de-France', country: 'France' },
      { city: 'Paris', state: 'Texas', country: 'United States of America' },
    ]);
    const found = suggest('paris', [], { people: [], places: paris, tags: [] });
    expect(found.map((item) => item.target.title)).toEqual(['Paris, France', 'Paris, United States of America']);
    expect(new Set(found.map((item) => item.target.value)).size).toBe(2);
    expect(
      suggest('paris texas', [], { people: [], places: paris, tags: [] }).map((item) => item.target.title)[0],
    ).toBe('Paris, United States of America');
    const { filters } = buildRequest({
      terms: [found[1].target],
      text: '',
      kind: 'all',
      bookmarks: false,
    });
    expect(filters).toMatchObject({ city: 'Paris', state: 'Texas', country: 'United States of America' });
    // a place with no state asks for none, so it doesn't also find the cities of the same name that have one
    const [noState] = cityPlaces([{ city: 'Oslo', state: null, country: 'Norway' }]);
    expect(
      buildRequest({ terms: [placeTarget(noState)], text: '', kind: 'all', bookmarks: false }).filters,
    ).toMatchObject({ city: 'Oslo', state: null, country: 'Norway' });
  });

  it('suggests nothing for nothing typed', () => {
    expect(suggest('  ', [], sources)).toEqual([]);
  });
});

describe('buildRequest', () => {
  const base = { terms: [], text: '', kind: 'all' as const, bookmarks: false };

  it('asks for everything with all the people, in the place, of the kind', () => {
    const { filters, words } = buildRequest({
      ...base,
      terms: [person('a'), person('b'), country('France'), city('Paris'), { kind: 'tag', value: 't1', title: 'x' }],
      kind: 'videos',
      bookmarks: true,
    });
    expect(filters).toMatchObject({
      personIds: ['a', 'b'],
      tagIds: ['t1'],
      country: 'France',
      city: 'Paris',
      type: AssetTypeEnum.Video,
      isFavorite: true,
    });
    expect(words).toBe('');
  });

  it('joins the words in tags with the words typed', () => {
    const { words } = buildRequest({
      ...base,
      terms: [{ kind: 'smart', value: 'beach', title: 'beach' }],
      text: ' dog ',
    });
    expect(words).toBe('dog beach');
  });

  it('leaves the kind and bookmarks off when they are not asked for', () => {
    const { filters } = buildRequest(base);
    expect(filters.type).toBeUndefined();
    expect(filters.isFavorite).toBeUndefined();
  });

  it('turns a month into a local-date range wide enough for any offset', () => {
    const request = buildRequest({ ...base, terms: [{ kind: 'month', value: '2019-03', title: 'March 2019' }] });
    expect(request.range).toEqual(['2019-03-01T00:00:00.000Z', '2019-04-01T00:00:00.000Z']);
    expect(inRange({ localDateTime: '2019-03-01T00:00:00.000Z' }, request.range)).toBe(true);
    expect(inRange({ localDateTime: '2019-03-31T23:59:59.000Z' }, request.range)).toBe(true);
    expect(inRange({ localDateTime: '2019-04-01T00:00:00.000Z' }, request.range)).toBe(false);
    expect(inRange({ localDateTime: '2019-02-28T23:59:59.000Z' }, request.range)).toBe(false);
  });

  it('keeps only where several periods overlap', () => {
    const range = combineRanges([
      { kind: 'year', value: '2019', title: '2019' },
      { kind: 'month', value: '2019-03', title: 'March 2019' },
    ]);
    expect(range).toEqual(['2019-03-01T00:00:00.000Z', '2019-04-01T00:00:00.000Z']);
    expect(combineRanges([person('a')])).toBeNull();
  });
});

describe('isNarrowed', () => {
  it('is true for a tag, words, or Photos / Videos, and false for All Items', () => {
    expect(isNarrowed({ terms: [], text: '', kind: 'all' })).toBe(false);
    expect(isNarrowed({ terms: [person('a')], text: '', kind: 'all' })).toBe(true);
    expect(isNarrowed({ terms: [], text: ' beach', kind: 'all' })).toBe(true);
    expect(isNarrowed({ terms: [], text: '  ', kind: 'all' })).toBe(false);
    expect(isNarrowed({ terms: [], text: '', kind: 'photos' })).toBe(true);
  });
});

describe('isSearching', () => {
  it('is true for a tag or words only: Photos / Videos alone keeps the timeline', () => {
    expect(isSearching({ terms: [], text: '' })).toBe(false);
    expect(isSearching({ terms: [person('a')], text: '' })).toBe(true);
    expect(isSearching({ terms: [], text: 'beach' })).toBe(true);
    expect(isSearching({ terms: [], text: '  ' })).toBe(false);
  });
});

describe('orderAssets', () => {
  const asset = (id: string, localDateTime: string, createdAt: string) =>
    ({ id, localDateTime, createdAt }) as AssetResponseDto;
  const assets = [
    asset('a', '2020-01-01T00:00:00.000Z', '2023-01-01T00:00:00.000Z'),
    asset('b', '2022-01-01T00:00:00.000Z', '2021-01-01T00:00:00.000Z'),
    asset('c', '2021-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'),
  ];

  it('orders by when taken, either way', () => {
    expect(orderAssets(assets, 'captured', 'desc').map((item) => item.id)).toEqual(['b', 'c', 'a']);
    expect(orderAssets(assets, 'captured', 'asc').map((item) => item.id)).toEqual(['a', 'c', 'b']);
  });

  it('orders by when added', () => {
    expect(orderAssets(assets, 'added', 'desc').map((item) => item.id)).toEqual(['a', 'c', 'b']);
  });

  it('leaves the list it was given alone', () => {
    const before = assets.map((item) => item.id);
    orderAssets(assets, 'captured', 'asc');
    expect(assets.map((item) => item.id)).toEqual(before);
  });
});

describe('runSearch', () => {
  it('searches Timeline and Archived photos, so the family’s archived photos stay findable', async () => {
    const found = (id: string) => ({
      assets: { items: [{ id, localDateTime: '2020-01-01T00:00:00.000Z' }], nextPage: null },
    });
    vi.mocked(searchAssets).mockImplementation(((args: { metadataSearchDto: { visibility?: AssetVisibility } }) =>
      Promise.resolve(
        args.metadataSearchDto.visibility === AssetVisibility.Archive ? found('archived') : found('timeline'),
      )) as never);

    const { assets, truncated } = await runSearch(
      buildRequest({ terms: [], text: '', kind: 'all', bookmarks: false }),
      { smartSearch: false },
    );

    expect(assets.map(({ id }) => id).toSorted()).toEqual(['archived', 'timeline']);
    expect(truncated).toBe(false);
    const asked = vi.mocked(searchAssets).mock.calls.map(([args]) => args.metadataSearchDto.visibility);
    expect(asked).toEqual([AssetVisibility.Timeline, AssetVisibility.Archive]);
  });
});
