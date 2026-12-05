<script lang="ts">
  // family fork: People's List view, as the mobile app's (owner 2026-12-04): one person per row, their face, name,
  // and how they're related to you, each opening their page
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import { lifespan } from '#lib/family/format.ts';
  import { Route } from '#lib/route.ts';
  import { FamilyPersonKind, type FamilyPersonResponseDto } from '@immich/sdk';

  type Props = { people: FamilyPersonResponseDto[] };
  let { people }: Props = $props();

  const isPet = (person: FamilyPersonResponseDto) => person.kind === FamilyPersonKind.Pet;
  const label = (person: FamilyPersonResponseDto) => person.name || (isPet(person) ? 'Name this pet' : 'Add a name');
  const detail = (person: FamilyPersonResponseDto) =>
    [
      person.relationToMe ? (person.relationToMe.key === 'self' ? 'You' : `Your ${person.relationToMe.label}`) : '',
      lifespan(person),
    ]
      .filter(Boolean)
      .join(' · ');
</script>

<ul class="flex flex-col divide-y overflow-hidden rounded-xl border dark:divide-gray-700 dark:border-gray-700">
  {#each people as person (person.id)}
    <li>
      <a
        href={Route.familyPerson({ id: person.id })}
        class="flex items-center gap-3 px-3 py-2 transition-colors hover:bg-gray-100 dark:hover:bg-gray-800"
      >
        <FamilyFace
          id={person.id}
          name={person.name}
          hasPhotos={person.faceCount > 0}
          class="size-12 shrink-0"
          textClass="text-lg"
        />
        <span class="flex min-w-0 flex-col">
          <span class="truncate font-semibold {person.name ? '' : 'text-primary'}">{label(person)}</span>
          {#if detail(person)}
            <span class="truncate text-sm text-gray-500 dark:text-gray-400">{detail(person)}</span>
          {/if}
        </span>
      </a>
    </li>
  {/each}
</ul>
