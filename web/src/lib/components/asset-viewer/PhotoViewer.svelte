<script lang="ts">
  import { shortcuts } from '#lib/actions/shortcut.ts';
  import { zoomImageAction } from '#lib/actions/zoom-image.ts';
  import AdaptiveImage from '#lib/components/AdaptiveImage.svelte';
  import AssetViewerEvents from '#lib/components/AssetViewerEvents.svelte';
  import Thumbhash from '#lib/components/Thumbhash.svelte';
  import OcrBoundingBox from '#lib/components/asset-viewer/OcrBoundingBox.svelte';
  import FaceEditor from '#lib/components/asset-viewer/face-editor/FaceEditor.svelte';
  import FamilyFaceNames from '#lib/family/FamilyFaceNames.svelte';
  import { canHover, faceNamesState } from '#lib/family/face-names-state.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { assetViewerManager, type Faces } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { castManager } from '#lib/managers/cast-manager.svelte.ts';
  import { faceManager } from '#lib/stores/face.svelte.ts';
  import { ocrManager } from '#lib/stores/ocr.svelte.ts';
  import { SlideshowLook, SlideshowState, slideshowStore } from '#lib/stores/slideshow.store.ts';
  import { handlePromiseError } from '#lib/utils.ts';
  import { canCopyImageToClipboard, copyImageToClipboard } from '#lib/utils/asset-utils.ts';
  import { getNaturalSize, scaleToFit, type Size } from '#lib/utils/container-utils.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { getOcrBoundingBoxes } from '#lib/utils/ocr-utils.ts';
  import { getBoundingBox, type BoundingBox } from '#lib/utils/people-utils.ts';
  import { type SharedLinkResponseDto } from '@immich/sdk';
  import { toastManager } from '@immich/ui';
  import { onDestroy, untrack } from 'svelte';
  import { useSwipe, type SwipeCustomEvent } from 'svelte-gestures';
  import { t } from 'svelte-i18n';
  import type { AssetCursor } from './AssetViewer.svelte';

  type Props = {
    cursor: AssetCursor;
    element?: HTMLDivElement;
    sharedLink?: SharedLinkResponseDto;
    onReady?: () => void;
    onError?: () => void;
    onSwipe?: (event: SwipeCustomEvent) => void;
  };

  let { cursor, element = $bindable(), sharedLink, onReady, onError, onSwipe }: Props = $props();

  const { slideshowState, slideshowLook } = slideshowStore;
  const asset = $derived(cursor.current);

  let visibleImageReady: boolean = $state(false);

  let previousAssetId: string | undefined;
  $effect.pre(() => {
    const id = asset.id;
    if (id === previousAssetId) {
      return;
    }
    previousAssetId = id;
    untrack(() => {
      assetViewerManager.resetZoomState();
      visibleImageReady = false;
      assetViewerManager.clearHighlightedFaces();
    });
  });

  onDestroy(() => {
    assetViewerManager.clearHighlightedFaces();
    assetViewerManager.hideHiddenPeople();
  });

  let containerWidth = $state(0);
  let containerHeight = $state(0);
  const faceLabelOffset = 32;

  const container = $derived({
    width: containerWidth,
    height: containerHeight,
  });

  const overlaySize = $derived.by((): Size => {
    if (!assetViewerManager.imgRef || !visibleImageReady) {
      return { width: 0, height: 0 };
    }

    return scaleToFit(getNaturalSize(assetViewerManager.imgRef), { width: containerWidth, height: containerHeight });
  });

  const highlightedBoxes = $derived(getBoundingBox(assetViewerManager.highlightedFaces, overlaySize));
  const isHighlighting = $derived(highlightedBoxes.length > 0);

  let visibleBoxes = $state<BoundingBox[]>([]);
  $effect(() => {
    if (isHighlighting) {
      visibleBoxes = highlightedBoxes;
    }
  });

  const ocrBoxes = $derived(ocrManager.showOverlay ? getOcrBoundingBoxes(ocrManager.data, overlaySize) : []);

  const onCopy = async () => {
    if (!canCopyImageToClipboard() || !assetViewerManager.imgRef) {
      return;
    }

    try {
      await copyImageToClipboard(assetViewerManager.imgRef);
      toastManager.info($t('copied_image_to_clipboard'));
    } catch (error) {
      handleError(error, $t('copy_error'));
    }
  };

  const onZoom = () => {
    const targetZoom = assetViewerManager.zoom > 1 ? 1 : 2;
    assetViewerManager.animatedZoom(targetZoom);
  };

  const onFaceEditModeChange = (isFaceEditMode: boolean) => {
    if (isFaceEditMode && assetViewerManager.zoom > 1) {
      onZoom();
    }
  };

  const onPlaySlideshow = () => ($slideshowState = SlideshowState.PlaySlideshow);

  // TODO move to action + command palette
  const onCopyShortcut = (event: KeyboardEvent) => {
    // eslint-disable-next-line unicorn/no-unnecessary-global-this
    if (globalThis.getSelection()?.type === 'Range') {
      return;
    }
    event.preventDefault();

    handlePromiseError(onCopy());
  };

  let currentPreviewUrl = $state<string>();

  const onUrlChange = (url: string) => {
    currentPreviewUrl = url;
  };

  $effect(() => {
    if (currentPreviewUrl) {
      void cast(currentPreviewUrl);
    }
  });

  const cast = async (url: string) => {
    if (!url || !castManager.isCasting) {
      return;
    }
    const fullUrl = new URL(url, location.href);

    try {
      await castManager.loadMedia(fullUrl.href);
    } catch (error) {
      handleError(error, 'Unable to cast');
      return;
    }
  };

  const blurredSlideshow = $derived(
    $slideshowState !== SlideshowState.None && $slideshowLook === SlideshowLook.BlurredBackground && !!asset.thumbhash,
  );

  let adaptiveImage = $state<HTMLDivElement | undefined>();

  // family fork: whether the mouse is over the picture itself (not the empty space round it), for the names
  const isOverPicture = (event: PointerEvent) => {
    const rect = assetViewerManager.imgRef?.getBoundingClientRect();
    return (
      !!rect &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom
    );
  };

  const faceToNameMap = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const map = new Map<Faces, string>();
    for (const face of faceManager.data) {
      if (!face.person) {
        continue;
      }
      if (face.person.isHidden && !assetViewerManager.isShowingHiddenPeople) {
        continue;
      }
      map.set(face, face.person.name);
    }
    return map;
  });

  const faces = $derived(Array.from(faceToNameMap.keys()));

  // we want to bind to `boundingbox.labelWidth`, which requires deep reactivity
  // $derived does not currently support that, only $state does.
  let boundingBoxes = $state<Array<BoundingBox & { name?: string; face: Faces }>>([]);
  $effect(() => {
    if (assetViewerManager.isFaceEditMode || ocrManager.showOverlay) {
      return;
    }

    const knownBoxes = getBoundingBox(faces, overlaySize);
    const result = knownBoxes.map((box, index) => ({
      ...box,
      face: faces[index],
      name: faceToNameMap.get(faces[index]),
    }));

    if (assetViewerManager.highlightedFaces.length === 0) {
      boundingBoxes = result;
    }

    const knownIds = new Set(faces.map((f) => f.id));
    const unassignedFaces = assetViewerManager.highlightedFaces.filter((f) => !knownIds.has(f.id));
    const unassignedBoxes = getBoundingBox(unassignedFaces, overlaySize);
    for (let i = 0; i < unassignedBoxes.length; i++) {
      result.push({ ...unassignedBoxes[i], face: unassignedFaces[i], name: undefined });
    }

    boundingBoxes = result;
  });
