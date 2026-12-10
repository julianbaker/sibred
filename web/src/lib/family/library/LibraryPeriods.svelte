<script lang="ts">
  // family fork: the Library's Months, Years and Decades, as the mobile app's: one card per period with its photo
  // count and a photo of it. Decades open Years, Years open Months, a Month opens its photos in All. The counts come
  // from the timeline (or, when something narrows the Library, from what the search found), so the cards match
  // exactly what All would show.
  import LibraryMessage from '#lib/family/library/LibraryMessage.svelte';
  import { library, type LibraryView } from '#lib/family/library/library-state.svelte.ts';
  import {
    buildPeriods,
    countLabel,
    monthsFromAssets,
    monthsFromBuckets,
    type MonthEntry,
    type Period,
  } from '#lib/family/library/periods.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import {
    AssetMediaSize,
    AssetOrder,
    AssetOrderBy,
    AssetVisibility,
    getTimeBucket,
    getTimeBuckets,
  } from '@immich/sdk';
  import { LoadingSpinner, Text } from '@immich/ui';
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';

  type Props = {
    view: 'months' | 'years' | 'decades';
    /** A card to scroll to when the view opens (the year or decade just opened from). */
    focusKey?: string | null;
    onOpen: (view: LibraryView, period: Period) => void;
  };
  let { view, focusKey = null, onOpen }: Props = $props();

  const options = $derived({
    visibility: AssetVisibility.Timeline,
    withStacked: true,
    withPartners: true,
    isFavorite: library.prefs.bookmarks || undefined,
    assetType: library.assetType,
    order: library.prefs.order === 'asc' ? AssetOrder.Asc : AssetOrder.Desc,
    orderBy: library.prefs.sort === 'added' ? AssetOrderBy.CreatedAt : AssetOrderBy.TakenAt,
  });

  let buckets = $state.raw<MonthEntry[] | null>(null);
  let failed = $state(false);
  // Try Again asks for the months again
  let attempt = $state(0);

  // no search: the timeline's own months (Photos / Videos filtered there); a search: the months of what it found
  $effect(() => {
    if (library.searching) {
      return;
    }
    const current = options;
    void attempt;
    const abort = new AbortController();
    untrack(() => (failed = false));
    getTimeBuckets(current, { signal: abort.signal })
      .then((result) => (buckets = monthsFromBuckets(result)))
      .catch(() => {
        if (!abort.signal.aborted) {
          failed = true;
        }
      });
    return () => abort.abort();
  });

  const entries = $derived<MonthEntry[] | null>(
    library.searching ? (library.results ? monthsFromAssets(library.results) : null) : buckets,
  );
  const periods = $derived(entries ? buildPeriods(entries, view, library.prefs.order) : null);

  // a card's photo, asked for when the card is first seen: the first photo of the month it takes its picture from
  let covers = $state<Record<string, string>>({});
  const asked = new SvelteSet<string>();
  const coverOf = (period: Period) => period.assetId ?? covers[period.coverMonth];

  // the cards on screen now, so a change of options can ask again for theirs; and which options a reply was for, so a
  // late reply for the old ones doesn't land after the reset
  const onScreen = new SvelteSet<() => void>();
  let generation = 0;

  const wantCover = (node: HTMLElement, first: Period) => {
    let period = first;
    let visible = false;
    const ask = () => {
      if (period.assetId || asked.has(period.coverMonth)) {
        return;
      }
      const month = period.coverMonth;
      const askedFor = generation;
      asked.add(month);
      getTimeBucket({ ...options, timeBucket: `${month}-01` })
        .then((bucket) => {
          if (askedFor === generation && bucket.id[0]) {
            covers[month] = bucket.id[0];
          }
        })
        .catch(() => askedFor === generation && asked.delete(month));
    };
    const observer = new IntersectionObserver(
      (seen) => {
        visible = seen.at(-1)?.isIntersecting ?? visible;
        if (visible) {
          onScreen.add(ask);
          ask();
        } else {
          onScreen.delete(ask);
        }
      },
      { rootMargin: '300px' },
    );
    observer.observe(node);
    return {
      update: (next: Period) => {
        period = next;
        if (visible) {
          ask();
        }
      },
      destroy: () => {
        observer.disconnect();
        onScreen.delete(ask);
      },
    };
  };

  // a different order, kind or Bookmarks may change which photo a month's first is: start again, and ask for the cards
  // on screen now (their observers have already seen them)
  $effect(() => {
    void options;
    untrack(() => {
      generation++;
      covers = {};
      asked.clear();
      for (const ask of onScreen) {
        ask();
      }
    });
  });

  let grid = $state<HTMLElement>();
  $effect(() => {
    if (focusKey && periods && grid) {
      grid.querySelector(`[data-period="${CSS.escape(focusKey)}"]`)?.scrollIntoView({ block: 'start' });
    }
  });
</script>

{#if library.searching && library.failed}
  <LibraryMessage text="Couldn’t load the filtered photos." onRetry={() => void library.retry()} />
{:else if failed && !library.searching}
  <LibraryMessage text="Couldn’t load the library." onRetry={() => attempt++} />
{:else if !periods}
  <div class="flex justify-center py-16"><LoadingSpinner /></div>
{:else if periods.length === 0}
  <Text color="muted" class="p-4">No photos.</Text>
{:else}
  <div
    bind:this={grid}
    class="grid h-full grid-cols-2 content-start gap-3 overflow-y-auto p-1 pb-24 sm:grid-cols-3 md:pb-4 lg:grid-cols-4 xl:grid-cols-5"
  >
    {#each periods as period (period.key)}
      {const cover = $derived(coverOf(period))}
      <button
        type="button"
        data-period={period.key}
        class="group flex flex-col gap-1.5 text-start"
        onclick={() => onOpen(view === 'decades' ? 'years' : view === 'years' ? 'months' : 'all', period)}
        use:wantCover={period}
      >
        <span class="relative block aspect-square w-full overflow-hidden rounded-2xl bg-gray-200 dark:bg-gray-700">
          {#if cover}
            <!-- keyed: a picture hidden after failing isn't reused for another cover -->
            {#key cover}
              <img
                src={getAssetMediaUrl({ id: cover, size: AssetMediaSize.Thumbnail })}
                alt=""
                loading="lazy"
                onerror={(event) => ((event.currentTarget as HTMLImageElement).hidden = true)}
                class="size-full object-cover transition-transform group-hover:scale-105"
              />
            {/key}
          {/if}
        </span>
        <span class="px-1">
          <span class="block font-semibold">{period.title}</span>
          <span class="block text-sm text-gray-500 dark:text-gray-400"
            >{countLabel(period.count, library.prefs.kind)}</span
          >
        </span>
      </button>
    {/each}
  </div>
{/if}
