<script lang="ts">
  // family fork: the Library's bar, as the mobile app's (owner 2026-12-03 and 2026-12-05, P147/P139), built on People's
  // bar: a Filters button, then a search field. What you pick while typing (a person, a place, a date, a tag, or the
  // words themselves) becomes a tag inside the field; tags narrow together, and Clear takes them all off. On a
  // computer it sits at the top of the page; in a phone browser it is fixed at the bottom of the window.
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import LibraryFiltersMenu from '#lib/family/library/LibraryFiltersMenu.svelte';
  import { library } from '#lib/family/library/library-state.svelte.ts';
  import { sortedTerms, suggest, targetId, type SearchKind, type SearchTarget } from '#lib/family/library/search.ts';
  import { sidebarStore } from '#lib/stores/sidebar.svelte.ts';
  import {
    mdiAccountOutline,
    mdiCalendarMonthOutline,
    mdiClose,
    mdiEarth,
    mdiMagnify,
    mdiMapMarkerOutline,
    mdiPaw,
    mdiTagOutline,
    mdiTextSearchVariant,
  } from '@mdi/js';

  type Props = { input?: HTMLInputElement };
  let { input = $bindable() }: Props = $props();

  const ICON: Record<SearchKind, string> = {
    person: mdiAccountOutline,
    city: mdiMapMarkerOutline,
    country: mdiEarth,
    year: mdiCalendarMonthOutline,
    month: mdiCalendarMonthOutline,
    tag: mdiTagOutline,
    smart: mdiTextSearchVariant,
  };

  const listId = 'library-bar-suggestions';
  let active = $state(0);
  let open = $state(false);

  const query = $derived(library.text.trim());
  const suggestions = $derived(
    suggest(query, library.terms, { people: library.people, places: library.places, tags: library.tags }),
  );
  // the typed words first, as 'Search for "beach"', then what matches
  const rows = $derived<Array<{ target: SearchTarget; icon: string; detail?: string; personId?: string }>>(
    query
      ? [
          { target: { kind: 'smart', value: query, title: query }, icon: ICON.smart },
          ...suggestions.map(({ target, person }) => ({
            target,
            icon: person?.isPet ? mdiPaw : ICON[target.kind],
            detail: person && person.faceCount > 0 ? person.faceCount.toLocaleString() : undefined,
            personId: person?.id,
          })),
        ]
      : [],
  );
  const showList = $derived(open && query !== '');
  const tags = $derived(sortedTerms(library.terms));

  $effect(() => {
    if (active >= rows.length) {
      active = Math.max(0, rows.length - 1);
    }
  });

  const choose = (target: SearchTarget) => {
    library.add(target);
    active = 0;
    // the list stays closed until typing starts again, so several can be added in a row
    open = false;
    input?.focus();
  };

  const onKeydown = (event: KeyboardEvent) => {
    // keys that finish a word in an input method (Japanese, Chinese) belong to it, not the bar
    if (event.isComposing) {
      return;
    }
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        open = true;
        active = rows.length === 0 ? 0 : (active + 1) % rows.length;
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        active = rows.length === 0 ? 0 : (active - 1 + rows.length) % rows.length;
        break;
      }
      case 'Enter': {
        const row = rows.at(active);
        if (row) {
          event.preventDefault();
          choose(row.target);
        }
        break;
      }
      case 'Escape': {
        if (showList) {
          event.preventDefault();
          open = false;
        } else if (library.text) {
          event.preventDefault();
          library.setText('');
        }
        break;
      }
      case 'Backspace': {
        // on an empty field, Backspace takes the last tag off
        if (library.text === '' && tags.length > 0) {
          event.preventDefault();
          library.remove(tags.at(-1)!);
        }
        break;
      }
    }
  };

  const hasTags = $derived(tags.length > 0 || library.text !== '');
</script>

<!-- under the sidebar when it's open over the page on a phone -->
<div
  class={[
    'fixed inset-x-0 bottom-0 z-20 border-t bg-light p-3 md:static md:z-auto md:border-0 md:bg-transparent md:p-0',
    sidebarStore.isOpen && 'max-md:invisible',
  ]}