</script>

<AssetViewerEvents {onCopy} {onZoom} {onFaceEditModeChange} />

<svelte:document
  use:shortcuts={[
    { shortcut: { key: 'z' }, onShortcut: onZoom, preventDefault: true },
    { shortcut: { key: 's' }, onShortcut: onPlaySlideshow, preventDefault: true },
    { shortcut: { key: 'c', ctrl: true }, onShortcut: onCopyShortcut, preventDefault: false },
    { shortcut: { key: 'c', meta: true }, onShortcut: onCopyShortcut, preventDefault: false },
  ]}
/>

<div
  bind:this={element}
  class="relative size-full select-none"
  bind:clientWidth={containerWidth}
  bind:clientHeight={containerHeight}
  role="presentation"
  ondblclick={onZoom}
  onpointermove={(event) => event.pointerType === 'mouse' && faceNamesState.hover(isOverPicture(event))}
  onpointerleave={(event) => event.pointerType === 'mouse' && faceNamesState.hover(false)}
  onclick={() => !canHover() && faceNamesState.tap()}
  use:zoomImageAction={{ zoomTarget: adaptiveImage }}
  {...useSwipe((event) => onSwipe?.(event))}
>
  <AdaptiveImage
    {asset}
    {sharedLink}
    {container}
    objectFit={$slideshowState !== SlideshowState.None && $slideshowLook === SlideshowLook.Cover ? 'cover' : 'contain'}
    {onUrlChange}
    onImageReady={() => {
      visibleImageReady = true;
      onReady?.();
    }}
    onError={() => {
      onError?.();
      onReady?.();
    }}
    bind:imgRef={assetViewerManager.imgRef}
    bind:ref={adaptiveImage}
  >
    {#snippet backdrop()}
      {#if blurredSlideshow}
        <Thumbhash base64ThumbHash={asset.thumbhash!} class="absolute inset-s-0 top-0 left-0 h-dvh w-dvw" />
      {/if}
    {/snippet}
    {#snippet overlays()}
      <div
        class="pointer-events-none absolute inset-0 transition-opacity duration-150"
        style:opacity={isHighlighting ? 1 : 0}
      >
        <svg class="absolute inset-0 size-full">
          <defs>
            <mask id="face-dim-mask">
              <rect width="100%" height="100%" fill="white" />
              {#each visibleBoxes as box (box.id)}
                <rect x={box.left} y={box.top} width={box.width} height={box.height} fill="black" rx="8" />
              {/each}
            </mask>
          </defs>
          <rect width="100%" height="100%" fill="rgba(0,0,0,0.4)" mask="url(#face-dim-mask)" />
        </svg>
      </div>
      <!-- family fork: Immich's own boxes and name tags (shown on hover or press) give way to the family's -->
      {#if !familyState.inFamily}
        {#each boundingBoxes as boundingbox (boundingbox.id)}
          {const isActive = $derived(assetViewerManager.highlightedFaces.some((f) => f.id === boundingbox.id))}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="pointer-events-auto absolute rounded-lg {isActive && 'border-3 border-solid border-white'}"
            style="top: {boundingbox.top}px; left: {boundingbox.left}px; height: {boundingbox.height}px; width: {boundingbox.width}px;"
            onpointerenter={() => assetViewerManager.setHighlightedFaces([boundingbox.face])}
            onpointerleave={() => assetViewerManager.clearHighlightedFaces()}
          >
            {#if isActive && boundingbox.name}
              {const labelAbove = $derived(
                boundingbox.top + boundingbox.height + faceLabelOffset > overlaySize.height &&
                  boundingbox.top >= faceLabelOffset,
              )}
              <div
                aria-hidden="true"
                class="absolute rounded-sm bg-white/90 px-2 py-1 text-sm font-medium whitespace-nowrap text-black shadow-lg"
                bind:clientWidth={boundingbox.labelWidth}
                style="{labelAbove ? 'bottom' : 'top'}: {boundingbox.height + 4}px; {assetViewerManager.imgRef
                  ? boundingbox.left >= boundingbox.labelWidth - boundingbox.width
                    ? `right: ${Math.max(boundingbox.left + boundingbox.width - assetViewerManager.imgRef.clientWidth, 0)}px;`
                    : `left: ${-boundingbox.left}px;`
                  : ''}"
              >
                {boundingbox.name}
              </div>
            {/if}
          </div>
        {/each}
      {/if}

      <!-- family fork: a box and a name on every face while the mouse is over the photo, or for a few seconds after a
           tap on a touch screen (face-names-state.svelte.ts); to open, name or correct (owner 2026-11-30) -->
      {#if familyState.inFamily && faceNamesState.shown && !assetViewerManager.isFaceEditMode && !ocrManager.showOverlay && $slideshowState === SlideshowState.None}
        <FamilyFaceNames {asset} {overlaySize} />
      {/if}

      {#each ocrBoxes as ocrBox (ocrBox.id)}
        <OcrBoundingBox {ocrBox} />
      {/each}
    {/snippet}
  </AdaptiveImage>

  {#if assetViewerManager.isFaceEditMode && assetViewerManager.imgRef}
    <FaceEditor htmlElement={assetViewerManager.imgRef} {containerWidth} {containerHeight} assetId={asset.id} />
  {/if}
</div>
