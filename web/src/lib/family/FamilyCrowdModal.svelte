<script lang="ts">
  // family fork: the people in a crowd, where faces are too close for their names to sit apart on the photo.
  // Left to right as they stand, each with their face; choosing one opens that face's own panel.
  import { Modal, ModalBody } from '@immich/ui';
  import { mdiAccountMultipleOutline } from '@mdi/js';

  type Member = { faceId: string; name: string; picture: string | null };
  type Props = {
    members: Member[];
    /** Whether to offer the ones nobody has named (members; viewers only see names). */
    canName: boolean;
    onClose: (faceId?: string) => void;
  };
  let { members, canName, onClose }: Props = $props();

  const shown = $derived(members.filter((member) => member.name || canName));
</script>

<Modal title="People here" icon={mdiAccountMultipleOutline} onClose={() => onClose()} size="small">
  <ModalBody>
    <ul class="overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-800">
      {#each shown as member, index (member.faceId)}
        <li>
          <button
            type="button"
            class="flex min-h-14 w-full items-center gap-3 px-4 text-start transition-colors hover:bg-gray-200 dark:hover:bg-gray-700 {index >
            0
              ? 'border-t border-gray-200 dark:border-gray-700'
              : ''}"
            onclick={() => onClose(member.faceId)}
          >
            {#if member.picture}
              <img src={member.picture} alt="" class="size-10 shrink-0 rounded-full bg-gray-200 object-cover" />
            {:else}
              <span class="size-10 shrink-0 rounded-full bg-gray-200 dark:bg-gray-700"></span>
            {/if}
            <span class="min-w-0 flex-1 truncate py-2 {member.name ? '' : 'text-primary'}">
              {member.name || 'Add a name'}
            </span>
          </button>
        </li>
      {/each}
    </ul>
  </ModalBody>
</Modal>
