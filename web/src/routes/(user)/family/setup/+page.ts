import { familyState } from '#lib/family/family-state.svelte.ts';
import { Route } from '#lib/route.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// family fork: set up the family (the first person on a new server)
export const load = (async ({ url }) => {
  await authenticate(url);
  await familyState.load();
  if (familyState.inFamily) {
    redirect(307, Route.family());
  }
  return { meta: { title: 'Set up your family' } };
}) satisfies PageLoad;
