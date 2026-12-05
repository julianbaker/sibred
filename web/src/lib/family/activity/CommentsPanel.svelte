<script lang="ts">
  // family fork: a photo's comments over Activity, without the viewer (owner 2026-12-04, P147 part 2): a panel at
  // the right on a computer, under the top bar, in the look of Immich's own comments panel; a drawer from the
  // bottom in a phone browser, as the app's comments drawer. The field to write in stays at the bottom of either.
  import FamilyComments from '#lib/family/FamilyComments.svelte';
  import { IconButton } from '@immich/ui';
  import { mdiClose } from '@mdi/js';
  import { MediaQuery } from 'svelte/reactivity';
  import { fade, fly } from 'svelte/transition';

  type Props = {
    assetId: string;
    onClose: () => void;
  };
  let { assetId, onClose }: Props = $props();

  const phone = new MediaQuery('max-width: 767px');

  const onkeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };
</script>

<svelte:window {onkeydown} />

<!-- on a phone the page behind dims, and a tap on it closes the drawer -->
{#if phone.current}
  <button
    type="button"
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-40 bg-black/40"
    aria-label="Close Comments"
    onclick={onClose}
  ></button>
{/if}
<aside
  transition:fly={phone.current ? { duration: 200, y: 400, opacity: 1 } : { duration: 150, x: 40 }}
  aria-label="Comments"
  class="fixed z-50 flex flex-col bg-light max-md:inset-x-0 max-md:bottom-0 max-md:h-[75dvh] max-md:rounded-t-3xl max-md:shadow-2xl md:top-(--navbar-height) md:right-0 md:bottom-0 md:w-80 md:border-l md:bg-subtle xl:w-96 max-md:dark:bg-gray-900"
>
  {#if phone.current}
    <div class="flex justify-center pt-2" aria-hidden="true">
      <div class="h-1.5 w-10 rounded-full bg-gray-300 dark:bg-gray-600"></div>
    </div>
  {/if}
  <div class="flex h-16 shrink-0 items-center justify-between gap-2 border-b ps-4 pe-2">
    <h2 class="text-lg font-semibold">Comments</h2>
    <IconButton icon={mdiClose} aria-label="Close" shape="round" color="secondary" variant="ghost" onclick={onClose} />
  </div>
  <FamilyComments {assetId} pinned />
</aside>
