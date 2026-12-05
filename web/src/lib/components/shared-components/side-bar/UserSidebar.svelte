<script lang="ts">
  import BottomInfo from '#lib/components/shared-components/side-bar/BottomInfo.svelte';
  import RecentAlbums from '#lib/components/shared-components/side-bar/RecentAlbums.svelte';
  import Sidebar from '#lib/components/sidebar/Sidebar.svelte';
  import { branding } from '#lib/family/branding.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { Route } from '#lib/route.ts';
  import { recentAlbumsDropdown } from '#lib/stores/preferences.store.ts';
  import { NavbarGroup, NavbarItem } from '@immich/ui';
  import {
    mdiAccount,
    mdiAccountGroup,
    mdiAccountGroupOutline,
    mdiAccountMultiple,
    mdiAccountMultipleOutline,
    mdiAccountOutline,
    mdiArchiveArrowDown,
    mdiArchiveArrowDownOutline,
    mdiBookmark,
    mdiBookmarkOutline,
    mdiCards,
    mdiCardsOutline,
    mdiFolderOutline,
    mdiForum,
    mdiForumOutline,
    mdiHeart,
    mdiHeartOutline,
    mdiImageAlbum,
    mdiImageMultiple,
    mdiImageMultipleOutline,
    mdiLink,
    mdiLock,
    mdiLockOutline,
    mdiMagnify,
    mdiMap,
    mdiMapOutline,
    mdiTagMultipleOutline,
    mdiToolbox,
    mdiToolboxOutline,
    mdiTrashCan,
    mdiTrashCanOutline,
    mdiUploadOutline,
  } from '@mdi/js';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';
  import { fly } from 'svelte/transition';

  const query = createPreloadedQuery(getUserConfigQuery);
  const config = $derived(query.data);

  // family fork
  onMount(() => void familyState.load());
</script>

