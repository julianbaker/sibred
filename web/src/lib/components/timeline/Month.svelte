<script lang="ts">
  import AssetLayout from '#lib/components/timeline/AssetLayout.svelte';
  import type { VirtualScrollManager } from '#lib/managers/VirtualScrollManager/VirtualScrollManager.svelte.ts';
  import type { AssetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { TimelineDay } from '#lib/managers/timeline-manager/timeline-day.svelte.ts';
  import type { TimelineMonth } from '#lib/managers/timeline-manager/timeline-month.svelte.ts';
  import type { TimelineAsset } from '#lib/managers/timeline-manager/types.ts';
  import { assetsSnapshot, filterIsInOrNearViewport } from '#lib/managers/timeline-manager/utils.svelte.ts';
  import { uploadAssetsStore } from '#lib/stores/upload.ts';
  import type { CommonPosition } from '#lib/utils/layout-utils.ts';
  import { fromTimelinePlainDate, getDateLocaleString } from '#lib/utils/timeline-util.ts';
  import { Icon } from '@immich/ui';
  import { mdiCheckCircle, mdiCircleOutline } from '@mdi/js';
  import { DateTime } from 'luxon';
  import type { Snippet } from 'svelte';
  import { locale } from 'svelte-i18n';

  type Props = {
    thumbnail: Snippet<
      [
        {
          asset: TimelineAsset;
          position: CommonPosition;
          timelineDay: TimelineDay;
          groupIndex: number;
        },
      ]
    >;
    customThumbnailLayout?: Snippet<[TimelineAsset]>;
    singleSelect: boolean;
    assetInteraction: AssetMultiSelectManager;
    timelineMonth: TimelineMonth;
    manager: VirtualScrollManager;
    onTimelineDaySelect: (timelineDay: TimelineDay, assets: TimelineAsset[]) => void;
  };
  let {
    thumbnail: thumbnailWithGroup,
    customThumbnailLayout,
    singleSelect,
    assetInteraction,
    timelineMonth,
    manager,
    onTimelineDaySelect,
  }: Props = $props();

  let { isUploading } = uploadAssetsStore;
  let hoveredTimelineDay = $state<string | null>(null);

  const transitionDuration = $derived(timelineMonth.timelineManager.suspendTransitions && !$isUploading ? 0 : 150);

  const getTimelineDayFullDate = (timelineDay: TimelineDay): string => {
    const { month, year } = timelineDay.timelineMonth.yearMonth;
    const date = fromTimelinePlainDate({
      year,
      month,
      day: timelineDay.day,
    });
    return getDateLocaleString(date);
  };

  // family fork: a day with one small photo is narrower than "Sat, Dec 27, 2025", which was cut off with "…".
  // Such a day drops the weekday ("Dec 27, 2025") and keeps Today, Yesterday and weekday names as they are.
  const NARROW_DAY = 150;
  const getTimelineDayTitle = (timelineDay: TimelineDay): string => {
    if (timelineDay.width >= NARROW_DAY || !/\d/.test(timelineDay.groupTitle)) {
      return timelineDay.groupTitle;
    }
    const { month, year } = timelineDay.timelineMonth.yearMonth;
    const date = fromTimelinePlainDate({ year, month, day: timelineDay.day });
    const thisYear = date.year === DateTime.now().year;
    return date.toLocaleString(
      thisYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
      { locale: $locale ?? undefined },
    );
  };
</script>

{#each filterIsInOrNearViewport(timelineMonth.timelineDays) as timelineDay, groupIndex (timelineDay.day)}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <section
    class={[{ 'transition-all': !timelineMonth.timelineManager.suspendTransitions }]}
    style:transition-delay={timelineMonth.timelineManager.suspendTransitions ? undefined : `${transitionDuration}ms`}
    data-testid="timeline-day"
    style:position="absolute"
    style:inset-inline-start={timelineDay.start + 'px'}
    style:top={timelineDay.top + 'px'}
    onmouseenter={() => (hoveredTimelineDay = timelineDay.groupTitle)}
    onmouseleave={() => (hoveredTimelineDay = null)}
  >
    <!-- Day title -->
    <div
      class="flex h-6 place-items-center pt-7 pb-5 text-xs font-medium text-immich-fg max-md:pt-5 max-md:pb-3 md:text-sm dark:text-immich-dark-fg"
      style:width={timelineDay.width + 'px'}
    >
      {#if !singleSelect}
        {const isTimelineDaySelected = $derived(assetInteraction.selectedGroup.has(timelineDay.groupTitle))}
        <div
          class="w-0 overflow-hidden transition-all duration-200 ease-out hover:cursor-pointer"
          class:w-8={hoveredTimelineDay === timelineDay.groupTitle || isTimelineDaySelected}
          data-testid="select-day"
          onclick={() => onTimelineDaySelect(timelineDay, assetsSnapshot(timelineDay.getAssets()))}
          onkeydown={() => onTimelineDaySelect(timelineDay, assetsSnapshot(timelineDay.getAssets()))}
        >
          {#if isTimelineDaySelected}
            <Icon icon={mdiCheckCircle} size="24" class="text-primary" />
          {:else}
            <Icon icon={mdiCircleOutline} size="24" class="text-light-500" />
          {/if}
        </div>
      {/if}

      <span class="w-full truncate first-letter:capitalize" title={getTimelineDayFullDate(timelineDay)}>
        {getTimelineDayTitle(timelineDay)}
      </span>
    </div>

    <AssetLayout
      {manager}
      viewerAssets={timelineDay.activeViewerAssets}
      height={timelineDay.height}
      width={timelineDay.width}
      {customThumbnailLayout}
    >
      {#snippet thumbnail({ asset, position })}
        {@render thumbnailWithGroup({ asset, position, timelineDay, groupIndex })}
      {/snippet}
    </AssetLayout>
  </section>
{/each}

<style>
  section {
    contain: layout paint style;
  }
</style>
