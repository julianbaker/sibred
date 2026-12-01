<script lang="ts">
  // family fork: everyone in the family as a grid of faces, the same way as the mobile app's People: your
  // relatives first, then everyone else, then pets, in the order chosen. Faces nobody has named are a page of
  // their own (Unidentified), from the row at the bottom, and hidden people a page below that.
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import FamilyPageLink from '#lib/family/FamilyPageLink.svelte';
  import FamilyPeopleGrid from '#lib/family/FamilyPeopleGrid.svelte';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { groupPeople, peoplePrefs, type PeopleShown, type PeopleSort } from '#lib/family/people-order.ts';
  import { Route } from '#lib/route.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { FamilyPersonKind, createFamilyPerson } from '@immich/sdk';
  import { Alert, Button, Input, MenuItemType, Stack, Text, menuManager, type MenuItems } from '@immich/ui';
  import { mdiCheck, mdiFilterVariant } from '@mdi/js';
  import { goto } from '$app/navigation';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();

  let search = $state('');
  let newName = $state('');
  let newKind = $state<FamilyPersonKind>(FamilyPersonKind.Person);
  let adding = $state(false);

  const groups = $derived(
    groupPeople(data.people ?? [], { sort: $peoplePrefs.sort, withoutPhotos: $peoplePrefs.withoutPhotos, search }),
  );
  const shown = $derived($peoplePrefs.shown);
  const showPeople = $derived(shown !== 'pets');
  const showPets = $derived(shown !== 'people');
  const nothing = $derived(
    (!showPeople || groups.relatives.length + groups.others.length === 0) && (!showPets || groups.pets.length === 0),
  );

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

  // anything other than the usual view (everyone, closest first, only people in photos)
  const filtered = $derived(shown !== 'all' || $peoplePrefs.sort !== 'closest' || $peoplePrefs.withoutPhotos);
  // a check by what's chosen; the others get an icon that draws nothing, so the words line up
  const NO_CHECK = 'M0,0';
  const ticked = (on: boolean) => ({ icon: on ? mdiCheck : NO_CHECK });
  const openFilter = async (event: MouseEvent) => {
    const items: MenuItems = [
      ...SHOWN.map((option) => ({
        title: option.label,
        ...ticked(shown === option.value),
        onAction: () => ($peoplePrefs.shown = option.value),
      })),
      MenuItemType.Divider,
      ...SORTS.map((option) => ({
        title: option.label,
        ...ticked($peoplePrefs.sort === option.value),
        onAction: () => ($peoplePrefs.sort = option.value),
      })),
      MenuItemType.Divider,
      {
        title: 'People Without Photos',
        ...ticked($peoplePrefs.withoutPhotos),
        onAction: () => ($peoplePrefs.withoutPhotos = !$peoplePrefs.withoutPhotos),
      },
    ];
    await menuManager.show({ target: event.currentTarget as HTMLElement, position: 'top-right', items });
  };

  const onAdd = async (event: Event) => {
    event.preventDefault();
    if (!newName.trim()) {
      return;
    }
    adding = true;
    try {
      const person = await createFamilyPerson({ familyPersonCreateDto: { name: newName.trim(), kind: newKind } });
      await goto(Route.familyPerson({ id: person.id }));
    } catch (error) {
      handleError(error, 'Could not add the person');
      adding = false;
    }
  };
</script>

