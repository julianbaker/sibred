<script lang="ts">
  // family fork: People, as the mobile app's (owner 2026-12-04, P150; web P147): everyone in the family as the
  // family tree (the default), a grid of faces or a list, switched in the bar's Filters menu. The bar also finds one
  // person at a time: in the tree, picking someone moves the tree to them; in Grid and List, the words narrow the
  // page and picking someone opens their page. Grid and List: relatives first, then everyone else, then pets, in the
  // order chosen; faces nobody has named are a page of their own (Unidentified), hidden people a page below that.
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import FamilyPageLink from '#lib/family/FamilyPageLink.svelte';
  import FamilyPeopleGrid from '#lib/family/FamilyPeopleGrid.svelte';
  import FamilyPeopleList from '#lib/family/FamilyPeopleList.svelte';
  import PeopleBar from '#lib/family/PeopleBar.svelte';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { bySurname } from '#lib/family/format.ts';
  import { me } from '#lib/family/me.svelte.ts';
  import { groupPeople, peoplePrefs, peopleView } from '#lib/family/people-order.ts';
  import { createServerAddress } from '#lib/family/server-address.svelte.ts';
  import FamilyTree from '#lib/family/tree/FamilyTree.svelte';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import {
    FamilyPersonKind,
    createFamilyPerson,
    getFamilyPeople,
    getFamilyRelations,
    updateFamilyPerson,
    type FamilyPersonResponseDto,
  } from '@immich/sdk';
  import { Alert, Button, Heading, Input, Modal, ModalBody, ModalFooter, Stack, Text } from '@immich/ui';
  import { onMount } from 'svelte';
  import { goto, replaceState } from '$app/navigation';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();
  const serverAddress = createServerAddress();

  onMount(() => void familyState.load());

  // the page owns the data; the tree re-centres without reloading anything
  let people = $state(data.people ?? []);
  let relations = $state(data.relations);
  let focusId = $state<string | null>(data.focusId);
  let meId = $state<string | null>(data.meId);

  $effect(() => {
    // a new load (e.g. ?choose, or a link to someone) replaces the local state
    people = data.people ?? [];
    relations = data.relations;
    focusId = data.focusId;
    meId = data.meId;
  });

  // a link to the tree (?view=tree) switches the view once; the address then drops it, so the view chosen here
  // is the one a reload keeps
  $effect(() => {
    if (data.view) {
      $peopleView.view = data.view;
      const url = new URL(location.href);
      url.searchParams.delete('view');
      void replaceState(url, {});
    }
  });

  const view = $derived($peopleView.view);
  let query = $state('');
  let searchInput = $state<HTMLInputElement>();
  let tree = $state<FamilyTree>();

  // ---- Tree
  const isPet = (person: FamilyPersonResponseDto) => person.kind === FamilyPersonKind.Pet;
  // Show Pets off leaves pets out of the tree altogether (owner 2026-12-04); their links go with them
  const treePeople = $derived($peopleView.treePets ? people : people.filter((person) => !isPet(person)));
  // a hidden pet can't be the root: the tree goes back to you
  const inTree = (id: string | null) => !!id && treePeople.some((person) => person.id === id);
  const treeFocus = $derived(inTree(focusId) ? focusId : inTree(meId) ? meId : null);
  const named = $derived(treePeople.filter((person) => person.name).sort(bySurname));
  // a pet can't be you (B232)
  const whoChoices = $derived(named.filter((person) => !isPet(person)));

  const focusOn = (id: string) => {
    focusId = id;
    const url = new URL(location.href);
    url.searchParams.delete('choose');
    url.searchParams.set('focus', id);
    // update the address without a navigation, so Back and shared links keep working
    void replaceState(url, {});
  };

  const pickInBar = (person: FamilyPersonResponseDto) => {
    if (tree) {
      tree.choose(person.id);
    } else {
      focusOn(person.id);
    }
  };

  const reload = async () => {
    const [nextPeople, nextRelations] = await Promise.all([getFamilyPeople(), getFamilyRelations()]);
    people = nextPeople;
    relations = nextRelations;
    meId = nextPeople.find((person) => person.linkedUserId === authManager.user.id)?.id ?? null;
  };

  // Choosing someone asks once whether that's you, worded as the mobile app asks it: "Are You Rob?",
  // Just Looking / This Is Me. No, or anyone after that, just opens their tree.
  let askedWhoIAm = false;
  let asking = $state<FamilyPersonResponseDto | null>(null);
  const answer = async (isMe: boolean) => {
    const person = asking;
    asking = null;
    if (!person) {
      return;
    }
    if (isMe) {
      await chooseMe(person);
    } else {
      focusOn(person.id);
    }
  };
  const pick = (person: FamilyPersonResponseDto) => {
    if (askedWhoIAm || !familyState.canContribute || meId || person.linkedUserId) {
      focusOn(person.id);
      return;
    }
    askedWhoIAm = true;
    asking = person;
  };
  const chooseMe = async (person: FamilyPersonResponseDto) => {
    try {
      await updateFamilyPerson({ id: person.id, familyPersonUpdateDto: { linkedUserId: authManager.user.id } });
      await Promise.all([reload(), me.refresh()]);
      focusOn(person.id);
    } catch (error) {
      handleError(error, 'Could not save');
    }
  };

  // ---- Grid and List
  const search = $derived(view === 'tree' ? '' : query);
  const groups = $derived(
    groupPeople(people, { sort: $peoplePrefs.sort, withoutPhotos: $peoplePrefs.withoutPhotos, search }),
  );
  const shown = $derived($peoplePrefs.shown);
  const showPeople = $derived(shown !== 'pets');
  const showPets = $derived(shown !== 'people');
  const nothing = $derived(
    (!showPeople || groups.relatives.length + groups.others.length === 0) && (!showPets || groups.pets.length === 0),
  );

  let newName = $state('');
  let newKind = $state<FamilyPersonKind>(FamilyPersonKind.Person);
  let adding = $state(false);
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

