import { leaveServerAdminPage } from '#lib/family/retired-pages.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  // family fork
  await leaveServerAdminPage();
  const $t = await getFormatter();

  return {
    meta: {
      title: $t('manage_geolocation'),
    },
  };
}) satisfies PageLoad;
