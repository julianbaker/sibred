<script lang="ts">
  // family fork: Likes and Comments in the viewer's top bar (P147 part 2, P153), as the app's viewer has them: a
  // heart with how many liked the photo (anonymous, owner 2026-12-05: never who), clicked to like or unlike at
  // once, and Comments with how many there are, opening the Info panel at its comments. Anyone in the family can
  // like and comment, viewers too. Silent: no notifications.
  import { assetSocial } from '#lib/family/asset-social.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { Button, Icon } from '@immich/ui';
  import { mdiCommentOutline, mdiHeart, mdiHeartOutline } from '@mdi/js';
  import { tick } from 'svelte';

  type Props = { assetId: string };
  let { assetId }: Props = $props();

  const likes = $derived(assetSocial.likes[assetId]);
  const commentCount = $derived(assetSocial.comments[assetId]?.length ?? 0);

  $effect(() => {
    void assetSocial.loadLikes(assetId);
    void assetSocial.loadComments(assetId);
  });

  const toggleLike = async () => {
    try {
      await assetSocial.toggleLike(assetId);
    } catch (error) {
      handleError(error, 'Could not like the photo');
    }
  };

  const openComments = async () => {
    if (!assetViewerManager.isShowDetailPanel) {
      assetViewerManager.toggleDetailPanel();
    }
    // the panel draws on the next frames; scroll once its comments are there
    for (let frame = 0; frame < 30; frame++) {
      await tick();
      const section = document.querySelector('#family-comments');
      if (section) {
        // to the newest comment and the field under it (B231)
        section.scrollIntoView({ behavior: 'smooth', block: 'end' });
        return;
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  };
</script>

<!--
  the same size as the bar's other buttons; with a count, the count follows the icon. One button either way, so it
  keeps keyboard focus when its count goes from 0 to 1 (B227)
-->
{#snippet counted(icon: string, value: number, label: string, title: string, onclick: () => void, pressed?: boolean)}
  <Button
    variant="ghost"
    shape="round"
    color="secondary"
    class={['h-10 gap-1', value > 0 ? 'ps-2 pe-3' : 'w-10 px-0']}
    aria-label={value > 0 ? `${label}, ${value.toLocaleString()}` : label}
    aria-pressed={pressed}
    {title}
    {onclick}
  >
    <Icon {icon} size="24" aria-hidden />
    {#if value > 0}
      {value.toLocaleString()}
    {/if}
  </Button>
{/snippet}

<!-- the heart's name stays Like; aria-pressed says whether it's on (B227) -->
{@render counted(
  likes?.likedByMe ? mdiHeart : mdiHeartOutline,
  likes?.count ?? 0,
  'Like',
  likes?.likedByMe ? 'Unlike' : 'Like',
  () => void toggleLike(),
  likes?.likedByMe ?? false,
)}
{@render counted(mdiCommentOutline, commentCount, 'Comments', 'Comments', () => void openComments())}
