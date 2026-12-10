<script lang="ts">
  // family fork: the Edit History row in a photo's Info panel (P144). Family admins and the photo's owner only.
  import FamilyEditHistoryModal from '#lib/family/FamilyEditHistoryModal.svelte';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { canSeeHistory } from '#lib/family/history/format.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import type { AssetResponseDto } from '@immich/sdk';
  import { Icon, Text, modalManager } from '@immich/ui';
  import { mdiChevronRight } from '@mdi/js';

  type Props = { asset: AssetResponseDto };
  let { asset }: Props = $props();

  const visible = $derived(
    familyState.inFamily &&
      authManager.authenticated &&
      canSeeHistory(familyState.isAdmin, authManager.user.id, asset.ownerId),
  );
</script>

{#if visible}
  <section class="px-4 pt-2">
    <button
      type="button"
      class="flex w-full items-center justify-between rounded-xl py-3 text-start hover:bg-subtle"
      onclick={() => modalManager.show(FamilyEditHistoryModal, { asset })}
    >
      <Text fontWeight="semi-bold">Edit History</Text>
      <Icon icon={mdiChevronRight} size="20" />
    </button>
  </section>
{/if}
