<script lang="ts">
  // family fork: names on the faces in a photo, drawn and placed as the mobile app does. Shown while the mouse is
  // over the photo, or for a few seconds after a tap (face-names-state.svelte.ts), so the photo is otherwise seen
  // as it is. Click or tap a name for what can
  // be done with that face (FamilyFaceModal: on the mobile app the same choices are the name's touch-and-hold
  // menu, which a web page doesn't have). Viewers see names only.
  import FamilyCrowdModal from '#lib/family/FamilyCrowdModal.svelte';
  import FamilyFaceModal from '#lib/family/FamilyFaceModal.svelte';
  import { familyAssetPeople } from '#lib/family/asset-people.svelte.ts';
  import { placeLabels } from '#lib/family/face-labels.ts';
  import { faceNamesState } from '#lib/family/face-names-state.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { faceManager } from '#lib/stores/face.svelte.ts';
  import type { Size } from '#lib/utils/container-utils.ts';
  import { getBoundingBox, zoomImageToBase64 } from '#lib/utils/people-utils.ts';
  import type { AssetFaceResponseDto, AssetResponseDto } from '@immich/sdk';
  import { Icon, modalManager } from '@immich/ui';
  import { mdiAccountMultiple, mdiPlus } from '@mdi/js';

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

  // the mobile app's glass capsule, as near as a web page gets: see-through, blurring the photo behind it
  const GLASS =
    'pointer-events-auto absolute rounded-full bg-white/65 text-black shadow-[0_1px_4px_rgba(0,0,0,0.25)] backdrop-blur-md transition-colors hover:bg-white/80 focus-visible:outline-2 focus-visible:outline-white';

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
    faceNamesState.hold(true);
    const chosen = await modalManager.show(FamilyCrowdModal, { members, canName: familyState.canContribute });
    const label = chosen ? byFaceId.get(chosen) : undefined;
    if (label) {
      await open(label);
    } else {
      faceNamesState.hold(false);
    }
  };

  const open = async (label: { face: AssetFaceResponseDto; name: string; personId: string | null }) => {
    faceNamesState.hold(true);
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
    faceNamesState.hold(false);
  };
</script>

<!-- Drawn as the mobile app draws them (FaceTagsView in immich-app): a white box round each face, 2 thick, with
     rounded corners and a soft dark shadow, not touchable; the name in a small glass capsule just under it; a
     small round plus for someone nobody has named; one badge with a count for faces too close for names. -->
{#each labels as label (label.face.id)}
  <div
    class="pointer-events-none absolute rounded-[10px] border-2 border-white shadow-[0_0_3px_rgba(0,0,0,0.35)]"
    style="left: {label.box.left}px; top: {label.box.top}px; width: {label.box.width}px; height: {label.box.height}px;"
  ></div>
{/each}

{#each placement.labels as placed (placed.faceId)}
  {const label = $derived(byFaceId.get(placed.faceId))}
  {#if label}
    <button
      type="button"
      class="{GLASS} {label.name ? 'truncate px-2.5 text-[15px]/5 font-semibold' : 'flex items-center justify-center'}"
      style="left: {placed.rect.left}px; top: {placed.rect.top}px; height: {placed.rect.height}px; {label.name
        ? `max-width: ${placed.rect.width + 12}px`
        : `width: ${placed.rect.width}px`};"
      aria-label={label.name || 'Unnamed person, Add Name'}
      onclick={(event) => {
        event.stopPropagation();
        void open(label);
      }}
    >
      {#if label.name}
        {label.name}
      {:else}
        <Icon icon={mdiPlus} size="16" aria-hidden />
      {/if}
    </button>
  {/if}
{/each}

{#each placement.crowds as crowd (crowd.faceIds.join(','))}
  <button
    type="button"
    class="{GLASS} flex items-center justify-center gap-1 px-2.5 text-[15px]/5 font-semibold"
    style="left: {crowd.rect.left}px; top: {crowd.rect.top}px; height: {crowd.rect.height}px;"
    aria-label="{crowd.faceIds.length} people: {crowd.faceIds
      .map((id) => byFaceId.get(id)?.name || 'Unnamed')
      .join(', ')}"
    onclick={(event) => {
      event.stopPropagation();
      void openCrowd(crowd.faceIds);
    }}
  >
    <Icon icon={mdiAccountMultiple} size="16" aria-hidden />
    {crowd.faceIds.length}
  </button>
{/each}
