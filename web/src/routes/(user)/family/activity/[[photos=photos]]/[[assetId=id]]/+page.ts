import { familyState } from '#lib/family/family-state.svelte.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFamilyPeople } from '@immich/sdk';
import type { PageLoad } from './$types';

// family fork: Activity, the app's Feed (P147 part 2). The posts load in the page, so coming back shows what's new;
// the family's people come with it, for the posters' faces.
export const load = (async ({ url }) => {
  await authenticate(url);
  await familyState.load();
  const people = familyState.inFamily ? await getFamilyPeople().catch(() => null) : null;

  return {
    people,
    meta: {
      title: 'Activity',
    },
  };
}) satisfies PageLoad;
