<script lang="ts">
  // family fork: who posted or commented, as the app's Feed shows them (B199): the face of the family person their
  // account is (the picture People and the tree show), else their account's profile picture, else their first letter.
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import { getProfileImageUrl } from '#lib/utils.ts';
  import type { FamilyPersonResponseDto, UserResponseDto } from '@immich/sdk';

  type Props = {
    userId: string | null;
    name: string;
    person?: FamilyPersonResponseDto;
    /** Posts use the regular size; comments the small one. */
    size?: 'regular' | 'small';
  };
  let { userId, name, person, size = 'regular' }: Props = $props();

  let failed = $state(false);
  const box = $derived(size === 'small' ? 'size-8' : 'size-10');
  const letter = $derived(size === 'small' ? 'text-sm' : 'text-base');
</script>

{#if person && person.faceCount > 0}
  <FamilyFace id={person.id} name={person.name} hasPhotos version={person.updatedAt} class={box} textClass={letter} />
{:else if userId && !failed}
  <img
    src={getProfileImageUrl({ id: userId } as UserResponseDto)}
    alt=""
    class="{box} shrink-0 rounded-full bg-gray-200 object-cover dark:bg-gray-700"
    loading="lazy"
    onerror={() => (failed = true)}
  />
{:else}
  <FamilyFace id="" {name} hasPhotos={false} class={box} textClass={letter} />
{/if}
