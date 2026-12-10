import { familyState } from '#lib/family/family-state.svelte.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const $t = await getFormatter();
  // family fork: this page is the Library, with its own bar, so it needs to know whether this is a family
  await familyState.load();

  return {
    meta: {
      title: familyState.inFamily ? 'Library' : $t('photos'),
    },
  };
}) satisfies PageLoad;
