<script lang="ts">
  // family fork: Settings in a family (owner 2026-11-30). Like the mobile app's settings: who you are at the top,
  // then short grouped lists of rows, each opening just that setting in a panel, and Sign Out at the bottom.
  // The forms inside the panels are Immich's own. Whoever runs the server gets a row for each of the technical
  // ones too (storage, downloads, API keys; not Immich's Features switches, which are for parts a family has settled: Memories
  // and Tags are always on, Folders and shared links are retired): every setting has its own row, none is a dump of the old list.
  import UserAvatar from '#lib/components/shared-components/UserAvatar.svelte';
  import { OpenQueryParam, QueryParameter } from '#lib/constants.ts';
  import OpenInAppPanel from '#lib/family/OpenInAppPanel.svelte';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import AvatarEditModal from '#lib/modals/AvatarEditModal.svelte';
  import HelpAndFeedbackModal from '#lib/modals/HelpAndFeedbackModal.svelte';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { getAboutInfoQuery } from '#lib/queries/server-info.query.ts';
  import { Route } from '#lib/route.ts';
  import { oauth } from '#lib/utils.ts';
  import { FamilyRole } from '@immich/sdk';
  import { Button, Heading, Icon, Modal, ModalBody, Text, modalManager } from '@immich/ui';
  import {
    mdiAccountOutline,
    mdiApi,
    mdiBellOutline,
    mdiCellphone,
    mdiChartPieOutline,
    mdiChevronRight,
    mdiDevices,
    mdiDownload,
    mdiFormTextboxPassword,
    mdiHelpCircleOutline,
    mdiKeyOutline,
    mdiPaletteOutline,
    mdiTwoFactorAuthentication,
    mdiWrenchOutline,
  } from '@mdi/js';
  import { createQuery } from '@tanstack/svelte-query';
  import { page } from '$app/state';
  import AppSettings from './AppSettings.svelte';
  import ChangePasswordSettings from './ChangePasswordSettings.svelte';
  import DeviceList from './DeviceList.svelte';
  import DownloadSettings from './DownloadSettings.svelte';
  import NotificationsSettings from './NotificationsSettings.svelte';
  import OAuthSettings from './OAuthSettings.svelte';
  import UserApiKeyList from './UserApiKeyList.svelte';
  import UserPasskeyList from './UserPasskeyList.svelte';
  import UserProfileSettings from './UserProfileSettings.svelte';
  import UserUsageStatistic from './UserUsageStatistic.svelte';

  type Panel =
    | 'profile'
    | 'password'
    | 'devices'
    | 'oauth'
    | 'passkeys'
    | 'appearance'
    | 'notifications'
    | 'app'
    | 'usage'
    | 'downloads'
    | 'apiKeys';
  type Row = { title: string; detail?: string; icon: string; panel?: Panel; href?: string; onPick?: () => void };
  type Group = { title: string; rows: Row[] };

  const configQuery = createPreloadedQuery(getUserConfigQuery);
  const config = $derived(configQuery.data);
  const aboutQuery = createQuery(getAboutInfoQuery);
  const serverAdmin = $derived(authManager.user.isAdmin);

  // a link back from signing in with another account, or from an email, opens its panel straight away
  const asked = page.url.searchParams.get(QueryParameter.OPEN_SETTING);
  let open = $state<Panel | null>(
    oauth.isCallback(location) || asked === OpenQueryParam.OAUTH
      ? 'oauth'
      : asked === OpenQueryParam.NOTIFICATIONS
        ? 'notifications'
        : null,
  );

  const ROLES: Record<FamilyRole, string> = {
    [FamilyRole.Admin]: 'Family admin',
    [FamilyRole.Member]: 'Family member',
    [FamilyRole.Viewer]: 'Viewer',
  };

  const groups = $derived.by((): Group[] => {
    const you: Row[] = [
      { title: 'Name and Email', detail: authManager.user.email, icon: mdiAccountOutline, panel: 'profile' },
      { title: 'Password', icon: mdiFormTextboxPassword, panel: 'password' },
    ];
    if (config.oauth.enabled) {
      you.push({ title: 'Sign In With Another Account', icon: mdiTwoFactorAuthentication, panel: 'oauth' });
    }
    if (config.passkey.enabled) {
      you.push({ title: 'Passkeys', icon: mdiKeyOutline, panel: 'passkeys' });
    }
    you.push({
      title: 'Signed-In Devices',
      detail: 'Phones and computers using your account',
      icon: mdiDevices,
      panel: 'devices',
    });

    const result: Group[] = [
      { title: 'You', rows: you },
      {
        title: 'This web app',
        rows: [
          { title: 'Appearance and Language', icon: mdiPaletteOutline, panel: 'appearance' },
          { title: 'Email Notifications', icon: mdiBellOutline, panel: 'notifications' },
        ],
      },
      {
        title: 'The iPhone app',
        rows: [
          { title: 'Open in the App', detail: 'Sign in without typing anything', icon: mdiCellphone, panel: 'app' },
        ],
      },
    ];
    if (serverAdmin) {
      result.push({
        title: 'The server',
        rows: [
          { title: 'Server Administration', icon: mdiWrenchOutline, href: Route.systemSettings() },
          {
            title: 'Library Totals',
            detail: 'How many photos and videos you have',
            icon: mdiChartPieOutline,
            panel: 'usage',
          },
          { title: 'Downloads', detail: 'How large downloads are split up', icon: mdiDownload, panel: 'downloads' },
          { title: 'API Keys', detail: 'For other programs that use this server', icon: mdiApi, panel: 'apiKeys' },
          {
            title: 'Help and Feedback',
            icon: mdiHelpCircleOutline,
            onPick: () => {
              if (aboutQuery.data) {
                void modalManager.show(HelpAndFeedbackModal, { info: aboutQuery.data });
              }
            },
          },
        ],
      });
    }
    return result;
  });

  const TITLES: Record<Panel, string> = {
    profile: 'Name and Email',
    password: 'Password',
    devices: 'Signed-In Devices',
    oauth: 'Sign In With Another Account',
    passkeys: 'Passkeys',
    appearance: 'Appearance and Language',
    notifications: 'Email Notifications',
    app: 'The iPhone App',
    usage: 'Library Totals',
    downloads: 'Downloads',
    apiKeys: 'API Keys',
  };

  // how far each of Immich's forms indents itself, to undo it; these two don't
  const INSET: Partial<Record<Panel, string>> = { app: '', usage: '' };

  const ROW =
    'flex min-h-14 w-full items-center gap-3 ps-4 text-start transition-colors hover:bg-gray-200 dark:hover:bg-gray-700';