<UserPageLayout title={data.meta.title}>
  {#snippet buttons()}
    <Button href={Route.familyTree()} variant="ghost" shape="round" size="small">Family Tree</Button>
  {/snippet}
  <div class="mx-auto flex max-w-5xl flex-col gap-6 px-2 pt-2 pb-16">
    {#if !data.people}
      <Alert color="secondary" title="You're not in a family library yet." />
    {:else}
      <!--
        One row: the search box and a Filter button. What to show, the order and people without photos live in
        the Filter menu, so faces start near the top of a phone screen (owner 2026-11-30).
      -->
      <div class="flex items-center gap-2">
        <div class="max-w-md grow">
          <Input bind:value={search} placeholder="Find someone" aria-label="Find someone" />
        </div>
        <Button
          variant={filtered ? 'filled' : 'outline'}
          shape="round"
          leadingIcon={mdiFilterVariant}
          onclick={openFilter}>Filter</Button
        >
      </div>

      {#if nothing}
        <Text color="muted">
          {#if search.trim()}
            No one by that name.
          {:else if shown === 'pets'}
            No pets found yet.
          {:else if groups.withoutPhotosCount > 0 && !$peoplePrefs.withoutPhotos}
            No one named is in a photo yet. To list everyone, choose Filter, then People Without Photos.
          {:else}
            No one has been named yet.
          {/if}
        </Text>
      {/if}

      {#if showPeople && groups.relatives.length > 0}
        <section class="flex flex-col gap-3">
          <Text size="large" fontWeight="semi-bold">Relatives</Text>
          <FamilyPeopleGrid people={groups.relatives} />
        </section>
      {/if}

      {#if showPeople && groups.others.length > 0}
        <section class="flex flex-col gap-3">
          <!-- a heading only when there's a list above it to tell apart from -->
          {#if groups.relatives.length > 0}
            <Text size="large" fontWeight="semi-bold">Others</Text>
          {/if}
          <FamilyPeopleGrid people={groups.others} />
        </section>
      {/if}

      {#if showPets && groups.pets.length > 0}
        <section class="flex flex-col gap-3">
          {#if shown === 'all'}
            <Text size="large" fontWeight="semi-bold">Pets</Text>
          {/if}
          <FamilyPeopleGrid people={groups.pets} />
        </section>
      {/if}

      {#if showPeople && !search.trim() && (groups.unidentified.length > 0 || groups.hiddenCount > 0)}
        <FamilyPageLink
          href={Route.familyUnidentified()}
          label="Unidentified"
          detail={groups.unidentified.length > 0 ? groups.unidentified.length.toLocaleString() : undefined}
        />
      {/if}

      {#if familyState.canContribute}
        <section class="rounded-xl border p-4 dark:border-gray-700">
          <form onsubmit={onAdd}>
            <Stack gap={3}>
              <Text fontWeight="semi-bold">Add someone without photos</Text>
              <Text size="small" color="muted"
                >For example a grandparent or great-grandparent, or a much-loved dog, so they can be in the tree.</Text
              >
              <div class="flex flex-wrap gap-2">
                <div class="min-w-60 flex-1"><Input bind:value={newName} placeholder="Their name" /></div>
                <select
                  bind:value={newKind}
                  aria-label="Person or pet"
                  class="rounded-xl border border-gray-300 bg-white px-3 text-sm dark:border-gray-600 dark:bg-gray-800"
                >
                  <option value={FamilyPersonKind.Person}>Person</option>
                  <option value={FamilyPersonKind.Pet}>Pet</option>
                </select>
                <Button type="submit" shape="round" loading={adding} disabled={!newName.trim()}>Add</Button>
              </div>
            </Stack>
          </form>
        </section>
      {/if}

      {#if familyState.canContribute}
        <section class="flex flex-wrap items-center gap-3 rounded-xl border p-4 dark:border-gray-700">
          <div class="min-w-60 flex-1">
            <Text fontWeight="semi-bold">Invite someone to the family</Text>
            <Text size="small" color="muted">
              {familyState.isAdmin
                ? 'Make an invite link, or approve requests from the family.'
                : 'Ask for an invite and an admin will approve it.'}
            </Text>
          </div>
          <Button href={Route.family()} shape="round" variant="outline">
            {familyState.isAdmin ? 'Invite Someone' : 'Ask for an Invite'}
          </Button>
        </section>
      {/if}
    {/if}
  </div>
</UserPageLayout>
