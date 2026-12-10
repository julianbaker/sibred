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
  // on photos posts (owner 2026-12-04). A comment post is a photo's comments of one day, named by the latest, with
  // the photo's full count on its button (P162, owner 2026-12-05); a video is counted as one (P163).
  import FeedPhotos from '#lib/family/activity/FeedPhotos.svelte';
  import PosterAvatar from '#lib/family/activity/PosterAvatar.svelte';
  import { addedLabel, commentPost, commentedBy, feedTime } from '#lib/family/activity/feed.ts';
  import { assetSocial } from '#lib/family/asset-social.svelte.ts';
  import { Route } from '#lib/route.ts';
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

  const isComment = $derived(item.type === FamilyFeedItemType.Comment && !!item.assetId);
  // a published album: who shared it, and its cover, name and count, opening the album (P164 phase 3)
  const isAlbum = $derived(item.type === FamilyFeedItemType.Album && !!item.albumId);

  // a post over the feed's 50 asks for the rest, so its pages and the viewer reach every photo
  let everyPhoto = $state<{ assetIds: string[]; durations: Array<number | null> }>();
  $effect(() => {
    const { userId, startedAt, createdAt, count = 0, assetIds = [] } = item;
    if (item.type === FamilyFeedItemType.Photos && userId && startedAt && count > assetIds.length) {
      void getFamilyFeedPhotos({ userId, $from: startedAt, to: createdAt })
        .then((response) => (everyPhoto = response))
        .catch(() => {});
    }
  });
  const ids = $derived(everyPhoto?.assetIds ?? item.assetIds ?? []);
  const durations = $derived(everyPhoto?.durations ?? item.durations ?? []);
  // a photo with no thumbnail stays a plain gray box rather than a broken image
  let photoFailed = $state(false);

  // how many comments the photo has, for the button (the panel reads the same list)
  $effect(() => {
    if (isComment && item.assetId) {
      void assetSocial.loadComments(item.assetId);
    }
  });
  const commentCount = $derived(item.assetId ? (assetSocial.comments[item.assetId]?.length ?? 0) : 0);
  // the post as it stands with the photo's comments loaded: a deleted latest comment hands it to the one before,
  // and a post whose comments are all deleted goes (B231)
  const post = $derived(isComment && item.assetId ? commentPost(item, assetSocial.comments[item.assetId]) : undefined);
  const deleted = $derived(!!post && !post.latest);
  const userId = $derived(post?.latest ? post.latest.userId : item.userId);
  const name = $derived((post?.latest ? post.latest.userName : item.userName) ?? 'Someone');
  const text = $derived(post?.latest ? post.latest.text : item.text);
  const by = $derived(commentedBy(post?.commenters ?? item.commenters ?? []));
</script>

{#if isAlbum && item.albumId}
  <article class="flex flex-col gap-2.5 py-3">
    <header class="flex items-center gap-2.5">
      <PosterAvatar userId={item.userId} name={item.userName ?? 'Someone'} {person} />
      <div class="flex min-w-0 grow flex-col">
        <p class="text-[15px]/5"><span class="font-semibold">{item.userName ?? 'Someone'}</span> shared an album</p>
        <time datetime={item.createdAt} class="text-[13px] leading-[18px] text-gray-500 dark:text-gray-400">
          {feedTime(item.createdAt)}
        </time>
      </div>
    </header>
    <a
      href={Route.viewAlbum({ id: item.albumId })}
      class="flex flex-col overflow-hidden rounded-xl bg-gray-100 transition-opacity hover:opacity-90 dark:bg-gray-800"
    >
      {#if item.coverAssetId}
        <img
          src={getAssetMediaUrl({ id: item.coverAssetId, size: AssetMediaSize.Preview })}
          alt=""
          class="aspect-3/2 w-full bg-gray-200 object-cover dark:bg-gray-700"
          loading="lazy"
          draggable="false"
          class:invisible={photoFailed}
          onerror={() => (photoFailed = true)}
        />
      {/if}
      <span class="flex flex-col px-3 py-2.5">
        <span class="truncate text-[17px] leading-[22px] font-semibold">{item.albumName}</span>
        <span class="text-[13px] leading-[18px] text-gray-500 dark:text-gray-400"
          >{(item.count ?? 0).toLocaleString()}</span
        >
      </span>
    </a>
  </article>
{:else if (isComment && !deleted) || (!isComment && ids.length > 0)}
  <article class="flex flex-col gap-2.5 py-3">
    <header class="flex items-center gap-2.5">
      <PosterAvatar {userId} {name} person={userId === item.userId ? person : undefined} />
      <div class="flex min-w-0 grow flex-col">
        <p class="text-[15px]/5">
          <span class="font-semibold">{name}</span>
          {#if !isComment}
            {addedLabel(item.count ?? ids.length, item.videoCount ?? 0)}
          {:else if by.second}
            and <span class="font-semibold">{by.second}</span> commented
          {:else if by.others}
            and {by.others.toLocaleString()} others commented
          {:else}
            commented
          {/if}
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
      {#if text}
        <p class="text-[17px] leading-[22px] wrap-break-word whitespace-pre-wrap">{text}</p>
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
      <FeedPhotos {ids} {durations} seed={item.id} onOpen={(id) => onOpen(id, () => ids)} />
    {/if}
  </article>
{/if}
