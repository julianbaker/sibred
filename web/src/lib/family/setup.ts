// family fork: setting up the family in the web app (owner 2026-11-30). Whoever runs a new sibred server signs in
// and is asked for the family's name; they become its first admin. Before this it took a command on the server.
import { familyState } from '#lib/family/family-state.svelte.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';

const LATER_KEY = 'family-setup-later';

/** "Not now" on the setup page: remembered in this browser, so the pages aren't taken over again. */
export const setupLater = {
  get: () => globalThis.localStorage?.getItem(LATER_KEY) === '1',
  set: () => globalThis.localStorage?.setItem(LATER_KEY, '1'),
  clear: () => globalThis.localStorage?.removeItem(LATER_KEY),
};

/** True when this user should be taken to the setup page: the server's admin, in no family, who hasn't said later. */
export const shouldSetUpFamily = () => familyState.noFamily && authManager.user.isAdmin && !setupLater.get();
