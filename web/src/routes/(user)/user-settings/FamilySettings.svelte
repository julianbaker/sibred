<script lang="ts">
  // family fork: Settings in a family (owner 2026-11-30). Like the mobile app's settings: who you are at the top,
  // then short grouped lists of rows, each opening just that setting in a panel, and Sign Out at the bottom.
  // The forms inside the panels are Immich's own. Whoever runs the server gets a row for each of the technical
  // ones too (storage, downloads, API keys; not Immich's Features switches, which are for parts a family has settled: Memories
  // and Tags are always on, Folders and shared links are retired): every setting has its own row, none is a dump of the old list.
  import { OpenQueryParam, QueryParameter } from '#lib/constants.ts';
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import FamilyKeyPhotoModal from '#lib/family/FamilyKeyPhotoModal.svelte';
  import OpenInAppPanel from '#lib/family/OpenInAppPanel.svelte';
  import { branding } from '#lib/family/branding.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { me } from '#lib/family/me.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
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
  type Row = { title: string; icon: string; panel?: Panel; href?: string; onPick?: () => void };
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
    [FamilyRole.Admin]: 'Admin',
    [FamilyRole.Member]: 'Member',
    [FamilyRole.Viewer]: 'Viewer',
  };

  // Plain category names and one line per row: a row's name says what it is, with no second line under it
  // (owner 2026-12-01).
  const groups = $derived.by((): Group[] => {
    const account: Row[] = [
      { title: 'Name and Email', icon: mdiAccountOutline, panel: 'profile' },
      { title: 'Password', icon: mdiFormTextboxPassword, panel: 'password' },
    ];
    if (config.oauth.enabled) {
      account.push({ title: 'Linked Sign-In', icon: mdiTwoFactorAuthentication, panel: 'oauth' });
    }
    if (config.passkey.enabled) {
      account.push({ title: 'Passkeys', icon: mdiKeyOutline, panel: 'passkeys' });
    }
    account.push({ title: 'Devices', icon: mdiDevices, panel: 'devices' });

    const result: Group[] = [
      { title: 'Account', rows: account },
      {
        title: 'Preferences',
        rows: [
          { title: 'Appearance and Language', icon: mdiPaletteOutline, panel: 'appearance' },
          { title: 'Email Notifications', icon: mdiBellOutline, panel: 'notifications' },
          { title: 'Get the App', icon: mdiCellphone, panel: 'app' },
        ],
      },
    ];
    if (serverAdmin) {
      result.push({
        title: 'Server',
        rows: [
          { title: 'Administration', icon: mdiWrenchOutline, href: Route.systemSettings() },
          { title: 'Library Totals', icon: mdiChartPieOutline, panel: 'usage' },
          { title: 'Downloads', icon: mdiDownload, panel: 'downloads' },
          { title: 'API Keys', icon: mdiApi, panel: 'apiKeys' },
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
    devices: 'Devices',
    oauth: 'Linked Sign-In',
    passkeys: 'Passkeys',
    appearance: 'Appearance and Language',
    notifications: 'Email Notifications',
    app: 'Get the App',
    usage: 'Library Totals',
    downloads: 'Downloads',
    apiKeys: 'API Keys',
  };

  // how far each of Immich's forms indents itself, to undo it; these two don't
  const INSET: Partial<Record<Panel, string>> = { app: '', usage: '' };

  $effect(() => {
    if (!me.loaded) {
      void me.load();
    }
  });

  let choosingPicture = $state(false);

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
    <Text class="min-w-0 flex-1 truncate">{row.title}</Text>
    <Icon icon={mdiChevronRight} size="1.25em" class="shrink-0 text-gray-400" aria-hidden />
  </span>
{/snippet}

<div class="mx-auto flex max-w-2xl flex-col gap-8 px-4 pt-6 pb-16">
  <!--
    Your picture is your face in the family tree, not a separate account avatar (owner 2026-12-01). Change
    Key Photo opens a panel of the photos of you to choose one; with no "This is me" yet, the button is how to say who you are.
  -->
  <header class="flex items-center gap-4">
    {#if me.person}
      <FamilyFace
        id={me.person.id}
        name={me.person.name}
        hasPhotos={me.person.faceCount > 0}
        version={me.person.updatedAt}
        class="size-20"
      />
    {:else}
      <FamilyFace id="" name={authManager.user.name} hasPhotos={false} class="size-20" />
    {/if}
    <div class="flex min-w-0 flex-col items-start gap-0.5">
      <Heading size="medium" class="max-w-full truncate">{authManager.user.name}</Heading>
      <Text color="muted" class="max-w-full truncate">{authManager.user.email}</Text>
      {#if familyState.role}
        <Text size="small" color="muted">{ROLES[familyState.role]}</Text>
      {/if}
      {#if me.person && me.person.faceCount > 0 && familyState.canContribute}
        <Button class="mt-2" size="small" variant="outline" shape="round" onclick={() => (choosingPicture = true)}
          >Change Key Photo</Button
        >
      {:else if me.loaded && !me.person && familyState.canContribute}
        <Button class="mt-2" size="small" variant="outline" shape="round" href={Route.familyTree()}>Identify</Button>
      {/if}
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
          <div class="flex flex-col items-start gap-5">
            {#if branding.appUrl}
              <Button href={branding.appUrl} shape="round" variant="outline">Download the App</Button>
            {/if}
            <OpenInAppPanel />
          </div>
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

{#if choosingPicture && me.person}
  <FamilyKeyPhotoModal personId={me.person.id} onClose={() => (choosingPicture = false)} />
{/if}
