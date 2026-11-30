<script lang="ts">
  // family fork: what you can do with one face in a photo, the same way as the mobile app. A face nobody has named
  // opens on "Who is this?"; a named one shows who it is, with their page, "Someone Else…" and "Remove Name From
  // Photo" for members. Choosing is a search box, the family's likeliest people for this photo (with why), then
  // everyone; a name nobody has yet makes a new person.
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import { suggestForFace } from '#lib/family/face-suggestions.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { bySurname } from '#lib/family/format.ts';
  import { buildGraph } from '#lib/family/tree/layout.ts';
  import { Route } from '#lib/route.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import {
    FamilyPersonKind,
    createFace,
    createFamilyPerson,
    deleteFace,
    getFamilyPeople,
    getFamilyRelations,
    reassignFacesById,
    type AssetFaceCreateDto,
    type AssetFaceResponseDto,
    type FamilyPersonResponseDto,
    type FamilyRelationResponseDto,
  } from '@immich/sdk';
  import { Button, Input, LoadingSpinner, Modal, ModalBody, Text } from '@immich/ui';
  import { mdiAccountOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';

  type Props = {
    /** The face in the photo; null for one being marked by hand (see `newFace`). */
    face: AssetFaceResponseDto | null;
    /** A box someone drew for a face the photo missed (Tag Someone): saved as a new face on whoever is chosen. */
    newFace?: Omit<AssetFaceCreateDto, 'personId'>;
    /** The family's person for this face, when it has one (their id opens their page). */
    personId: string | null;
    name: string;
    /** A picture of just this face, cut from the photo. */
    picture: string | null;
    /** The people already named in this photo (never offered again). */
    namedInPhoto: string[];
    /** Resolves true when something changed, so the photo's faces are fetched again. */
    onClose: (changed?: boolean) => void;
  };
  let { face, newFace, personId, name, picture, namedInPhoto, onClose }: Props = $props();

  // a face with no name starts on the chooser; members only (viewers look)
  let choosing = $state((!name || !!newFace) && familyState.canContribute);
  let search = $state('');
  let busy = $state(false);
  let people = $state<FamilyPersonResponseDto[] | null>(null);
  let relations = $state<FamilyRelationResponseDto[]>([]);

  onMount(async () => {
    try {
      [people, relations] = await Promise.all([getFamilyPeople(), getFamilyRelations()]);
    } catch (error) {
      handleError(error, 'Could not load the family');
      people = [];
    }
  });

  const isPet = $derived((people ?? []).find((person) => person.id === personId)?.kind === FamilyPersonKind.Pet);
  // people to choose from: named, not hidden, the same kind as the face (a pet's face is a pet), not already here
  const candidates = $derived(
    (people ?? [])
      .filter((person) => person.name && !person.isHidden && person.id !== personId)
      .filter((person) => (person.kind === FamilyPersonKind.Pet) === isPet)
      .filter((person) => !namedInPhoto.includes(person.id)),
  );
  const wanted = $derived(search.trim().toLowerCase());
  const matches = $derived(
    candidates.filter((person) => !wanted || person.name.toLowerCase().includes(wanted)).sort(bySurname),
  );
  const byId = $derived(new Map((people ?? []).map((person) => [person.id, person])));
  const suggested = $derived(
    wanted
      ? []
      : suggestForFace(
          buildGraph(people ?? [], relations),
          namedInPhoto,
          candidates.map((person) => person.id),
        ),
  );
  const exactMatch = $derived(candidates.some((person) => person.name.trim().toLowerCase() === wanted));

  const assign = async (target: () => Promise<string>, failure: string) => {
    busy = true;
    try {
      const id = await target();
      if (newFace) {
        await createFace({ assetFaceCreateDto: { ...newFace, personId: id } });
      } else if (face) {
        await reassignFacesById({ id, faceDto: { id: face.id } });
      }
      onClose(true);
    } catch (error) {
      handleError(error, failure);
      busy = false;
    }
  };

  const choose = (person: FamilyPersonResponseDto) =>
    assign(() => Promise.resolve(person.id), 'Could not save the name');

  // "someone new" is made once: if saving the face on them fails, trying again reuses them
  let created: { name: string; id: string } | null = null;
  const addNew = () =>
    assign(async () => {
      const newName = search.trim();
      if (created?.name !== newName) {
        const person = await createFamilyPerson({
          familyPersonCreateDto: { name: newName, kind: isPet ? FamilyPersonKind.Pet : FamilyPersonKind.Person },
        });
        created = { name: newName, id: person.id };
      }
      return created.id;
    }, 'Could not add them');

  const removeName = async () => {
    if (!face) {
      return;
    }
    busy = true;
    try {
      await deleteFace({ id: face.id, assetFaceDeleteDto: { force: false } });
      onClose(true);
    } catch (error) {
      handleError(error, 'Could not remove the name');
      busy = false;
    }
  };

  const openPage = async () => {
    onClose(false);
    if (personId) {
      await goto(Route.familyPerson({ id: personId }));
    }
  };

  const firstName = $derived(name.trim().split(/\s+/, 1)[0]);
</script>

<Modal
  title={choosing ? 'Who is this?' : name || 'Not named yet'}
  icon={mdiAccountOutline}
  onClose={() => onClose(false)}
  size="small"
>
  <ModalBody>
    <div class="flex flex-col gap-4">
      <div class="flex items-center gap-4">
        {#if picture}
          <img src={picture} alt="" class="size-20 shrink-0 rounded-full bg-gray-200 object-cover dark:bg-gray-700" />
        {/if}
        {#if choosing}
          <Text color="muted">
            {name ? `Choose who this really is instead of ${firstName}.` : 'Choose them below, or type a new name.'}
          </Text>
        {:else if name}
          <Text color="muted">In this photo.</Text>
        {:else}
          <Text color="muted">Nobody has said who this is yet.</Text>
        {/if}
      </div>

      {#if !choosing}
        <!-- one column of actions, the main one first -->
        <div class="flex flex-col items-start gap-2">
          {#if personId && name}
            <Button shape="round" onclick={openPage}>Open {firstName}’s Page</Button>
          {/if}
          {#if familyState.canContribute}
            <Button variant="outline" shape="round" disabled={busy} onclick={() => (choosing = true)}>
              {name ? 'Someone Else…' : 'Add a Name…'}
            </Button>
            <Button variant="ghost" color="danger" shape="round" loading={busy} onclick={removeName}>
              {name ? 'Remove Name From Photo' : 'This Isn’t a Person'}
            </Button>
          {/if}
        </div>
      {:else if people === null}
        <div class="flex justify-start py-4"><LoadingSpinner /></div>
      {:else}
        <Input bind:value={search} placeholder="Name" aria-label="Their name" />

        {#if suggested.length > 0}
          <div>
            <p class="mb-1.5 px-1 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Suggested
            </p>
            <ul class="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
              {#each suggested as suggestion (suggestion.id)}
                {const person = $derived(byId.get(suggestion.id))}
                {#if person}
                  <li class="shrink-0">
                    <button
                      type="button"
                      class="flex w-24 flex-col items-center gap-1 rounded-xl p-2 text-center transition-colors hover:bg-gray-100 dark:hover:bg-gray-800"
                      disabled={busy}
                      onclick={() => choose(person)}
                    >
                      <FamilyFace
                        id={person.id}
                        name={person.name}
                        hasPhotos={person.faceCount > 0}
                        version={person.updatedAt}
                        class="size-14"
                        textClass="text-xl"
                      />
                      <span class="w-full truncate text-sm font-medium">{person.name.split(' ', 1)[0]}</span>
                      <span class="w-full truncate text-xs text-gray-500 dark:text-gray-400">{suggestion.reason}</span>
                    </button>
                  </li>
                {/if}
              {/each}
            </ul>
          </div>
        {/if}

        <ul class="max-h-72 overflow-y-auto rounded-2xl bg-gray-100 dark:bg-gray-800">
          {#if wanted && !exactMatch}
            <li>
              <button
                type="button"
                class="flex min-h-13 w-full items-center gap-3 px-4 text-start text-primary transition-colors hover:bg-gray-200 dark:hover:bg-gray-700"
                disabled={busy}
                onclick={addNew}
              >
                Add “{search.trim()}” as someone new
              </button>
            </li>
          {/if}
          {#each matches as person, index (person.id)}
            <li>
              <button
                type="button"
                class="flex min-h-13 w-full items-center gap-3 px-4 text-start transition-colors hover:bg-gray-200 dark:hover:bg-gray-700 {index >
                  0 ||
                (wanted && !exactMatch)
                  ? 'border-t border-gray-200 dark:border-gray-700'
                  : ''}"
                disabled={busy}
                onclick={() => choose(person)}
              >
                <FamilyFace
                  id={person.id}
                  name={person.name}
                  hasPhotos={person.faceCount > 0}
                  version={person.updatedAt}
                  class="size-9"
                  textClass="text-sm"
                />
                <span class="min-w-0 flex-1 truncate py-2">{person.name}</span>
              </button>
            </li>
          {/each}
          {#if matches.length === 0 && !wanted}
            <li class="px-4 py-3"><Text color="muted">Type their name to add them.</Text></li>
          {/if}
        </ul>
        {#if name}
          <div>
            <Button variant="ghost" shape="round" disabled={busy} onclick={() => (choosing = false)}>Back</Button>
          </div>
        {/if}
      {/if}
    </div>
  </ModalBody>
</Modal>
