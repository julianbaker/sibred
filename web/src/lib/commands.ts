import { bookmarks } from '#lib/family/bookmarks.ts';
import { familyState } from '#lib/family/family-state.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { readPreloadedQuery } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { Route } from '#lib/route.ts';
import { copyToClipboard } from '#lib/utils.ts';
import { ThemePreference, defaultProvider, screencastManager, themeManager, type ActionItem } from '@immich/ui';
import {
  mdiAccountGroupOutline,
  mdiAccountMultipleOutline,
  mdiAccountOutline,
  mdiArchiveArrowDownOutline,
  mdiBookshelf,
  mdiCardsOutline,
  mdiCog,
  mdiContentDuplicate,
  mdiCrosshairsGps,
  mdiFolderOutline,
  mdiForumOutline,
  mdiHeartOutline,
  mdiImageAlbum,
  mdiImageMultipleOutline,
  mdiImageSizeSelectLarge,
  mdiKeyboard,
  mdiLink,
  mdiLockOutline,
  mdiMagnify,
  mdiMapMarkerOutline,
  mdiMapOutline,
  mdiServer,
  mdiStateMachine,
  mdiSync,
  mdiTagMultipleOutline,
  mdiThemeLightDark,
  mdiToolboxOutline,
  mdiTrashCanOutline,
  mdiWrench,
} from '@mdi/js';
import type { MessageFormatter } from 'svelte-i18n';
import { goto } from '$app/navigation';
import { page } from '$app/state';

