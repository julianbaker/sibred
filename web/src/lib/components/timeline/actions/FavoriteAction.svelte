<script lang="ts">
  import MenuOption from '#lib/components/shared-components/context-menu/MenuOption.svelte';
  import { bookmarks } from '#lib/family/bookmarks.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { assetMultiSelectManager } from '#lib/managers/asset-multi-select-manager.svelte.ts';
  import { toggleFavoriteAssets } from '#lib/services/asset.service.ts';
  import type { OnFavorite } from '#lib/utils/actions.ts';
  import { IconButton } from '@immich/ui';
  import { mdiHeartMinusOutline, mdiHeartOutline, mdiTimerSand } from '@mdi/js';
  import { t } from 'svelte-i18n';

  interface Props {
    onFavorite?: OnFavorite;
    menuItem?: boolean;
    removeFavorite: boolean;
  }

  let { onFavorite, menuItem = false, removeFavorite }: Props = $props();

  // family fork: Bookmark in a family (P154)
  let text = $derived(
    bookmarks.on
      ? removeFavorite
        ? bookmarks.remove
        : bookmarks.add
      : removeFavorite
        ? $t('remove_from_favorites')
        : $t('to_favorite'),
  );
  let icon = $derived(
    bookmarks.on
      ? removeFavorite
        ? bookmarks.iconRemove
        : bookmarks.icon
      : removeFavorite
        ? mdiHeartMinusOutline
        : mdiHeartOutline,
  );

  let loading = $state(false);

  const handleFavorite = async () => {
    const isFavorite = !removeFavorite;
    loading = true;

    try {
      // family fork: in a family favorites are personal, so they aren't limited to your own photos
      const selected = familyState.inFamily ? assetMultiSelectManager.assets : assetMultiSelectManager.ownedAssets;
      const assets = selected.filter((asset) => asset.isFavorite !== isFavorite);
      await toggleFavoriteAssets(assets, isFavorite, onFavorite);
      assetMultiSelectManager.clear();
    } finally {
      loading = false;
    }
  };
</script>

{#if menuItem}
  <MenuOption {text} {icon} onClick={handleFavorite} />
{/if}

{#if !menuItem}
  {#if loading}
    <IconButton
      shape="round"
      color="secondary"
      variant="ghost"
      aria-label={$t('loading')}
      icon={mdiTimerSand}
      onclick={() => {}}
    />
  {:else}
    <IconButton shape="round" color="secondary" variant="ghost" aria-label={text} {icon} onclick={handleFavorite} />
  {/if}
{/if}