</script>

{#snippet rowBody(row: Row, index: number)}
  <Icon icon={row.icon} size="1.5em" class="shrink-0 text-primary" aria-hidden />
  <span
    class="flex min-h-14 min-w-0 flex-1 items-center gap-3 pe-3 {index > 0
      ? 'border-t border-gray-200 dark:border-gray-700'
      : ''}"
  >
    <span class="flex min-w-0 flex-1 flex-col py-2">
      <Text class="truncate">{row.title}</Text>
      {#if row.detail}
        <Text size="small" color="muted" class="truncate">{row.detail}</Text>
      {/if}
    </span>
    <Icon icon={mdiChevronRight} size="1.25em" class="shrink-0 text-gray-400" aria-hidden />
  </span>
{/snippet}

<div class="mx-auto flex max-w-2xl flex-col gap-8 px-4 pt-6 pb-16">
  <header class="flex items-center gap-4">
    <UserAvatar user={authManager.user} size="xl" />
    <div class="flex min-w-0 flex-col items-start gap-0.5">
      <Heading size="medium" class="max-w-full truncate">{authManager.user.name}</Heading>
      <Text color="muted" class="max-w-full truncate">{authManager.user.email}</Text>
      {#if familyState.role}
        <Text size="small" color="muted">{ROLES[familyState.role]}</Text>
      {/if}
      <Button
        class="mt-2"
        size="small"
        variant="outline"
        shape="round"
        onclick={() => modalManager.show(AvatarEditModal)}>Change Picture</Button
      >
    </div>
  </header>

  {#each groups as group (group.title)}
    <section>
      <p class="mb-1.5 px-4 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
        {group.title}
      </p>
      <ul class="overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-800">
        {#each group.rows as row, index (row.title)}
          <li>
            {#if row.href}
              <a href={row.href} class={ROW}>{@render rowBody(row, index)}</a>
            {:else}
              <button type="button" class={ROW} onclick={() => (row.panel ? (open = row.panel) : row.onPick?.())}>
                {@render rowBody(row, index)}
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/each}

  <div><Button href={Route.logout()} variant="outline" shape="round" color="secondary">Sign Out</Button></div>
</div>

{#if open}
  <Modal
    title={TITLES[open]}
    size={open === 'apiKeys' || open === 'usage' ? 'medium' : 'small'}
    onClose={() => (open = null)}
  >
    <ModalBody>
      <!-- Immich's forms indent themselves for its fold-open boxes; in a panel they start at the edge -->
      <div class={INSET[open] ?? 'sm:-ms-8'}>
        {#if open === 'profile'}
          <UserProfileSettings />
        {:else if open === 'password'}
          <ChangePasswordSettings />
        {:else if open === 'devices'}
          <DeviceList />
        {:else if open === 'oauth'}
          <OAuthSettings />
        {:else if open === 'passkeys'}
          <UserPasskeyList />
        {:else if open === 'appearance'}
          <AppSettings />
        {:else if open === 'notifications'}
          <NotificationsSettings />
        {:else if open === 'app'}
          <OpenInAppPanel />
        {:else if open === 'usage'}
          <UserUsageStatistic />
        {:else if open === 'downloads'}
          <DownloadSettings />
        {:else if open === 'apiKeys'}
          <UserApiKeyList />
        {/if}
      </div>
    </ModalBody>
  </Modal>
{/if}