{#snippet section(list: FamilyPersonResponseDto[], heading: string | undefined)}
  <section class="flex flex-col gap-3">
    {#if heading}
      <Text size="large" fontWeight="semi-bold">{heading}</Text>
    {/if}
    {#if view === 'list'}
      <FamilyPeopleList people={list} />
    {:else}
      <FamilyPeopleGrid people={list} />
    {/if}
  </section>
{/snippet}

<UserPageLayout title={data.meta.title} scrollbar={view !== 'tree'}>
  {#if !data.people}
    <div class="mx-auto max-w-3xl px-2 pt-2">
      <Alert color="secondary" title="You're not in a family library yet." />
    </div>
  {:else if view === 'tree'}
    <!-- the bar on top on a computer; in a phone browser it's fixed at the bottom, so the tree leaves room for it -->
    <!-- pt-2 as in Grid and List, so the bar stays put when the view changes (B232) -->
    <div class="flex h-full flex-col gap-3 pt-2 pb-20 md:pb-0">
      <PeopleBar {people} bind:query bind:input={searchInput} onPick={pickInBar} />
      {#if named.length === 0}
        <div class="max-w-3xl">
          <Alert
            color="secondary"
            title="No one has been named yet. Name people in Grid or List view to start the tree."
          />
        </div>
      {:else if !treeFocus}
        <!-- nobody chosen and no "this is me": ask, never guess -->
        <div class="flex min-h-0 flex-1 immich-scrollbar flex-col gap-6 overflow-y-auto pb-16">
          <div class="flex flex-col gap-2">
            <Heading size="medium">Who Are You?</Heading>
            <Text color="muted">Find yourself to see your family around you, or choose anyone to explore theirs.</Text>
          </div>
          <ul class="-mx-2 grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-y-2">
            {#each whoChoices as person (person.id)}
              <li>
                <button
                  type="button"
                  class="flex w-full flex-col items-center gap-2 rounded-xl p-2 text-center transition-colors hover:bg-gray-100 dark:hover:bg-gray-800"
                  onclick={() => pick(person)}
                >
                  <FamilyFace id={person.id} name={person.name} hasPhotos={person.faceCount > 0} class="size-20" />
                  <Text size="small" fontWeight="semi-bold">{person.name}</Text>
                </button>
              </li>
            {/each}
          </ul>
        </div>
      {:else}
        <div class="min-h-0 flex-1">
          <FamilyTree
            bind:this={tree}
            {people}
            hidePets={!$peopleView.treePets}
            {relations}
            focusId={treeFocus}
            {meId}
            canEdit={familyState.canContribute}
            myUserId={authManager.user.id}
            onFocus={focusOn}
            onChanged={reload}
            onSearch={() => searchInput?.focus()}
          />
        </div>
      {/if}
    </div>
  {:else}
    <!-- left-aligned, so the bar stays put when the view changes -->
    <div class="flex max-w-5xl flex-col gap-6 pt-2 pb-28 md:pb-16">
      <PeopleBar {people} bind:query bind:input={searchInput} onPick={pickInBar} />

      {#if nothing}
        <Text color="muted">
          {#if search.trim()}
            No one by that name.
          {:else if shown === 'pets'}
            No pets found yet.
          {:else if groups.withoutPhotosCount > 0 && !$peoplePrefs.withoutPhotos}
            No one named is in a photo yet. To list them, choose Filters, then Show Everyone.
          {:else}
            No one has been named yet.
          {/if}
        </Text>
      {/if}

      {#if showPeople && groups.relatives.length > 0}
        {@render section(groups.relatives, 'Relatives')}
      {/if}
      {#if showPeople && groups.others.length > 0}
        <!-- a heading only when there's a list above it to tell apart from -->
        {@render section(groups.others, groups.relatives.length > 0 ? 'Others' : undefined)}
      {/if}
      {#if showPets && groups.pets.length > 0}
        {@render section(groups.pets, shown === 'all' ? 'Pets' : undefined)}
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
              <Text fontWeight="semi-bold">Add Someone</Text>
              <Text size="small" color="muted">For people and pets who aren’t in any photos.</Text>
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

      {#if familyState.canContribute && serverAddress.showInviteControls}
        <div class="flex">
          <Button href={Route.family()} shape="round" variant="outline">
            {familyState.isAdmin ? 'Invite Someone' : 'Request an Invite'}
          </Button>
        </div>
      {/if}
    </div>
  {/if}
</UserPageLayout>

{#if asking}
  <Modal title={`Are You ${asking.name}?`} size="small" onClose={() => answer(false)}>
    <ModalBody>
      <Text>The tree will open around you next time.</Text>
    </ModalBody>
    <ModalFooter>
      <Button shape="round" color="secondary" fullWidth onclick={() => answer(false)}>Just Looking</Button>
      <Button shape="round" fullWidth onclick={() => answer(true)}>This Is Me</Button>
    </ModalFooter>
  </Modal>
{/if}
