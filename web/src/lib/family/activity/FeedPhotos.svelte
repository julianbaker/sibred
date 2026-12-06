<script lang="ts">
  // family fork: a photos post's photos, as the app's Feed shows them (owner 2026-12-04): tall 4:5 pages of up to
  // six in a bento of mixed sizes, different on every page, scrolled sideways (a swipe on a phone), with page dots
  // under them and, on a computer, previous and next arrows on hover. No "+N".
  import FeedTile from '#lib/family/activity/FeedTile.svelte';
  import { PER_PAGE, mosaic, pageDots, toPages, videoLength } from '#lib/family/activity/feed.ts';
  import { languageManager } from '#lib/managers/language-manager.svelte.ts';
  import { IconButton } from '@immich/ui';
  import { mdiChevronLeft, mdiChevronRight } from '@mdi/js';

  type Props = {
    ids: string[];
    /** Per photo of `ids`: a video's length in milliseconds, or null for a photo (P163). */
    durations?: Array<number | null>;
    seed: string;
    onOpen: (id: string) => void;
  };
  let { ids, durations = [], seed, onOpen }: Props = $props();

  const labelOf = (index: number) => {
    const duration = durations[index];
    return duration === null || duration === undefined
      ? `Photo ${index + 1} of ${ids.length}`
      : `Video ${index + 1} of ${ids.length}, ${videoLength(duration)}`;
  };

  const pages = $derived(toPages(ids));
  let page = $state(0);
  let scroller = $state<HTMLElement>();

  // in a right-to-left language the pages run leftwards and scrollLeft counts down from 0 (B231)
  const direction = $derived(languageManager.rtl ? -1 : 1);

  const onscroll = () => {
    if (scroller && scroller.clientWidth > 0) {
      page = Math.round(Math.abs(scroller.scrollLeft) / scroller.clientWidth);
    }
  };

  const goTo = (index: number) => {
    const target = Math.min(Math.max(index, 0), pages.length - 1);
    scroller?.scrollTo({ left: direction * target * scroller.clientWidth, behavior: 'smooth' });
  };

  // photos load only once the post is near the screen, not for every post at once (B231)
  let onScreen = $state(false);
  let post = $state<HTMLElement>();
  $effect(() => {
    if (!post) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onScreen = true;
          observer.disconnect();
        }
      },
      { rootMargin: '100% 0px' },
    );
    observer.observe(post);
    return () => observer.disconnect();
  });

  // many pages keep seven dots around the current one, as iOS's page control (B226)
  const dots = $derived(pageDots(pages.length, page));
</script>

{#snippet arrow(icon: string, label: string, to: number, side: string)}
  <div
    class="absolute top-1/2 {side} -translate-y-1/2 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 max-md:hidden"
  >
    <!-- dark on a light circle, light on a dark one (B226) -->
    <IconButton
      {icon}
      aria-label={label}
      shape="round"
      color="secondary"
      variant="ghost"
      class="bg-light/90 shadow-md not-disabled:hover:bg-light"
      onclick={() => goTo(to)}
    />
  </div>
{/snippet}

<div class="group" bind:this={post}>
  <div class="relative">
    <div
      bind:this={scroller}
      {onscroll}
      class="flex snap-x snap-mandatory scrollbar-hidden overflow-x-auto overscroll-x-contain rounded-xl"
    >
      {#each pages as onPage, pageIndex (pageIndex)}
        <!-- only the page on screen takes keyboard focus; the others are reached with the arrows (B231) -->
        <div
          class="grid aspect-4/5 w-full shrink-0 snap-start grid-cols-6 grid-rows-6 gap-0.5"
          inert={pageIndex !== page}
        >
          {#each mosaic(onPage.length, `${seed}:${pageIndex}`) as tile, index (onPage[index])}
            <FeedTile
              id={onPage[index]}
              {tile}
              near={onScreen && Math.abs(pageIndex - page) <= 1}
              label={labelOf(pageIndex * PER_PAGE + index)}
              duration={durations[pageIndex * PER_PAGE + index]}
              {onOpen}
            />
          {/each}
        </div>
      {/each}
    </div>

    {#if pages.length > 1 && page > 0}
      {@render arrow(languageManager.rtl ? mdiChevronRight : mdiChevronLeft, 'Previous', page - 1, 'start-2')}
    {/if}
    {#if pages.length > 1 && page < pages.length - 1}
      {@render arrow(languageManager.rtl ? mdiChevronLeft : mdiChevronRight, 'Next', page + 1, 'end-2')}
    {/if}
  </div>

  {#if pages.length > 1}
    <div class="flex h-6 items-center justify-center gap-2" role="group" aria-label="Pages">
      {#each dots as dot (dot.index)}
        <button
          type="button"
          class={[
            'shrink-0 rounded-full transition-all',
            dot.small ? 'size-1.5' : 'size-2',
            dot.index === page ? 'bg-gray-700 dark:bg-gray-200' : 'bg-gray-300 dark:bg-gray-600',
          ]}
          aria-label="Page {dot.index + 1} of {pages.length}"
          aria-current={dot.index === page ? 'true' : undefined}
          onclick={() => goTo(dot.index)}
        ></button>
      {/each}
    </div>
  {/if}
</div>
