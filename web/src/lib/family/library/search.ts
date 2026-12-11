// family fork: the Library's search, as the mobile app's (immich-app src/lib/search.ts, library-filters.ts): what can be
// searched for, the tags it becomes in the bar, and the request to the server's search for all of them together. The
// logic is plain functions so it can be tested; the state around it is in library-state.svelte.ts.
import {
  AssetOrder,
  AssetTypeEnum,
  AssetVisibility,
  searchAssets,
  searchSmart,
  type AssetResponseDto,
  type MetadataSearchDto,
  type SmartSearchDto,
} from '@immich/sdk';

export type SearchKind = 'person' | 'city' | 'country' | 'year' | 'month' | 'tag' | 'smart';
/** A city is told apart by its state and country: "Paris, France" is not "Paris, Texas". */
export type CityPlace = { city: string; state: string | null; country: string | null };
/**
What a search resolves to: a person, a place, a date, a tag, or words. `value` is what the server is asked with, except
for a city, whose `place` is (its `value` only tells one city from another).
*/
export type SearchTarget = { kind: SearchKind; value: string; title: string; place?: CityPlace };

export const targetId = (target: SearchTarget) => `${target.kind}:${target.value}`;
export const sameTarget = (a: SearchTarget, b: SearchTarget) => a.kind === b.kind && a.value === b.value;

/** People first, then places, then the rest, as the tags are read. */
export const kindRank = (kind: SearchKind) => (kind === 'person' ? 0 : kind === 'country' || kind === 'city' ? 1 : 2);
export const sortedTerms = (terms: SearchTarget[]) => [...terms].sort((a, b) => kindRank(a.kind) - kindRank(b.kind));

/**
Adds a tag. People add up. Places go country, then city within it (owner 2026-12-02): a new country takes the place of
the one before and of any city; a new city takes the place of the city before.
*/
export const addTerm = (terms: SearchTarget[], target: SearchTarget): SearchTarget[] => {
  if (terms.some((term) => sameTarget(term, target))) {
    return terms;
  }
  const replaces = (term: SearchTarget) => {
    if (target.kind === 'country') {
      return term.kind === 'country' || term.kind === 'city';
    }
    return target.kind === 'city' && term.kind === 'city';
  };
  const kept = terms.filter((term) => !replaces(term));
  return [...kept, target];
};

/** Takes a tag off; taking the country off takes its city too. */
export const removeTerm = (terms: SearchTarget[], target: SearchTarget): SearchTarget[] =>
  terms.filter((term) => !sameTarget(term, target) && !(target.kind === 'country' && term.kind === 'city'));

// ---- dates

const monthName = (month: number) => new Date(2000, month, 1).toLocaleDateString('en-US', { month: 'long' });

/** "2019", "July 2019", "jul 2019" become date targets; anything else is not a date. */
export const parseDate = (text: string): SearchTarget | null => {
  const query = text.trim().toLowerCase();
  const year = /^(\d{4})$/.exec(query);
  if (year) {
    return { kind: 'year', value: year[1], title: year[1] };
  }
  const monthYear = /^([a-z]+)\s+(\d{4})$/.exec(query);
  if (monthYear && monthYear[1].length >= 3) {
    const month = Array.from({ length: 12 }, (_, index) => monthName(index)).findIndex((name) =>
      name.toLowerCase().startsWith(monthYear[1].slice(0, 3)),
    );
    if (month !== -1) {
      return {
        kind: 'month',
        value: `${monthYear[2]}-${String(month + 1).padStart(2, '0')}`,
        title: `${monthName(month)} ${monthYear[2]}`,
      };
    }
  }
  return null;
};

// ---- matching names forgivingly: any word, any order, accents and small typos ignored

const fold = (text: string) => text.normalize('NFD').replaceAll(/[̀-ͯ]/g, '').toLowerCase().trim();

/** At most one edit (a letter added, missing or changed) between two words. */
const nearlyEqual = (a: string, b: string) => {
  if (Math.abs(a.length - b.length) > 1) {
    return false;
  }
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) {
      return false;
    }
    if (a.length > b.length) {
      i++;
    } else if (b.length > a.length) {
      j++;
    } else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
};

