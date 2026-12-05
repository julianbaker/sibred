<script lang="ts">
  // family fork: who posted, as the app's Feed shows them (B199): the face of the family person their account is
  // (the picture People and the tree show), else their account's profile picture, else their first letter.
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import { getProfileImageUrl } from '#lib/utils.ts';
  import type { FamilyPersonResponseDto, UserResponseDto } from '@immich/sdk';

  type Props = { userId: string | null; name: string; person?: FamilyPersonResponseDto };
  let { userId, name, person }: Props = $props();

  let failed = $state(false);
</script>

{#if person && person.faceCount > 0}
  <FamilyFace
    id={person.id}
    name={person.name}
    hasPhotos
    version={person.updatedAt}
    class="size-10"
    textClass="text-base"
  />
{:else if userId && !failed}
  <img
    src={getProfileImageUrl({ id: userId } as UserResponseDto)}
    alt=""
    class="size-10 shrink-0 rounded-full bg-gray-200 object-cover dark:bg-gray-700"
    loading="lazy"
    onerror={() => (failed = true)}
  />
{:else}
  <FamilyFace id="" {name} hasPhotos={false} class="size-10" textClass="text-base" />
{/if}
