<script lang="ts">
  import ActionMenuItem from '#lib/components/ActionMenuItem.svelte';
  import OnEvents from '#lib/components/OnEvents.svelte';
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import MemoryCard from '#lib/components/memories/MemoryCard.svelte';
  import EmptyPlaceholder from '#lib/components/shared-components/EmptyPlaceholder.svelte';
  import ButtonContextMenu from '#lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import GalleryViewer from '#lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import AssetSelectControlBar from '#lib/components/timeline/AssetSelectControlBar.svelte';
  import Timeline from '#lib/components/timeline/Timeline.svelte';
  import ChangeDate from '#lib/components/timeline/actions/ChangeDateAction.svelte';
  import ChangeDescription from '#lib/components/timeline/actions/ChangeDescriptionAction.svelte';
  import ChangeLocation from '#lib/components/timeline/actions/ChangeLocationAction.svelte';
  import DeleteAssets from '#lib/components/timeline/actions/DeleteAssetsAction.svelte';
  import DownloadAction from '#lib/components/timeline/actions/DownloadAction.svelte';
  import FavoriteAction from '#lib/components/timeline/actions/FavoriteAction.svelte';
  import LinkLivePhotoAction from '#lib/components/timeline/actions/LinkLivePhotoAction.svelte';
  import SelectAllAssets from '#lib/components/timeline/actions/SelectAllAction.svelte';
  import SetVisibilityAction from '#lib/components/timeline/actions/SetVisibilityAction.svelte';
  import { AssetAction } from '#lib/constants.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import LibraryBar from '#lib/family/library/LibraryBar.svelte';
  import LibraryMap from '#lib/family/library/LibraryMap.svelte';
  import LibraryMessage from '#lib/family/library/LibraryMessage.svelte';
  import LibraryPeriods from '#lib/family/library/LibraryPeriods.svelte';
  import { library, type LibraryView } from '#lib/family/library/library-state.svelte.ts';
  import type { Period } from '#lib/family/library/periods.ts';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { memoryManager } from '#lib/managers/memory-manager.svelte.ts';
  import { TimelineManager } from '#lib/managers/timeline-manager/timeline-manager.svelte.ts';
  import type { Viewport } from '#lib/managers/timeline-manager/types.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetBulkActions } from '#lib/services/asset.service.ts';
  import { getStackBulkActions } from '#lib/services/stack.service.ts';
  import { getAssetMediaUrl, memoryLaneTitle } from '#lib/utils.ts';
  import { type OnLink, type OnUnlink } from '#lib/utils/actions.ts';
  import { openFileUploadDialog } from '#lib/utils/file-uploader.ts';
  import { getAltText } from '#lib/utils/thumbnail-util.ts';
  import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
  import { AssetOrder, AssetOrderBy, AssetVisibility } from '@immich/sdk';
  import {
    ActionButton,
    CommandPaletteDefaultProvider,
    IconButton,
    ImageCarousel,
    LoadingSpinner,
    Text,
  } from '@immich/ui';
  import { mdiDotsVertical, mdiSelectAll, mdiSelectRemove } from '@mdi/js';
  import { DateTime } from 'luxon';
  import { untrack } from 'svelte';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';

  let timelineManager = $state<TimelineManager>();
  const inFamily = $derived(familyState.inFamily);
  // family fork: the Library's sort, order and Bookmarks filter are the timeline's own options
  const options = $derived({
    visibility: AssetVisibility.Timeline,
    withStacked: true,
    withPartners: true,
    ...(inFamily && {
      isFavorite: library.prefs.bookmarks || undefined,
      assetType: library.assetType,
      order: library.prefs.order === 'asc' ? AssetOrder.Asc : AssetOrder.Desc,
      orderBy: library.prefs.sort === 'added' ? AssetOrderBy.CreatedAt : AssetOrderBy.TakenAt,
    }),
  });

  // family fork: what shows. Tags and words come from the server's search, shown in place of the timeline; everything
  // else, Photos / Videos included, is the timeline itself.
  const showsTimeline = $derived(!inFamily || (library.view === 'all' && !library.searching));
  const showsResults = $derived(inFamily && library.view === 'all' && library.searching);
  const configQuery = createPreloadedQuery(getUserConfigQuery);
  const smartSearch = $derived(configQuery.data.machineLearning.clip.enabled);
  // the admin's "Enable map features" setting: with it off there is no Map view (the stock Map page does the same)
  const mapEnabled = $derived(configQuery.data.map.enabled);
  $effect(() => {
    if (!mapEnabled && library.view === 'map') {
      untrack(() => (library.view = 'all'));
    }
  });
  // asked again only when what it would find changes: not for a new sort or order (the results are reordered), nor for
  // another view, except the map with Photos / Videos alone (the map can't filter by kind itself)
  const searchKey = $derived(JSON.stringify(library.query));
  const mapNeedsSearch = $derived(library.view === 'map' && !library.searching && library.narrowed);
  $effect(() => {
    if (!inFamily) {
      return;
    }
    void searchKey;
    const smart = smartSearch;
    const forMap = mapNeedsSearch;
    untrack(() => void library.refresh(smart, forMap));
  });

  // photos chosen in one view aren't acted on from another: the grid they were chosen in is gone; nor from an earlier
  // answer, which a slow search replaces while they're chosen
  $effect(() => {
    if (!inFamily) {
      return;
    }
    void showsTimeline;
    void showsResults;
    void library.view;
    void searchKey;
    void library.resultsVersion;
    untrack(() => assetMultiSelectManager.clear());
  });

  // the timeline shows itself after a navigation; coming back to it from another view is not one, so it is asked to
  let timelineComponent = $state<{ scrollAfterNavigate: () => Promise<void> }>();
  $effect(() => {
    const timeline = timelineComponent;
    if (timeline && inFamily && timelineManager?.isInitialized) {
      untrack(() => void timeline.scrollAfterNavigate());
    }
  });

  // Each new set of results gets a fresh grid. The old one goes first, and the new one a moment later: the service
  // worker shares one request between pictures asked for at once and cancels it when the old thumbnail goes, so a
  // photo in both grids would come up broken
  let gridShown = $state(true);
  $effect(() => {
    void library.resultsVersion;
    untrack(() => (gridShown = false));
    const timer = setTimeout(() => (gridShown = true), 60);
    return () => clearTimeout(timer);
  });

  let searchInput = $state<HTMLInputElement>();
  // the results scroll inside their own box: its height is what's on screen, and only the thumbnails near it are drawn
  const resultsViewport: Viewport = $state({ width: 0, height: 0 });
  let resultsScroller = $state<HTMLElement>();
  // the card the Years or Months view should open on, after opening from a Decade or a Year
  let focusKey = $state<string | null>(null);

  const openPeriod = (view: LibraryView, period: Period) => {
    if (view === 'all') {
      // a month: its photos, scrolled to the month's first
      focusKey = null;
      if (!library.searching && period.assetId === undefined) {
        void goToMonth(period);
      } else if (period.assetId) {
        const id = period.assetId;
        assetViewerManager.gridScrollTarget = { at: id };
        library.view = 'all';
        if (library.searching) {
          setTimeout(() => document.querySelector(`[data-asset="${CSS.escape(id)}"]`)?.scrollIntoView(), 300);
        }
      }
      return;
    }
    focusKey = view === 'years' ? period.coverMonth.slice(0, 4) : period.coverMonth;
    library.view = view;
  };

  const goToMonth = async (period: Period) => {
    // not narrowed: the card has no photo yet, so ask for the month's first
    const { getTimeBucket } = await import('@immich/sdk');
    const bucket = await getTimeBucket({ ...options, timeBucket: `${period.coverMonth}-01` }).catch(() => null);
    const id = bucket?.id[0];
    library.view = 'all';
    if (id) {
      await goto(Route.photos({ at: id }));
    }
  };

  let selectedAssets = $derived(assetMultiSelectManager.assets);
  let isLinkActionAvailable = $derived.by(() => {
    const isLivePhoto = selectedAssets.length === 1 && !!selectedAssets[0].livePhotoVideoId;
    const isLivePhotoCandidate =
      selectedAssets.length === 2 &&
      selectedAssets.some((asset) => asset.isImage) &&
      selectedAssets.some((asset) => asset.isVideo);

    return assetMultiSelectManager.isAllUserOwned && (isLivePhoto || isLivePhotoCandidate);
  });

  const handleEscape = () => {
    if (assetViewerManager.isViewing) {
      return;
    }
    if (assetMultiSelectManager.selectionActive) {
      assetMultiSelectManager.clear();
      return;
    }
  };

  // the timeline is only there in some views; the results are a list of their own
  const manager = () => (showsTimeline ? timelineManager : undefined);
  const removeFromView = (assetIds: string[]) => {
    manager()?.removeAssets(assetIds);
    library.removeResults(assetIds);
  };
  const updateInView = (ids: string[], isFavorite: boolean) => {
    manager()?.update(ids, (asset) => (asset.isFavorite = isFavorite));
    // with Bookmarks on, a photo un-bookmarked no longer belongs in the results
    if (library.prefs.bookmarks && !isFavorite) {
      library.removeResults(ids);
    } else {
      library.updateResults(ids, (asset) => ({ ...asset, isFavorite }));
    }
  };

  const handleLink: OnLink = ({ still, motion }) => {
    manager()?.removeAssets([motion.id]);
    manager()?.upsertAssets([still]);
  };

  const handleUnlink: OnUnlink = ({ still, motion }) => {
    manager()?.upsertAssets([motion]);
    manager()?.upsertAssets([still]);
  };

  const handleSetVisibility = (assetIds: string[]) => {
    removeFromView(assetIds);
    assetMultiSelectManager.clear();
  };

  const items = $derived(
    memoryManager.memories.map((memory) => ({
      id: memory.id,
      title: $memoryLaneTitle(memory),
      href: Route.viewMemory({ id: memory.id, assetId: memory.assets[0].id }),
      alt: $t('memory_lane_title', { values: { title: $getAltText(toTimelineAsset(memory.assets[0])) } }),
      src: getAssetMediaUrl({ id: memory.assets[0].id }),
      type: memory.type,
    })),
  );

  memoryManager.setFilters({ $for: DateTime.now().toISODate() });