<Sidebar ariaLabel={$t('primary')}>
  <!-- family fork: a family library's menu (owner 2026-11-29), led by the mobile app's tabs: Library, People
       and Activity, in that order (owner 2026-12-04, P147). People holds the family tree;
       Favorites is Bookmarks, so the heart can mean Like (P154). Then each person's own library. Explore, Sharing, Shared Links, Folders and Recently Added are
       not offered (src/lib/family/retired-pages.ts); Memories and Tags are always here, whatever the person's
       own sidebar preferences say. Search is in the top bar. -->
  {#if familyState.inFamily}
    <NavbarItem title="Library" href={Route.photos()} icon={mdiImageMultipleOutline} activeIcon={mdiImageMultiple} />
    <NavbarItem title={$t('people')} href={Route.familyPeople()} icon={mdiAccountOutline} activeIcon={mdiAccount} />
    <NavbarItem title="Activity" href={Route.familyActivity()} icon={mdiForumOutline} activeIcon={mdiForum} />
    <!-- who is in the family, and inviting someone: for everyone (owner 2026-11-30); the admin's tools are inside -->
    <NavbarItem title="Family" href={Route.family()} icon={mdiAccountGroupOutline} activeIcon={mdiAccountGroup} />
    {#if config.map.enabled}
      <NavbarItem title={$t('map')} href={Route.map()} icon={mdiMapOutline} activeIcon={mdiMap} />
    {/if}

    <!-- 'Collections', as Photos names this group: the top item is already Library -->
    <NavbarGroup title="Collections" size="tiny" />

    <NavbarItem title="Bookmarks" href={Route.favorites()} icon={mdiBookmarkOutline} activeIcon={mdiBookmark} />
    <NavbarItem
      title={$t('albums')}
      href={Route.albums()}
      icon={{ icon: mdiImageAlbum, flipped: true }}
      bind:expanded={$recentAlbumsDropdown}
    >
      {#snippet items()}
        <span in:fly={{ y: -20 }} class="hidden md:block">
          <RecentAlbums />
        </span>
      {/snippet}
    </NavbarItem>
    <NavbarItem title={$t('memories')} href={Route.memories()} icon={mdiCardsOutline} activeIcon={mdiCards} />
    <NavbarItem title={$t('tags')} href={Route.tags()} icon={{ icon: mdiTagMultipleOutline, flipped: true }} />
    <!-- Immich's library tools (duplicates, large files, locations) are for whoever runs the server -->
    {#if authManager.user.isAdmin}
      <NavbarItem title={$t('utilities')} href={Route.utilities()} icon={mdiToolboxOutline} activeIcon={mdiToolbox} />
    {/if}
    <NavbarItem
      title={$t('archive')}
      href={Route.archive()}
      icon={mdiArchiveArrowDownOutline}
      activeIcon={mdiArchiveArrowDown}
    />
    {#if config.trash.enabled}
      <NavbarItem title={$t('trash')} href={Route.trash()} icon={mdiTrashCanOutline} activeIcon={mdiTrashCan} />
    {/if}
  {:else}
    <!-- Immich's own menu, for a server with no family set up -->
    <NavbarItem
      title={$t('photos')}
      href={Route.photos()}
      icon={mdiImageMultipleOutline}
      activeIcon={mdiImageMultiple}
    />

    <NavbarItem title={$t('explore')} href={Route.explore()} icon={mdiMagnify} />

    {#if config.map.enabled}
      <NavbarItem title={$t('map')} href={Route.map()} icon={mdiMapOutline} activeIcon={mdiMap} />
    {/if}

    {#if authManager.preferences.memories.enabled && authManager.preferences.memories.sidebarWeb}
      <NavbarItem title={$t('memories')} href={Route.memories()} icon={mdiCardsOutline} activeIcon={mdiCards} />
    {/if}

    {#if authManager.preferences.people.enabled && authManager.preferences.people.sidebarWeb}
      <NavbarItem title={$t('people')} href={Route.people()} icon={mdiAccountOutline} activeIcon={mdiAccount} />
    {/if}

    {#if authManager.preferences.sharedLinks.enabled && authManager.preferences.sharedLinks.sidebarWeb}
      <NavbarItem title={$t('shared_links')} href={Route.sharedLinks()} icon={mdiLink} />
    {/if}

    <NavbarItem
      title={$t('sharing')}
      href={Route.sharing()}
      icon={mdiAccountMultipleOutline}
      activeIcon={mdiAccountMultiple}
    />

    <NavbarGroup title={$t('library')} size="tiny" />

    <NavbarItem title={$t('favorites')} href={Route.favorites()} icon={mdiHeartOutline} activeIcon={mdiHeart} />

    <NavbarItem
      title={$t('albums')}
      href={Route.albums()}
      icon={{ icon: mdiImageAlbum, flipped: true }}
      bind:expanded={$recentAlbumsDropdown}
    >
      {#snippet items()}
        <span in:fly={{ y: -20 }} class="hidden md:block">
          <RecentAlbums />
        </span>
      {/snippet}
    </NavbarItem>

    {#if authManager.preferences.tags.enabled && authManager.preferences.tags.sidebarWeb}
      <NavbarItem title={$t('tags')} href={Route.tags()} icon={{ icon: mdiTagMultipleOutline, flipped: true }} />
    {/if}

    {#if authManager.preferences.recentlyAdded.sidebarWeb}
      <NavbarItem
        title={$t('recently_added')}
        href={Route.recentlyAdded()}
        icon={{ icon: mdiUploadOutline, flipped: true }}
      />
    {/if}

    {#if authManager.preferences.folders.enabled && authManager.preferences.folders.sidebarWeb}
      <NavbarItem title={$t('folders')} href={Route.folders()} icon={{ icon: mdiFolderOutline, flipped: true }} />
    {/if}

    <NavbarItem title={$t('utilities')} href={Route.utilities()} icon={mdiToolboxOutline} activeIcon={mdiToolbox} />

    <NavbarItem
      title={$t('archive')}
      href={Route.archive()}
      icon={mdiArchiveArrowDownOutline}
      activeIcon={mdiArchiveArrowDown}
    />

    <NavbarItem title={$t('locked_folder')} href={Route.locked()} icon={mdiLockOutline} activeIcon={mdiLock} />

    {#if config.trash.enabled}
      <NavbarItem title={$t('trash')} href={Route.trash()} icon={mdiTrashCanOutline} activeIcon={mdiTrashCan} />
    {/if}
  {/if}

  <!-- the server's disk space, status and version: for whoever runs it, not for the family -->
  {#if !familyState.inFamily || authManager.user.isAdmin}
    <BottomInfo />
  {:else}
    <!-- the credit stays for everyone (AGPL) -->
    <p class="ms-4 mt-auto mb-6 pt-4 text-xs text-gray-500 dark:text-gray-400">
      {branding.wordmark} · Built on
      <a href="https://immich.app" target="_blank" rel="noopener noreferrer" class="underline">Immich</a>
    </p>
  {/if}
</Sidebar>
