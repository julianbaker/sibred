<script lang="ts">
  // family fork: the Library's Map view, as the mobile app's (owner 2026-12-03): it draws exactly the photos the grid
  // would show, whatever the tags, the words, Photos / Videos and Bookmarks leave. Pressing a pin opens that photo; the
  // "photos in this area" button lists what's in view beside the map.
  import OnEvents from '#lib/components/OnEvents.svelte';
  import type { SelectionBBox } from '#lib/components/shared-components/map/types.ts';
  import Timeline from '#lib/components/timeline/Timeline.svelte';
  import { timeToLoadTheMap } from '#lib/constants.ts';
  import Portal from '#lib/elements/Portal.svelte';
  import { library } from '#lib/family/library/library-state.svelte.ts';
  import { countLabel } from '#lib/family/library/periods.ts';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { handlePromiseError } from '#lib/utils.ts';
  import { delay } from '#lib/utils/asset-utils.ts';
  import { navigate } from '#lib/utils/navigation.ts';
  import { AssetVisibility, getMapMarkers, type MapMarkerResponseDto } from '@immich/sdk';
  import { CloseButton, LoadingSpinner, Text } from '@immich/ui';
  import { ceil, floor } from 'lodash-es';
  import { onDestroy, untrack } from 'svelte';

  let all = $state.raw<MapMarkerResponseDto[] | null>(null);
  // the map refits only to a new set of photos: a new search's answer, or the markers loaded again; not when the same
  // photos are put in another order or one leaves (the pan and zoom stay)
  let loads = $state(0);
  // photos deleted or archived from the map's viewer lose their pins at once (the pins aren't asked for again)
  const dropPins = (ids: string[]) => {
    const gone = new Set(ids);
    all = all?.filter((marker) => !gone.has(marker.id)) ?? null;
  };
  let failed = $state(false);

  $effect(() => {
    const favorites = library.prefs.bookmarks || undefined;
    const abort = new AbortController();
    failed = false;
    getMapMarkers({ isFavorite: favorites }, { signal: abort.signal })
      .then((markers) => {
        all = markers;
        untrack(() => loads++);
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          failed = true;
        }
      });
    return () => abort.abort();
  });

  // narrowed: only the photos the search found; until it answers there is nothing to draw
  const markers = $derived.by(() => {
    if (!all) {
      return null;
    }
    if (!library.narrowed) {
      return all;
    }
    const ids = library.resultIds;
    return ids ? all.filter((marker) => ids.has(marker.id)) : null;
  });

  const markersKey = $derived(library.narrowed ? `found ${library.resultsVersion} ${loads}` : `all ${loads}`);

  let areaIds = $state.raw(new Set<string>());
  let areaBox = $state.raw<SelectionBBox>();
  let areaOpen = $state(false);

  const closeArea = () => {
    areaOpen = false;
    areaBox = undefined;
    areaIds = new Set();
  };

  const onView = async (ids: string[]) => {
    await assetViewerManager.setAssetId(ids[0]);
    closeArea();
  };

  const onArea = (ids: string[], bbox: SelectionBBox) => {
    areaIds = new Set(ids);
    areaBox = bbox;
    areaOpen = true;
    assetViewerManager.showAssetViewer(false);
    handlePromiseError(navigate({ targetRoute: 'current', assetId: null }));
  };

  const areaOptions = $derived(
    areaBox
      ? {
          bbox: `${floor(areaBox.west, 6)},${floor(areaBox.south, 6)},${ceil(areaBox.east, 6)},${ceil(areaBox.north, 6)}`,
          visibility: AssetVisibility.Timeline,
          isFavorite: library.prefs.bookmarks || undefined,
          withStacked: true,
          // the family's photos, as the pins are (not only your own)
          withPartners: true,
          assetFilter: areaIds,
        }
      : undefined,
  );

  $effect.pre(() => {
    void areaOptions;
    assetMultiSelectManager.clear();
  });

  onDestroy(() => {
    assetViewerManager.showAssetViewer(false);
    assetMultiSelectManager.clear();
  });
</script>

<OnEvents onAssetsDelete={dropPins} onAssetsArchive={dropPins} />

<div class="isolate flex size-full flex-col sm:flex-row">
  <div class={['min-h-0', areaOpen ? 'h-1/2 w-full pb-2 sm:h-full sm:w-2/3 sm:pe-2 sm:pb-0' : 'size-full']}>
    {#if failed || (library.narrowed && library.failed)}
      <Text color="muted" class="p-4">Couldn't load the map. Try again in a moment.</Text>
    {:else if !markers}
      <div class="flex size-full items-center justify-center"><LoadingSpinner /></div>
    {:else}
      {#await import('#lib/components/shared-components/map/Map.svelte')}
        {#await delay(timeToLoadTheMap) then}
          <div class="flex size-full items-center justify-center"><LoadingSpinner /></div>
        {/await}
      {:then { default: Map }}
        <!-- a new set of photos refits the map to them -->
        {#key markersKey}
          <Map
            mapMarkers={markers}
            markersFixed
            showSettings={false}
            onSelect={onView}
            onClusterSelect={onArea}
            onViewportClose={closeArea}
            viewportGridActive={areaOpen}
            rounded
          />
        {/key}
      {/await}
      {#if markers.length === 0}
        <p class="pointer-events-none absolute inset-x-0 top-1/2 text-center text-gray-600 dark:text-gray-300">
          No {library.prefs.kind === 'videos' ? 'videos' : 'photos'} with a place.
        </p>
      {/if}
    {/if}
  </div>

  {#if areaOpen && areaOptions}
    <aside class="flex h-1/2 min-h-0 w-full flex-col overflow-hidden pt-2 sm:h-full sm:w-1/3 sm:ps-2 sm:pt-0">
      <div class="flex items-center justify-between border-b pe-1 pb-1">
        <p class="text-sm font-medium">{countLabel(areaIds.size, library.prefs.kind)}</p>
        <CloseButton onclick={closeArea} />
      </div>
      <div class="min-h-0 flex-1">
        <Timeline
          enableRouting={false}
          options={areaOptions}
          assetInteraction={assetMultiSelectManager}
          onEscape={() => assetMultiSelectManager.clear()}
          showArchiveIcon
          withStacked
        />
      </div>
    </aside>
  {/if}
</div>

<Portal target="body">
  {#if assetViewerManager.isViewing && !areaOpen}
    {#await import('#lib/components/asset-viewer/AssetViewer.svelte') then { default: AssetViewer }}
      <AssetViewer
        cursor={{ current: assetViewerManager.asset! }}
        showNavigation={false}
        onClose={() => {
          assetViewerManager.showAssetViewer(false);
          handlePromiseError(navigate({ targetRoute: 'current', assetId: null }));
        }}
        isShared={false}
      />
    {/await}
  {/if}
</Portal>
