import { getFamilyBranding } from '@immich/sdk';
import type { PageLoad } from './$types';

// family fork: where a sign-in link sent before the app took only the server address lands (the code in it is
// ignored). No sign-in needed.
export const load = (async ({ parent }) => {
  await parent();

  // where to get the app, if the server has a link for it (the same one the invite page shows)
  const branding = await getFamilyBranding().catch(() => null);
  const storeUrl = (branding as { appUrl?: string | null } | null)?.appUrl ?? null;

  return {
    storeUrl,
    meta: { title: 'Open the app' },
  };
}) satisfies PageLoad;
