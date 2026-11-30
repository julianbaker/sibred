<script lang="ts">
  // family fork: names on the faces in a photo, the same way as the mobile app. Every face has a small label under
  // it: the person's name, or a "+" for someone nobody has named. Click or tap a label for what can be done with
  // that face (FamilyFaceModal). Viewers see names only.
  import FamilyCrowdModal from '#lib/family/FamilyCrowdModal.svelte';
  import FamilyFaceModal from '#lib/family/FamilyFaceModal.svelte';
  import { familyAssetPeople } from '#lib/family/asset-people.svelte.ts';
  import { placeLabels } from '#lib/family/face-labels.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { faceManager } from '#lib/stores/face.svelte.ts';
  import type { Size } from '#lib/utils/container-utils.ts';
  import { getBoundingBox, zoomImageToBase64 } from '#lib/utils/people-utils.ts';
  import type { AssetFaceResponseDto, AssetResponseDto } from '@immich/sdk';
  import { Icon, modalManager } from '@immich/ui';
  import { mdiPlus } from '@mdi/js';

  type Props = { asset: AssetResponseDto; overlaySize: Size };
  let { asset, overlaySize }: Props = $props();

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

  const byFaceId = $derived(new Map(labels.map((label) => [label.face.id, label])));
  // where each name goes, and which faces are too close for separate names (src/lib/family/face-labels.ts)
  const placement = $derived(
    placeLabels(
      labels.map((label) => ({ ...label.box, id: label.face.id, name: label.name })),
      overlaySize,
    ),
  );

  const picture = (face: AssetFaceResponseDto) =>
    zoomImageToBase64(face, asset.id, asset.type, assetViewerManager.imgRef).catch(() => null);

  const openCrowd = async (faceIds: string[]) => {
    const members = await Promise.all(
      faceIds.flatMap((id) => {
        const label = byFaceId.get(id);
        return label ? [picture(label.face).then((image) => ({ faceId: id, name: label.name, picture: image }))] : [];
      }),
    );
    const chosen = await modalManager.show(FamilyCrowdModal, { members, canName: familyState.canContribute });
    const label = chosen ? byFaceId.get(chosen) : undefined;
    if (label) {
      await open(label);
    }
  };

  const open = async (label: { face: AssetFaceResponseDto; name: string; personId: string | null }) => {
    const image = await picture(label.face);
    const namedInPhoto = labels
      .filter((other) => other.face.id !== label.face.id && other.name && other.personId)
      .map((other) => other.personId as string);
    const changed = await modalManager.show(FamilyFaceModal, {
      face: label.face,
      personId: label.personId,
      name: label.name,
      picture: image,
      namedInPhoto,
    });
    if (changed) {
      // the photo's faces and the family's record of who is in it, fresh from the server
      faceManager.clear();
      await Promise.all([faceManager.getAssetFaces(asset.id), familyAssetPeople.load(asset.id)]);
    }
  };
</script>

<!-- a box round every face, as the mobile app draws them; the name (or +) sits just under it -->
{#each labels as label (label.face.id)}
  <button
    type="button"
    class="pointer-events-auto absolute rounded-lg border-2 border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.25)] transition-colors hover:border-white focus-visible:outline-2 focus-visible:outline-white"
    style="left: {label.box.left}px; top: {label.box.top}px; width: {label.box.width}px; height: {label.box.height}px;"
    aria-label={label.name ? `${label.name}’s face` : 'The face of someone not named yet'}
    tabindex="-1"
    onpointerenter={() => assetViewerManager.setHighlightedFaces([label.face])}
    onpointerleave={() => assetViewerManager.clearHighlightedFaces()}
    onclick={(event) => {
      event.stopPropagation();
      void open(label);
    }}
  ></button>
{/each}

{#each placement.labels as placed (placed.faceId)}
  {const label = $derived(byFaceId.get(placed.faceId))}
  {#if label}
    <button
      type="button"
      class="pointer-events-auto absolute rounded-full bg-white/90 text-sm font-medium text-black shadow-md transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-white {label.name
        ? 'truncate px-2.5'
        : 'flex items-center justify-center'}"
      style="left: {placed.rect.left}px; top: {placed.rect.top}px; height: {placed.rect.height}px; {label.name
        ? `max-width: ${placed.rect.width + 16}px`
        : `width: ${placed.rect.width}px`};"
      aria-label={label.name || 'Someone not named yet: add a name'}
      onpointerenter={() => assetViewerManager.setHighlightedFaces([label.face])}
      onpointerleave={() => assetViewerManager.clearHighlightedFaces()}
      onclick={(event) => {
        event.stopPropagation();
        void open(label);
      }}
    >
      {#if label.name}
        {label.name}
      {:else}
        <!-- an icon, not the character: a "+" in text sits off-centre in a circle -->
        <Icon icon={mdiPlus} size="18" aria-hidden />
      {/if}
    </button>
  {/if}
{/each}

<!-- faces too close for separate names: one badge with how many, opening the list of them -->
{#each placement.crowds as crowd (crowd.faceIds.join(','))}
  <button
    type="button"
    class="pointer-events-auto absolute flex items-center justify-center rounded-full bg-white/90 text-sm font-semibold text-black shadow-md transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-white"
    style="left: {crowd.rect.left}px; top: {crowd.rect.top}px; width: {crowd.rect.width}px; height: {crowd.rect
      .height}px;"
    aria-label="{crowd.faceIds.length} people here"
    onpointerenter={() =>
      assetViewerManager.setHighlightedFaces(crowd.faceIds.flatMap((id) => byFaceId.get(id)?.face ?? []))}
    onpointerleave={() => assetViewerManager.clearHighlightedFaces()}
    onclick={(event) => {
      event.stopPropagation();
      void openCrowd(crowd.faceIds);
    }}
  >
    {crowd.faceIds.length}
  </button>
{/each}