export const getPagesProvider = ($t: MessageFormatter) => {
  const workflows = () => goto(Route.workflows());
  const adminPages: ActionItem[] = [
    {
      title: $t('admin.user_management'),
      description: $t('admin.users_page_description'),
      icon: mdiAccountMultipleOutline,
      onAction: () => goto(Route.users()),
    },
    {
      title: $t('admin.system_settings'),
      description: $t('admin.settings_page_description'),
      icon: mdiCog,
      onAction: () => goto(Route.systemSettings()),
    },
    {
      title: $t('admin.queues'),
      description: $t('admin.queues_page_description'),
      icon: mdiSync,
      onAction: () => goto(Route.queues()),
    },
    {
      title: $t('external_libraries'),
      description: $t('admin.external_libraries_page_description'),
      icon: mdiBookshelf,
      onAction: () => goto(Route.libraries()),
    },
    {
      title: $t('server_stats'),
      description: $t('admin.server_stats_page_description'),
      icon: mdiServer,
      onAction: () => goto(Route.systemStatistics()),
    },
    {
      title: $t('admin.maintenance_settings'),
      description: $t('admin.maintenance_settings_description'),
      icon: mdiWrench,
      onAction: () => goto(Route.systemMaintenance()),
    },
  ].map((route) => ({ ...route, $if: () => authManager.authenticated && authManager.user.isAdmin }));

  const userPages: ActionItem[] = [
    {
      title: $t('photos'),
      icon: mdiImageMultipleOutline,
      onAction: () => goto(Route.photos()),
    },
    {
      title: $t('explore'),
      icon: mdiMagnify,
      onAction: () => goto(Route.explore()),
      $if: () => authManager.authenticated,
    },

    {
      title: $t('map'),
      icon: mdiMapOutline,
      onAction: () => goto(Route.map()),
      $if: () => authManager.authenticated && readPreloadedQuery(getUserConfigQuery()).map.enabled,
    },
    {
      title: $t('people'),
      description: $t('people_feature_description'),
      icon: mdiAccountOutline,
      onAction: () => goto(Route.people()),
      $if: () => authManager.authenticated && authManager.preferences.people.enabled,
    },
    {
      title: $t('places'),
      icon: mdiMapMarkerOutline,
      onAction: () => goto(Route.places()),
    },
    {
      title: $t('shared_links'),
      icon: mdiLink,
      onAction: () => goto(Route.sharedLinks()),
      $if: () => authManager.authenticated && authManager.preferences.sharedLinks.enabled,
    },
    {
      title: $t('recently_added'),
      icon: mdiMagnify,
      onAction: () => goto(Route.recentlyAdded()),
      $if: () => authManager.authenticated,
    },
    {
      title: $t('sharing'),
      icon: mdiAccountMultipleOutline,
      onAction: () => goto(Route.sharing()),
      $if: () => authManager.authenticated,
    },
    {
      // family fork: Bookmarks in a family (P154)
      title: bookmarks.on ? bookmarks.page : $t('favorites'),
      icon: bookmarks.on ? bookmarks.icon : mdiHeartOutline,
      onAction: () => goto(Route.favorites()),
      $if: () => authManager.authenticated,
    },
    {
      title: $t('albums'),
      description: $t('albums_feature_description'),
      icon: mdiImageAlbum,
      onAction: () => goto(Route.albums()),
      $if: () => authManager.authenticated,
    },
    {
      title: $t('tags'),
      description: $t('tag_feature_description'),
      icon: mdiTagMultipleOutline,
      onAction: () => goto(Route.tags()),
      $if: () => authManager.authenticated && authManager.preferences.tags.enabled,
    },
    {
      title: $t('folders'),
      description: $t('folders_feature_description'),
      icon: mdiFolderOutline,
      onAction: () => goto(Route.folders()),
      $if: () => authManager.authenticated && authManager.preferences.folders.enabled,
    },
    {
      title: $t('utilities'),
      icon: mdiToolboxOutline,
      onAction: () => goto(Route.utilities()),
      $if: () => authManager.authenticated,
    },
    {
      title: $t('archive'),
      icon: mdiArchiveArrowDownOutline,
      onAction: () => goto(Route.archive()),
      $if: () => authManager.authenticated,
    },
    {
      title: $t('locked_folder'),
      icon: mdiLockOutline,
      onAction: () => goto(Route.locked()),
      // family fork: no Locked Folder in a family (owner 2026-11-30)
      $if: () => authManager.authenticated && !familyState.inFamily,
    },
    {
      title: $t('trash'),
      icon: mdiTrashCanOutline,
      onAction: () => goto(Route.trash()),
      $if: () => authManager.authenticated && readPreloadedQuery(getUserConfigQuery()).trash.enabled,
    },
    {
      title: $t('admin.user_settings'),
      icon: mdiCog,
      onAction: () => goto(Route.userSettings()),
      $if: () => authManager.authenticated,
    },
  ].map((route) => ({
    ...route,
    // family fork: in a family the palette lists the sidebar's pages (familyPages) instead (B232)
    $if: () => authManager.authenticated && !familyState.inFamily && (route.$if?.() ?? true),
  }));

  // family fork: the family sidebar's pages, in its order and with its names (P147, B232); retired pages left out
  const familyPages: ActionItem[] = [
    { title: 'Library', icon: mdiImageMultipleOutline, onAction: () => goto(Route.photos()) },
    { title: $t('people'), icon: mdiAccountOutline, onAction: () => goto(Route.familyPeople()) },
    { title: 'Activity', icon: mdiForumOutline, onAction: () => goto(Route.familyActivity()) },
    { title: 'Family', icon: mdiAccountGroupOutline, onAction: () => goto(Route.family()) },
    {
      title: $t('map'),
      icon: mdiMapOutline,
      onAction: () => goto(Route.map()),
      $if: () => readPreloadedQuery(getUserConfigQuery()).map.enabled,
    },
    { title: bookmarks.page, icon: bookmarks.icon, onAction: () => goto(Route.favorites()) },
    { title: $t('albums'), icon: mdiImageAlbum, onAction: () => goto(Route.albums()) },
    { title: $t('memories'), icon: mdiCardsOutline, onAction: () => goto(Route.memories()) },
    { title: $t('tags'), icon: mdiTagMultipleOutline, onAction: () => goto(Route.tags()) },
    {
      title: $t('utilities'),
      icon: mdiToolboxOutline,
      onAction: () => goto(Route.utilities()),
      $if: () => authManager.user.isAdmin,
    },
    { title: $t('archive'), icon: mdiArchiveArrowDownOutline, onAction: () => goto(Route.archive()) },
    {
      title: $t('trash'),
      icon: mdiTrashCanOutline,
      onAction: () => goto(Route.trash()),
      $if: () => readPreloadedQuery(getUserConfigQuery()).trash.enabled,
    },
    { title: $t('admin.user_settings'), icon: mdiCog, onAction: () => goto(Route.userSettings()) },
  ].map((route) => ({
    ...route,
    $if: () => authManager.authenticated && familyState.inFamily && (route.$if?.() ?? true),
  }));

  const utilityPages: ActionItem[] = [
    {
      title: $t('review_duplicates'),
      icon: mdiContentDuplicate,
      onAction: () => goto(Route.duplicatesUtility()),
    },
    {
      title: $t('review_large_files'),
      icon: mdiImageSizeSelectLarge,
      onAction: () => goto(Route.largeFileUtility()),
    },
    {
      title: $t('manage_geolocation'),
      icon: mdiCrosshairsGps,
      onAction: () => goto(Route.geolocationUtility()),
    },
    {
      title: $t('workflows'),
      icon: mdiStateMachine,
      onAction: workflows,
    },
  ].map((route) => ({
    ...route,
    // family fork: Utilities are for whoever runs the server, and Workflows are retired, in a family (B232)
    $if: () =>
      authManager.authenticated &&
      (!familyState.inFamily || (authManager.user.isAdmin && route.onAction !== workflows)),
  }));

  return defaultProvider({
    name: $t('page'),
    actions: [...familyPages, ...userPages, ...utilityPages, ...adminPages],
  });
};

const getMyImmichLink = () => {
  return new URL(page.url.pathname + page.url.search, 'https://my.immich.app');
};

export const getSettingsProvider = ($t: MessageFormatter) => {
  const settings: ActionItem[] = [
    {
      title: $t('theme'),
      description: $t('toggle_theme_description'),
      icon: mdiThemeLightDark,
      onAction: () => themeManager.toggle(),
      shortcuts: { shift: true, key: 't' },
    },
    {
      title: $t('system_theme'),
      description: $t('system_theme_command_description', {
        values: { value: themeManager.prefersDark ? $t('dark') : $t('light') },
      }),
      icon: mdiThemeLightDark,
      onAction: () => themeManager.setPreference(ThemePreference.System),
    },
    {
      title: $t('screencast_mode_title'),
      description: $t('screencast_mode_description'),
      icon: mdiKeyboard,
      onAction: () => screencastManager.toggle(),
    },
    {
      title: $t('my_immich_title'),
      description: $t('my_immich_description'),
      onAction: () => copyToClipboard(getMyImmichLink().href),
      shortcuts: { ctrl: true, shift: true, key: 'm' },
    },
  ];

  return defaultProvider({ name: $t('command'), actions: settings });
};
