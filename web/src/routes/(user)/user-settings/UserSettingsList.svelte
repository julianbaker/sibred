<script lang="ts">
  import SettingAccordion from '#lib/components/shared-components/settings/SettingAccordion.svelte';
  import { OpenQueryParam, QueryParameter } from '#lib/constants.ts';
  import OpenInAppPanel from '#lib/family/OpenInAppPanel.svelte';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { oauth } from '#lib/utils.ts';
  import {
    mdiAccountGroupOutline,
    mdiAccountOutline,
    mdiApi,
    mdiBellOutline,
    mdiCellphone,
    mdiCogOutline,
    mdiDevices,
    mdiDownload,
    mdiFeatureSearchOutline,
    mdiFormTextboxPassword,
    mdiKeyOutline,
    mdiLockSmart,
    mdiServerOutline,
    mdiShieldKeyOutline,
    mdiTwoFactorAuthentication,
  } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { page } from '$app/state';
  import AppSettings from './AppSettings.svelte';
  import ChangePasswordSettings from './ChangePasswordSettings.svelte';
  import DeviceList from './DeviceList.svelte';
  import DownloadSettings from './DownloadSettings.svelte';
  import FeatureSettings from './FeatureSettings.svelte';
  import NotificationsSettings from './NotificationsSettings.svelte';
  import OAuthSettings from './OAuthSettings.svelte';
  import ChangePinCodeSettings from './PinCodeSettings.svelte';
  import SharingSettings from './SharingSettings.svelte';
  import UserApiKeyList from './UserApiKeyList.svelte';
  import UserPasskeyList from './UserPasskeyList.svelte';
  import UserProfileSettings from './UserProfileSettings.svelte';
  import UserPurchaseSettings from './UserPurchaseSettings.svelte';
  import UserUsageStatistic from './UserUsageStatistic.svelte';

  // family fork: in a family, members see the settings that are about them; the server's admin sees everything
  const showInternals = $derived(!familyState.inFamily || authManager.user.isAdmin);

  const query = createPreloadedQuery(getUserConfigQuery);
  const config = $derived(query.data);
  let oauthOpen =
    oauth.isCallback(location) || page.url.searchParams.get(QueryParameter.OPEN_SETTING) === OpenQueryParam.OAUTH;
</script>

<SettingAccordion
  icon={mdiCogOutline}
  key="app-settings"
  title={$t('app_settings')}
  subtitle={$t('manage_the_app_settings')}
>
  <AppSettings />
</SettingAccordion>

<!-- family fork: every member can sign the iPhone app in from here (it was only in Family Settings, which
     members can't open) -->
{#if familyState.inFamily}
  <SettingAccordion
    icon={mdiCellphone}
    key="iphone-app"
    title="The iPhone app"
    subtitle="Sign in to the sibred app without typing anything"
  >
    <!-- the accordion insets its contents; this lines them up with the heading above -->
    <div class="-ms-4 mt-4"><OpenInAppPanel /></div>
  </SettingAccordion>
{/if}

<SettingAccordion icon={mdiAccountOutline} key="account" title={$t('account')} subtitle={$t('manage_your_account')}>
  <UserProfileSettings />
</SettingAccordion>

<!-- family fork: Immich's internals are for whoever runs the server -->
{#if showInternals}
  <SettingAccordion
    icon={mdiServerOutline}
    key="user-usage-info"
    title={$t('user_usage_stats')}
    subtitle={$t('user_usage_stats_description')}
  >
    <UserUsageStatistic />
  </SettingAccordion>
{/if}

<!-- family fork: as above -->
{#if showInternals}
  <SettingAccordion icon={mdiApi} key="api-keys" title={$t('api_keys')} subtitle={$t('manage_your_api_keys')}>
    <UserApiKeyList />
  </SettingAccordion>
{/if}

<SettingAccordion
  icon={mdiDevices}
  key="authorized-devices"
  title={$t('authorized_devices')}
  subtitle={$t('manage_your_devices')}
>
  <DeviceList />
</SettingAccordion>

<SettingAccordion
  icon={mdiDownload}
  key="download-settings"
  title={$t('download_settings')}
  subtitle={$t('download_settings_description')}
>
  <DownloadSettings />
</SettingAccordion>

<!-- family fork: as above -->
{#if showInternals}
  <SettingAccordion
    icon={mdiFeatureSearchOutline}
    key="feature"
    title={$t('features')}
    subtitle={$t('features_setting_description')}
  >
    <FeatureSettings />
  </SettingAccordion>
{/if}

<SettingAccordion
  icon={mdiBellOutline}
  key={OpenQueryParam.NOTIFICATIONS}
  title={$t('notifications')}
  subtitle={$t('notifications_setting_description')}
>
  <NotificationsSettings />
</SettingAccordion>

{#if config.oauth.enabled}
  <SettingAccordion
    icon={mdiTwoFactorAuthentication}
    key={OpenQueryParam.OAUTH}
    title={$t('oauth')}
    subtitle={$t('manage_your_oauth_connection')}
    isOpen={oauthOpen || undefined}
  >
    <OAuthSettings />
  </SettingAccordion>
{/if}

{#if config.passkey.enabled}
  <SettingAccordion
    icon={mdiShieldKeyOutline}
    key="passkeys"
    title={$t('passkeys', { values: { count: 5 } })}
    subtitle={$t('manage_your_passkeys')}
  >
    <UserPasskeyList />
  </SettingAccordion>
{/if}

<SettingAccordion
  icon={mdiFormTextboxPassword}
  key="password"
  title={$t('password')}
  subtitle={$t('change_your_password')}
>
  <ChangePasswordSettings />
</SettingAccordion>

<!-- family fork: the PIN only opens the Locked Folder, which a family doesn't have (owner 2026-11-30) -->
{#if !familyState.inFamily}
  <SettingAccordion
    icon={mdiLockSmart}
    key="user-pin-code-settings"
    title={$t('user_pin_code_settings')}
    subtitle={$t('user_pin_code_settings_description')}
    autoScrollTo={true}
  >
    <ChangePinCodeSettings />
  </SettingAccordion>
{/if}

<!-- family fork: buying Immich belongs to Immich's own app -->
{#if !familyState.inFamily}
  <SettingAccordion
    icon={mdiKeyOutline}
    key={OpenQueryParam.PURCHASE_SETTINGS}
    title={$t('user_purchase_settings')}
    subtitle={$t('user_purchase_settings_description')}
    autoScrollTo={true}
  >
    <UserPurchaseSettings />
  </SettingAccordion>
{/if}

<!-- family fork: the family shares everything; partner sharing is managed by the server -->
{#if !familyState.inFamily}
  <SettingAccordion
    icon={mdiAccountGroupOutline}
    key={OpenQueryParam.SHARING}
    title={$t('sharing')}
    subtitle={$t('manage_sharing_with_other_users')}
  >
    <SharingSettings />
  </SettingAccordion>
{/if}
