import { leaveRetiredPage } from '#lib/family/retired-pages.ts';
import { getAllAlbumsQuery } from '#lib/queries/album.query.ts';
import { queryClient } from '#lib/queries/client.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  // family fork
  await leaveRetiredPage();
  await queryClient.query({ ...getAllAlbumsQuery({ isShared: true }), staleTime: 0 });
  const $t = await getFormatter();

  return {
    meta: {
      title: $t('sharing'),
    },
  };
}) satisfies PageLoad;
