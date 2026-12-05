<script lang="ts">
  // family fork: a photos post's photos, as the app's Feed shows them (owner 2026-12-04): tall 4:5 pages of up to
  // six in a bento of mixed sizes, different on every page, scrolled sideways (a swipe on a phone), with page dots
  // under them and, on a computer, previous and next arrows on hover. No "+N".
  import FeedTile from '#lib/family/activity/FeedTile.svelte';
  import { mosaic, toPages } from '#lib/family/activity/feed.ts';
  import { IconButton } from '@immich/ui';
  import { mdiChevronLeft, mdiChevronRight } from '@mdi/js';

  type Props = { ids: string[]; seed: string; onOpen: (id: string) => void };
  let { ids, seed, onOpen }: Props = $props();

  const pages = $derived(toPages(ids));
  let page = $state(0);
  let scroller = $state<HTMLElement>();

  const onscroll = () => {
    if (scroller && scroller.clientWidth > 0) {
      page = Math.round(scroller.scrollLeft / scroller.clientWidth);
    }
  };

  const goTo = (index: number) => {
    const target = Math.min(Math.max(index, 0), pages.length - 1);
    scroller?.scrollTo({ left: target * scroller.clientWidth, behavior: 'smooth' });
  };
</script>

<div class="group">
  <div class="relative">
    <div
      bind:this={scroller}
      {onscroll}
      class="flex snap-x snap-mandatory scrollbar-hidden overflow-x-auto overscroll-x-contain rounded-xl"
    >
      {#each pages as onPage, pageIndex (pageIndex)}
        <div class="grid aspect-4/5 w-full shrink-0 snap-start grid-cols-6 grid-rows-6 gap-0.5">
          {#each mosaic(onPage.length, `${seed}:${pageIndex}`) as tile, index (onPage[index])}
            <FeedTile id={onPage[index]} {tile} near={Math.abs(pageIndex - page) <= 1} {onOpen} />
          {/each}
        </div>
      {/each}
    </div>

    {#if pages.length > 1 && page > 0}
      <div
        class="absolute top-1/2 left-2 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-100 max-md:hidden"
      >
        <IconButton
          icon={mdiChevronLeft}
          aria-label="Previous"
          shape="round"
          color="secondary"
          class="bg-white/90 shadow-sm dark:bg-gray-800/90"
          onclick={() => goTo(page - 1)}
        />
      </div>
    {/if}
    {#if pages.length > 1 && page < pages.length - 1}
      <div
        class="absolute top-1/2 right-2 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-100 max-md:hidden"
      >
        <IconButton
          icon={mdiChevronRight}
          aria-label="Next"
          shape="round"
          color="secondary"
          class="bg-white/90 shadow-sm dark:bg-gray-800/90"
          onclick={() => goTo(page + 1)}
        />
      </div>
    {/if}
  </div>

  {#if pages.length > 1}
    <div class="flex h-6 items-center justify-center gap-2" role="group" aria-label="Pages">
      {#each pages as _, index (index)}
        <button
          type="button"
          class="size-2 rounded-full transition-colors {index === page
            ? 'bg-gray-700 dark:bg-gray-200'
            : 'bg-gray-300 dark:bg-gray-600'}"
          aria-label="Page {index + 1} of {pages.length}"
          aria-current={index === page ? 'true' : undefined}
          onclick={() => goTo(index)}
        ></button>
      {/each}
    </div>
  {/if}
</div>
