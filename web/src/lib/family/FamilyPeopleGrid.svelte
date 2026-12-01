<script lang="ts">
  // family fork: a grid of faces, each opening the person's page: People, Unidentified and Hidden all use it
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import { lifespan } from '#lib/family/format.ts';
  import { Route } from '#lib/route.ts';
  import { FamilyPersonKind, type FamilyPersonResponseDto } from '@immich/sdk';
  import { Text } from '@immich/ui';
  import type { Snippet } from 'svelte';

  type Props = {
    people: FamilyPersonResponseDto[];
    /** Something under each person, such as a button (the Hidden page's Show in People). */
    below?: Snippet<[FamilyPersonResponseDto]>;
  };
  let { people, below }: Props = $props();

  const photos = (count: number) => (count === 1 ? '1 photo' : `${count.toLocaleString()} photos`);
  const isPet = (person: FamilyPersonResponseDto) => person.kind === FamilyPersonKind.Pet;
  const label = (person: FamilyPersonResponseDto) => person.name || (isPet(person) ? 'Name this pet' : 'Add a name');
</script>

<!--
  As the mobile app's People grid: three faces across on a phone, each name centered under its face, and the
  rows fill from the left edge of the page (owner 2026-11-30).
-->
<ul class="-mx-2 grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-y-2">
  {#each people as person (person.id)}
    <li class="flex flex-col items-center gap-1">
      <a
        href={Route.familyPerson({ id: person.id })}
        class="flex w-full flex-col items-center gap-2 rounded-xl p-2 text-center transition-colors hover:bg-gray-100 dark:hover:bg-gray-800"
      >
        <FamilyFace id={person.id} name={person.name} hasPhotos={person.faceCount > 0} />
        <Text fontWeight="semi-bold" color={person.name ? undefined : 'primary'}>{label(person)}</Text>
        {#if person.name && !isPet(person)}
          {#if person.relationToMe}
            <Text size="small" color="muted">
              {person.relationToMe.key === 'self' ? 'You' : `Your ${person.relationToMe.label}`}
            </Text>
          {/if}
          {#if lifespan(person)}
            <Text size="tiny" color="muted">{lifespan(person)}</Text>
          {/if}
        {:else}
          <Text size="tiny" color="muted">
            {photos(person.faceCount)}{lifespan(person) ? ` · ${lifespan(person)}` : ''}
          </Text>
        {/if}
      </a>
      {@render below?.(person)}
    </li>
  {/each}
</ul>
