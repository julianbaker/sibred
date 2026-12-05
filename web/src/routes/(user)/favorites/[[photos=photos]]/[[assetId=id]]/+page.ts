import { bookmarks } from '#lib/family/bookmarks.ts';
import { familyState } from '#lib/family/family-state.svelte.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const $t = await getFormatter();
  // family fork: Bookmarks in a family (P154)
  await familyState.load();

  return {
    meta: {
      title: bookmarks.on ? bookmarks.page : $t('favorites'),
    },
  };
}) satisfies PageLoad;
