import { familyState } from '#lib/family/family-state.svelte.ts';
import { shouldSetUpFamily } from '#lib/family/setup.ts';
import { Route } from '#lib/route.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getAssetInfoFromParam, isSharedLinkRoute } from '#lib/utils/navigation.ts';
import { redirect } from '@sveltejs/kit';
import type { LayoutLoad } from './$types';

export const load = (async ({ url, params, route }) => {
  await authenticate(url, { public: isSharedLinkRoute(route.id) });
  // family fork: know the family and the role before any page draws, so the menu never starts as Immich's
  if (!isSharedLinkRoute(route.id)) {
    await familyState.load();
    // a new server: whoever runs it is asked to name the family before anything else (src/lib/family/setup.ts)
    if (shouldSetUpFamily() && !route.id?.includes('/family/setup') && !url.pathname.startsWith('/admin')) {
      redirect(307, Route.familySetup());
    }
  }
  // family fork: a link to a photo that's gone (deleted, or no longer shared) opens its page without the viewer,
  // not Immich's error page with a stack trace (B231)
  let asset;
  try {
    asset = await getAssetInfoFromParam(params);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (params.assetId && (status === 400 || status === 404)) {
      redirect(307, url.pathname.replace(/\/photos\/[^/]+\/?$/, '') + url.search);
    }
    throw error;
  }

  return {
    asset,
  };
}) satisfies LayoutLoad;
