<script lang="ts">
  // family fork: a photo's Edit History (P144; the iPhone app's photo/[id]/history screen). Everything family
  // members changed on it, newest first: what, from and to, who and when, and Revert on each change that is still
  // the photo's current value (members and admins; asked first, as the app does). A revert is recorded as a change of
  // its own, so it can be reverted too.
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { fieldName, valueText, whoAndWhen } from '#lib/family/history/format.ts';
  import { eventManager } from '#lib/managers/event-manager.svelte.ts';
  import { getServerErrorMessage } from '#lib/utils/handle-error.ts';
  import {
    getAssetInfo,
    getFamilyAssetHistory,
    revertFamilyAssetHistory,
    type AssetResponseDto,
    type FamilyAssetHistoryEntryDto,
  } from '@immich/sdk';
  import { Button, LoadingSpinner, Modal, ModalBody, Text, modalManager, toastManager } from '@immich/ui';
  import { mdiUndo } from '@mdi/js';
  import { onMount } from 'svelte';

  type Props = { asset: AssetResponseDto; onClose: () => void };
  let { asset, onClose }: Props = $props();

  let entries = $state<FamilyAssetHistoryEntryDto[] | null>(null);
  let failed = $state(false);
  let reverting = $state<string | null>(null);
  // the photo's own time zone, for dates recorded without one
  let timeZone = $state(asset.exifInfo?.timeZone);

  const load = async () => {
    try {
      entries = await getFamilyAssetHistory({ id: asset.id });
      failed = false;
    } catch {
      failed = entries === null;
    }
  };

  onMount(load);

  const key = (entry: FamilyAssetHistoryEntryDto) => `${entry.id}-${entry.field}`;

  const revert = async (entry: FamilyAssetHistoryEntryDto) => {
    const name = fieldName(entry.field);
    const confirmed = await modalManager.showDialog({
      title: `Change ${name} Back?`,
      prompt: `It goes back to ${valueText(entry.field, entry.before, timeZone)}.`,
      confirmText: 'Revert',
      confirmColor: 'danger',
      icon: mdiUndo,
    });
    if (!confirmed) {
      return;
    }
    reverting = key(entry);
    try {
      await revertFamilyAssetHistory({
        id: asset.id,
        familyAssetHistoryRevertDto: { id: entry.id, field: entry.field },
      });
    } catch (error) {
      const reason = getServerErrorMessage(error);
      toastManager.danger(reason ? `Couldn’t Change ${name} Back. ${reason}` : `Couldn’t Change ${name} Back.`);
      reverting = null;
      // after a refusal the list is probably out of date (that is usually why it was refused)
      await load();
      return;
    }
    // changed back; the photo's details in the viewer, fresh from the server (if that fails, the viewer shows them the
    // next time the photo opens; the change itself is made)
    try {
      const fresh = await getAssetInfo({ id: asset.id });
      timeZone = fresh.exifInfo?.timeZone;
      eventManager.emit('AssetUpdate', fresh);
    } catch {
      // the list below still shows the change
    }
    reverting = null;
    await load();
  };
</script>

<Modal title="Edit History" size="medium" {onClose}>
  <ModalBody>
    {#if entries === null && !failed}
      <div class="flex justify-center py-10"><LoadingSpinner /></div>
    {:else if entries === null}
      <div class="flex flex-col items-start gap-3">
        <Text color="muted">Couldn’t load the edit history.</Text>
        <Button shape="round" variant="outline" onclick={load}>Try Again</Button>
      </div>
    {:else if entries.length === 0}
      <Text color="muted">No Changes</Text>
    {:else}
      <ul class="flex flex-col divide-y divide-gray-200 dark:divide-gray-700">
        {#each entries as entry (key(entry))}
          <li class="flex items-center gap-3 py-3">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Text fontWeight="semi-bold">{fieldName(entry.field)}</Text>
              <Text size="small" class="wrap-break-word">
                {valueText(entry.field, entry.before, timeZone)} → {valueText(entry.field, entry.after, timeZone)}
              </Text>
              <Text size="tiny" color="muted">{whoAndWhen(entry)}</Text>
            </div>
            {#if entry.revertible && familyState.canContribute}
              <Button
                size="small"
                shape="round"
                variant="outline"
                disabled={reverting !== null}
                onclick={() => revert(entry)}
              >
                Revert
              </Button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </ModalBody>
</Modal>
