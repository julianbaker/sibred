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

<ul class="grid grid-cols-2 gap-x-2 gap-y-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
  {#each people as person (person.id)}
    <li class="flex flex-col items-center gap-1">
      <a
        href={Route.familyPerson({ id: person.id })}
        class="flex w-full flex-col items-center gap-2 rounded-xl p-3 text-center transition-colors hover:bg-gray-100 dark:hover:bg-gray-800"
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
