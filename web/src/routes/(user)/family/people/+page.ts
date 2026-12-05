import { PEOPLE_VIEWS, type PeopleView } from '#lib/family/people-order.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFamilyPeople, getFamilyRelations } from '@immich/sdk';
import type { PageLoad } from './$types';

// family fork: everyone in the family, as a tree, a grid or a list (owner 2026-12-04: People and the Family Tree
// are one page). The whole family in two requests; the tree lays itself out in the browser, so moving between
// people never reloads the page.
export const load = (async ({ url }) => {
  await authenticate(url);
  const [people, relations] = await Promise.all([
    getFamilyPeople().catch(() => null),
    getFamilyRelations().catch(() => []),
  ]);
  const requested = url.searchParams.get('focus');
  const me = people?.find((person) => person.linkedUserId === authManager.user.id) ?? null;
  // ?choose shows the tree's "who are you?" picker even when "this is me" is set
  const focusId = url.searchParams.has('choose')
    ? null
    : (people?.find((person) => person.id === requested)?.id ?? me?.id ?? null);
  // ?view=tree (links to the tree) switches the view; otherwise the one remembered in this browser
  const asked = url.searchParams.get('view');
  const view = PEOPLE_VIEWS.includes(asked as PeopleView) ? (asked as PeopleView) : null;
  return { people, relations, focusId, meId: me?.id ?? null, view, meta: { title: 'People' } };
}) satisfies PageLoad;
