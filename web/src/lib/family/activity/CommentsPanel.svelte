<script lang="ts">
  // family fork: a photo's comments over Activity, without the viewer (owner 2026-12-04, P147 part 2): a panel at
  // the right on a computer, as the viewer's Info panel sits; a drawer from the bottom in a phone browser, as the
  // app's comments drawer.
  import FamilyComments from '#lib/family/FamilyComments.svelte';
  import { IconButton, Text } from '@immich/ui';
  import { mdiClose } from '@mdi/js';
  import { fly } from 'svelte/transition';

  type Props = { assetId: string; onClose: () => void };
  let { assetId, onClose }: Props = $props();

  const onkeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };
</script>

<svelte:window {onkeydown} />

<!-- on a phone the page behind dims and closes the drawer when tapped -->
<button type="button" class="fixed inset-0 z-40 bg-black/30 md:hidden" aria-label="Close Comments" onclick={onClose}
></button>
<aside
  transition:fly={{ duration: 150, x: 40 }}
  aria-label="Comments"
  class="fixed z-50 flex flex-col bg-light shadow-xl max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[75vh] max-md:rounded-t-2xl md:inset-y-0 md:right-0 md:w-90 md:border-l dark:border-gray-700"
>
  <div class="flex items-center justify-between gap-2 px-4 pt-3 pb-1">
    <Text size="large" fontWeight="semi-bold">Comments</Text>
    <IconButton icon={mdiClose} aria-label="Close" shape="round" color="secondary" variant="ghost" onclick={onClose} />
  </div>
  <div class="overflow-y-auto px-4 pb-4">
    <FamilyComments {assetId} />
  </div>
</aside>