/**
How well a name matches what's typed: 0 is no match, higher is better. Every typed word must match a word of the
name: at its start (best), inside it, or, for words of three letters or more, with one typo. "jon smi", "smith" and
"mrs smith" all find "John Smith".
*/
export const matchScore = (name: string, query: string) => {
  const words = fold(name)
    .split(/[\s\-']+/)
    .filter(Boolean);
  const typed = fold(query).split(/\s+/).filter(Boolean);
  if (typed.length === 0 || words.length === 0) {
    return 0;
  }
  let score = 0;
  for (const part of typed) {
    let best = 0;
    for (const word of words) {
      if (word === part) {
        best = Math.max(best, 4);
      } else if (word.startsWith(part)) {
        best = Math.max(best, 3);
      } else if (part.length >= 3 && word.includes(part)) {
        best = Math.max(best, 2);
      } else if (
        part.length >= 3 &&
        (nearlyEqual(word, part) ||
          nearlyEqual(word.slice(0, part.length), part) ||
          nearlyEqual(word.slice(0, part.length + 1), part))
      ) {
        best = Math.max(best, 1);
      }
    }
    if (best === 0) {
      return 0;
    }
    score += best;
  }
  // the whole name starting with what's typed ranks first
  return score + (fold(name).startsWith(fold(query)) ? 2 : 0);
};

// ---- suggestions

/** A country, or a city with the label that tells it from cities of the same name (see `cityPlaces`). */
export type Place = { name: string; kind: 'city' | 'country'; place?: CityPlace };
export type NamedPerson = { id: string; name: string; faceCount: number; isPet: boolean };
export type TagInfo = { id: string; value: string };
export type Suggestion = { target: SearchTarget; person?: NamedPerson };

const cityKey = ({ city, state, country }: CityPlace) => JSON.stringify([city, state, country]);

/**
The cities of the Library as places. A name that only one place has is the city alone; a name shared by places in
different countries adds the country ("Paris, France"); places that share the country too add the state ("Paris,
Texas" is told from "Paris, Arkansas"), or the country when one of them has no state.
*/
export const cityPlaces = (cities: CityPlace[]): Place[] => {
  const byName = new Map<string, CityPlace[]>();
  for (const city of cities) {
    byName.set(city.city, [...(byName.get(city.city) ?? []), city]);
  }
  return cities.map((place) => {
    const sameName = byName.get(place.city)!;
    const sameCountry = sameName.filter((other) => other.country === place.country);
    const detail =
      sameName.length === 1 ? null : sameCountry.length === 1 ? place.country : (place.state ?? place.country);
    return { name: detail ? `${place.city}, ${detail}` : place.city, kind: 'city' as const, place };
  });
};

/** What picking a place adds to the bar. */
export const placeTarget = (place: Place): SearchTarget =>
  place.kind === 'city' && place.place
    ? { kind: 'city', value: cityKey(place.place), title: place.name, place: place.place }
    : { kind: place.kind, value: place.name, title: place.name };

/** A city matches on its whole place too, so "paris texas" finds "Paris, Texas" however the list labels it. */
export const placeScore = (place: Place, text: string) =>
  Math.max(
    matchScore(place.name, text),
    place.place
      ? matchScore([place.place.city, place.place.state, place.place.country].filter(Boolean).join(' '), text)
      : 0,
  );

/** Suggestions for what's typed that match forgivingly, leaving out what's already a tag. */
export const suggest = (
  query: string,
  terms: SearchTarget[],
  sources: { people: NamedPerson[]; places: Place[]; tags: TagInfo[] },
): Suggestion[] => {
  const text = query.trim();
  if (!text) {
    return [];
  }
  const taken = new Set(terms.map((term) => targetId(term)));
  const date = parseDate(text);
  const people = sources.people
    .map((person) => ({ person, score: matchScore(person.name, text) }))
    .filter(({ person, score }) => score > 0 && !taken.has(`person:${person.id}`))
    .sort((a, b) => b.score - a.score || b.person.faceCount - a.person.faceCount)
    .slice(0, 8)
    .map(({ person }) => ({ target: { kind: 'person' as const, value: person.id, title: person.name }, person }));
  // a city only within the country applied, if there is one: places go country, then city within it
  const country = terms.find((term) => term.kind === 'country')?.value;
  const inCountry = sources.places.filter(
    (place) => !(country && place.kind === 'city') || place.place?.country === country,
  );
  // within a country, cities are labeled against that country's cities only
  const places = (
    country
      ? [
          ...inCountry.filter((place) => place.kind === 'country'),
          ...cityPlaces(inCountry.flatMap((place) => (place.kind === 'city' && place.place ? [place.place] : []))),
        ]
      : inCountry
  )
    .map((place) => ({ place, score: placeScore(place, text) }))
    .filter(({ place, score }) => score > 0 && !taken.has(targetId(placeTarget(place))))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ place }) => ({ target: placeTarget(place) }));
  // a tag matches on any part of its path ("Holidays/Cornwall" for "corn")
  const tags = sources.tags
    .map((tag) => ({ tag, score: matchScore(tag.value.replaceAll('/', ' '), text) }))
    .filter(({ tag, score }) => score > 0 && !taken.has(`tag:${tag.id}`))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ tag }) => ({ target: { kind: 'tag' as const, value: tag.id, title: tag.value } }));
  return [
    ...people,
    ...places,
    ...tags,
    ...(date && !taken.has(targetId(date)) ? [{ target: date as SearchTarget }] : []),
  ];
};

