<script lang="ts">
  // family fork: a photo's comments over Activity, without the viewer (owner 2026-12-04, P147 part 2): a panel at
  // the right on a computer, under the top bar, in the look of Immich's own comments panel; a drawer from the
  // bottom in a phone browser, as the app's comments drawer. The field to write in stays at the bottom of either.
  // Focus moves into it on opening and back to where it was on closing; the drawer is a dialog that keeps focus
  // inside and can be dragged down to close (B228).
  import FamilyComments from '#lib/family/FamilyComments.svelte';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { IconButton } from '@immich/ui';
  import { mdiClose } from '@mdi/js';
  import { onMount } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { fade, fly } from 'svelte/transition';

  type Props = {
    assetId: string;
    onClose: () => void;
  };
  let { assetId, onClose }: Props = $props();

  const phone = new MediaQuery('max-width: 767px');
  let panel = $state<HTMLElement>();

  onMount(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel?.focus();
    return () => {
      if (opener?.isConnected) {
        opener.focus();
      }
    };
  });

  const focusable = () =>
    [
      ...(panel?.querySelectorAll<HTMLElement>('button:not([disabled]), textarea, [href], [tabindex="0"]') ?? []),
    ].filter((element) => element.offsetParent !== null);

  // whether the viewer was open when the key went down: its own Escape closes it before this hears the key
  let viewerOpen = false;
  const onkeydowncapture = () => {
    viewerOpen = assetViewerManager.isViewing;
  };

  const onkeydown = (event: KeyboardEvent) => {
    // the viewer, when open over Activity, has Escape for itself; a field with a draft stops it (FamilyComments)
    if (event.key === 'Escape' && !viewerOpen) {
      event.preventDefault();
      onClose();
      return;
    }
    // the phone drawer is modal: Tab goes round inside it
    if (event.key === 'Tab' && phone.current && panel) {
      const elements = focusable();
      const first = elements[0];
      const last = elements.at(-1);
      if (!first || !last) {
        return;
      }
      const inside = panel.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  // dragging the drawer down by its top closes it, as the app's drawer does
  let dragFrom = $state<number>();
  let dragBy = $state(0);
  const onpointerdown = (event: PointerEvent) => {
    if (!phone.current || (event.target as HTMLElement).closest('button')) {
      return;
    }
    dragFrom = event.clientY;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };
  const onpointermove = (event: PointerEvent) => {
    if (dragFrom !== undefined) {
      dragBy = Math.max(0, event.clientY - dragFrom);
    }
  };
  const onpointerup = () => {
    if (dragFrom === undefined) {
      return;
    }
    const close = dragBy > 120;
    dragFrom = undefined;
    dragBy = 0;
    if (close) {
      onClose();
    }
  };
</script>

<svelte:window {onkeydowncapture} {onkeydown} />

<!-- on a phone the page behind dims, and a tap on it closes the drawer -->
{#if phone.current}
  <button
    type="button"
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-40 bg-black/40"
    aria-label="Close Comments"
    tabindex="-1"
    onclick={onClose}
  ></button>
{/if}
<aside
  bind:this={panel}
  tabindex="-1"
  role={phone.current ? 'dialog' : 'complementary'}
  aria-modal={phone.current ? 'true' : undefined}
  aria-labelledby="comments-panel-title"
  transition:fly={phone.current ? { duration: 200, y: 400, opacity: 1 } : { duration: 150, x: 40 }}
  style:transform={dragBy ? `translateY(${dragBy}px)` : undefined}
  class={[
    'fixed z-50 flex flex-col bg-light outline-none max-md:inset-x-0 max-md:bottom-0 max-md:h-[75dvh] max-md:rounded-t-3xl max-md:shadow-2xl md:top-(--navbar-height) md:right-0 md:bottom-0 md:w-80 md:border-l md:bg-subtle xl:w-96 max-md:dark:bg-gray-900',
    dragFrom === undefined && 'transition-transform duration-200',
  ]}
>
  <div
    class="shrink-0 max-md:touch-none"
    {onpointerdown}
    {onpointermove}
    {onpointerup}
    onpointercancel={onpointerup}
    role="presentation"
  >
    {#if phone.current}
      <div class="flex justify-center pt-2" aria-hidden="true">
        <div class="h-1.5 w-10 rounded-full bg-gray-300 dark:bg-gray-600"></div>
      </div>
    {/if}
    <div class="flex h-16 items-center justify-between gap-2 border-b ps-4 pe-2">
      <h2 id="comments-panel-title" class="text-lg font-semibold">Comments</h2>
      <IconButton
        icon={mdiClose}
        aria-label="Close"
        shape="round"
        color="secondary"
        variant="ghost"
        onclick={onClose}
      />
    </div>
  </div>
  <FamilyComments {assetId} pinned />
</aside>
