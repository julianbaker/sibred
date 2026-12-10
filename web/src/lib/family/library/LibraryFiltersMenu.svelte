<script lang="ts">
  // family fork: the Library's Filters menu, as the mobile app's: View, Sort By, Order, the kind of items shown, a
  // Bookmarks switch, then People…, Country… and City… (City once a country is chosen), which open pickers that add
  // tags to the bar. A panel with headings, since Immich's context menu has none. It opens below the button on a
  // computer, where the bar is at the top, and above it on a phone, where the bar is at the bottom.
  import { clickOutside } from '#lib/actions/click-outside.ts';
  import LibraryPickerModal from '#lib/family/library/LibraryPickerModal.svelte';
  import { LIBRARY_VIEWS, library } from '#lib/family/library/library-state.svelte.ts';
  import type { LibraryKind, LibraryOrder, LibrarySort } from '#lib/family/library/search.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { IconButton, Switch, modalManager } from '@immich/ui';
  import { mdiCheck, mdiChevronRight, mdiFilterVariant } from '@mdi/js';

  let open = $state(false);
  // no Map view when the admin has turned map features off
  const configQuery = createPreloadedQuery(getUserConfigQuery);
  const views = $derived(LIBRARY_VIEWS.filter((view) => view.value !== 'map' || configQuery.data.map.enabled));

  const SORTS: Array<{ value: LibrarySort; label: string }> = [
    { value: 'captured', label: 'Date Captured' },
    { value: 'added', label: 'Recently Added' },
  ];
  const ORDERS: Array<{ value: LibraryOrder; label: string }> = [
    { value: 'desc', label: 'Descending' },
    { value: 'asc', label: 'Ascending' },
  ];
  const KINDS: Array<{ value: LibraryKind; label: string }> = [
    { value: 'all', label: 'All Items' },
    { value: 'photos', label: 'Photos' },
    { value: 'videos', label: 'Videos' },
  ];

  const country = $derived(library.terms.find((term) => term.kind === 'country'));
  const city = $derived(library.terms.find((term) => term.kind === 'city'));
  /** Tinted while something narrows or changes what's shown. */
  const tinted = $derived(
    library.prefs.kind !== 'all' ||
      library.prefs.bookmarks ||
      library.view !== 'all' ||
      library.prefs.sort !== 'captured' ||
      library.prefs.order !== 'desc' ||
      library.terms.length > 0,
  );

  const pick = async (kind: 'person' | 'country' | 'city') => {
    open = false;
    await library.loadSources();
    await modalManager.show(LibraryPickerModal, { kind });
  };
</script>

{#snippet section(title: string)}
  <p class="px-3 pt-1.5 pb-0.5 text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
    {title}
  </p>
{/snippet}

{#snippet option(label: string, checked: boolean, onclick: () => void)}
  <button
    type="button"
    role="menuitemradio"
    aria-checked={checked}
    class="flex w-full items-center gap-2 px-3 py-1 text-start text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
    {onclick}
  >
    <span class="flex size-5 shrink-0 items-center justify-center">
      {#if checked}
        <svg class="size-5" viewBox="0 0 24 24" aria-hidden="true"><path d={mdiCheck} fill="currentColor" /></svg>
      {/if}
    </span>
    {label}
  </button>
{/snippet}

{#snippet picker(label: string, detail: string | undefined, onclick: () => void)}
  <button
    type="button"
    role="menuitem"
    class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-start text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
    {onclick}
  >
    <span>{label}</span>
    <span class="flex min-w-0 items-center gap-1 text-gray-500 dark:text-gray-400">
      {#if detail}<span class="truncate">{detail}</span>{/if}
      <svg class="size-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
        <path d={mdiChevronRight} fill="currentColor" />
      </svg>
    </span>
  </button>
{/snippet}

<div class="relative shrink-0" use:clickOutside={{ onOutclick: () => (open = false), onEscape: () => (open = false) }}>
  <IconButton
    icon={mdiFilterVariant}
    aria-label="Filters"
    title={open ? '' : undefined}
    aria-haspopup="menu"
    aria-expanded={open}
    shape="round"
    color={tinted ? 'primary' : 'secondary'}
    variant={tinted ? 'filled' : 'ghost'}
    onclick={() => (open = !open)}
  />
  {#if open}
    <div
      role="menu"
      aria-label="Filters"
      class="absolute bottom-full left-0 z-30 mb-2 max-h-[min(44rem,calc(100dvh-13rem))] w-64 overflow-y-auto rounded-xl border bg-white py-1 shadow-lg md:top-full md:bottom-auto md:mt-2 md:mb-0 dark:border-gray-700 dark:bg-gray-800"
    >
      {@render section('View')}
      {#each views as view (view.value)}
        {@render option(view.label, library.view === view.value, () => ((library.view = view.value), (open = false)))}
      {/each}

      {@render section('Sort By')}
      {#each SORTS as sort (sort.value)}
        {@render option(
          sort.label,
          library.prefs.sort === sort.value,
          () => (library.setPrefs({ sort: sort.value }), (open = false)),
        )}
      {/each}

      {@render section('Order')}
      {#each ORDERS as order (order.value)}
        {@render option(order.label, library.prefs.order === order.value, () => {
          library.setPrefs({ order: order.value });
          open = false;
        })}
      {/each}

      {@render section('Show')}
      {#each KINDS as kind (kind.value)}
        {@render option(
          kind.label,
          library.prefs.kind === kind.value,
          () => (library.setPrefs({ kind: kind.value }), (open = false)),
        )}
      {/each}

      <div class="my-1 border-t dark:border-gray-700"></div>
      <label class="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-sm">
        Bookmarks
        <Switch
          checked={library.prefs.bookmarks}
          onCheckedChange={(checked) => library.setPrefs({ bookmarks: checked })}
        />
      </label>

      <div class="my-1 border-t dark:border-gray-700"></div>
      {@render picker('People…', undefined, () => void pick('person'))}
      {@render picker('Country…', country?.title, () => void pick('country'))}
      {#if country}
        {@render picker('City…', city?.title, () => void pick('city'))}
      {/if}
    </div>
  {/if}
</div>