>
  <div class="relative flex max-w-3xl items-start gap-2">
    <LibraryFiltersMenu />
    <div class="relative grow">
      <!-- the field: tags first, then what's being typed -->
      <div
        class="flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-3xl border border-gray-300 bg-white py-1 ps-10 pe-2 text-sm focus-within:border-primary dark:border-gray-600 dark:bg-gray-800"
      >
        <svg class="pointer-events-none absolute top-2.5 left-3 size-5 text-gray-500" viewBox="0 0 24 24">
          <path d={mdiMagnify} fill="currentColor" />
        </svg>
        {#each tags as tag (targetId(tag))}
          <span
            class="inline-flex max-w-full items-center gap-1 rounded-full bg-primary/10 py-0.5 ps-2 pe-0.5 text-primary dark:bg-immich-dark-primary/15 dark:text-immich-dark-primary"
            data-testid="library-tag"
          >
            <svg class="size-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path d={ICON[tag.kind]} fill="currentColor" />
            </svg>
            <span class="truncate">{tag.title}</span>
            <button
              type="button"
              class="flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-primary/15"
              aria-label="Remove {tag.title}"
              onclick={() => (library.remove(tag), input?.focus())}
            >
              <svg class="size-3.5" viewBox="0 0 24 24" aria-hidden="true">
                <path d={mdiClose} fill="currentColor" />
              </svg>
            </button>
          </span>
        {/each}
        <input
          bind:this={input}
          value={library.text}
          oninput={(event) => {
            library.setText(event.currentTarget.value);
            open = true;
            active = 0;
          }}
          onfocus={() => {
            open = true;
            void library.loadSources();
          }}
          onblur={() => setTimeout(() => (open = false), 150)}
          onkeydown={onKeydown}
          type="search"
          placeholder={tags.length > 0 ? '' : 'People, Places, Dates, and More'}
          aria-label="Search the library"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && rows.length > 0 ? `${listId}-${active}` : undefined}
          class="min-w-24 flex-1 bg-transparent py-1 outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {#if hasTags}
          <button
            type="button"
            class="shrink-0 rounded-full px-2 py-0.5 text-sm font-medium text-primary hover:bg-primary/10 dark:text-immich-dark-primary"
            onclick={() => (library.clear(), input?.focus())}
          >
            Clear
          </button>
        {/if}
      </div>
      {#if showList}
        <!-- above the field when the bar is at the bottom (phone), below it at the top (computer) -->
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          class="absolute inset-x-0 bottom-full z-30 mb-2 flex max-h-[min(24rem,50dvh)] flex-col overflow-y-auto rounded-xl border bg-white shadow-lg md:top-full md:bottom-auto md:mt-2 md:mb-0 dark:border-gray-700 dark:bg-gray-800"
        >
          {#each rows as row, index (targetId(row.target))}
            <li
              id="{listId}-{index}"
              role="option"
              aria-selected={index === active}
              class="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm {index === active
                ? 'bg-gray-100 dark:bg-gray-700'
                : ''}"
              onpointerdown={(event) => (event.preventDefault(), choose(row.target))}
              onpointerenter={() => (active = index)}
            >
              {#if row.personId}
                <FamilyFace
                  id={row.personId}
                  name={row.target.title}
                  hasPhotos={true}
                  class="size-8"
                  textClass="text-sm"
                />
              {:else}
                <span class="flex size-8 shrink-0 items-center justify-center text-gray-500 dark:text-gray-400">
                  <svg class="size-5" viewBox="0 0 24 24" aria-hidden="true">
                    <path d={row.icon} fill="currentColor" />
                  </svg>
                </span>
              {/if}
              <span class="min-w-0 grow truncate {row.target.kind === 'person' ? 'font-semibold' : ''}">
                {row.target.kind === 'smart' ? `Search for “${row.target.title}”` : row.target.title}
              </span>
              {#if row.detail}
                <span class="text-xs text-gray-500 dark:text-gray-400">{row.detail}</span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
</div>