// ---- the request: every tag together

export type LibraryKind = 'all' | 'photos' | 'videos';

export type LibraryQuery = {
  terms: SearchTarget[];
  /** Typed in the field, not yet a tag: it narrows too. */
  text: string;
  kind: LibraryKind;
  bookmarks: boolean;
};

/** Do tags or words narrow the Library, so that it must come from a search rather than the timeline? */
export const isSearching = ({ terms, text }: Pick<LibraryQuery, 'terms' | 'text'>) =>
  terms.length > 0 || text.trim() !== '';

/** Does anything narrow the Library, Photos / Videos included (the timeline and its months filter those themselves)? */
export const isNarrowed = ({ terms, text, kind }: Pick<LibraryQuery, 'terms' | 'text' | 'kind'>) =>
  terms.length > 0 || text.trim() !== '' || kind !== 'all';

// The Library groups photos by their local capture date (`localDateTime`: the wall clock where they were taken). The
// server's takenAfter/takenBefore compare the UTC instant and takenBefore is inclusive. So a period is a half-open
// interval [start, end) of local dates: the request is widened by the largest UTC offset either way, and the answers
// are kept only when their own local date is inside the interval.
const MAX_OFFSET_MS = 14 * 3_600_000;
/** [start, end) as local wall-clock ISO strings (end excluded). They compare correctly as text. */
export type LocalRange = [string, string];

const localRange = (term: SearchTarget): LocalRange => {
  if (term.kind === 'year') {
    const year = Number(term.value);
    return [`${year}-01-01T00:00:00.000Z`, `${year + 1}-01-01T00:00:00.000Z`];
  }
  const [year, month] = term.value.split('-').map(Number);
  return [new Date(Date.UTC(year, month - 1, 1)).toISOString(), new Date(Date.UTC(year, month, 1)).toISOString()];
};

/** The overlap of several periods (null when none was asked for). */
export const combineRanges = (terms: SearchTarget[]): LocalRange | null => {
  const ranges = terms.filter((term) => term.kind === 'year' || term.kind === 'month').map((term) => localRange(term));
  if (ranges.length === 0) {
    return null;
  }
  // ISO text compares correctly: the latest start, the earliest end
  return [
    ranges
      .map(([start]) => start)
      .sort()
      .at(-1)!,
    ranges.map(([, end]) => end).sort()[0],
  ];
};

const requestBounds = ([start, end]: LocalRange) => ({
  takenAfter: new Date(Date.parse(start) - MAX_OFFSET_MS).toISOString(),
  // takenBefore is inclusive: one millisecond short of the widened end
  takenBefore: new Date(Date.parse(end) + MAX_OFFSET_MS - 1).toISOString(),
});

export const inRange = (asset: Pick<AssetResponseDto, 'localDateTime'>, range: LocalRange | null) =>
  !range || (asset.localDateTime >= range[0] && asset.localDateTime < range[1]);

