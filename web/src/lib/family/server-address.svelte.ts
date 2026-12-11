// family fork: invite links are built from the admin's External Domain setting, with no fallback to the address the
// page is on. While it is empty, only server admins see the invite controls, disabled.
import { OpenQueryParam } from '#lib/constants.ts';
import { isHttpUrl } from '#lib/family/server-address.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { createPreloadedQuery } from '#lib/queries/client.ts';
import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
import { Route } from '#lib/route.ts';

/** Where an admin sets the External Domain: the server section of the system settings, opened. */
export const serverAddressSettingsRoute = () => Route.systemSettings({ isOpen: OpenQueryParam.SERVER });

/** Call while a component initializes. It follows the user config, so it updates when an admin saves the setting. */
export const createServerAddress = () => {
  const query = createPreloadedQuery(getUserConfigQuery);
  const externalDomain = $derived(query.data.server.externalDomain);
  const isSet = $derived(isHttpUrl(externalDomain));

  return {
    get externalDomain() {
      return externalDomain;
    },
    get isSet() {
      return isSet;
    },
    /** Invite controls show once the address is set, and, disabled, for server admins until then. */
    get showInviteControls() {
      return isSet || authManager.user.isAdmin;
    },
    get inviteControlsDisabled() {
      return !isSet;
    },
  };
};
