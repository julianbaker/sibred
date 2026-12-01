<script lang="ts">
  // family fork: Change Key Photo. A focused panel: every photo of the person, each cropped to their face the
  // way it would show as their picture; pick one and it closes (owner 2026-12-01: not the person page reused).
  import { faceCrop, setKeyPhoto, type FaceBox } from '#lib/family/key-photo.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { AssetMediaSize, getFaces, searchAssets, type AssetResponseDto } from '@immich/sdk';
  import { LoadingSpinner, Modal, ModalBody, Text } from '@immich/ui';
  import { onMount } from 'svelte';

  type Props = { personId: string; onClose: (changed: boolean) => void };
  let { personId, onClose }: Props = $props();

  const TILE = 96;
  let photos = $state<AssetResponseDto[]>([]);
  let loading = $state(true);
  let failed = $state(false);
  let saving = $state<string | null>(null);
  // where the person's face is in each photo, found as its tile comes into view
  let boxes = $state<Record<string, FaceBox | null>>({});
  // (a plain record: nothing is drawn from it)
  const asked: Record<string, true> = {};

  onMount(async () => {
    try {
      let page: number | null = 1;
      while (page) {
        const { assets } = await searchAssets({
          metadataSearchDto: { personIds: [personId], size: 250, page, withExif: false },
        });
        photos = [...photos, ...assets.items];
        page = assets.nextPage ? Number(assets.nextPage) : null;
      }
    } catch {
      failed = photos.length === 0;
    } finally {
      loading = false;
    }
  });

  const findFace = async (assetId: string) => {
    if (asked[assetId]) {
      return;
    }
    asked[assetId] = true;
    try {
      const faces = await getFaces({ id: assetId });
      const face = faces.find((item) => item.person?.id === personId);
      boxes[assetId] = face
        ? {
            x1: face.boundingBoxX1,
            y1: face.boundingBoxY1,
            x2: face.boundingBoxX2,
            y2: face.boundingBoxY2,
            imageWidth: face.imageWidth,
            imageHeight: face.imageHeight,
          }
        : null;
    } catch {
      boxes[assetId] = null;
    }
  };

  /** Looks a photo's face up when its tile is about to be seen. */
  const whenVisible = (node: HTMLElement, assetId: string) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void findFace(assetId);
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  };

  const choose = async (assetId: string) => {
    saving = assetId;
    try {
      await setKeyPhoto(personId, assetId);
      onClose(true);
    } catch (error) {
      handleError(error, 'Could not change the key photo');
      saving = null;
    }
  };
</script>

<Modal title="Change Key Photo" size="small" onClose={() => onClose(false)}>
  <ModalBody>
    {#if loading && photos.length === 0}
      <div class="flex justify-center py-10"><LoadingSpinner /></div>
    {:else if failed}
      <Text color="muted">Couldn’t load photos.</Text>
    {:else if photos.length === 0}
      <Text color="muted">No photos yet.</Text>
    {:else}
      <ul class="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] justify-items-center gap-3">
        {#each photos as asset (asset.id)}
          {const box = $derived(boxes[asset.id])}
          {const crop = $derived(box ? faceCrop(box, TILE) : null)}
          <li>
            <button
              type="button"
              use:whenVisible={asset.id}
              class="relative block size-24 overflow-hidden rounded-full bg-gray-200 ring-primary ring-offset-2 ring-offset-light hover:ring-2 focus-visible:ring-2 disabled:opacity-60 dark:bg-gray-700"
              aria-label="Make Key Photo"
              disabled={saving !== null}
              onclick={() => choose(asset.id)}
            >
              {#if crop}
                <img
                  src={getAssetMediaUrl({ id: asset.id, size: AssetMediaSize.Preview, cacheKey: asset.thumbhash })}
                  alt=""
                  draggable="false"
                  class="absolute max-w-none"
                  style:width="{crop.width}px"
                  style:height="{crop.height}px"
                  style:left="{crop.left}px"
                  style:top="{crop.top}px"
                />
              {:else if box === null}
                <!-- their face isn't found in this one: the whole photo -->
                <img
                  src={getAssetMediaUrl({ id: asset.id, size: AssetMediaSize.Thumbnail, cacheKey: asset.thumbhash })}
                  alt=""
                  draggable="false"
                  class="size-full object-cover"
                />
              {/if}
              {#if saving === asset.id}
                <span class="absolute inset-0 flex items-center justify-center bg-black/40"><LoadingSpinner /></span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </ModalBody>
</Modal>