export type SearchRequest = {
  /** The words searched by meaning (a smart search), or none. */
  words: string;
  filters: MetadataSearchDto & SmartSearchDto;
  range: LocalRange | null;
};

/** What to ask the server for: the photos with all its people, in its place, time and tags, of its kind. */
export const buildRequest = ({ terms, text, kind, bookmarks }: LibraryQuery): SearchRequest => {
  const filters: MetadataSearchDto & SmartSearchDto = {};
  const personIds = terms.filter((term) => term.kind === 'person').map((term) => term.value);
  if (personIds.length > 0) {
    filters.personIds = personIds;
  }
  const tagIds = terms.filter((term) => term.kind === 'tag').map((term) => term.value);
  if (tagIds.length > 0) {
    filters.tagIds = tagIds;
  }
  for (const term of terms) {
    if (term.kind === 'city') {
      // the whole place, so Paris, France doesn't also find Paris, Texas
      filters.city = term.place?.city ?? term.value;
      if (term.place) {
        filters.state = term.place.state;
        filters.country = term.place.country;
      }
    } else if (term.kind === 'country') {
      filters.country = term.value;
    }
  }
  if (kind === 'photos') {
    filters.type = AssetTypeEnum.Image;
  } else if (kind === 'videos') {
    filters.type = AssetTypeEnum.Video;
  }
  if (bookmarks) {
    filters.isFavorite = true;
  }
  const words = [text.trim(), ...terms.filter((term) => term.kind === 'smart').map((term) => term.value)]
    .filter(Boolean)
    .join(' ');
  return { words, filters, range: combineRanges(terms) };
};

const PAGE_SIZE = 1000;
const SEARCHED_VISIBILITIES = [AssetVisibility.Timeline, AssetVisibility.Archive];
/** A smart search's last page: past this the matches stop being relevant and would eventually be the whole library. */
export const SMART_MAX_PAGES = 4;

export type SearchOptions = {
  /** Words are searched by meaning; without machine learning they are matched against descriptions instead. */
  smartSearch: boolean;
  signal?: AbortSignal;
};

/**
Every photo of a search, page by page to the end of a metadata search, or the first pages of a smart search (past
those the matches stop being relevant). `truncated` says the smart search stopped short.
*/
export const runSearch = async (
  request: SearchRequest,
  { smartSearch, signal }: SearchOptions,
): Promise<{ assets: AssetResponseDto[]; truncated: boolean }> => {
  const { words, filters, range } = request;
  const bounds = range ? requestBounds(range) : {};
  const useSmart = words !== '' && smartSearch;
  const assets: AssetResponseDto[] = [];
  let truncated = false;
  // the search asks for one visibility at a time: Timeline photos, then Archived ones (the family's archived photos
  // stay findable, though the Library grid itself is Timeline only)
  for (const visibility of SEARCHED_VISIBILITIES) {
    for (let page = 1; ; page++) {
      const common = { ...filters, ...bounds, visibility, page, size: PAGE_SIZE, withExif: true };
      const response = useSmart
        ? await searchSmart({ smartSearchDto: { ...common, query: words } }, { signal })
        : await searchAssets(
            { metadataSearchDto: { ...common, ...(words && { description: words }), order: AssetOrder.Desc } },
            { signal },
          );
      const result = response.assets;
      assets.push(...result.items.filter((asset) => inRange(asset, range)));
      if (!result.nextPage) {
        break;
      }
      if (useSmart && page >= SMART_MAX_PAGES) {
        truncated = true;
        break;
      }
    }
  }
  return { assets, truncated };
};

export type LibrarySort = 'captured' | 'added';
export type LibraryOrder = 'asc' | 'desc';

/** The results in the order chosen: by when the photo was taken or when it was added, newest first or oldest first. */
export const orderAssets = (assets: AssetResponseDto[], sort: LibrarySort, order: LibraryOrder) => {
  const key = (asset: AssetResponseDto) => (sort === 'added' ? asset.createdAt : asset.localDateTime);
  const direction = order === 'asc' ? 1 : -1;
  return [...assets].sort((a, b) => direction * (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
};
