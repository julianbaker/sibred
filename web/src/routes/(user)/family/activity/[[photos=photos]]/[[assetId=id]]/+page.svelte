<script lang="ts">
  // family fork: Activity, the mobile app's Feed in the web app (P147 part 2, owner 2026-12-04): what the family has
  // added and said, newest first, in one column 500px wide (a whole post fits in a computer window) in the middle of the page (full width on a phone).
  // More loads as you scroll; coming back to the tab shows what's new.
  import type { AssetCursor } from '#lib/components/asset-viewer/AssetViewer.svelte';
  import type { Action } from '#lib/components/asset-viewer/actions/action.ts';
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import { AssetAction } from '#lib/constants.ts';
  import Portal from '#lib/elements/Portal.svelte';
  import CommentsPanel from '#lib/family/activity/CommentsPanel.svelte';
  import FeedPost from '#lib/family/activity/FeedPost.svelte';
  import { PAGE_SIZE, mergeRefresh, timeZone } from '#lib/family/activity/feed.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { peopleByUser } from '#lib/family/people-by-user.svelte.ts';
  import { assetCacheManager } from '#lib/managers/AssetCacheManager.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { handlePromiseError } from '#lib/utils.ts';
  import type { OnUndoDelete } from '#lib/utils/actions.ts';
  import { navigate } from '#lib/utils/navigation.ts';
  import { getFamilyFeed, type AssetResponseDto, type FamilyFeedItemDto } from '@immich/sdk';
  import { Alert, Button, LoadingSpinner, Text } from '@immich/ui';
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();

  let items = $state<FamilyFeedItemDto[]>([]);
  let nextCursor = $state<string | null>(null);
  let loading = $state(false);
  let failed = $state(false);
  let loaded = $state(false);

  // each account's family person, for the posters' faces (B199)
  $effect(() => {
    void peopleByUser.load(data.people);
  });
  const personOf = $derived(peopleByUser.map);

  type Load = 'first' | 'more' | 'refresh';
  // a refresh asked for while a page loads runs once that's done, rather than being dropped (B229)
  let refreshAfter = false;

  /**
  The first page (`first`), the page after the last one shown (`more`), or what's new since (`refresh`): new and
  changed posts come in at the top and the ones already scrolled to stay, so coming back to the tab doesn't jump to
  the start. A refresh that fails says nothing, as the posts shown are still good (B229).
  */
  const load = async (kind: Load) => {
    if (loading) {
      refreshAfter ||= kind === 'refresh';
      return;
    }
    if (kind === 'more' && (!loaded || !nextCursor)) {
      return;
    }
    loading = true;
    try {
      const page = await getFamilyFeed({
        before: kind === 'more' ? (nextCursor ?? undefined) : undefined,
        size: PAGE_SIZE,
        timeZone: timeZone(),
      });
      if (kind === 'more') {
        const seen = new Set(items.map((item) => item.id));
        items = [...items, ...page.items.filter((item) => !seen.has(item.id))];
        nextCursor = page.nextCursor;
      } else if (kind === 'refresh' && loaded) {
        ({ items, nextCursor } = mergeRefresh({ items, nextCursor }, page));
      } else {
        items = page.items;
        nextCursor = page.nextCursor;
      }
      failed = false;
      loaded = true;
    } catch {
      if (kind !== 'refresh' || !loaded) {
        failed = true;
      }
    } finally {
      loading = false;
      if (refreshAfter) {
        refreshAfter = false;
        void load('refresh');
      }
    }
  };

  let sentinel = $state<HTMLElement>();
  $effect(() => {
    if (!sentinel) {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        void load('more');
      }
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  onMount(() => {
    if (familyState.inFamily) {
      void load('first');
    }
    // back on the tab: what's new since
    const onVisible = () => {
      if (document.visibilityState === 'visible' && familyState.inFamily && !assetViewerManager.isViewing) {
        void load('refresh');
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  // ---- the viewer, moving through the photos of the post that was clicked
  // read through a function, so a post that finishes loading all its photos after it was opened gives the viewer
  // every one (B231)
  let postOf = $state<() => string[]>();
  // trashed or deleted from the viewer; Undo puts them back
  const removed = new SvelteSet<string>();
  const viewingId = $derived(assetViewerManager.isViewing ? assetViewerManager.asset?.id : undefined);
  // opened from a link or a reload: the post on screen that holds the photo, once Activity has loaded (B231)
  const postOnScreen = $derived(
    viewingId
      ? items.find((item) => (item.assetIds ?? (item.assetId ? [item.assetId] : [])).includes(viewingId))
      : undefined,
  );
  const postIds = $derived(
    (postOf?.() ?? postOnScreen?.assetIds ?? (postOnScreen?.assetId ? [postOnScreen.assetId] : [])).filter(
      (id) => !removed.has(id),
    ),
  );
  let nextAsset = $state<AssetResponseDto>();
  let previousAsset = $state<AssetResponseDto>();

  const open = (id: string, ids: () => string[]) => {
    postOf = ids;
    handlePromiseError(navigate({ targetRoute: 'current', assetId: id }));
  };

  $effect(() => {
    const index = viewingId ? postIds.indexOf(viewingId) : -1;
    const nextId = index === -1 ? undefined : postIds[index + 1];
    const previousId = index === -1 ? undefined : postIds[index - 1];
    nextAsset = undefined;
    previousAsset = undefined;
    // a slow answer for a photo left behind doesn't become the neighbor of the one now open (B230)
    let current = true;
    if (nextId) {
      void assetCacheManager
        .getAsset({ id: nextId })
        .then((asset) => current && (nextAsset = asset))
        .catch(() => {});
    }
    if (previousId) {
      void assetCacheManager
        .getAsset({ id: previousId })
        .then((asset) => current && (previousAsset = asset))
        .catch(() => {});
    }
    return () => {
      current = false;
    };
  });

  const cursor = $derived<AssetCursor>({ current: assetViewerManager.asset!, nextAsset, previousAsset });

  const closeViewer = () => {
    assetViewerManager.showAssetViewer(false);
    postOf = undefined;
    handlePromiseError(navigate({ targetRoute: 'current', assetId: null }));
  };

  const onAction = (action: Action) => {
    switch (action.type) {
      // archived photos stay in family Activity (FAMILY_VISIBILITIES), so Archive leaves the post as it is (B231)
      case AssetAction.DELETE:
      case AssetAction.TRASH: {
        const next = nextAsset ?? previousAsset;
        removed.add(action.asset.id);
        void load('refresh');
        if (next) {
          handlePromiseError(navigate({ targetRoute: 'current', assetId: next.id }));
        } else {
          closeViewer();
        }
        break;
      }
      // no default
    }
  };

  // Undo on the "moved to Trash" notice puts the photo back in its post and Activity (B231)
  const onUndoDelete: OnUndoDelete = (assets) => {
    for (const asset of assets) {
      removed.delete(asset.id);
    }
    void load('refresh');
  };

  // ---- a comment post's comments, beside Activity
  let commentsFor = $state<string>();
</script>

<UserPageLayout title={data.meta.title}>
  <!-- with the comments panel open on a computer, the column centers in the space left of it (B225) -->
  <div class={['transition-[padding] duration-150', commentsFor && 'md:pe-80 xl:pe-96']}>
    <div class="mx-auto w-full max-w-125 px-2 pb-8">
      {#if !familyState.inFamily}
        <Alert color="secondary" title="You're not in a family library yet." />
      {:else}
        <div class="flex flex-col divide-y dark:divide-gray-800">
          {#each items as item (item.id)}
            <FeedPost
              {item}
              person={item.userId ? personOf.get(item.userId) : undefined}
              onOpen={open}
              onComments={(assetId) => (commentsFor = assetId)}
            />
          {/each}
        </div>

        {#if loaded && items.length === 0 && !failed}
          <div class="py-16">
            <Text color="muted">Nothing yet. When someone in the family adds photos or comments, it shows here.</Text>
          </div>
        {/if}

        {#if failed}
          <div class="flex flex-col items-start gap-2 py-8">
            <Text color="muted">Couldn’t load Activity.</Text>
            <Button size="small" variant="ghost" onclick={() => load(items.length === 0 ? 'first' : 'more')}
              >Try Again</Button
            >
          </div>
        {:else if loading}
          <div class="flex justify-center py-8"><LoadingSpinner /></div>
        {/if}

        {#if loaded && nextCursor && !failed}
          <div bind:this={sentinel} class="h-px"></div>
        {/if}
      {/if}
    </div>
  </div>
</UserPageLayout>

{#if commentsFor}
  <CommentsPanel assetId={commentsFor} onClose={() => (commentsFor = undefined)} />
{/if}

{#if assetViewerManager.isViewing && assetViewerManager.asset}
  <Portal target="body">
    {#await import('#lib/components/asset-viewer/AssetViewer.svelte') then { default: AssetViewer }}
      <AssetViewer {cursor} {onAction} {onUndoDelete} onClose={closeViewer} />
    {/await}
  </Portal>
{/if}
