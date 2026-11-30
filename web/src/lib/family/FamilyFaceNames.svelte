<script lang="ts">
  // family fork: names on the faces in a photo, drawn and placed as the mobile app does. Shown while the mouse is
  // over the photo, or for a few seconds after a tap (face-names-state.svelte.ts), so the photo is otherwise seen
  // as it is. Click or tap a name for what can
  // be done with that face (FamilyFaceModal: on the mobile app the same choices are the name's touch-and-hold
  // menu, which a web page doesn't have). Viewers see names only.
  import FamilyFaceModal from '#lib/family/FamilyFaceModal.svelte';
  import { familyAssetPeople } from '#lib/family/asset-people.svelte.ts';
  import { placeLabels, spotFor } from '#lib/family/face-labels.ts';
  import { faceNamesState } from '#lib/family/face-names-state.svelte.ts';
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

  // the mobile app's glass capsule, as near as a web page gets: see-through, blurring the photo behind it
  const GLASS =
    'pointer-events-auto absolute rounded-full bg-white/65 text-black shadow-[0_1px_4px_rgba(0,0,0,0.25)] backdrop-blur-md transition-colors select-none [-webkit-touch-callout:none] hover:bg-white/80 focus-visible:outline-2 focus-visible:outline-white';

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

  // a face whose name had no room: pointing at it, or tapping it, brings that one name up over the others
  let revealed = $state<string | null>(null);
  // the mouse crosses a small gap between a box and its name: don't take the name away in between
  let leaving: ReturnType<typeof setTimeout> | undefined;
  const pointAt = (faceId: string) => {
    clearTimeout(leaving);
    revealed = faceId;
  };
  const pointAway = () => {
    clearTimeout(leaving);
    leaving = setTimeout(() => (revealed = null), 200);
  };
  const unplaced = $derived(new Set(placement.unplaced));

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
     rounded corners and a soft dark shadow; the name in a small glass capsule just under it; a small round plus
     for someone nobody has named. A face whose name had no room keeps its box, and pointing at or tapping the box
     brings its name up. -->
{#snippet name(
  label: (typeof labels)[number],
  rect: { left: number; top: number; width: number; height: number },
  front: boolean,
)}
  <button
    type="button"
    class="{GLASS} {front ? 'z-10 bg-white/90' : ''} {label.name
      ? 'truncate px-2.5 text-[15px]/5 font-semibold'
      : 'flex items-center justify-center'}"
    style="left: {rect.left}px; top: {rect.top}px; height: {rect.height}px; {label.name
      ? `max-width: ${rect.width + 12}px`
      : `width: ${rect.width}px`};"
    aria-label={label.name || 'Unnamed person, Add Name'}
    onpointerenter={() => front && pointAt(label.face.id)}
    onpointerleave={(event) => front && event.pointerType === 'mouse' && pointAway()}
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
{/snippet}

{#each labels as label (label.face.id)}
  {const waiting = $derived(unplaced.has(label.face.id))}
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div
    class="absolute rounded-[10px] border-2 border-white shadow-[0_0_3px_rgba(0,0,0,0.35)] {waiting
      ? 'pointer-events-auto'
      : 'pointer-events-none'}"
    style="left: {label.box.left}px; top: {label.box.top}px; width: {label.box.width}px; height: {label.box.height}px;"
    onpointerenter={(event) => event.pointerType === 'mouse' && pointAt(label.face.id)}
    onpointerleave={(event) => event.pointerType === 'mouse' && pointAway()}
    onclick={(event) => {
      event.stopPropagation();
      clearTimeout(leaving);
      revealed = revealed === label.face.id ? null : label.face.id;
      // on a touch screen the names are on a timer: a tap on a face starts it again
      faceNamesState.keep();
    }}
  ></div>
{/each}

{#each placement.labels as placed (placed.faceId)}
  {const label = $derived(byFaceId.get(placed.faceId))}
  {#if label}
    {@render name(label, placed.rect, false)}
  {/if}
{/each}

{#if revealed && unplaced.has(revealed)}
  {const label = $derived(byFaceId.get(revealed))}
  {#if label}
    {@render name(label, spotFor({ ...label.box, id: label.face.id, name: label.name }, overlaySize), true)}
  {/if}
{/if}
