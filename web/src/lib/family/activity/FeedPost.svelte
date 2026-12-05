<script lang="ts">
  // family fork: one post in Activity, as the app's Feed post (P152, owner 2026-12-04):
  //
  //   (M)  Mom added 12 photos                 (C)  Carl commented            💬 3
  //        Yesterday                                2:41 PM
  //   ┌───────────┬──────┐                    Look at those faces!
  //   │           ├──────┤   ← pages →        ┌──────────────────┐
  //   ├─────┬─────┼──────┤                    │      photo       │
  //   └─────┴─────┴──────┘                    └──────────────────┘
  //          ● ○
  //
  // A photos post's photos open the viewer on that post's photos, all of them. A comment post's photo opens the
  // viewer; its Comments button opens the comments beside Activity, without the viewer. No like or comment counts
  // on photos posts (owner 2026-12-04).
  import FeedPhotos from '#lib/family/activity/FeedPhotos.svelte';
  import PosterAvatar from '#lib/family/activity/PosterAvatar.svelte';
  import { addedLabel, feedTime } from '#lib/family/activity/feed.ts';
  import { assetSocial } from '#lib/family/asset-social.svelte.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import {
    AssetMediaSize,
    FamilyFeedItemType,
    getFamilyFeedPhotos,
    type FamilyFeedItemDto,
    type FamilyPersonResponseDto,
  } from '@immich/sdk';
  import { Button } from '@immich/ui';
  import { mdiCommentOutline } from '@mdi/js';

  type Props = {
    item: FamilyFeedItemDto;
    /** The family person the poster's account is, for their picture. */
    person?: FamilyPersonResponseDto;
    /** Opens the viewer on `id`, moving through `ids()` (read late, as a big post's photos may still be loading). */
    onOpen: (id: string, ids: () => string[]) => void;
    onComments: (assetId: string) => void;
  };
  let { item, person, onOpen, onComments }: Props = $props();

  const name = $derived(item.userName ?? 'Someone');
  const isComment = $derived(item.type === FamilyFeedItemType.Comment && !!item.assetId);

  // a post over the feed's 50 asks for the rest, so its pages and the viewer reach every photo
  let everyPhoto = $state<string[]>();
  $effect(() => {
    const { userId, startedAt, createdAt, count = 0, assetIds = [] } = item;
    if (item.type === FamilyFeedItemType.Photos && userId && startedAt && count > assetIds.length) {
      void getFamilyFeedPhotos({ userId, $from: startedAt, to: createdAt })
        .then((response) => (everyPhoto = response.assetIds))
        .catch(() => {});
    }
  });
  const ids = $derived(everyPhoto ?? item.assetIds ?? []);
  // a photo with no thumbnail stays a plain gray box rather than a broken image
  let photoFailed = $state(false);

  // how many comments the photo has, for the button (the panel reads the same list)
  $effect(() => {
    if (isComment && item.assetId) {
      void assetSocial.loadComments(item.assetId);
    }
  });
  const commentCount = $derived(item.assetId ? (assetSocial.comments[item.assetId]?.length ?? 0) : 0);
  // a comment deleted since Activity loaded takes its post with it (B231)
  const deleted = $derived.by(() => {
    const comments = isComment && item.assetId ? assetSocial.comments[item.assetId] : undefined;
    return !!comments && comments.every((comment) => comment.id !== item.id);
  });
</script>

{#if (isComment && !deleted) || (!isComment && ids.length > 0)}
  <article class="flex flex-col gap-2.5 py-3">
    <header class="flex items-center gap-2.5">
      <PosterAvatar userId={item.userId} {name} {person} />
      <div class="flex min-w-0 grow flex-col">
        <p class="text-[15px]/5">
          <span class="font-semibold">{name}</span>
          {isComment ? 'commented' : addedLabel(item.count ?? ids.length)}
        </p>
        <time datetime={item.createdAt} class="text-[13px] leading-[18px] text-gray-500 dark:text-gray-400">
          {feedTime(item.createdAt)}
        </time>
      </div>
      {#if isComment && item.assetId}
        {const assetId = $derived(item.assetId)}
        <!-- just the comment symbol and the count, opposite the name (owner 2026-12-04) -->
        <Button
          leadingIcon={mdiCommentOutline}
          variant="ghost"
          shape="round"
          color="secondary"
          size="small"
          aria-label={commentCount === 1 ? '1 comment' : `${commentCount} comments`}
          title="Comments"
          onclick={() => onComments(assetId)}>{commentCount > 0 ? commentCount.toLocaleString() : ''}</Button
        >
      {/if}
    </header>

    {#if isComment && item.assetId}
      {const assetId = $derived(item.assetId)}
      {#if item.text}
        <p class="text-[17px] leading-[22px] wrap-break-word whitespace-pre-wrap">{item.text}</p>
      {/if}
      <button
        type="button"
        class="block overflow-hidden rounded-xl bg-gray-200 transition-opacity hover:opacity-90 dark:bg-gray-700"
        aria-label="Open Photo"
        onclick={() => onOpen(assetId, () => [assetId])}
      >
        <img
          src={getAssetMediaUrl({ id: assetId, size: AssetMediaSize.Preview })}
          alt=""
          class="aspect-3/2 w-full object-cover"
          loading="lazy"
          draggable="false"
          class:invisible={photoFailed}
          onerror={() => (photoFailed = true)}
        />
      </button>
    {:else}
      <FeedPhotos {ids} seed={item.id} onOpen={(id) => onOpen(id, () => ids)} />
    {/if}
  </article>
{/if}