</script>

<OnEvents
  onAssetsArchive={(ids) => inFamily && library.removeResults(ids)}
  onAssetsDelete={(ids) => inFamily && library.removeResults(ids)}
/>

{#snippet timeline()}
  <Timeline
    enableRouting={true}
    bind:this={timelineComponent}
    bind:timelineManager
    {options}
    assetInteraction={assetMultiSelectManager}
    removeAction={AssetAction.ARCHIVE}
    onEscape={handleEscape}
    withStacked
  >
    {#if authManager.preferences.memories.enabled}
      <ImageCarousel {items}>
        {#snippet child(item)}
          <MemoryCard {item} />
        {/snippet}
      </ImageCarousel>
    {/if}
    {#snippet empty()}
      <EmptyPlaceholder
        text={$t('no_assets_message')}
        familyText={library.prefs.bookmarks ? 'No bookmarks yet.' : 'No photos yet.'}
        familyAction={library.prefs.bookmarks ? undefined : 'Upload Photos'}
        onClick={() => openFileUploadDialog()}
        class="mx-auto mt-10"
      />
    {/snippet}
  </Timeline>
{/snippet}

<!-- family fork: a title, then the Library's bar (top of the page on a computer, fixed at the bottom in a phone
     browser), then the view chosen in its Filters menu -->
<UserPageLayout
  hideNavbar={assetMultiSelectManager.selectionActive}
  scrollbar={false}
  title={inFamily ? 'Library' : undefined}
>
  {#if inFamily}
    <div class="flex h-full flex-col gap-3 pt-2 pb-20 md:pb-0">
      <LibraryBar bind:input={searchInput} />
      <div class="relative min-h-0 flex-1">
        {#if library.view === 'map'}
          <LibraryMap />
        {:else if library.view !== 'all'}
          {#key library.view}
            <LibraryPeriods view={library.view} {focusKey} onOpen={openPeriod} />
          {/key}
        {:else if showsResults}
          <div
            class="h-full immich-scrollbar overflow-y-auto"
            bind:this={resultsScroller}
            bind:clientHeight={resultsViewport.height}
          >
            {#if library.results === null}
              <div class="flex justify-center py-16"><LoadingSpinner /></div>
            {:else if library.failed}
              <LibraryMessage text="Couldn’t load the filtered photos." onRetry={() => void library.retry()} />
            {:else if library.results.length === 0}
              <Text color="muted" class="p-2">No results.</Text>
            {:else}
              <div bind:clientWidth={resultsViewport.width}>
                {#if gridShown}
                  <GalleryViewer
                    assets={library.results}
                    assetInteraction={assetMultiSelectManager}
                    showArchiveIcon
                    viewport={resultsViewport}
                    scrollContainer={resultsScroller}
                    onReload={() => void library.retry()}
                  />
                {/if}
              </div>
              {#if library.truncated}
                <Text color="muted" class="p-2 pb-4">Showing the closest matches.</Text>
              {/if}
            {/if}
          </div>
        {:else}
          {@render timeline()}
        {/if}
      </div>
    </div>
  {:else}
    {@render timeline()}
  {/if}
</UserPageLayout>

{#if assetMultiSelectManager.selectionActive}
  <AssetSelectControlBar>
    {const Actions = $derived(getAssetBulkActions($t))}
    {const StackActions = $derived(getStackBulkActions($t))}
    <CommandPaletteDefaultProvider name={$t('assets')} actions={Object.values(Actions)} />

    <ActionButton action={Actions.CreateSharedLink} />
    {#if showsTimeline && timelineManager}
      <SelectAllAssets {timelineManager} assetInteraction={assetMultiSelectManager} />
    {:else if showsResults}
      <IconButton
        shape="round"
        color="secondary"
        variant="ghost"
        aria-label={assetMultiSelectManager.selectAll ? $t('unselect_all') : $t('select_all')}
        icon={assetMultiSelectManager.selectAll ? mdiSelectRemove : mdiSelectAll}
        onclick={() =>
          assetMultiSelectManager.selectAll
            ? assetMultiSelectManager.clear()
            : assetMultiSelectManager.selectAssets((library.results ?? []).map((asset) => toTimelineAsset(asset)))}
      />
    {/if}
    <ActionButton action={Actions.AddToAlbum} />

    <!-- family fork: favorites are personal, so anyone's photos can be favorited -->
    {#if familyState.inFamily && !assetMultiSelectManager.isAllUserOwned}
      <FavoriteAction removeFavorite={assetMultiSelectManager.isAllFavorite} onFavorite={updateInView} />
    {/if}
    {#if assetMultiSelectManager.isAllUserOwned}
      <FavoriteAction removeFavorite={assetMultiSelectManager.isAllFavorite} onFavorite={updateInView} />

      <ButtonContextMenu icon={mdiDotsVertical} title={$t('menu')}>
        <DownloadAction menuItem />
        <ActionMenuItem action={StackActions.Stack} />
        <ActionMenuItem action={StackActions.Unstack} />
        {#if isLinkActionAvailable}
          <LinkLivePhotoAction
            menuItem
            unlink={assetMultiSelectManager.assets.length === 1}
            onLink={handleLink}
            onUnlink={handleUnlink}
          />
        {/if}
        <ChangeDate menuItem />
        <ChangeDescription menuItem />
        <ChangeLocation menuItem />
        <ActionMenuItem action={Actions.Archive} />
        <ActionMenuItem action={Actions.Unarchive} />
        <ActionMenuItem action={Actions.Tag} />
        <DeleteAssets
          menuItem
          onAssetDelete={removeFromView}
          onUndoDelete={(assets) => (
            manager()?.upsertAssets(assets),
            inFamily && void library.restored(assets.map((asset) => asset.id))
          )}
        />
        <SetVisibilityAction menuItem onVisibilitySet={handleSetVisibility} />
        <hr />
        <ActionMenuItem action={Actions.RegenerateThumbnailJob} />
        <ActionMenuItem action={Actions.RefreshMetadataJob} />
        <ActionMenuItem action={Actions.TranscodeVideoJob} />
      </ButtonContextMenu>
    {:else}
      <DownloadAction />
    {/if}
  </AssetSelectControlBar>
{/if}
