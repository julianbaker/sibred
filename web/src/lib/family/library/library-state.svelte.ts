// family fork: the Library's state, as the mobile app's (library-filters.ts, library-order.ts): the tags and words in
// the bar, the view, the filters (kept in this browser), and, when something narrows the Library, the photos the
// search found. Not kept between visits: the tags and words, so the Library opens on everything.
import {
  addTerm,
  buildRequest,
  isNarrowed,
  isSearching,
  orderAssets,
  removeTerm,
  runSearch,
  type LibraryKind,
  type LibraryOrder,
  type LibrarySort,
  type NamedPerson,
  type Place,
  type SearchTarget,
  type TagInfo,
} from '#lib/family/library/search.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import {
  AssetTypeEnum,
  FamilyPersonKind,
  SearchSuggestionType,
  getAllTags,
  getAssetsByCity,
  getFamilyPeople,
  getSearchSuggestions,
  type AssetResponseDto,
} from '@immich/sdk';

/** All, then one card per month, per year or per decade, or the same photos on a map (owner 2026-12-03). */
export type LibraryView = 'all' | 'months' | 'years' | 'decades' | 'map';
export const LIBRARY_VIEWS: Array<{ value: LibraryView; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'months', label: 'Months' },
  { value: 'years', label: 'Years' },
  { value: 'decades', label: 'Decades' },
  { value: 'map', label: 'Map' },
];

type Prefs = { sort: LibrarySort; order: LibraryOrder; kind: LibraryKind; bookmarks: boolean };
const DEFAULT_PREFS: Prefs = { sort: 'captured', order: 'desc', kind: 'all', bookmarks: false };
const PREFS_KEY = 'family-library-prefs';
/** The typed words wait for a pause, so each keystroke isn't a search of its own. */
const TYPING_PAUSE_MS = 400;

/** Each account's own choices (B250): another member signing in on this browser doesn't open a filtered Library. */
const prefsKey = (userId: string | undefined) => (userId ? `${PREFS_KEY}:${userId}` : null);

