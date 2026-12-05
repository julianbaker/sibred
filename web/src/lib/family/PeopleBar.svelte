<script lang="ts">
  // family fork: People's bar, as the mobile app's (owner 2026-12-04, P150/P147): a Filters button, then a search
  // field that finds one person at a time. On a computer it sits at the top of the page; in a phone browser it is
  // fixed at the bottom of the window, as the app's bar sits above its tabs (owner 2026-12-05).
  //
  //   Tree:        picking someone moves the tree to them; the words are cleared
  //   Grid, List:  the words narrow the page as they are typed; picking someone opens their page
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import {
    peoplePrefs,
    peopleView,
    type PeopleShown,
    type PeopleSort,
    type PeopleView,
  } from '#lib/family/people-order.ts';
  import { Route } from '#lib/route.ts';
  import { sidebarStore } from '#lib/stores/sidebar.svelte.ts';
  import { FamilyPersonKind, type FamilyPersonResponseDto } from '@immich/sdk';
  import { IconButton, MenuItemType, menuManager, type MenuItems } from '@immich/ui';
  import { mdiCheck, mdiClose, mdiFilterVariant, mdiMagnify } from '@mdi/js';
  import { goto } from '$app/navigation';

  type Props = {
    people: FamilyPersonResponseDto[];
    /** What's typed; Grid and List narrow to it. */
    query: string;
    /** The tree's pick. */
    onPick: (person: FamilyPersonResponseDto) => void;
    input?: HTMLInputElement;
  };
  let { people, query = $bindable(), onPick, input = $bindable() }: Props = $props();

  const view = $derived($peopleView.view);
  const isPet = (person: FamilyPersonResponseDto) => person.kind === FamilyPersonKind.Pet;
  // with pets hidden from the tree, they can't be picked to root it
  const petsHidden = $derived(view === 'tree' && !$peopleView.treePets);

  let active = $state(0);
  let open = $state(false);
  const listId = 'people-bar-suggestions';

  const matches = $derived.by(() => {
    const text = query.trim().toLowerCase();
    if (!text) {
      return [];
    }
    const words = (name: string) => name.toLowerCase().split(/\s+/);
    const rank = (name: string) =>
      name.toLowerCase().startsWith(text) ? 0 : words(name).some((word) => word.startsWith(text)) ? 1 : 2;
    return people
      .filter((person) => person.name && !person.isHidden && !(petsHidden && isPet(person)))
      .filter((person) => person.name.toLowerCase().includes(text))
      .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
      .slice(0, 8);
  });
  // suggestions only in the tree, where a pick moves it; Grid and List narrow the page itself as you type, so a list
  // over it would hide what it narrows to (B232)
  const showList = $derived(view === 'tree' && open && query.trim() !== '');

  $effect(() => {
    if (active >= matches.length) {
      active = Math.max(0, matches.length - 1);
    }
  });

  const choose = (person: FamilyPersonResponseDto) => {
    open = false;
    if (view === 'tree') {
      query = '';
      onPick(person);
      return;
    }
    void goto(Route.familyPerson({ id: person.id }));
  };

  const onKeydown = (event: KeyboardEvent) => {
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        open = true;
        active = matches.length === 0 ? 0 : (active + 1) % matches.length;
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        active = matches.length === 0 ? 0 : (active - 1 + matches.length) % matches.length;
        break;
      }
      case 'Enter': {
        const person = showList ? matches.at(active) : undefined;
        if (person) {
          event.preventDefault();
          choose(person);
        }
        break;
      }
      case 'Escape': {
        if (showList) {
          event.preventDefault();
          open = false;
        } else if (query) {
          event.preventDefault();
          query = '';
        }
        break;
      }
    }
  };

  // ---- Filters: the view, then what each view can change (as the app's menu)
  const VIEWS: Array<{ value: PeopleView; label: string }> = [
    { value: 'tree', label: 'Tree' },
    { value: 'grid', label: 'Grid' },
    { value: 'list', label: 'List' },
  ];
  const SHOWN: Array<{ value: PeopleShown; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'people', label: 'People' },
    { value: 'pets', label: 'Pets' },
  ];
  const SORTS: Array<{ value: PeopleSort; label: string }> = [
    { value: 'closest', label: 'Closest First' },
    { value: 'name', label: 'Name' },
    { value: 'photos', label: 'Most Photos' },
  ];
  // a check by what's chosen; the others get an icon that draws nothing, so the words line up
  const NO_CHECK = 'M0,0';
  const ticked = (on: boolean) => ({ icon: on ? mdiCheck : NO_CHECK });

  /** Tinted while something narrows or hides what's shown. */
  const filtered = $derived(
    view === 'tree'
      ? !$peopleView.treePets
      : $peoplePrefs.shown !== 'all' || $peoplePrefs.sort !== 'closest' || $peoplePrefs.withoutPhotos,
  );

  const openFilters = async (event: MouseEvent) => {
    const viewItems: MenuItems = VIEWS.map((option) => ({
      title: option.label,
      ...ticked(view === option.value),
      onAction: () => ($peopleView.view = option.value),
    }));
    const rest: MenuItems =
      view === 'tree'
        ? [
            {
              title: 'Show Pets',
              ...ticked($peopleView.treePets),
              onAction: () => ($peopleView.treePets = !$peopleView.treePets),
            },
          ]
        : [
            ...SORTS.map((option) => ({
              title: option.label,
              ...ticked($peoplePrefs.sort === option.value),
              onAction: () => ($peoplePrefs.sort = option.value),
            })),
            MenuItemType.Divider,
            ...SHOWN.map((option) => ({
              title: option.label,
              ...ticked($peoplePrefs.shown === option.value),
              onAction: () => ($peoplePrefs.shown = option.value),
            })),
            {
              title: 'Show Everyone',
              ...ticked($peoplePrefs.withoutPhotos),
              onAction: () => ($peoplePrefs.withoutPhotos = !$peoplePrefs.withoutPhotos),
            },
          ];
    // the pages of faces not shown here, linked from the menu as the design has them (B232)
    const pages: MenuItems = [
      { title: 'Unidentified', icon: NO_CHECK, onAction: () => void goto(Route.familyUnidentified()) },
      { title: 'Hidden', icon: NO_CHECK, onAction: () => void goto(Route.familyHidden()) },
    ];
    await menuManager.show({
      target: event.currentTarget as HTMLElement,
      position: 'top-left',
      items: [...viewItems, MenuItemType.Divider, ...rest, MenuItemType.Divider, ...pages],
    });
  };
