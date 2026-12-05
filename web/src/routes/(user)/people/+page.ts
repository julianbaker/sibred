import { QueryParameter } from '#lib/constants.ts';
import { familyState } from '#lib/family/family-state.svelte.ts';
import { Route } from '#lib/route.ts';
import type { PeopleFilter } from '#lib/types.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { getAllPeople } from '@immich/sdk';
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  // family fork: in a family, People is the family's (with the tree); Immich's list of faces isn't used (B232)
  await familyState.load();
  if (familyState.inFamily) {
    redirect(307, Route.familyPeople());
  }

  const getBoolean = (key: QueryParameter) => {
    const value = url.searchParams.get(key);
    return value === null ? undefined : value === 'true';
  };

  const filter: PeopleFilter = {
    sharedById: url.searchParams.get(QueryParameter.SHARED_BY_ID) ?? undefined,
    sharedWithId: url.searchParams.get(QueryParameter.SHARED_WITH_ID) ?? undefined,
    isFavorite: getBoolean(QueryParameter.IS_FAVORITE),
    isHidden: getBoolean(QueryParameter.IS_HIDDEN),
    name: url.searchParams.get(QueryParameter.SEARCHED_PEOPLE) ?? undefined,
  };
  const people = await getAllPeople({ withHidden: true, ...filter });
  const $t = await getFormatter();

  return {
    people,
    filter,
    meta: {
      title: $t('people'),
    },
  };
}) satisfies PageLoad;
