import { familyState } from '#lib/family/family-state.svelte.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getAssetInfoFromParam, isSharedLinkRoute } from '#lib/utils/navigation.ts';
import type { LayoutLoad } from './$types';

export const load = (async ({ url, params, route }) => {
  await authenticate(url, { public: isSharedLinkRoute(route.id) });
  // family fork: know the family and the role before any page draws, so the menu never starts as Immich's
  if (!isSharedLinkRoute(route.id)) {
    await familyState.load();
  }
  const asset = await getAssetInfoFromParam(params);

  return {
    asset,
  };
}) satisfies LayoutLoad;
