<script lang="ts">
  // family fork: one photo of an Activity page, cropped around its faces once they've loaded (P158), only near the
  // page on screen (`near`). A video has Immich's grid badge: its length and the play symbol at the top right (P163).
  import { facePosition, videoLength, type Tile } from '#lib/family/activity/feed.ts';
  import { assetCacheManager } from '#lib/managers/AssetCacheManager.svelte.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { AssetMediaSize, type AssetFaceResponseDto } from '@immich/sdk';
  import { Icon } from '@immich/ui';
  import { mdiPlayCircleOutline } from '@mdi/js';

  type Props = {
    id: string;
    tile: Tile;
    near: boolean;
    label: string;
    /** A video's length in milliseconds; null or undefined for a photo. */
    duration?: number | null;
    onOpen: (id: string) => void;
  };
  let { id, tile, near, label, duration, onOpen }: Props = $props();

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
  class="group/tile relative overflow-hidden bg-gray-200 transition-opacity outline-none hover:opacity-90 dark:bg-gray-700"
  style:grid-column="{tile.column + 1} / span {tile.width}"
  style:grid-row="{tile.row + 1} / span {tile.height}"
  bind:clientWidth={width}
  bind:clientHeight={height}
  aria-label={label}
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
  {#if duration !== null && duration !== undefined}
    <span
      class="@container pointer-events-none absolute inset-x-0 top-0 flex items-center justify-end gap-1 pe-2 pt-2 text-xs font-medium text-white text-shadow-[1px_1px_6px_rgb(0_0_0)]"
      aria-hidden="true"
    >
      <span class="hidden tabular-nums @min-[100px]:inline">{videoLength(duration)}</span>
      <Icon icon={mdiPlayCircleOutline} size="24" class="drop-shadow-[1px_1px_6px_rgb(0_0_0)]" />
    </span>
  {/if}
  <!-- the keyboard focus ring, drawn over the photo (B231) -->
  <span
    class="pointer-events-none absolute inset-0 hidden ring-3 ring-primary ring-inset group-focus-visible/tile:block"
    aria-hidden="true"
  ></span>
</button>