const readPrefs = (userId: string | undefined): Prefs => {
  const key = prefsKey(userId);
  if (!key) {
    return DEFAULT_PREFS;
  }
  try {
    // the choices kept before they were per account become the first account's to sign in here
    const own = localStorage.getItem(key);
    const stored = JSON.parse(own ?? localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
    const prefs: Prefs = {
      sort: stored.sort === 'added' ? 'added' : 'captured',
      order: stored.order === 'asc' ? 'asc' : 'desc',
      kind: stored.kind === 'photos' || stored.kind === 'videos' ? stored.kind : 'all',
      bookmarks: stored.bookmarks === true,
    };
    if (own === null) {
      localStorage.setItem(key, JSON.stringify(prefs));
    }
    localStorage.removeItem(PREFS_KEY);
    return prefs;
  } catch {
    return DEFAULT_PREFS;
  }
};

class LibraryState {
  /** The tags in the bar. */
  terms = $state.raw<SearchTarget[]>([]);
  /** What's typed in the field, not yet a tag. */
  text = $state('');
  /** `text`, after the pause: what the search uses. */
  searchedText = $state('');
  view = $state<LibraryView>('all');
  prefs = $state<Prefs>(DEFAULT_PREFS);
  #userId?: string;

  /** What a narrowing search found; null while it hasn't answered, or when nothing narrows. */
  found = $state.raw<AssetResponseDto[] | null>(null);
  loading = $state(false);
  failed = $state(false);
  /** Counts the searches that have answered: the grid starts afresh for each, as its thumbnails keep what they showed. */
  resultsVersion = $state(0);
  /** The query `found` answers: the same search asked again (Undo, Try Again) is the same set of photos. */
  answered = $state('');
  /** Counts photos brought back (Undo of a delete): the map asks for its pins again. */
  restoredVersion = $state(0);
  /** The photos brought back last. */
  restoredIds: string[] = [];
  /** A smart search stopped before the end: past a few pages the matches stop being relevant. */
  truncated = $state(false);

  /** What the bar suggests from. */
  people = $state.raw<NamedPerson[]>([]);
  places = $state.raw<Place[]>([]);
  tags = $state.raw<TagInfo[]>([]);

  #typing?: ReturnType<typeof setTimeout>;
  #abort?: AbortController;
  #sources?: Promise<void>;
  #generation = 0;
  #sourcesGeneration = 0;
  #last = { smartSearch: false, forMap: false };

  constructor() {
    // another account may sign in on this tab (B230): nothing of the last one stays
    eventManager.on({ AuthLogout: () => this.reset(), AuthUserLoaded: (user) => this.#signedIn(user.id) });
    if (authManager.authenticated) {
      this.#signedIn(authManager.user.id);
    }
  }

  readonly narrowed = $derived(isNarrowed({ terms: this.terms, text: this.searchedText, kind: this.prefs.kind }));
  /** Tags or words narrow it: the photos come from a search. Photos / Videos alone keep the timeline, filtered. */
  readonly searching = $derived(isSearching({ terms: this.terms, text: this.searchedText }));
  /** The timeline's own Photos / Videos filter. */
  readonly assetType = $derived(
    this.prefs.kind === 'photos' ? AssetTypeEnum.Image : this.prefs.kind === 'videos' ? AssetTypeEnum.Video : undefined,
  );
  /** Anything at all changes what's shown (the tinted Filters button and the bar's Clear). */
  readonly filtering = $derived(
    this.terms.length > 0 ||
      this.text.trim() !== '' ||
      this.prefs.kind !== 'all' ||
      this.prefs.bookmarks ||
      this.view !== 'all',
  );

  /** The search the server is asked, again whenever any part of it changes. */
  readonly query = $derived({
    terms: this.terms,
    text: this.searchedText,
    kind: this.prefs.kind,
    bookmarks: this.prefs.bookmarks,
  });

  /** The photos found, in the order chosen. */
  readonly results = $derived(this.found ? orderAssets(this.found, this.prefs.sort, this.prefs.order) : null);

  /** The ids a narrowing search found, for the map. */
  readonly resultIds = $derived(this.results ? new Set(this.results.map((asset) => asset.id)) : null);

  #signedIn(userId: string) {
    this.#userId = userId;
    this.prefs = readPrefs(userId);
  }

  setPrefs(change: Partial<Prefs>) {
    this.prefs = { ...this.prefs, ...change };
    const key = prefsKey(this.#userId);
    if (!key) {
      return;
    }
    try {
      localStorage.setItem(key, JSON.stringify(this.prefs));
    } catch {
      // a private window: the choice lasts until the page is left
    }
  }

  setText(value: string) {
    this.text = value;
    clearTimeout(this.#typing);
    if (value.trim() === '') {
      this.searchedText = '';
      return;
    }
    this.#typing = setTimeout(() => (this.searchedText = value.trim()), TYPING_PAUSE_MS);
  }

  /** Makes a pick or the typed words a tag, emptying the field's text. */
  add(target: SearchTarget) {
    this.terms = addTerm(this.terms, target);
    this.setText('');
  }

  remove(target: SearchTarget) {
    this.terms = removeTerm(this.terms, target);
  }

  /** Several people at once (the People… picker): exactly these, the other tags staying. */
  setPeople(people: SearchTarget[]) {
    this.terms = [...this.terms.filter((term) => term.kind !== 'person'), ...people];
  }

  setPlace(kind: 'country' | 'city', target: SearchTarget | null) {
    const without = this.terms.filter((term) => term.kind !== kind);
    this.terms = target
      ? addTerm(without, target)
      : kind === 'country'
        ? without.filter((term) => term.kind !== 'city')
        : without;
  }

  /** Takes every tag and the typed words off (the bar's Clear). */
  clear() {
    this.terms = [];
    this.setText('');
  }

  /** Photos taken out of the results (deleted, archived, hidden) leave the page at once. */
  removeResults(ids: string[]) {
    if (this.found) {
      const gone = new Set(ids);
      this.found = this.found.filter((asset) => !gone.has(asset.id));
    }
  }

  /** A change to some of the results (bookmarked, un-bookmarked) shows at once. */
  updateResults(ids: string[], change: (asset: AssetResponseDto) => AssetResponseDto) {
    if (this.found) {
      const changed = new Set(ids);
      this.found = this.found.map((asset) => (changed.has(asset.id) ? change(asset) : asset));
    }
  }

  /**
  Runs the search for the current query when tags or words narrow the Library, or, on the map (which can't filter by
  kind itself), when Photos / Videos does; the page calls it whenever `query` or the view changes. The photos shown stay until the new ones arrive, then change once (a tag added or removed doesn't
  flash an empty grid).
  */
  async refresh(smartSearch: boolean, forMap = false) {
    this.#last = { smartSearch, forMap };
    this.#abort?.abort();
    this.#abort = undefined;
    const generation = ++this.#generation;
    const query = this.query;
    if (!(isSearching(query) || (forMap && isNarrowed(query)))) {
      this.found = null;
      this.loading = false;
      this.failed = false;
      this.truncated = false;
      return;
    }
    const abort = new AbortController();
    this.#abort = abort;
    this.loading = true;
    // a failure stays on show only until the next search: then it's loading
    if (this.failed) {
      this.failed = false;
      this.found = null;
    }
    try {
      const { assets, truncated } = await runSearch(buildRequest(query), { smartSearch, signal: abort.signal });
      if (generation === this.#generation) {
        this.found = assets;
        this.answered = JSON.stringify(query);
        this.resultsVersion++;
        this.truncated = truncated;
        this.failed = false;
      }
    } catch {
      if (generation === this.#generation && !abort.signal.aborted) {
        // nothing of an earlier search stays on show as if it were this one's (the grid, cards and map say it failed)
        this.failed = true;
        this.found = [];
        this.resultsVersion++;
      }
    } finally {
      if (generation === this.#generation) {
        this.loading = false;
      }
    }
  }

  /** The search again, as last asked (Try Again after a failure). */
  retry() {
    return this.refresh(this.#last.smartSearch, this.#last.forMap);
  }

  /** Photos brought back (Undo of a delete): the search and the map's pins are asked for again. */
  restored(ids: string[]) {
    this.restoredIds = ids;
    this.restoredVersion++;
    return this.retry();
  }

  /** The people, places and tags the bar suggests from, loaded once (and again after signing in as someone else). */
  loadSources() {
    this.#sources ??= this.#loadSources();
    return this.#sources;
  }

  async #loadSources() {
    const generation = this.#sourcesGeneration;
    const [people, cities, countries, tags] = await Promise.allSettled([
      getFamilyPeople(),
      getAssetsByCity(),
      getSearchSuggestions({ $type: SearchSuggestionType.Country }),
      getAllTags(),
    ]);
    // signed out (or in as someone else) meanwhile: these were the last account's
    if (generation !== this.#sourcesGeneration) {
      return;
    }
    // whatever failed is asked for again the next time the bar is used
    if ([people, cities, countries, tags].some((result) => result.status === 'rejected')) {
      this.#sources = undefined;
    }
    const value = <T>(result: PromiseSettledResult<T[]>): T[] => (result.status === 'fulfilled' ? result.value : []);
    this.people = value(people)
      .filter((person) => person.name && !person.isHidden)
      .map((person) => ({
        id: person.id,
        name: person.name,
        faceCount: person.faceCount,
        isPet: person.kind === FamilyPersonKind.Pet,
      }));
    this.places = [
      ...value(cities)
        .filter((asset) => asset.exifInfo?.city)
        .map((asset) => ({
          name: asset.exifInfo!.city!,
          kind: 'city' as const,
          assetId: asset.id,
          country: asset.exifInfo?.country ?? undefined,
        })),
      ...value(countries)
        .filter(Boolean)
        .map((name) => ({ name, kind: 'country' as const })),
    ];
    this.tags = value(tags).map((tag) => ({ id: tag.id, value: tag.value }));
  }

  reset() {
    this.#abort?.abort();
    clearTimeout(this.#typing);
    this.#generation++;
    this.terms = [];
    this.text = '';
    this.searchedText = '';
    this.view = 'all';
    this.found = null;
    this.answered = '';
    this.loading = false;
    this.failed = false;
    this.truncated = false;
    this.people = [];
    this.places = [];
    this.tags = [];
    this.#sources = undefined;
    this.#sourcesGeneration++;
    this.#userId = undefined;
    this.prefs = DEFAULT_PREFS;
  }
}

export const library = new LibraryState();
