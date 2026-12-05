import { Route } from '#lib/route.ts';
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// family fork: the Family Tree is People's Tree view now (owner 2026-12-04); old links land there
export const load = (({ url }) => {
  const focus = url.searchParams.get('focus') ?? undefined;
  redirect(307, Route.familyTree({ focus, choose: url.searchParams.has('choose') }));
}) satisfies PageLoad;