</script>

<!-- under the sidebar when it's open over the page on a phone (B232) -->
<div
  class={[
    'fixed inset-x-0 bottom-0 z-20 border-t bg-light p-3 md:static md:z-auto md:border-0 md:bg-transparent md:p-0',
    sidebarStore.isOpen && 'max-md:invisible',
  ]}
>
  <div class="relative flex max-w-xl items-center gap-2">
    <IconButton
      icon={mdiFilterVariant}
      aria-label="Filters"
      shape="round"
      color={filtered ? 'primary' : 'secondary'}
      variant={filtered ? 'filled' : 'ghost'}
      onclick={openFilters}
    />
    <div class="relative grow">
      <svg
        class="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-gray-500"
        viewBox="0 0 24 24"
      >
        <path d={mdiMagnify} fill="currentColor" />
      </svg>
      <input
        bind:this={input}
        bind:value={query}
        oninput={() => ((open = true), (active = 0))}
        onfocus={() => (open = true)}
        onblur={() => setTimeout(() => (open = false), 150)}
        onkeydown={onKeydown}
        type="search"
        placeholder="Search"
        aria-label="Search people"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && matches.length > 0 ? `${listId}-${active}` : undefined}
        class="w-full rounded-full border border-gray-300 bg-white py-2 ps-10 pe-10 text-sm outline-none focus:border-primary dark:border-gray-600 dark:bg-gray-800 [&::-webkit-search-cancel-button]:hidden"
      />
      {#if query}
        <span class="absolute top-1/2 right-1 -translate-y-1/2">
          <IconButton
            icon={mdiClose}
            aria-label="Clear"
            shape="round"
            variant="ghost"
            size="small"
            onclick={() => ((query = ''), input?.focus())}
          />
        </span>
      {/if}
      {#if showList}
        <!-- above the field when the bar is at the bottom (phone), below it at the top (computer) -->
        <ul
          id={listId}
          role="listbox"
          aria-label="People"
          class="absolute inset-x-0 bottom-full z-30 mb-2 flex max-h-[min(24rem,50dvh)] flex-col overflow-y-auto rounded-xl border bg-white shadow-lg md:top-full md:bottom-auto md:mt-2 md:mb-0 dark:border-gray-700 dark:bg-gray-800"
        >
          {#if matches.length === 0}
            <li
              role="option"
              aria-selected="false"
              aria-disabled="true"
              class="px-3 py-2 text-sm text-gray-500 dark:text-gray-400"
            >
              No Results
            </li>
          {/if}
          {#each matches as person, index (person.id)}
            <li
              id="{listId}-{index}"
              role="option"
              aria-selected={index === active}
              class="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm {index === active
                ? 'bg-gray-100 dark:bg-gray-700'
                : ''}"
              onpointerdown={(event) => (event.preventDefault(), choose(person))}
              onpointerenter={() => (active = index)}
            >
              <FamilyFace
                id={person.id}
                name={person.name}
                hasPhotos={person.faceCount > 0}
                class="size-8"
                textClass="text-sm"
              />
              <span class="flex min-w-0 flex-col">
                <span class="truncate font-semibold">{person.name}</span>
                {#if person.relationToMe}
                  <span class="truncate text-xs text-gray-500 dark:text-gray-400">
                    {person.relationToMe.key === 'self' ? 'You' : `Your ${person.relationToMe.label}`}
                  </span>
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
</div>
