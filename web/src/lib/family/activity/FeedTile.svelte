<script lang="ts">
  // family fork: one photo of an Activity page, cropped around its faces once they've loaded (P158), only near the
  // page on screen (`near`)
  import { facePosition, type Tile } from '#lib/family/activity/feed.ts';
  import { assetCacheManager } from '#lib/managers/AssetCacheManager.svelte.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { AssetMediaSize, type AssetFaceResponseDto } from '@immich/sdk';

  type Props = { id: string; tile: Tile; near: boolean; onOpen: (id: string) => void };
  let { id, tile, near, onOpen }: Props = $props();

  let width = $state(0);
  let height = $state(0);
  let faces = $state<AssetFaceResponseDto[]>();
  // a photo with no thumbnail stays a plain tile rather than a broken image
  let failed = $state(false);

  $effect(() => {
    if (near && !faces) {
      void assetCacheManager
        .getAssetFaces(id)
        .then((found) => (faces = found))
        .catch(() => (faces = []));
    }
  });
</script>

<button
  type="button"
  class="relative overflow-hidden bg-gray-200 transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary dark:bg-gray-700"
  style:grid-column="{tile.column + 1} / span {tile.width}"
  style:grid-row="{tile.row + 1} / span {tile.height}"
  bind:clientWidth={width}
  bind:clientHeight={height}
  aria-label="Open Photo"
  onclick={() => onOpen(id)}
>
  {#if near && !failed}
    <img
      src={getAssetMediaUrl({ id, size: tile.big ? AssetMediaSize.Preview : AssetMediaSize.Thumbnail })}
      alt=""
      class="absolute inset-0 size-full object-cover"
      style:object-position={facePosition(faces, width, height) ?? 'center'}
      draggable="false"
      onerror={() => (failed = true)}
    />
  {/if}
</button>
