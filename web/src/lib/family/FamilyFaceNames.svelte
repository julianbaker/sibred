<script lang="ts">
  // family fork: names on the faces in a photo, the same way as the mobile app. Every face has a small label under
  // it: the person's name, or a "+" for someone nobody has named. Click or tap a label for what can be done with
  // that face (FamilyFaceModal). Viewers see names only.
  import FamilyFaceModal from '#lib/family/FamilyFaceModal.svelte';
  import { familyAssetPeople } from '#lib/family/asset-people.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { faceManager } from '#lib/stores/face.svelte.ts';
  import type { Size } from '#lib/utils/container-utils.ts';
  import { getBoundingBox, zoomImageToBase64 } from '#lib/utils/people-utils.ts';
  import type { AssetFaceResponseDto, AssetResponseDto } from '@immich/sdk';
  import { modalManager } from '@immich/ui';

  type Props = { asset: AssetResponseDto; overlaySize: Size };
  let { asset, overlaySize }: Props = $props();

  /** Room a label needs under a face before it goes above it instead. */
  const LABEL_ROOM = 32;

  const labels = $derived.by(() => {
    const faces = faceManager.data;
    const boxes = getBoundingBox(faces, overlaySize);
    return faces
      .map((face, index) => {
        const family = familyAssetPeople.byFaceId.get(face.id);
        return {
          face,
          box: boxes[index],
          name: face.person?.name || family?.name || '',
          personId: family?.personId ?? face.person?.id ?? null,
        };
      })
      .filter((label) => label.name || familyState.canContribute);
  });

  const open = async (label: { face: AssetFaceResponseDto; name: string; personId: string | null }) => {
    const picture = await zoomImageToBase64(label.face, asset.id, asset.type, assetViewerManager.imgRef).catch(
      () => null,
    );
    const namedInPhoto = labels
      .filter((other) => other.face.id !== label.face.id && other.name && other.personId)
      .map((other) => other.personId as string);
    const changed = await modalManager.show(FamilyFaceModal, {
      face: label.face,
      personId: label.personId,
      name: label.name,
      picture,
      namedInPhoto,
    });
    if (changed) {
      // the photo's faces and the family's record of who is in it, fresh from the server
      faceManager.clear();
      await Promise.all([faceManager.getAssetFaces(asset.id), familyAssetPeople.load(asset.id)]);
    }
  };
</script>

{#each labels as label (label.face.id)}
  {const above = $derived(
    label.box.top + label.box.height + LABEL_ROOM > overlaySize.height && label.box.top >= LABEL_ROOM,
  )}
  <button
    type="button"
    class="pointer-events-auto absolute max-w-40 -translate-x-1/2 truncate rounded-full bg-white/90 text-sm font-medium text-black shadow-md transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-white {label.name
      ? 'px-2.5 py-1'
      : 'size-7 text-base leading-none'}"
    style="left: {label.box.left + label.box.width / 2}px; {above
      ? `top: ${label.box.top - LABEL_ROOM + 2}px`
      : `top: ${label.box.top + label.box.height + 4}px`};"
    aria-label={label.name || 'Someone not named yet: add a name'}
    onpointerenter={() => assetViewerManager.setHighlightedFaces([label.face])}
    onpointerleave={() => assetViewerManager.clearHighlightedFaces()}
    onclick={(event) => {
      event.stopPropagation();
      void open(label);
    }}
  >
    {label.name || '+'}
  </button>
{/each}
